import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { assessVaultDepth } from "./depth.mjs";

const require = createRequire(import.meta.url);
const { PmAmmClient } = require("@pm-amm/sdk");
const { ComputeBudgetProgram, Connection, PublicKey, Transaction } = require("@solana/web3.js");
const { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } = require("@solana/spl-token");
const program = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const connection = new Connection("https://api.devnet.solana.com", {
  commitment: "confirmed", disableRetryOnRateLimit: true,
});

function predictClient() {
  const configuredMint = process.env.PREDICT_DEVNET_MINT;
  if (!configuredMint) throw Object.assign(new Error("Devnet collateral mint is not configured"), { status: 503 });
  let mint;
  try {
    mint = new PublicKey(configuredMint);
  } catch {
    throw Object.assign(new Error("Pencils Devnet collateral mint configuration is invalid"), { status: 503 });
  }
  return { mint, client: PmAmmClient.readOnly(connection, program, mint) };
}

function vaultId(proposal) {
  return createHash("sha256").update(proposal.id).digest().readBigUInt64LE();
}

function parseAddress(address) {
  try {
    return new PublicKey(address);
  } catch {
    throw Object.assign(new Error("Enter a valid Solana address"), { status: 400 });
  }
}

export async function prepareVault(proposal, wallet) {
  const authority = parseAddress(wallet);
  const { client } = predictClient();
  const id = vaultId(proposal);
  const address = client.vaultPda(id);
  const existing = await client.fetchVault(address);
  if (existing) {
    if (!existing.authority.equals(authority)) {
      throw Object.assign(new Error("The vault belongs to a different wallet"), { status: 409 });
    }
    return { vault: address.toBase58(), transaction: null };
  }
  const instruction = await client.ix.initializeVault({
    authority, vaultId: id, name: proposal.question, commitDurationSecs: (proposal.depth.fundingHours ?? 24) * 3600,
    marketDurationSecs: 3600, minTotal: proposal.depth.targetUsdc * 1_000_000,
  });
  const { blockhash } = await connection.getLatestBlockhash();
  const transaction = new Transaction({ feePayer: authority, recentBlockhash: blockhash })
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), instruction);
  return {
    vault: address.toBase58(),
    transaction: transaction.serialize({ requireAllSignatures: false }).toString("base64"),
  };
}

export async function verifyProposalVault(proposal, wallet) {
  const authority = parseAddress(wallet);
  const { client, mint } = predictClient();
  const address = client.vaultPda(vaultId(proposal));
  const vault = await client.fetchVault(address);
  if (!vault) throw Object.assign(new Error("Vault has not confirmed yet"), { status: 404 });
  if (!vault.authority.equals(authority) || !vault.collateralMint.equals(mint)
      || vault.minTotal.toString() !== String(proposal.depth.targetUsdc * 1_000_000)
      || vaultName(vault) !== proposal.question) {
    throw Object.assign(new Error("The confirmed vault does not match this proposal"), { status: 422 });
  }
  return address.toBase58();
}

function vaultName(vault) {
  return Buffer.from(vault.name).toString("utf8").replace(/\0+$/, "");
}

export async function checkVault(proposal, address) {
  const { mint, client } = predictClient();
  const vaultAddress = parseAddress(address);
  const vault = await client.fetchVault(vaultAddress);
  if (!vault || !vault.collateralMint.equals(mint)) {
    throw Object.assign(new Error("No Predict vault found with the configured devnet collateral"), { status: 404 });
  }
  if (vaultName(vault) !== proposal.question) {
    throw Object.assign(new Error("The vault question does not match this proposal"), { status: 422 });
  }
  const chainTime = await connection.getBlockTime(await connection.getSlot());
  if (chainTime === null) throw Object.assign(new Error("Devnet time is unavailable"), { status: 503 });
  const state = assessVaultDepth(proposal, vault, chainTime);
  const market = state.market ? await client.fetchMarket(vault.market) : null;
  return {
    network: "devnet", vault: vaultAddress.toBase58(), ...state,
    marketId: market?.marketId.toString() ?? null,
  };
}

export async function listLaunchedMarkets(proposals) {
  if (!proposals.length) return [];
  const { client, mint } = predictClient();
  const vaults = await client.accounts.commitmentVault.fetchMultiple(proposals.map(({ vault }) => parseAddress(vault)));
  const launched = [];
  for (const [index, vault] of vaults.entries()) {
    const proposal = proposals[index];
    if (vault?.launched && vault.collateralMint.equals(mint) && vaultName(vault) === proposal.question) {
      launched.push({ proposal, address: vault.market });
    }
  }
  if (!launched.length) return [];
  const markets = await client.accounts.market.fetchMultiple(launched.map(({ address }) => address));
  return markets.flatMap((market, index) => {
    if (!market || !market.collateralMint.equals(mint)) return [];
    const { proposal, address } = launched[index];
    return [{
      proposalId: proposal.id, question: proposal.question, network: "devnet",
      address: address.toBase58(), marketId: market.marketId.toString(),
      startsAt: Number(market.startTs.toString()), endsAt: Number(market.endTs.toString()),
      resolved: market.resolved, winningSide: market.winningSide,
      path: "/solana/market/" + proposal.id,
    }];
  });
}

export async function prepareFundingAction(proposal, { wallet, action, side, amount }) {
  const signer = parseAddress(wallet);
  if (!proposal.vault) throw Object.assign(new Error("This proposal has no linked vault"), { status: 409 });
  const vault = parseAddress(proposal.vault);
  const { mint, client } = predictClient();
  const state = await checkVault(proposal, proposal.vault);
  const instructions = [];
  if (action === "commit") {
    if (state.status !== "funding") throw Object.assign(new Error("The commitment window is closed"), { status: 409 });
    if (side !== "yes" && side !== "no") throw Object.assign(new Error("Select a seed side"), { status: 400 });
    if (typeof amount !== "string" || !/^\d{1,6}(\.\d{1,6})?$/.test(amount) || Number(amount) < 1) {
      throw Object.assign(new Error("Enter at least 1 mUSDC, with up to six decimal places"), { status: 400 });
    }
    const [whole, fraction = ""] = amount.split(".");
    const rawAmount = Number(whole) * 1_000_000 + Number(fraction.padEnd(6, "0"));
    instructions.push(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
      createAssociatedTokenAccountIdempotentInstruction(signer, getAssociatedTokenAddressSync(mint, signer), signer, mint),
      await client.ix.vaultCommit({ signer, vault, side, amount: rawAmount }),
    );
  } else if (action === "launch") {
    if (state.status !== "ready") {
      throw Object.assign(new Error("Launch requires a closed funding window and both funding and depth targets"), { status: 409 });
    }
    instructions.push(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
      await client.ix.launchVaultMarket({ payer: signer, vault, marketId: vaultId(proposal) }),
    );
  } else {
    throw Object.assign(new Error("Choose commit or launch"), { status: 400 });
  }
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
  const transaction = new Transaction({ feePayer: signer, recentBlockhash: blockhash }).add(...instructions);
  return { blockhash, lastValidBlockHeight, transaction: transaction.serialize({ requireAllSignatures: false }).toString("base64") };
}
