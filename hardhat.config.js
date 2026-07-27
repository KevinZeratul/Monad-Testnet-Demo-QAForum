import hardhatToolboxMochaEthers from "@nomicfoundation/hardhat-toolbox-mocha-ethers";
import { configVariable, defineConfig } from "hardhat/config";

export default defineConfig({
  plugins: [hardhatToolboxMochaEthers],
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
    },
  },
  networks: {
    localhost: {
      type: "http",
      chainType: "generic",
      url: "http://127.0.0.1:8545",
    },
    monadTestnet: {
      type: "http",
      chainType: "generic",
      url: configVariable("MONAD_TESTNET_RPC_URL"),
      chainId: 10143,
      accounts: [configVariable("PRIVATE_KEY")],
    },
  },
});
