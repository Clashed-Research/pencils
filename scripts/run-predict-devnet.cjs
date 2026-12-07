const assert = require("node:assert/strict");
const { setTimeout: sleep } = require("node:timers/promises");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { Connection, Keypair, PublicKey } = require("@solana/web3.js");
const { PmAmmClient } = require("@pm-amm/sdk");

const connection = new Connection("https://api.devnet.solana.com", "confirmed");
const program = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");

async function fundedClient(role) {
  const signer = Keypair.generate();
  const wallet = signer.publicKey.toBase58();
  const response = await fetch("https://pm-amm-devnet.vercel.app/api/faucet", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ wallet, ...(role === "trader" ? { role: "player" } : {}) }),
    signal: AbortSignal.timeout(30_000),
  });
  assert(response.ok, `Faucet for ${role} returned HTTP ${response.status}`);
  const receipt = await response.json();
  assert(receipt.ok, `Faucet request for ${role} did not succeed`);
  await connection.confirmTransaction(receipt.signature, "confirmed");
  const tx = await connection.getTransaction(receipt.signature, {
    commitment: "confirmed", maxSupportedTransactionVersion: 0,
  });
  const balance = tx?.meta?.postTokenBalances?.find((entry) => entry.owner === wallet);
  assert(balance, `Could not verify the faucet mint for ${role}`);
  const minLamports = role === "creator" ? 100_000_000 : 5_000_000;
  if (await connection.getBalance(signer.publicKey) < minLamports) {
    const signature = await connection.requestAirdrop(signer.publicKey, minLamports);
    const funding = await connection.confirmTransaction(signature, "confirmed");
    assert(!funding.value.err, `Devnet SOL airdrop failed for ${role}`);
  }
  console.log(JSON.stringify({ step: `fund ${role}`, wallet, mint: balance.mint }));
  return PmAmmClient.fromProvider(
    new AnchorProvider(connection, new Wallet(signer), { commitment: "confirmed" }),
    program, new PublicKey(balance.mint),
  );
}

function report(step, result) {
  const receipt = typeof result === "string" ? { signature: result } : result;
  console.log(JSON.stringify({
    step, ...receipt, explorer: `https://explorer.solana.com/tx/${receipt.signature}?cluster=devnet`,
  }));
}

async function main() {
  const creator = await fundedClient("creator");
  const trader = await fundedClient("trader");
  const created = await creator.send.createVault({
    name: "Pencils Launch devnet smoke test", commitDurationSecs: 90,
    marketDurationSecs: 3600, minTotalUsdc: 50,
  });
  report("create vault", created);
  const vault = new PublicKey(created.vaultPda);
  report("commit YES seed liquidity", await creator.send.vaultCommit(vault, "yes", 25));
  report("commit NO seed liquidity", await creator.send.vaultCommit(vault, "no", 25));
  const state = await creator.fetchVault(vault);
  assert(state && state.yesTotal.add(state.noTotal).gte(state.minTotal));
  for (let attempt = 0; ; attempt += 1) {
    const time = await connection.getBlockTime(await connection.getSlot());
    if (time !== null && time >= state.commitEndTs.toNumber()) break;
    assert(attempt < 10, "Timed out waiting for the devnet commitment window");
    await sleep(15_000);
  }
  const launched = await creator.send.launchVaultMarket(vault);
  report("launch market", launched);
  const market = new PublicKey(launched.marketPda);
  report("claim LP position", await creator.send.claimCommitter(vault, market));
  assert(await creator.fetchLpPosition(market, creator.walletPubkey()));
  // Test-only output floor for a fixed 1 mUSDC purchase in a just-launched 50/50 pool.
  // The public app needs the amount returned by a fresh quote and a user-approved slippage limit.
  report("buy YES", await trader.send.swap(market, "usdcToYes", 1_000_000, 1_000_000));
}

main().catch((error) => {
  console.error(error.message);
  if (error.cause?.code) console.error(error.cause.code);
  process.exitCode = 1;
});
