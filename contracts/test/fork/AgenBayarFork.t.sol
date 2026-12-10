// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AgentWallet} from "../../src/AgentWallet.sol";
import {UsageRegistry} from "../../src/UsageRegistry.sol";

interface ITUSD8 is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// @notice Runs AgenBayar against the REAL tUSD8 on a local fork of Aevum testnet.
///         Run with: make test-fork (forge test --match-path 'test/fork/*' --fork-url aevum)
contract AgenBayarForkTest is Test {
    ITUSD8 constant TUSD8 = ITUSD8(0x456569838f1d43009A91ebA4263147Afd7233483);

    AgentWallet wallet;
    UsageRegistry registry;
    address owner = makeAddr("owner");
    address agent;
    uint256 agentKey;
    address payee = makeAddr("payee");
    bytes32 grantId;

    function setUp() public {
        (agent, agentKey) = makeAddrAndKey("agent");
        wallet = new AgentWallet(TUSD8);
        registry = wallet.registry();
        deal(address(TUSD8), owner, 100e6);
        vm.startPrank(owner);
        TUSD8.approve(address(wallet), type(uint256).max);
        wallet.deposit(10e6);
        grantId = wallet.createGrant(agent, payee, 1e6, 2e6, block.timestamp + 30 days);
        vm.stopPrank();
    }

    function _signSpend(bytes32 taskId, uint256 amount, uint256 validBefore)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        bytes32 domainSeparator = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("AgenBayar"),
                keccak256("1"),
                block.chainid,
                address(wallet)
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(wallet.SPEND_TYPEHASH(), grantId, taskId, payee, amount, validBefore)
        );
        return vm.sign(agentKey, keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash)));
    }

    function test_realTusd8_depositSpendAndRegistry() public {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        vm.prank(agent);
        wallet.spend(grantId, keccak256("fork-task-1"), 1e6);
        assertEq(TUSD8.balanceOf(payee), 1e6);
        assertEq(TUSD8.balanceOf(address(wallet)), 9e6);
        assertEq(registry.totalSpent(grantId), 1e6);
        assertEq(registry.usageCount(grantId), 1);
    }

    function test_realTusd8_spendWithAuthorization() public {
        bytes32 taskId = keccak256("fork-task-gasless");
        uint256 validBefore = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _signSpend(taskId, 1e6, validBefore);
        vm.prank(makeAddr("relayer"));
        wallet.spendWithAuthorization(grantId, taskId, payee, 1e6, validBefore, v, r, s);
        assertEq(TUSD8.balanceOf(payee), 1e6);
        assertEq(registry.totalSpent(grantId), 1e6);
    }
}
