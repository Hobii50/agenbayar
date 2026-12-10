// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {UsageRegistry} from "./UsageRegistry.sol";

/// @title AgentWallet (AgenBayar)
/// @notice A scoped wallet for an AI agent: the owner deposits tUSD8 once, then
///         grants ONE agent key a bounded permission to pay ONE service per task:
///         a per-task cap, a daily spending limit, and an expiry. The owner can
///         revoke the grant in one click and withdraw unspent funds at any time.
///         The agent key can never withdraw, never change the grant, and never pay
///         anyone but the scoped payee.
///
///         Two ways for the agent to pay per task:
///         1. `spend`: the agent calls directly (it pays its own gas).
///         2. `spendWithAuthorization`: the agent signs an EIP-712 message
///            off-chain and anyone (your backend, a relayer) submits it — the
///            agent needs no native gas token. The signature is bound to the
///            grant AND the task: nonce = keccak256(grantId, taskId), so it
///            cannot be replayed for another task or another grant.
///
///         This fixes the starter kit's flaw (anyone could pay any order any
///         amount and mark it "paid"): here the payee, the per-task cap, the
///         daily cap, the expiry and the task binding are all enforced on-chain.
///         Never treat a bare event as proof — always check the amount.
contract AgentWallet is EIP712 {
    using SafeERC20 for IERC20;

    bytes32 public constant SPEND_TYPEHASH = keccak256(
        "SpendAuthorization(bytes32 grantId,bytes32 taskId,address payee,uint256 amount,uint256 validBefore)"
    );

    /// @notice One day, in seconds. Daily limits reset on UTC day boundaries.
    uint256 public constant PERIOD = 1 days;

    struct Grant {
        address owner;
        address spender; // the agent's session key
        address payee; // the only service this grant may pay
        uint256 maxPerTask;
        uint256 dailyLimit;
        uint256 expiry;
        bool revoked;
        uint64 createdAt;
    }

    IERC20 public immutable token;
    UsageRegistry public immutable registry;

    mapping(bytes32 grantId => Grant) private _grants;
    mapping(address owner => uint256) private _grantNonce;
    mapping(bytes32 grantId => mapping(bytes32 taskId => bool)) private _taskUsed;
    mapping(bytes32 grantId => mapping(uint256 period => uint256)) private _spentInPeriod;
    /// @notice tUSD8 credit per funder. A grant only ever spends its own owner's
    ///         credit, and an owner can only withdraw their own remaining credit —
    ///         nobody can drain another owner's deposit.
    mapping(address funder => uint256) private _credit;

    event GrantCreated(
        bytes32 indexed grantId,
        address indexed owner,
        address indexed spender,
        address payee,
        uint256 maxPerTask,
        uint256 dailyLimit,
        uint256 expiry
    );
    event GrantRevoked(bytes32 indexed grantId, address indexed owner);
    event Deposited(address indexed owner, uint256 amount);
    event Withdrawn(address indexed owner, address indexed to, uint256 amount);
    event Spent(
        bytes32 indexed grantId,
        bytes32 indexed taskId,
        address indexed spender,
        address payee,
        uint256 amount
    );

    error ZeroAddress();
    error ZeroAmount();
    error ZeroLimit();
    error GrantNotFound();
    error NotOwner();
    error NotSpender();
    error GrantIsRevoked();
    error GrantExpired();
    error OverPerTaskCap(uint256 amount, uint256 maxPerTask);
    error OverDailyLimit(uint256 attempted, uint256 dailyLimit);
    error TaskAlreadyUsed(bytes32 grantId, bytes32 taskId);
    error AuthorizationExpired(uint256 validBefore);
    error InvalidSignature();
    error InsufficientBalance(uint256 balance, uint256 amount);

    modifier onlyOwner(bytes32 grantId) {
        Grant storage g = _grants[grantId];
        if (g.owner == address(0)) revert GrantNotFound();
        if (g.owner != msg.sender) revert NotOwner();
        _;
    }

    constructor(IERC20 token_) EIP712("AgenBayar", "1") {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
        // The wallet deploys its own ledger, so the ledger can only ever
        // accept records from this wallet. No deploy-order cycle.
        registry = new UsageRegistry(address(this));
    }

    /// @notice Create a scoped grant for one agent key. Returns the grant id.
    /// @dev grantId = keccak256(owner, spender, ownerNonce) so ids are unique
    ///      and unpredictable; the owner nonce increments per grant.
    function createGrant(
        address spender,
        address payee,
        uint256 maxPerTask,
        uint256 dailyLimit,
        uint256 expiry
    ) external returns (bytes32 grantId) {
        if (spender == address(0) || payee == address(0)) revert ZeroAddress();
        if (maxPerTask == 0 || dailyLimit == 0) revert ZeroLimit();
        if (dailyLimit < maxPerTask) revert ZeroLimit();
        if (expiry <= block.timestamp) revert GrantExpired();

        uint256 n = _grantNonce[msg.sender]++;
        grantId = keccak256(abi.encode(msg.sender, spender, n));
        _grants[grantId] = Grant({
            owner: msg.sender,
            spender: spender,
            payee: payee,
            maxPerTask: maxPerTask,
            dailyLimit: dailyLimit,
            expiry: expiry,
            revoked: false,
            createdAt: uint64(block.timestamp)
        });
        emit GrantCreated(grantId, msg.sender, spender, payee, maxPerTask, dailyLimit, expiry);
    }

    /// @notice Revoke a grant immediately. One click, no waiting period.
    function revokeGrant(bytes32 grantId) external onlyOwner(grantId) {
        _grants[grantId].revoked = true;
        emit GrantRevoked(grantId, msg.sender);
    }

    /// @notice Deposit tUSD8 into this wallet (owner funds the agent's budget).
    ///         Credited to the depositor; only their grants can spend it.
    function deposit(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        token.safeTransferFrom(msg.sender, address(this), amount);
        _credit[msg.sender] += amount;
        emit Deposited(msg.sender, amount);
    }

    /// @notice Withdraw your own unspent credit. Nobody can withdraw another
    ///         funder's deposit.
    function withdraw(uint256 amount, address to) external {
        if (amount == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroAddress();
        uint256 credit = _credit[msg.sender];
        if (amount > credit) revert InsufficientBalance(credit, amount);
        _credit[msg.sender] = credit - amount;
        token.safeTransfer(to, amount);
        emit Withdrawn(msg.sender, to, amount);
    }

    /// @notice Remaining tUSD8 credit of a funder.
    function creditOf(address funder) external view returns (uint256) {
        return _credit[funder];
    }

    /// @notice The EIP-712 nonce an agent must sign to pay `taskId` under `grantId`.
    ///         Binding the signature to both ids stops cross-task and cross-grant replay.
    function spendAuthorizationNonce(bytes32 grantId, bytes32 taskId) public pure returns (bytes32) {
        return keccak256(abi.encode(grantId, taskId));
    }

    /// @notice Current UTC day number, the period daily limits are counted in.
    function currentPeriod() public view returns (uint256) {
        return block.timestamp / PERIOD;
    }

    function grant(bytes32 grantId) external view returns (Grant memory) {
        return _grants[grantId];
    }

    function isTaskUsed(bytes32 grantId, bytes32 taskId) external view returns (bool) {
        return _taskUsed[grantId][taskId];
    }

    function spentToday(bytes32 grantId) external view returns (uint256) {
        return _spentInPeriod[grantId][currentPeriod()];
    }

    /// @notice The agent pays `amount` for `taskId` directly (agent pays gas).
    function spend(bytes32 grantId, bytes32 taskId, uint256 amount) external {
        _spend(grantId, taskId, msg.sender, amount);
    }

    /// @notice Gasless per-task payment: anyone may submit the agent's signed
    ///         EIP-712 SpendAuthorization. The agent itself needs no tQDAY.
    function spendWithAuthorization(
        bytes32 grantId,
        bytes32 taskId,
        address payee,
        uint256 amount,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        if (block.timestamp >= validBefore) revert AuthorizationExpired(validBefore);
        bytes32 structHash = keccak256(
            abi.encode(SPEND_TYPEHASH, grantId, taskId, payee, amount, validBefore)
        );
        address signer = ECDSA.recover(_hashTypedDataV4(structHash), v, r, s);
        _spend(grantId, taskId, signer, amount, payee);
    }

    function _spend(bytes32 grantId, bytes32 taskId, address spender, uint256 amount) internal {
        Grant storage g = _grants[grantId];
        _spend(grantId, taskId, spender, amount, g.payee);
    }

    function _spend(
        bytes32 grantId,
        bytes32 taskId,
        address spender,
        uint256 amount,
        address payee
    ) internal {
        Grant storage g = _grants[grantId];
        if (g.owner == address(0)) revert GrantNotFound();
        if (g.revoked) revert GrantIsRevoked();
        if (block.timestamp > g.expiry) revert GrantExpired();
        if (spender != g.spender) revert NotSpender();
        if (payee != g.payee) revert InvalidSignature();
        if (amount == 0) revert ZeroAmount();
        if (amount > g.maxPerTask) revert OverPerTaskCap(amount, g.maxPerTask);
        if (_taskUsed[grantId][taskId]) revert TaskAlreadyUsed(grantId, taskId);
        uint256 period = currentPeriod();
        uint256 spent = _spentInPeriod[grantId][period];
        if (spent + amount > g.dailyLimit) revert OverDailyLimit(spent + amount, g.dailyLimit);
        uint256 credit = _credit[g.owner];
        if (amount > credit) revert InsufficientBalance(credit, amount);

        _taskUsed[grantId][taskId] = true;
        _spentInPeriod[grantId][period] = spent + amount;
        _credit[g.owner] = credit - amount;
        token.safeTransfer(g.payee, amount);
        registry.recordUsage(grantId, taskId, spender, g.payee, amount, period);
        emit Spent(grantId, taskId, spender, g.payee, amount);
    }
}
