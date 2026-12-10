import { NextResponse } from "next/server";
import {
  BaseError,
  createPublicClient,
  createWalletClient,
  http,
  isAddress,
  isHex,
  parseSignature,
  type Hex,
} from "viem";
import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { aevumFork, agentWalletAbi, isAnvilAccount, localAnvil } from "@aevum-kit/aevum";
import { defaultNetwork, networkByChainId, type Network } from "@/lib/env";
import { explain } from "@/lib/errors";

/**
 * The relayer behind gasless per-task agent payments. The agent only signs an
 * EIP-712 SpendAuthorization; this route submits AgentWallet.spendWithAuthorization
 * and pays the gas from RELAYER_PRIVATE_KEY (the same key as /api/relay).
 *
 * Rails, in the order they run — mirroring /api/relay:
 *  1. Only YOUR AgentWallet, only spendWithAuthorization. It never forwards arbitrary calls.
 *  2. The grant must exist, be unrevoked and unexpired; the payee must be the grant's payee;
 *     the amount must fit the per-task cap and the daily limit; the task id must be unused.
 *     The contract re-checks all of this, but refusing early saves gas and gives a clear error.
 *  3. Simulated first, so a bad or expired signature costs nothing.
 *  4. Rate limits per IP and per spender, and a daily cap on transactions.
 *
 * The limits live in this process's memory (see /api/relay for the serverless caveat).
 */
export const runtime = "nodejs";

const MAX_WINDOW_SECONDS = 3600n;
const PER_IP_PER_MINUTE = 10;
const PER_SPENDER_PER_MINUTE = 3;
const DAILY_TX_LIMIT = Number(process.env.RELAYER_DAILY_TX_LIMIT ?? 500);
const IN_FLIGHT_MS = 120_000;
const LOCAL_CHAINS = new Set<number>([localAnvil.id, aevumFork.id]);
const isDev = process.env.NODE_ENV !== "production";

let cachedAccount: PrivateKeyAccount | null | undefined;
function relayer(): PrivateKeyAccount | undefined {
  if (cachedAccount !== undefined) return cachedAccount ?? undefined;
  const raw = process.env.RELAYER_PRIVATE_KEY?.trim();
  const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
  cachedAccount = raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : null;
  return cachedAccount ?? undefined;
}

function usable(account: PrivateKeyAccount | undefined, net: Network): PrivateKeyAccount | undefined {
  if (!account) return undefined;
  if (isAnvilAccount(account.address) && !LOCAL_CHAINS.has(net.chain.id)) return undefined;
  return account;
}

const hits = new Map<string, number[]>();
function limited(bucket: string, max: number): boolean {
  const now = Date.now();
  const recent = (hits.get(bucket) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(bucket, recent);
  if (hits.size > 10_000) {
    for (const [k, times] of hits) if (times.every((t) => now - t >= 60_000)) hits.delete(k);
  }
  return recent.length > max;
}

let day = "";
let sentToday = 0;
function overDailyLimit(): boolean {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) {
    day = today;
    sentToday = 0;
  }
  return sentToday >= DAILY_TX_LIMIT;
}

const inFlight = new Map<string, number>();
function claimInFlight(key: string): boolean {
  const now = Date.now();
  for (const [k, t] of inFlight) if (now - t > IN_FLIGHT_MS) inFlight.delete(k);
  if (inFlight.has(key)) return false;
  inFlight.set(key, now);
  return true;
}

function clientIp(req: Request): string {
  const trusted = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase();
  if (trusted) return req.headers.get(trusted)?.split(",")[0]?.trim() || "unknown";
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",").at(-1)?.trim() || "unknown";
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

const isUint = (v: unknown): v is string => typeof v === "string" && /^\d{1,78}$/.test(v);
const isBytes32 = (v: unknown): v is Hex => typeof v === "string" && isHex(v) && v.length === 66;
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

function networkFor(chainId: unknown): Network | undefined {
  if (chainId === undefined || chainId === null || chainId === "") return defaultNetwork;
  return networkByChainId(Number(chainId));
}

/** GET /api/relay-spend?chainId=… tells the app whether gasless agent payments are available. */
export async function GET(req: Request) {
  const net = networkFor(new URL(req.url).searchParams.get("chainId"));
  const account = net ? usable(relayer(), net) : undefined;
  return NextResponse.json({ enabled: Boolean(account && net?.agentWallet), relayer: account?.address ?? null });
}

