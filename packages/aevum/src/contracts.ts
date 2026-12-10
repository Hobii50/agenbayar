import { parseAbi, type Address } from "viem";

/** tUSD8 on Aevum testnet: a USDC-style token (FiatTokenV2) with 6 decimals, EIP-2612 and EIP-3009. */
export const TUSD8_ADDRESS: Address = "0x456569838f1d43009A91ebA4263147Afd7233483";
export const TUSD8_DECIMALS = 6;

/** EIP-712 domain of tUSD8. MockUSD8 (local) uses the same name and version. */
export function tusd8Domain(chainId: number, verifyingContract: Address) {
  return { name: "tUSD8", version: "2", chainId, verifyingContract } as const;
}

export const erc20Abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

export const eip3009Abi = parseAbi([
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function receiveWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);

/** ABI of contracts/src/Checkout.sol. */
export const checkoutAbi = parseAbi([
  "function token() view returns (address)",
  "function merchant() view returns (address)",
  "function pay(bytes32 orderId, uint256 amount)",
  "function payWithAuthorization(bytes32 orderId, address from, uint256 amount, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)",
  "function authorizationNonce(bytes32 orderId) view returns (bytes32)",
  "function isPaid(bytes32 orderId) view returns (bool)",
  "function paymentOf(bytes32 orderId) view returns ((address payer, uint64 paidAt, uint256 amount))",
  "event Paid(bytes32 indexed orderId, address indexed payer, uint256 amount)",
  "error AlreadyPaid(bytes32 orderId)",
  "error ZeroAmount()",
  "error ZeroAddress()",
]);

/** ABI of contracts/src/AgentWallet.sol (AgenBayar). */
export const agentWalletAbi = parseAbi([
  "function token() view returns (address)",
  "function registry() view returns (address)",
  "function createGrant(address spender, address payee, uint256 maxPerTask, uint256 dailyLimit, uint256 expiry) returns (bytes32)",
  "function revokeGrant(bytes32 grantId)",
  "function deposit(uint256 amount)",
  "function withdraw(uint256 amount, address to)",
  "function creditOf(address funder) view returns (uint256)",
  "function spend(bytes32 grantId, bytes32 taskId, uint256 amount)",
  "function spendWithAuthorization(bytes32 grantId, bytes32 taskId, address payee, uint256 amount, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)",
  "function spendAuthorizationNonce(bytes32 grantId, bytes32 taskId) view returns (bytes32)",
  "function currentPeriod() view returns (uint256)",
  "function spentToday(bytes32 grantId) view returns (uint256)",
  "function isTaskUsed(bytes32 grantId, bytes32 taskId) view returns (bool)",
  "function grant(bytes32 grantId) view returns ((address owner, address spender, address payee, uint256 maxPerTask, uint256 dailyLimit, uint256 expiry, bool revoked, uint64 createdAt))",
  "event GrantCreated(bytes32 indexed grantId, address indexed owner, address indexed spender, address payee, uint256 maxPerTask, uint256 dailyLimit, uint256 expiry)",
  "event GrantRevoked(bytes32 indexed grantId, address indexed owner)",
  "event Deposited(address indexed owner, uint256 amount)",
  "event Withdrawn(address indexed owner, address indexed to, uint256 amount)",
  "event Spent(bytes32 indexed grantId, bytes32 indexed taskId, address indexed spender, address payee, uint256 amount)",
  "error GrantNotFound()",
  "error NotOwner()",
  "error NotSpender()",
  "error GrantIsRevoked()",
  "error GrantExpired()",
  "error OverPerTaskCap(uint256 amount, uint256 maxPerTask)",
  "error OverDailyLimit(uint256 attempted, uint256 dailyLimit)",
  "error TaskAlreadyUsed(bytes32 grantId, bytes32 taskId)",
  "error AuthorizationExpired(uint256 validBefore)",
  "error InvalidSignature()",
  "error InsufficientBalance(uint256 balance, uint256 amount)",
]);

/** ABI of contracts/src/UsageRegistry.sol. */
export const usageRegistryAbi = parseAbi([
  "function wallet() view returns (address)",
  "function usageCount(bytes32 grantId) view returns (uint256)",
  "function usageAt(bytes32 grantId, uint256 index) view returns ((bytes32 grantId, bytes32 taskId, address spender, address payee, uint256 amount, uint256 period, uint64 recordedAt))",
  "function totalSpent(bytes32 grantId) view returns (uint256)",
  "function spentInPeriod(bytes32 grantId, uint256 period) view returns (uint256)",
  "event UsageRecorded(bytes32 indexed grantId, bytes32 indexed taskId, address indexed spender, address payee, uint256 amount, uint256 period)",
]);
