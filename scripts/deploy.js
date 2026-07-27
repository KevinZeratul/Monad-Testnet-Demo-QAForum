import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import hre, { network } from "hardhat";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const connection = await network.create();
  const { ethers } = connection;
  const [deployer] = await ethers.getSigners();
  console.log("Network:", connection.networkName);
  console.log("Deploying QAForum with:", deployer.address);

  const forum = await ethers.deployContract("QAForum");
  await forum.waitForDeployment();

  const address = await forum.getAddress();
  const currentNetwork = await ethers.provider.getNetwork();
  const artifact = await hre.artifacts.readArtifact("QAForum");
  const output = {
    address,
    chainId: Number(currentNetwork.chainId),
    abi: artifact.abi,
  };

  const outputPath = path.join(__dirname, "..", "frontend", "src", "contracts", "QAForum.json");
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(output, null, 2));

  console.log("QAForum deployed to:", address);
  console.log("Frontend contract config updated:", outputPath);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
