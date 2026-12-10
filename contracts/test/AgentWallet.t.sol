// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AgentWallet} from "../src/AgentWallet.sol";
import {UsageRegistry} from "../src/UsageRegistry.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Unit tests for AgenBayar (AgentWallet + UsageRegistry). Local only, no network.
contract AgentWalletTest is Test {
    MockUSD8 token;
    UsageRegistry registry;
    AgentWallet wallet;

    address owner = makeAddr("owner");
    address agent;
    uint256 agentKey;
    address payee = makeAddr("payee");
    address stranger = makeAddr("stranger");

    uint256 constant MAX_PER_TASK = 1e6; // 1 tUSD8
    uint256 constant DAILY = 2e6; // 2 tUSD8 / day

    bytes32 grantId;

    function setUp() public {
        (agent, agentKey) = makeAddrAndKey("agent");
        token = new MockUSD8();
        wallet = new AgentWallet(token);
        registry = wallet.registry();

        token.mint(owner, 100e6);
        vm.startPrank(owner);
        token.approve(address(wallet), type(uint256).max);
        wallet.deposit(10e6);
        grantId = wallet.createGrant(agent, payee, MAX_PER_TASK, DAILY, block.timestamp + 30 days);
        vm.stopPrank();
    }

    function _domainSeparator() internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("AgenBayar"),
                keccak256("1"),
                block.chainid,
                address(wallet)
            )
        );
    }

    function _signSpend(bytes32 taskId, uint256 amount, uint256 validBefore)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        bytes32 structHash = keccak256(
            abi.encode(wallet.SPEND_TYPEHASH(), grantId, taskId, payee, amount, validBefore)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", _domainSeparator(), structHash));
        return vm.sign(agentKey, digest);
    }

    function test_depositAndGrant() public view {
        assertEq(wallet.creditOf(owner), 10e6);
        AgentWallet.Grant memory g = wallet.grant(grantId);
        assertEq(g.owner, owner);
        assertEq(g.spender, agent);
        assertEq(g.payee, payee);
        assertEq(g.maxPerTask, MAX_PER_TASK);
        assertEq(g.dailyLimit, DAILY);
        assertFalse(g.revoked);
    }

    function test_spend_direct_movesFundsAndRecords() public {
        bytes32 taskId = keccak256("task-1");
        vm.prank(agent);
        wallet.spend(grantId, taskId, 1e6);

        assertEq(token.balanceOf(payee), 1e6);
        assertEq(wallet.creditOf(owner), 9e6);
        assertEq(wallet.spentToday(grantId), 1e6);
        assertTrue(wallet.isTaskUsed(grantId, taskId));
        assertEq(registry.usageCount(grantId), 1);
        assertEq(registry.totalSpent(grantId), 1e6);
        UsageRegistry.Usage memory u = registry.usageAt(grantId, 0);
        assertEq(u.taskId, taskId);
        assertEq(u.spender, agent);
        assertEq(u.amount, 1e6);
    }

    function test_spend_revertsOverPerTaskCap() public {
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(AgentWallet.OverPerTaskCap.selector, 1e6 + 1, MAX_PER_TASK)
        );
        wallet.spend(grantId, keccak256("task-1"), MAX_PER_TASK + 1);
    }

    function test_dailyLimit_blocksThirdSpendAndResetsNextDay() public {
        vm.startPrank(agent);
        wallet.spend(grantId, keccak256("task-1"), 1e6);
        wallet.spend(grantId, keccak256("task-2"), 1e6);
        vm.expectRevert(
            abi.encodeWithSelector(AgentWallet.OverDailyLimit.selector, 3e6, DAILY)
        );
        wallet.spend(grantId, keccak256("task-3"), 1e6);
        vm.stopPrank();

        vm.warp(block.timestamp + 1 days);
        vm.prank(agent);
        wallet.spend(grantId, keccak256("task-3"), 1e6);
        assertEq(wallet.spentToday(grantId), 1e6);
    }

    function test_taskIdCannotBeReused() public {
        bytes32 taskId = keccak256("task-1");
        vm.startPrank(agent);
        wallet.spend(grantId, taskId, 1e6);
        vm.expectRevert(
            abi.encodeWithSelector(AgentWallet.TaskAlreadyUsed.selector, grantId, taskId)
        );
        wallet.spend(grantId, taskId, 1e6);
        vm.stopPrank();
    }

    function test_onlyAgentCanSpend() public {
        vm.prank(stranger);
        vm.expectRevert(AgentWallet.NotSpender.selector);
        wallet.spend(grantId, keccak256("task-1"), 1e6);
    }

    function test_revokeBlocksSpend() public {
        vm.prank(owner);
        wallet.revokeGrant(grantId);
        vm.prank(agent);
        vm.expectRevert(AgentWallet.GrantIsRevoked.selector);
        wallet.spend(grantId, keccak256("task-1"), 1e6);
    }

    function test_expiryBlocksSpend() public {
        vm.warp(block.timestamp + 31 days);
        vm.prank(agent);
        vm.expectRevert(AgentWallet.GrantExpired.selector);
        wallet.spend(grantId, keccak256("task-1"), 1e6);
    }

    function test_spendWithAuthorization_relayerSubmits() public {
        bytes32 taskId = keccak256("task-gasless");
        uint256 validBefore = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _signSpend(taskId, 1e6, validBefore);

        vm.prank(stranger); // relayer: anyone may submit
        wallet.spendWithAuthorization(grantId, taskId, payee, 1e6, validBefore, v, r, s);

        assertEq(token.balanceOf(payee), 1e6);
        assertEq(registry.totalSpent(grantId), 1e6);
    }

    function test_spendWithAuthorization_cannotChangePayee() public {
        bytes32 taskId = keccak256("task-gasless");
        uint256 validBefore = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _signSpend(taskId, 1e6, validBefore);

        // Attacker replays the agent's signature but swaps in their own payee.
        vm.prank(stranger);
        vm.expectRevert(AgentWallet.NotSpender.selector);
        wallet.spendWithAuthorization(grantId, taskId, stranger, 1e6, validBefore, v, r, s);
    }

    function test_spendWithAuthorization_expired() public {
        bytes32 taskId = keccak256("task-gasless");
        uint256 validBefore = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _signSpend(taskId, 1e6, validBefore);
        vm.warp(validBefore);
        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(AgentWallet.AuthorizationExpired.selector, validBefore)
        );
        wallet.spendWithAuthorization(grantId, taskId, payee, 1e6, validBefore, v, r, s);
    }

    function test_spendWithAuthorization_noReplayAcrossTasks() public {
        bytes32 taskId = keccak256("task-gasless");
        uint256 validBefore = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _signSpend(taskId, 1e6, validBefore);
        vm.prank(stranger);
        wallet.spendWithAuthorization(grantId, taskId, payee, 1e6, validBefore, v, r, s);

        // Same signature, different task id: the signature is bound to taskId.
        vm.prank(stranger);
        vm.expectRevert(AgentWallet.NotSpender.selector);
        wallet.spendWithAuthorization(grantId, keccak256("task-other"), payee, 1e6, validBefore, v, r, s);
    }

    function test_withdraw_onlyOwnCredit() public {
        vm.prank(owner);
        wallet.withdraw(4e6, owner);
        assertEq(token.balanceOf(owner), 100e6 - 10e6 + 4e6);
        assertEq(wallet.creditOf(owner), 6e6);

        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(AgentWallet.InsufficientBalance.selector, 0, 1)
        );
        wallet.withdraw(1, stranger);
    }

    function test_createGrant_rejectsBadParams() public {
        vm.startPrank(owner);
        vm.expectRevert(AgentWallet.ZeroAddress.selector);
        wallet.createGrant(address(0), payee, MAX_PER_TASK, DAILY, block.timestamp + 1 days);
        vm.expectRevert(AgentWallet.ZeroLimit.selector);
        wallet.createGrant(agent, payee, 0, DAILY, block.timestamp + 1 days);
        vm.expectRevert(AgentWallet.ZeroLimit.selector);
        wallet.createGrant(agent, payee, 2e6, 1e6, block.timestamp + 1 days); // daily < per-task
        vm.expectRevert(AgentWallet.GrantExpired.selector);
        wallet.createGrant(agent, payee, MAX_PER_TASK, DAILY, block.timestamp);
        vm.stopPrank();
    }

    function test_registry_rejectsDirectRecord() public {
        vm.prank(stranger);
        vm.expectRevert(UsageRegistry.OnlyWallet.selector);
        registry.recordUsage(grantId, keccak256("x"), agent, payee, 1e6, 0);
    }
}
