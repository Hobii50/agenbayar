// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title UsageRegistry
/// @notice Append-only ledger of every per-task payment an AgentWallet makes.
///         Only the AgentWallet it is linked to may record usage, so the ledger
///         cannot be forged by anyone else. The web dashboard reads this
///         contract (events + views) for realtime usage.
/// @dev Kept deliberately separate from AgentWallet so the ledger stays readable
///      even if the wallet logic is upgraded.
contract UsageRegistry {
    struct Usage {
        bytes32 grantId;
        bytes32 taskId;
        address spender;
        address payee;
        uint256 amount;
        uint256 period; // day number: block.timestamp / 1 days
        uint64 recordedAt;
    }

    address public immutable wallet;

    mapping(bytes32 grantId => Usage[]) private _usages;
    mapping(bytes32 grantId => uint256) private _totalSpent;
    mapping(bytes32 grantId => mapping(uint256 period => uint256)) private _spentInPeriod;

    event UsageRecorded(
        bytes32 indexed grantId,
        bytes32 indexed taskId,
        address indexed spender,
        address payee,
        uint256 amount,
        uint256 period
    );

    error OnlyWallet();
    error ZeroAmount();

    modifier onlyWallet() {
        if (msg.sender != wallet) revert OnlyWallet();
        _;
    }

    constructor(address wallet_) {
        require(wallet_ != address(0), "zero wallet");
        wallet = wallet_;
    }

    /// @notice Record one per-task payment. Called by AgentWallet after a successful spend.
    function recordUsage(
        bytes32 grantId,
        bytes32 taskId,
        address spender,
        address payee,
        uint256 amount,
        uint256 period
    ) external onlyWallet {
        if (amount == 0) revert ZeroAmount();
        _usages[grantId].push(
            Usage({
                grantId: grantId,
                taskId: taskId,
                spender: spender,
                payee: payee,
                amount: amount,
                period: period,
                recordedAt: uint64(block.timestamp)
            })
        );
        _totalSpent[grantId] += amount;
        _spentInPeriod[grantId][period] += amount;
        emit UsageRecorded(grantId, taskId, spender, payee, amount, period);
    }

    function usageCount(bytes32 grantId) external view returns (uint256) {
        return _usages[grantId].length;
    }

    function usageAt(bytes32 grantId, uint256 index) external view returns (Usage memory) {
        return _usages[grantId][index];
    }

    function totalSpent(bytes32 grantId) external view returns (uint256) {
        return _totalSpent[grantId];
    }

    function spentInPeriod(bytes32 grantId, uint256 period) external view returns (uint256) {
        return _spentInPeriod[grantId][period];
    }
}
