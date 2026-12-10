"use client";

import {
  agentWalletAbi,
  authorizationWindow,
  erc20Abi,
  getLogsChunked,
  spendTypedData,
  txUrl,
  usageRegistryAbi,
} from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { formatUnits, getAbiItem, isAddress, parseUnits, type Hash, type Hex, type PublicClient } from "viem";
import { useAccount, useConfig, usePublicClient, useReadContract } from "wagmi";
import { readContract, signTypedData, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { CheckIcon } from "@/components/Icons";
import { useToken } from "@/components/useToken";
import { useNetwork } from "@/lib/network";
import { explain } from "@/lib/errors";
import { newOrderId, orderLabel, short } from "@/lib/order";

type Phase = "idle" | "working" | "done" | "error";

const GRANTS_KEY = (chainId: number) => `agenbayar-grants-${chainId}`;

function loadGrants(chainId: number): Hex[] {
  try {
    const raw = JSON.parse(localStorage.getItem(GRANTS_KEY(chainId)) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is Hex => typeof x === "string" && x.startsWith("0x")) : [];
  } catch {
    return [];
  }
}

function GrantCard({ grantId }: { grantId: Hex }) {
  const { net } = useNetwork();
  const appChain = net.chain;
  const walletAddress = net.agentWallet;
  const registryAddress = net.registry;
  const config = useConfig();
  const { address } = useAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const grant = useReadContract({
    address: walletAddress,
    abi: agentWalletAbi,
    functionName: "grant",
    args: [grantId],
    chainId: appChain.id,
    query: { enabled: Boolean(walletAddress), refetchInterval: 10_000 },
  });
  const spent = useReadContract({
    address: walletAddress,
    abi: agentWalletAbi,
    functionName: "spentToday",
    args: [grantId],
    chainId: appChain.id,
    query: { enabled: Boolean(walletAddress), refetchInterval: 10_000 },
  });
  const registry = useReadContract({
    address: walletAddress,
    abi: agentWalletAbi,
    functionName: "registry",
    chainId: appChain.id,
    query: { enabled: Boolean(walletAddress) && !registryAddress },
  });
  const registryAddr = registryAddress ?? registry.data;
  const total = useReadContract({
    address: registryAddr,
    abi: usageRegistryAbi,
    functionName: "totalSpent",
    args: [grantId],
    chainId: appChain.id,
    query: { enabled: Boolean(registryAddr), refetchInterval: 10_000 },
  });

  const g = grant.data;
  const isOwner = address && g && g.owner.toLowerCase() === address.toLowerCase();
  const isAgent = address && g && g.spender.toLowerCase() === address.toLowerCase();

  async function revoke() {
    if (!walletAddress || !address) return;
    setBusy(true);
    setError(null);
    try {
      const { request } = await simulateContract(config, {
        account: address,
        address: walletAddress,
        abi: agentWalletAbi,
        functionName: "revokeGrant",
        args: [grantId],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      grant.refetch();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  if (!g || g.owner === "0x0000000000000000000000000000000000000000") {
    return (
      <div className="card stack">
        <strong className="mono">{orderLabel(grantId)}</strong>
        <p className="fine">No grant with this id on {net.label} (or it was created on another network).</p>
      </div>
    );
  }

  const expired = Date.now() / 1000 > Number(g.expiry);
  return (
    <div className="card stack">
      <div className="row-between" style={{ alignItems: "baseline" }}>
        <strong className="mono">{orderLabel(grantId)}</strong>
        <span className={`tag ${g.revoked ? "bad" : expired ? "warn" : "good"}`}>{g.revoked ? "Revoked" : expired ? "Expired" : "Active"}</span>
      </div>
      <dl className="kv" style={{ fontSize: 13 }}>
        <dt>Agent (spender)</dt>
        <dd className="mono">{short(g.spender)}{isAgent ? " · you" : ""}</dd>
        <dt>Payee (service)</dt>
        <dd className="mono">{short(g.payee)}</dd>
        <dt>Per-task cap</dt>
        <dd>{formatUnits(g.maxPerTask, 6)} tUSD8</dd>
        <dt>Daily limit</dt>
        <dd>{formatUnits(g.dailyLimit, 6)} tUSD8</dd>
        <dt>Spent today</dt>
        <dd>{spent.data !== undefined ? `${formatUnits(spent.data, 6)} tUSD8` : "—"}</dd>
        <dt>Total spent</dt>
        <dd>{total.data !== undefined ? `${formatUnits(total.data, 6)} tUSD8` : "—"}</dd>
        <dt>Expires</dt>
        <dd>{new Date(Number(g.expiry) * 1000).toLocaleString()}</dd>
      </dl>
      {isOwner && !g.revoked && (
        <button type="button" className="btn warn" disabled={busy} onClick={revoke}>
          {busy ? "Revoking…" : "Revoke grant (1 click)"}
        </button>
      )}
      {error && <p className="notice bad">{error}</p>}
    </div>
  );
}

export default function AgentsPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const walletAddress = net.agentWallet;
  const registryAddress = net.registry;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();
  const client = usePublicClient({ chainId: appChain.id }) as PublicClient | undefined;

  // Deposit form
  const [depositAmount, setDepositAmount] = useState("10");
  // Grant form
  const [spender, setSpender] = useState("");
  const [payee, setPayee] = useState("");
  const [maxPerTask, setMaxPerTask] = useState("1");
  const [dailyLimit, setDailyLimit] = useState("2");
  const [expiryDays, setExpiryDays] = useState("30");
  // Spend form
  const [spendGrant, setSpendGrant] = useState("");
  const [spendAmount, setSpendAmount] = useState("1");
  const [taskId, setTaskId] = useState<Hex | null>(null);
  const [mode, setMode] = useState<"gasless" | "direct">("gasless");

  const [grants, setGrants] = useState<Hex[]>([]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<Hash | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => setGrants(loadGrants(appChain.id)), [appChain.id]);
  useEffect(() => setTaskId(newOrderId()), []);
  useEffect(() => {
    if (grants.length && !spendGrant) setSpendGrant(grants[0]);
  }, [grants, spendGrant]);

  const relaySpend = useQuery({
    queryKey: ["relay-spend-status", appChain.id],
    queryFn: async () =>
      (await fetch(`/api/relay-spend?chainId=${appChain.id}`)).json() as Promise<{ enabled: boolean; relayer: string | null }>,
  });
  const gaslessAvailable = relaySpend.data?.enabled ?? false;
  useEffect(() => {
    if (relaySpend.data) setMode(relaySpend.data.enabled ? "gasless" : "direct");
  }, [relaySpend.data]);

  const registry = useReadContract({
    address: walletAddress,
    abi: agentWalletAbi,
    functionName: "registry",
    chainId: appChain.id,
    query: { enabled: Boolean(walletAddress) && !registryAddress },
  });
  const registryAddr = registryAddress ?? registry.data;

  const credit = useReadContract({
    address: walletAddress,
    abi: agentWalletAbi,
    functionName: "creditOf",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: onChain && Boolean(walletAddress), refetchInterval: 10_000 },
  });
  const balance = useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: onChain && Boolean(token.address), refetchInterval: 10_000 },
  });

  const usage = useQuery({
    queryKey: ["usage-logs", appChain.id, registryAddr],
    enabled: Boolean(client && registryAddr),
    refetchInterval: 15_000,
    queryFn: async () => {
      const head = await client!.getBlockNumber();
      const windowSize = 5_000n;
      const from = head > windowSize ? head - windowSize + 1n : 0n;
      const result = await getLogsChunked(client!, {
        address: registryAddr!,
        event: getAbiItem({ abi: usageRegistryAbi, name: "UsageRecorded" }),
        fromBlock: net.deployBlock && net.deployBlock > from ? net.deployBlock : from,
        toBlock: head,
      });
      return { items: [...result].reverse() };
    },
  });
  const usageTotal = usage.data?.items.reduce((s, l) => s + (l.args.amount ?? 0n), 0n) ?? 0n;

  function rememberGrant(id: Hex) {
    const next = [...new Set([id, ...grants])];
    setGrants(next);
    localStorage.setItem(GRANTS_KEY(appChain.id), JSON.stringify(next));
  }

  async function run(fn: () => Promise<Hash | void>, okNote: string) {
    setError(null);
    setNote(null);
    setPhase("working");
    try {
      const hash = await fn();
      if (hash) {
        const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
        if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
        setTxHash(hash);
      }
      setNote(okNote);
      setPhase("done");
      credit.refetch();
      balance.refetch();
    } catch (e) {
      setError(explain(e));
      setPhase("error");
    }
  }

  async function onDeposit() {
    if (!walletAddress || !address || !token.address) return;
    const amount = parseUnits(depositAmount, token.decimals);
    await run(async () => {
      const allowance = await readContract(config, { address: token.address!, abi: erc20Abi, functionName: "allowance", args: [address, walletAddress], chainId: appChain.id });
      if (allowance < amount) {
        const h = await writeContract(config, { address: token.address!, abi: erc20Abi, functionName: "approve", args: [walletAddress, amount], chainId: appChain.id });
        await waitForTransactionReceipt(config, { hash: h, chainId: appChain.id });
      }
      const { request } = await simulateContract(config, { account: address, address: walletAddress, abi: agentWalletAbi, functionName: "deposit", args: [amount], chainId: appChain.id });
      return writeContract(config, request);
    }, `Deposited ${depositAmount} ${token.symbol}.`);
  }

  async function onCreateGrant() {
    if (!walletAddress || !address) return;
    if (!isAddress(spender) || !isAddress(payee)) {
      setError("Spender and payee must be valid addresses.");
      return;
    }
    const expiry = BigInt(Math.floor(Date.now() / 1000) + Number(expiryDays) * 86_400);
    await run(async () => {
      const { result, request } = await simulateContract(config, {
        account: address,
        address: walletAddress,
        abi: agentWalletAbi,
        functionName: "createGrant",
        args: [spender as Hex, payee as Hex, parseUnits(maxPerTask, token.decimals), parseUnits(dailyLimit, token.decimals), expiry],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      rememberGrant(result as Hex);
      setSpendGrant(result as Hex);
      return hash;
    }, "Grant created. The agent key can now pay the scoped payee, within the caps.");
  }

  async function spendGasless(grant: Hex, task: Hex, amount: bigint) {
    if (!walletAddress || !address) throw new Error("Connect your wallet first.");
    const g = await readContract(config, { address: walletAddress, abi: agentWalletAbi, functionName: "grant", args: [grant], chainId: appChain.id });
    if (g.spender.toLowerCase() !== address.toLowerCase()) throw new Error("Your wallet isn't this grant's agent key. Switch to the agent wallet to sign.");
    const { validBefore } = authorizationWindow(600);
    const signature = await signTypedData(config, {
      account: address,
      ...spendTypedData(appChain.id, walletAddress, { grantId: grant, taskId: task, payee: g.payee, amount, validBefore }),
    });
    const res = await fetch("/api/relay-spend", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chainId: appChain.id, grantId: grant, taskId: task, payee: g.payee, amount: amount.toString(), validBefore: validBefore.toString(), signature }),
    });
    const data = (await res.json()) as { hash?: Hash; error?: string };
    if (!res.ok || !data.hash) throw new Error(data.error ?? "The relayer didn't accept the spend.");
    return data.hash;
  }

  async function spendDirect(grant: Hex, task: Hex, amount: bigint) {
    if (!walletAddress || !address) throw new Error("Connect your wallet first.");
    const { request } = await simulateContract(config, { account: address, address: walletAddress, abi: agentWalletAbi, functionName: "spend", args: [grant, task, amount], chainId: appChain.id });
    return writeContract(config, request);
  }

  async function onSpend() {
    if (!taskId || !spendGrant) return;
    const amount = parseUnits(spendAmount, token.decimals);
    const task = taskId;
    await run(async () => {
      const hash = mode === "gasless" ? await spendGasless(spendGrant as Hex, task, amount) : await spendDirect(spendGrant as Hex, task, amount);
      setTaskId(newOrderId());
      usage.refetch();
      return hash;
    }, `Paid ${spendAmount} ${token.symbol} for task ${orderLabel(task)}. The UsageRegistry recorded it.`);
  }

  const busy = phase === "working";
  const ctaDisabled = !onChain || !walletAddress || busy;

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">AgenBayar · AgentWallet.sol</p>
          <h1>Agent wallet</h1>
          <p className="lede">
            Give an AI agent a bounded wallet: one agent key, one service it may pay, a per-task cap, a daily limit, and an expiry — revocable in
            one click. The agent pays per task, gasless via a signed authorization, and every payment lands in the UsageRegistry.
          </p>
        </div>
        {usage.data && (
          <div className="score">
            <span className="score-num">{usage.data.items.length}</span>
            <span className="fine">
              tasks paid · {formatUnits(usageTotal, token.decimals)} {token.symbol}
            </span>
          </div>
        )}
      </div>

      {!walletAddress ? (
        <div className="card empty">
          No AgentWallet configured for {net.label}. Set <code>NEXT_PUBLIC_AGENT_WALLET_{net.key.toUpperCase()}</code> in{" "}
          <code>web/.env.local</code>.
        </div>
      ) : (
        <>
          {error && (
            <div className="notice bad" role="alert" style={{ marginBottom: 16 }}>
              <strong>Something failed</strong>
              <span>{error}</span>
            </div>
          )}
          {note && phase === "done" && (
            <div className="notice good" role="status" style={{ marginBottom: 16 }}>
              <strong>{note}</strong>
              {txHash && (
                <span style={{ display: "flex", gap: 16 }}>
                  {net.hasExplorer && (
                    <a href={txUrl(txHash)} target="_blank" rel="noreferrer">
                      Explorer
                    </a>
                  )}
                  <span className="mono">{short(txHash)}</span>
                </span>
              )}
            </div>
          )}

          <div className="row">
            <section className="card stack" aria-label="Fund the wallet" style={{ flex: "1 1 340px" }}>
              <h2>1 · Fund the wallet</h2>
              <p className="fine">Deposit tUSD8 once. Grants spend only from your own deposit — never from anyone else&apos;s.</p>
              <dl className="kv" style={{ fontSize: 13 }}>
                <dt>AgentWallet</dt>
                <dd className="mono">{short(walletAddress)}</dd>
                <dt>Registry</dt>
                <dd className="mono">{registryAddr ? short(registryAddr) : "—"}</dd>
                <dt>Your tUSD8</dt>
                <dd>{balance.data !== undefined ? `${formatUnits(balance.data, token.decimals)} ${token.symbol}` : "—"}</dd>
                <dt>Your credit</dt>
                <dd>{credit.data !== undefined ? `${formatUnits(credit.data, token.decimals)} ${token.symbol}` : "—"}</dd>
              </dl>
              <label className="field">
                <span>Deposit amount ({token.symbol})</span>
                <input type="number" min="0" step="0.01" value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)} disabled={busy} />
              </label>
              <button type="button" className="btn big block" disabled={ctaDisabled || !depositAmount} onClick={onDeposit}>
                {busy ? "Working…" : `Deposit ${depositAmount || "…"} ${token.symbol}`}
              </button>
              <p className="fine">Approves the exact amount, never unlimited.</p>
            </section>

            <section className="card stack" aria-label="Create a grant" style={{ flex: "1.3 1 420px" }}>
              <h2>2 · Grant an agent</h2>
              <p className="fine">A scoped session key: this agent key may pay only this payee, only up to the caps, only until expiry.</p>
              <label className="field">
                <span>Agent key (spender address)</span>
                <input type="text" placeholder="0x…" value={spender} onChange={(e) => setSpender(e.target.value)} disabled={busy} />
              </label>
              <label className="field">
                <span>Payee (the one service it may pay)</span>
                <input type="text" placeholder="0x…" value={payee} onChange={(e) => setPayee(e.target.value)} disabled={busy} />
              </label>
              <div style={{ display: "flex", gap: 12 }}>
                <label className="field" style={{ flex: 1 }}>
                  <span>Max per task ({token.symbol})</span>
                  <input type="number" min="0" step="0.01" value={maxPerTask} onChange={(e) => setMaxPerTask(e.target.value)} disabled={busy} />
                </label>
                <label className="field" style={{ flex: 1 }}>
                  <span>Daily limit ({token.symbol})</span>
                  <input type="number" min="0" step="0.01" value={dailyLimit} onChange={(e) => setDailyLimit(e.target.value)} disabled={busy} />
                </label>
                <label className="field" style={{ flex: 1 }}>
                  <span>Expiry (days)</span>
                  <input type="number" min="1" step="1" value={expiryDays} onChange={(e) => setExpiryDays(e.target.value)} disabled={busy} />
                </label>
              </div>
              <button type="button" className="btn big block" disabled={ctaDisabled || !spender || !payee} onClick={onCreateGrant}>
                {busy ? "Working…" : "Create grant"}
              </button>
              <p className="fine">Grant ids are saved in this browser only — the chain has no list of grants. Keep them to revoke later.</p>
            </section>
          </div>

          <section style={{ marginTop: 24 }}>
            <h2 style={{ marginBottom: 12 }}>Your grants</h2>
            {grants.length === 0 ? (
              <div className="card empty">No grants yet on {net.label}. Create one above.</div>
            ) : (
              <div className="row">
                {grants.map((g) => (
                  <GrantCard key={g} grantId={g} />
                ))}
              </div>
            )}
          </section>

          <div className="row" style={{ marginTop: 24 }}>
            <section className="card stack" aria-label="Pay per task" style={{ flex: "1.3 1 420px" }}>
              <h2>3 · Agent pays per task</h2>
              <p className="fine">
                {mode === "gasless"
                  ? "Gasless: the agent key signs an EIP-712 SpendAuthorization (bound to this grant and this task) and the relayer submits it. The agent needs no tQDAY."
                  : "Direct: the agent key calls spend() itself and pays gas in tQDAY."}
              </p>
              <div className="modes" role="radiogroup" aria-label="Spend mode">
                {(
                  [
                    { id: "gasless", title: "Gasless", tag: "EIP-712", desc: gaslessAvailable ? "Sign once. A relayer submits it." : "Off: set RELAYER_PRIVATE_KEY in web/.env.local." },
                    { id: "direct", title: "Direct", tag: "spend()", desc: "The agent key pays gas itself." },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    role="radio"
                    className="mode"
                    aria-checked={mode === m.id}
                    disabled={busy || (m.id === "gasless" && !gaslessAvailable)}
                    onClick={() => setMode(m.id)}
                  >
                    <span className="mode-top">
                      {m.title}
                      <span className="tag">{m.tag}</span>
                    </span>
                    <span className="mode-desc">{m.desc}</span>
                  </button>
                ))}
              </div>
              <label className="field">
                <span>Grant id</span>
                <input type="text" placeholder="0x…" value={spendGrant} onChange={(e) => setSpendGrant(e.target.value)} disabled={busy} />
              </label>
              <label className="field">
                <span>Task id (random, one payment per task)</span>
                <input type="text" value={taskId ?? ""} readOnly disabled={busy} />
              </label>
              <label className="field">
                <span>Amount ({token.symbol})</span>
                <input type="number" min="0" step="0.01" value={spendAmount} onChange={(e) => setSpendAmount(e.target.value)} disabled={busy} />
              </label>
              <button type="button" className="btn big block" disabled={ctaDisabled || !spendGrant || !taskId} onClick={onSpend}>
                {busy ? "Working…" : mode === "gasless" ? `Sign & pay ${spendAmount || "…"} ${token.symbol}` : `Pay ${spendAmount || "…"} ${token.symbol}`}
              </button>
              <p className="fine">The signature is valid for 10 minutes, for this exact amount, this grant, and this task only.</p>
            </section>

            <section className="card stack" aria-label="How it works" style={{ flex: "1 1 340px" }}>
              <h2>What the contract enforces</h2>
              <ul className="checks">
                <li>
                  <CheckIcon /> Only the grant&apos;s agent key can spend it
                </li>
                <li>
                  <CheckIcon /> Only the scoped payee ever receives funds
                </li>
                <li>
                  <CheckIcon /> Per-task cap + daily limit, on-chain
                </li>
                <li>
                  <CheckIcon /> Expiry + one-click revoke
                </li>
                <li>
                  <CheckIcon /> One payment per task id — no replay
                </li>
                <li>
                  <CheckIcon /> Every payment recorded in UsageRegistry
                </li>
              </ul>
              <p className="fine">
                This fixes the starter kit&apos;s flaw: anyone could pay any order any amount and mark it paid. Here the payee, caps, expiry and
                task binding are all enforced on-chain — never trust a bare event as proof, always check the amount.
              </p>
              <Link href="/docs">Read the docs →</Link>
            </section>
          </div>

          <section style={{ marginTop: 24 }}>
            <h2 style={{ marginBottom: 12 }}>Usage — every per-task payment</h2>
            {!registryAddr ? (
              <div className="card empty">Registry address unknown.</div>
            ) : usage.isFetching && !usage.data ? (
              <div className="card empty">Reading UsageRecorded events…</div>
            ) : usage.error ? (
              <div className="card empty">Couldn&apos;t read events: {(usage.error as Error).message}</div>
            ) : !usage.data || usage.data.items.length === 0 ? (
              <div className="card empty">No usage yet. Pay for a task above and it appears here.</div>
            ) : (
              <section className="card flush">
                <div className="table-wrap">
                  <table className="data">
                    <thead>
                      <tr>
                        <th>Grant</th>
                        <th>Task</th>
                        <th>Agent</th>
                        <th>Payee</th>
                        <th className="right">Amount</th>
                        <th className="right">Block</th>
                        <th>Tx</th>
                      </tr>
                    </thead>
                    <tbody>
                      {usage.data.items.map((l) => (
                        <tr key={`${l.transactionHash}-${l.logIndex}`}>
                          <td className="mono">{l.args.grantId ? orderLabel(l.args.grantId) : "—"}</td>
                          <td className="mono">{l.args.taskId ? orderLabel(l.args.taskId) : "—"}</td>
                          <td className="mono">{short(l.args.spender ?? "")}</td>
                          <td className="mono">{short(l.args.payee ?? "")}</td>
                          <td className="right num">
                            {formatUnits(l.args.amount ?? 0n, token.decimals)} {token.symbol}
                          </td>
                          <td className="right num">{l.blockNumber?.toString()}</td>
                          <td>{net.hasExplorer && l.transactionHash ? <a href={txUrl(l.transactionHash)} target="_blank" rel="noreferrer">Tx</a> : <span className="mono">{short(l.transactionHash ?? "")}</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </section>
        </>
      )}
    </main>
  );
}
