// Devnet only. Each command prints its transaction before the next step.
const { readFileSync } = require("node:fs");
const assert = require("node:assert/strict");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { Connection, Keypair, PublicKey } = require("@solana/web3.js");
const { PmAmmClient } = require("@pm-amm/sdk");

const connection = new Connection("https://api.devnet.solana.com", "confirmed");
const program = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");

async function main() {
  const [action, walletPath, target, value] = process.argv.slice(2);
  assert(walletPath && target, "Usage: node scripts/predict-devnet.cjs ACTION DEVNET_KEYPAIR TARGET [VALUE]");
  assert(process.env.PREDICT_DEVNET_MINT, "Set PREDICT_DEVNET_MINT to the mint verified from the devnet faucet transaction");
  const collateral = new PublicKey(process.env.PREDICT_DEVNET_MINT);
  const signer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(walletPath, "utf8"))));
  const provider = new AnchorProvider(connection, new Wallet(signer), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, program, collateral);
  let result;

  if (action === "create") {
    assert(Buffer.byteLength(target) <= 64, "Question must fit in 64 bytes");
    result = await client.send.createVault({
      name: target, commitDurationSecs: 180, marketDurationSecs: 3600, minTotalUsdc: 50,
    });
  } else {
    const address = new PublicKey(target);
    switch (action) {
      case "commit":
        assert(value === "yes" || value === "no", "Pass yes or no for the liquidity commitment");
        result = await client.send.vaultCommit(address, value, 25);
        break;
      case "launch": {
        const vault = await client.fetchVault(address);
        assert(vault && !vault.launched, "Expected an unlaunched commitment vault");
        const slot = await connection.getSlot("confirmed");
        const chainTime = await connection.getBlockTime(slot);
        assert(chainTime !== null && chainTime >= vault.commitEndTs.toNumber(), "Commit window is still open or chain time is unavailable");
        assert(vault.yesTotal.add(vault.noTotal).gte(vault.minTotal), "The funding target has not been met");
        result = await client.send.launchVaultMarket(address);
        break;
      }
      case "claim": {
        const vault = await client.fetchVault(address);
        assert(vault?.launched, "The supplied vault has not launched");
        result = await client.send.claimCommitter(address, vault.market);
        break;
      }
      case "buy": {
        const minimum = Number(value);
        assert(Number.isSafeInteger(minimum) && minimum > 0, "Pass the quoted minimum YES output in base units for a 1 mUSDC trade");
        result = await client.send.swap(address, "usdcToYes", 1_000_000, minimum);
        break;
      }
      default:
        throw new Error("Choose create, commit, launch, claim, or buy");
    }
  }

  const receipt = typeof result === "string" ? { signature: result } : result;
  console.log(JSON.stringify({
    ...receipt, explorer: `https://explorer.solana.com/tx/${receipt.signature}?cluster=devnet`,
  }, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
