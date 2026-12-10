// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AgentWallet} from "../src/AgentWallet.sol";
import {UsageRegistry} from "../src/UsageRegistry.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Deploys AgenBayar (AgentWallet + its UsageRegistry).
///   - Aevum testnet and `make fork`: uses the real tUSD8.
///   - `make anvil` (chain 31337) only: deploys MockUSD8 first and mints 1,000 to the deployer.
///   The wallet deploys its own UsageRegistry in its constructor.
///
///   make deploy-agenbayar-fork              # fork on 127.0.0.1:8555
///   make deploy-agenbayar-aevum ACCOUNT=x   # Aevum testnet, keystore account
contract DeployAgenBayar is Script {
    address constant AEVUM_TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    uint256 constant ANVIL_CHAIN = 31337;
    uint256 constant FORK_CHAIN = 440050;

    function run() external returns (AgentWallet wallet, UsageRegistry registry, address token) {
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();

        if (AEVUM_TUSD8.code.length > 0) {
            token = AEVUM_TUSD8;
        } else {
            require(block.chainid == ANVIL_CHAIN, "tUSD8 not found on this chain. Check the RPC (Aevum testnet is 44005).");
            MockUSD8 mock = new MockUSD8();
            mock.mint(deployer, 1_000e6);
            token = address(mock);
        }
        wallet = new AgentWallet(IERC20(token));
        registry = wallet.registry();
        vm.stopBroadcast();

        console.log("chainId      ", block.chainid);
        console.log("token        ", token);
        console.log("AgentWallet  ", address(wallet));
        console.log("UsageRegistry", address(registry));
    }
}