export async function POST(req: Request) {
  if (limited(`ip:${clientIp(req)}`, PER_IP_PER_MINUTE)) return fail("Too many requests. Wait a minute.", 429);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail("Invalid JSON.");
  }

  const net = networkFor(body.chainId);
  if (!net) return fail("This network isn't enabled in the app.");
  const account = usable(relayer(), net);
  const walletAddress = net.agentWallet;
  if (!account || !walletAddress) {
    return fail(
      isDev
        ? `Gasless agent payments are off on ${net.label}. Set RELAYER_PRIVATE_KEY and NEXT_PUBLIC_AGENT_WALLET_${net.key.toUpperCase()} in web/.env.local.`
        : "Gasless agent payments aren't available right now. Use direct spend.",
      503,
    );
  }

  const { grantId, taskId, payee, amount, validBefore, signature } = body;
  if (
    !isBytes32(grantId) ||
    !isBytes32(taskId) ||
    !(typeof payee === "string" && isAddress(payee)) ||
    !isUint(amount) ||
    !isUint(validBefore) ||
    !(typeof signature === "string" && isHex(signature))
  ) {
    return fail("Malformed spend request.");
  }
  const now = BigInt(Math.floor(Date.now() / 1000));
  if (BigInt(validBefore) <= now) return fail("The signature already expired.");
  if (BigInt(validBefore) > now + MAX_WINDOW_SECONDS) return fail("Signature window is too long (max 1 hour).");

  let v: bigint | undefined, r: Hex, s: Hex, yParity: number | undefined;
  try {
    ({ v, r, s, yParity } = parseSignature(signature));
  } catch {
    return fail("Invalid signature.");
  }
  const vNum = v !== undefined ? Number(v) : 27 + (yParity ?? 0);

  const transport = http();
  const client = createPublicClient({ chain: net.chain, transport });
  const wallet = createWalletClient({ account, chain: net.chain, transport });
  const read = { address: walletAddress, abi: agentWalletAbi } as const;

  const flightKey = `${net.chain.id}:${(grantId as string).toLowerCase()}:${(taskId as string).toLowerCase()}`;
  if (!claimInFlight(flightKey)) return fail("This task payment is already being submitted.", 409);
  try {
    // Grant rails (the contract re-checks everything before moving funds).
    const g = await client.readContract({ ...read, functionName: "grant", args: [grantId as Hex] });
    if (g.owner === "0x0000000000000000000000000000000000000000") {
      inFlight.delete(flightKey);
      return fail("Unknown grant.", 404);
    }
    if (g.revoked) {
      inFlight.delete(flightKey);
      return fail("This grant was revoked.", 409);
    }
    if (now > g.expiry) {
      inFlight.delete(flightKey);
      return fail("This grant expired.", 409);
    }
    if (payee.toLowerCase() !== g.payee.toLowerCase()) {
      inFlight.delete(flightKey);
      return fail("The payee doesn't match this grant.", 400);
    }
    if (BigInt(amount) > g.maxPerTask) {
      inFlight.delete(flightKey);
      return fail(`Amount exceeds this grant's per-task cap (${g.maxPerTask.toString()} base units).`, 400);
    }
    if (await client.readContract({ ...read, functionName: "isTaskUsed", args: [grantId as Hex, taskId as Hex] })) {
      inFlight.delete(flightKey);
      return fail("This task was already paid.", 409);
    }
    const spent = await client.readContract({ ...read, functionName: "spentToday", args: [grantId as Hex] });
    if (spent + BigInt(amount) > g.dailyLimit) {
      inFlight.delete(flightKey);
      return fail("Amount exceeds this grant's daily limit.", 400);
    }
    if (overDailyLimit()) {
      inFlight.delete(flightKey);
      return fail("The relayer reached its daily limit. Use direct spend for now.", 503);
    }

    const call = {
      account,
      address: walletAddress,
      abi: agentWalletAbi,
      functionName: "spendWithAuthorization",
      args: [grantId as Hex, taskId as Hex, payee as Hex, BigInt(amount), BigInt(validBefore), vNum, r, s],
    } as const;
    await client.simulateContract(call);
    const hash = await wallet.writeContract({ ...call, type: "legacy" });
    sentToday++;
    return NextResponse.json({ hash });
  } catch (e) {
    inFlight.delete(flightKey);
    if (e instanceof BaseError && /insufficient funds/i.test(e.message)) {
      console.error("[relay-spend] relayer is out of gas", account.address);
      return fail("The relayer is out of gas. Use direct spend for now.", 503);
    }
    return fail(explain(e));
  }
}
