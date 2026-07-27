import fs from "node:fs";
import { network } from "hardhat";

async function main() {
  const deployment = JSON.parse(
    fs.readFileSync("frontend/src/contracts/QAForum.json", "utf8"),
  );
  const connection = await network.create();
  const { ethers } = connection;
  const currentNetwork = await ethers.provider.getNetwork();

  if (Number(currentNetwork.chainId) !== deployment.chainId) {
    throw new Error(
      `Chain ID mismatch: connected to ${currentNetwork.chainId}, deployment uses ${deployment.chainId}`,
    );
  }

  const code = await ethers.provider.getCode(deployment.address);
  if (code === "0x") {
    throw new Error(`No contract bytecode found at ${deployment.address}`);
  }

  const forum = new ethers.Contract(deployment.address, deployment.abi, ethers.provider);
  const [owner, config, questionCount] = await Promise.all([
    forum.owner(),
    forum.protocolConfig(),
    forum.questionCount(),
  ]);

  console.log("Network:", connection.networkName);
  console.log("Chain ID:", currentNetwork.chainId.toString());
  console.log("Contract:", deployment.address);
  console.log("Bytecode size:", (code.length - 2) / 2, "bytes");
  console.log("Owner:", owner);
  console.log("Question count:", questionCount.toString());
  console.log("Minimum bounty:", ethers.formatEther(config.minimumBounty), "MON");
  console.log("Renewal fee:", ethers.formatEther(config.renewalFee), "MON");
  console.log("Review fee:", `${Number(config.reviewFeeBps) / 100}%`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
