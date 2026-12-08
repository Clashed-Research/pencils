import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { assessVaultDepth, committedDepthCurve, fundingWindowMinutes, resolutionDeadline, vaultTradingSeconds } from "./depth.mjs";
import { readResolutionEvidence } from "./evidence.mjs";

const require = createRequire(import.meta.url);
const { PmAmmClient, PROTOCOL_DAO } = require("@pm-amm/sdk");
const { i80f48ToNumber, priceFromReserves } = require("@pm-amm/sdk/math");
const { ComputeBudgetProgram, Connection, PublicKey, Transaction, VersionedTransaction } = require("@solana/web3.js");
const { AccountLayout, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } = require("@solana/spl-token");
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

export async function draftHasVault(proposal) {
  const { client } = predictClient();
  return Boolean(await client.fetchVault(client.vaultPda(vaultId(proposal))));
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
  const minutes = fundingWindowMinutes(proposal.depth);
  const fundingSeconds = minutes * 60;
  let marketDurationSecs;
  try {
    marketDurationSecs = vaultTradingSeconds(proposal.rules, minutes, Date.now(), proposal.depth.tradingClose);
  } catch (error) {
    throw Object.assign(error, { status: 400 });
  }
  const instruction = await client.ix.initializeVault({
    authority, vaultId: id, name: proposal.question, commitDurationSecs: fundingSeconds,
    marketDurationSecs, minTotal: proposal.depth.targetUsdc * 1_000_000,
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
  if (proposal.depth.priceRule && Number(vault.marketEndTs.toString()) >= proposal.depth.priceRule.candleStartsAt / 1000) {
    throw Object.assign(new Error("The confirmed vault trades too late for this price rule"), { status: 422 });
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
  const tradeEndsAt = market ? Number(market.endTs.toString()) : null;
  const deadline = resolutionDeadline(proposal.rules);
  const resolutionOpensAt = market && !Number.isNaN(deadline)
    ? Math.max(tradeEndsAt, deadline === null ? 0 : Math.ceil(deadline / 1000)) : null;
  return {
    network: "devnet", vault: vaultAddress.toBase58(), ...state,
    depthCurve: committedDepthCurve(proposal, state),
    marketId: market?.marketId.toString() ?? null,
    tradeEndsAt,
    tradeStatus: market ? market.resolved ? "resolved" : chainTime >= tradeEndsAt ? "closed" : "open" : null,
    resolutionAuthority: market?.authority.toBase58() ?? null,
    resolutionOpensAt,
    canResolve: resolutionOpensAt !== null && !market.resolved && chainTime >= resolutionOpensAt,
    winningSide: market?.resolved ? market.winningSide === 1 ? "yes" : market.winningSide === 2 ? "no" : null : null,
  };
}

export async function prepareResolution(proposal, { wallet, side }) {
  const signer = parseAddress(wallet);
  if (side !== "yes" && side !== "no") {
    throw Object.assign(new Error("Choose YES or NO to resolve this market"), { status: 400 });
  }
  const state = await checkVault(proposal, proposal.vault);
  if (state.resolutionAuthority !== signer.toBase58()) {
    throw Object.assign(new Error("Only the market creator wallet can resolve this market"), { status: 403 });
  }
  if (state.tradeStatus === "resolved") throw Object.assign(new Error("This market is already resolved"), { status: 409 });
  if (!state.canResolve) {
    throw Object.assign(new Error("Resolution opens after both trading and the published deadline have ended"), { status: 409 });
  }
  if (proposal.depth.priceRule) {
    const evidence = await readResolutionEvidence(proposal);
    if (!evidence?.outcome) throw Object.assign(new Error("The specified Coinbase candle is still pending"), { status: 409 });
    if (side !== evidence.outcome) {
      throw Object.assign(new Error("The published Coinbase rule resolves " + evidence.outcome.toUpperCase()), { status: 409 });
    }
  }
  const { client } = predictClient();
  const market = parseAddress(state.market);
  const instruction = await client.ix.resolveMarket({ signer, market, side });
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
  const transaction = new Transaction({ feePayer: signer, recentBlockhash: blockhash })
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), instruction);
  return { blockhash, lastValidBlockHeight, transaction: transaction.serialize({ requireAllSignatures: false }).toString("base64") };
}

export async function prepareWinningsClaim(proposal, wallet) {
  const signer = parseAddress(wallet);
  const state = await checkVault(proposal, proposal.vault);
  if (!state.winningSide) throw Object.assign(new Error("Winnings are available after the market resolves"), { status: 409 });
  const market = parseAddress(state.market);
  const { client, mint } = predictClient();
  const yes = client.yesMint(market);
  const no = client.noMint(market);
  const winningMint = state.winningSide === "yes" ? yes : no;
  const winningAccount = await connection.getAccountInfo(getAssociatedTokenAddressSync(winningMint, signer));
  if (!winningAccount || AccountLayout.decode(winningAccount.data).amount === 0n) {
    throw Object.assign(new Error("This wallet has no unclaimed winning shares"), { status: 409 });
  }
  const instruction = await client.ix.claimWinnings({ signer, market, collateralMint: mint });
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
  const transaction = new Transaction({ feePayer: signer, recentBlockhash: blockhash }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    ...[yes, no, mint].map((token) => createAssociatedTokenAccountIdempotentInstruction(
      signer, getAssociatedTokenAddressSync(token, signer), signer, token,
    )),
    instruction,
  );
  const preview = await connection.simulateTransaction(
    new VersionedTransaction(transaction.compileMessage()), { sigVerify: false },
  );
  if (preview.value.err) {
    throw Object.assign(new Error("Predict could not verify this claim. Check your devnet SOL balance and try again."), { status: 422 });
  }
  return { blockhash, lastValidBlockHeight, transaction: transaction.serialize({ requireAllSignatures: false }).toString("base64") };
}

export async function readProposalStates(proposals) {
  const linked = proposals.filter(({ vault, depth }) => vault && depth);
  if (!linked.length) return proposals;
  const { client, mint } = predictClient();
  const [vaults, slot] = await Promise.all([
    client.accounts.commitmentVault.fetchMultiple(linked.map(({ vault }) => parseAddress(vault))),
    connection.getSlot(),
  ]);
  const chainTime = await connection.getBlockTime(slot);
  if (chainTime === null) throw new Error("Devnet time is unavailable");
  const states = new Map(linked.map((proposal, index) => {
    const vault = vaults[index];
    return [proposal.id, vault?.collateralMint.equals(mint) && vaultName(vault) === proposal.question
      ? assessVaultDepth(proposal, vault, chainTime) : null];
  }));
  return proposals.map((proposal) => ({ ...proposal, readiness: states.get(proposal.id) ?? null }));
}

export async function prepareTrade(proposal, { wallet, side, mode, amount }) {
  if (!["yes", "no"].includes(side) || !["buy", "sell"].includes(mode) ||
      typeof amount !== "string" || !/^\d{1,6}(\.\d{1,6})?$/.test(amount)) {
    throw Object.assign(new Error("Choose a trade and enter an amount with up to six decimal places"), { status: 400 });
  }
  const [whole, fraction = ""] = amount.split(".");
  const amountIn = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
  if (!amountIn) throw Object.assign(new Error("Enter a positive amount"), { status: 400 });
  const signer = parseAddress(wallet);
  const state = await checkVault(proposal, proposal.vault);
  if (state.tradeStatus !== "open") throw Object.assign(new Error("This market is closed for trading"), { status: 409 });
  const market = parseAddress(state.market);
  const { client, mint } = predictClient();
  const marketAccount = await client.fetchMarket(market);
  const yesMint = client.yesMint(market);
  const noMint = client.noMint(market);
  const token = side === "yes" ? yesMint : noMint;
  const buy = mode === "buy";
  const outcome = side === "yes" ? "Yes" : "No";
  const direction = buy ? "usdcTo" + outcome : side + "ToUsdc";
  const inputAccount = getAssociatedTokenAddressSync(buy ? mint : token, signer);
  const outputMint = buy ? token : mint;
  const outputAccount = getAssociatedTokenAddressSync(outputMint, signer);
  const { context, value: input } = await connection.getAccountInfoAndContext(inputAccount);
  const tokenAmount = (data) => data ? AccountLayout.decode(data).amount : 0n;
  if (tokenAmount(input?.data) < amountIn) {
    throw Object.assign(new Error(buy ? "Insufficient devnet mUSDC" : "Insufficient " + side.toUpperCase() + " shares"), { status: 422 });
  }
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash({ minContextSlot: context.slot });
  const ensureAta = (owner, tokenMint) => createAssociatedTokenAccountIdempotentInstruction(
    signer, getAssociatedTokenAddressSync(tokenMint, owner, true), owner, tokenMint,
  );
  const accounts = [ensureAta(signer, outputMint), ensureAta(signer, side === "yes" ? noMint : yesMint),
    ensureAta(PROTOCOL_DAO, mint)];
  if (!marketAccount.authority.equals(signer)) accounts.push(ensureAta(marketAccount.authority, mint));
  const build = async (minOutput) => new Transaction({ feePayer: signer, recentBlockhash: blockhash }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
    ...accounts,
    await client.ix.swap({ signer, market, direction, amountIn, minOutput, creatorAuthority: marketAccount.authority }),
  );
  const preview = new VersionedTransaction((await build(0n)).compileMessage());
  const simulation = await connection.simulateTransaction(preview, {
    sigVerify: false, commitment: "confirmed", minContextSlot: context.slot,
    innerInstructions: true,
  });
  if (simulation.value.err || !simulation.value.innerInstructions) {
    throw Object.assign(new Error("Predict could not quote this trade. Check your devnet SOL balance and try a smaller amount."), { status: 422 });
  }
  const outputAddress = outputAccount.toBase58();
  let quoted = 0n;
  for (const group of simulation.value.innerInstructions) {
    for (const ix of group.instructions) {
      if (ix.program !== "spl-token") continue;
      const { type, info } = ix.parsed;
      if (["mintTo", "mintToChecked"].includes(type) && info.account === outputAddress ||
          ["transfer", "transferChecked"].includes(type) && info.destination === outputAddress) {
        quoted += BigInt(info.amount ?? info.tokenAmount.amount);
      }
    }
  }
  const minimum = quoted * 99n / 100n;
  if (minimum <= 0n) throw Object.assign(new Error("The amount is too small to trade"), { status: 422 });
  const transaction = await build(minimum);
  return { blockhash, lastValidBlockHeight, quoted: quoted.toString(), minimum: minimum.toString(),
    transaction: transaction.serialize({ requireAllSignatures: false }).toString("base64") };
}

export async function listLaunchedMarkets(proposals) {
  if (!proposals.length) return [];
  const { client, mint } = predictClient();
  const vaults = await client.accounts.commitmentVault.fetchMultiple(proposals.map(({ vault }) => parseAddress(vault)));
  const launched = [];
  for (const [index, vault] of vaults.entries()) {
    const proposal = proposals[index];
    if (vault?.launched && vault.collateralMint.equals(mint) && vaultName(vault) === proposal.question) {
      launched.push({ proposal, address: vault.market, openingYesBps: vault.winningPriceBps });
    }
  }
  if (!launched.length) return [];
  const markets = await client.accounts.market.fetchMultiple(launched.map(({ address }) => address));
  return markets.flatMap((market, index) => {
    if (!market || !market.collateralMint.equals(mint)) return [];
    const { proposal, address, openingYesBps } = launched[index];
    const yesPrice = market.resolved ? null : portfolioMarketValue(market, Date.now() / 1000).basisYes;
    return [{
      proposalId: proposal.id, question: proposal.question, network: "devnet",
      address: address.toBase58(), marketId: market.marketId.toString(),
      startsAt: Number(market.startTs.toString()), endsAt: Number(market.endTs.toString()),
      resolved: market.resolved, winningSide: market.winningSide,
      yesPrice: Number.isFinite(yesPrice) && yesPrice >= 0 && yesPrice <= 1 ? yesPrice : null,
      openingYesPrice: Number.isInteger(openingYesBps) && openingYesBps > 0 && openingYesBps < 10_000
        ? openingYesBps / 10_000 : null,
      path: "/solana/market/" + proposal.id,
    }];
  });
}

function portfolioMarketValue(market, now) {
  if (!market) return null;
  const yes = i80f48ToNumber(market.reserveYes);
  const no = i80f48ToNumber(market.reserveNo);
  const end = Number(market.endTs.toString());
  const remainingAtAccrual = Math.max(0, end - Number(market.lastAccrualTs.toString()));
  const liquidity = i80f48ToNumber(market.lZero) * Math.sqrt(remainingAtAccrual);
  const basisYes = market.resolved ? Number(market.winningSide === 1)
    : liquidity > 0 ? priceFromReserves(yes, no, liquidity) : null;
  const poolScale = remainingAtAccrual > 0
    ? Math.sqrt(Math.min(1, Math.max(0, end - now) / remainingAtAccrual)) : 0;
  return { yes, no, basisYes, poolScale };
}

function portfolioLpValue(position, market, valuation) {
  const shares = i80f48ToNumber(position.shares);
  const poolShares = i80f48ToNumber(market.totalLpShares);
  const deposited = Number(position.collateralDeposited.toString()) / 1e6;
  const fraction = poolShares > 0 ? shares / poolShares : 0;
  const { yes, no, basisYes, poolScale } = valuation;
  const accruedYes = Math.max(0, i80f48ToNumber(market.cumYesPerShare.sub(position.yesPerShareCheckpoint))) * shares +
    yes * (1 - poolScale) * fraction;
  const accruedNo = Math.max(0, i80f48ToNumber(market.cumNoPerShare.sub(position.noPerShareCheckpoint))) * shares +
    no * (1 - poolScale) * fraction;
  const accruedValue = basisYes === null ? null : (accruedYes * basisYes + accruedNo * (1 - basisYes)) / 1e6;
  const currentValue = accruedValue === null ? null :
    accruedValue + (yes * basisYes + no * (1 - basisYes)) * poolScale * fraction / 1e6;
  return {
    deposited, shares: shares / 1e6, poolSharePercent: fraction * 100,
    accruedYes: accruedYes / 1e6, accruedNo: accruedNo / 1e6, accruedValue, currentValue,
    pnl: currentValue === null ? null : currentValue - deposited,
    pnlPercent: currentValue === null || deposited <= 0 ? null : (currentValue - deposited) / deposited * 100,
  };
}

export async function readPortfolio(address, proposals, markets) {
  const owner = parseAddress(address);
  const { client, mint } = predictClient();
  async function readAccounts(account, keys) {
    const rows = [];
    for (let i = 0; i < keys.length; i += 100) rows.push(...await account.fetchMultiple(keys.slice(i, i + 100)));
    return rows;
  }
  const marketAddresses = markets.map(({ address }) => parseAddress(address));
  const [tokenAccounts, commits, lpPositions, marketAccounts] = await Promise.all([
    connection.getTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID }),
    readAccounts(client.accounts.commitPosition, proposals.map(({ vault }) => client.commitPosition(parseAddress(vault), owner))),
    readAccounts(client.accounts.lpPosition, marketAddresses.map((market) => client.lpPosition(market, owner))),
    readAccounts(client.accounts.market, marketAddresses),
  ]);
  const balances = new Map();
  const amountsByAccount = new Map();
  for (const { account, pubkey } of tokenAccounts.value) {
    const { mint: token, amount } = AccountLayout.decode(account.data);
    const key = token.toBase58();
    balances.set(key, (balances.get(key) ?? 0n) + amount);
    amountsByAccount.set(pubkey.toBase58(), amount);
  }
  const amount = (mintAddress) => (balances.get(mintAddress.toBase58()) ?? 0n).toString();
  const now = Math.floor(Date.now() / 1000);
  const valuations = marketAccounts.map((market) => portfolioMarketValue(market, now));
  const positions = markets.flatMap((market, index) => [
    { side: "yes", token: client.yesMint(marketAddresses[index]) },
    { side: "no", token: client.noMint(marketAddresses[index]) },
  ].map(({ side, token }) => ({ side, token, amount: amount(token) })).filter(({ amount }) => amount !== "0").map(({ side, token, amount }) => {
    const price = valuations[index]?.basisYes;
    const value = price == null ? null : Number(amount) / 1e6 * (side === "yes" ? price : 1 - price);
    const confirmed = marketAccounts[index];
    const winner = confirmed?.resolved && confirmed.winningSide === (side === "yes" ? 1 : 2);
    const claimable = winner ? amountsByAccount.get(getAssociatedTokenAddressSync(token, owner).toBase58()) ?? 0n : 0n;
    return { ...market, resolved: confirmed?.resolved ?? market.resolved, winningSide: confirmed?.winningSide ?? market.winningSide,
      side, amount, value, claimable: claimable.toString() };
  }));
  const launchedIds = new Set(markets.map(({ proposalId }) => proposalId));
  const commitments = commits.flatMap((commit, index) => {
    if (!commit) return [];
    const { id, question } = proposals[index];
    const total = BigInt(commit.yesAmount.toString()) + BigInt(commit.noAmount.toString());
    if (!total) return [];
    return [{ id, question, total: total.toString(), claimed: commit.claimed, launched: launchedIds.has(id) }];
  });
  const unclaimed = new Set(commitments.filter((commit) => !commit.claimed && !commit.launched).map(({ id }) => id));
  const vaultStates = await readProposalStates(proposals.filter(({ id }) => unclaimed.has(id)));
  const refundable = new Set(vaultStates.filter(({ readiness }) => readiness?.refundOpen).map(({ id }) => id));
  for (const commitment of commitments) commitment.refundOpen = refundable.has(commitment.id);
  const liquidity = markets.flatMap((market, index) => {
    const position = lpPositions[index];
    if (!position || position.shares.isZero() || !marketAccounts[index]) return [];
    return [{ ...market, ...portfolioLpValue(position, marketAccounts[index], valuations[index]) }];
  });
  return { balance: amount(mint), positions, commitments, liquidity };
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
  } else if (action === "refund" || action === "claim-lp") {
    const refund = action === "refund";
    if (refund && !state.refundOpen) throw Object.assign(new Error("Predict has not opened refunds for this vault"), { status: 409 });
    if (!refund && (state.status !== "launched" || !state.market)) {
      throw Object.assign(new Error("LP shares are claimable after the market launches"), { status: 409 });
    }
    const position = await client.fetchCommitPosition(vault, signer);
    if (!position || position.yesAmount.isZero() && position.noAmount.isZero()) {
      throw Object.assign(new Error("This wallet has no commitment in this vault"), { status: 404 });
    }
    if (position.claimed) throw Object.assign(new Error("This wallet already claimed its commitment"), { status: 409 });
    if (refund) {
      instructions.push(
        createAssociatedTokenAccountIdempotentInstruction(signer, getAssociatedTokenAddressSync(mint, signer), signer, mint),
        await client.ix.refundCommit({ signer, vault }),
      );
    } else instructions.push(await client.ix.claimCommitter({ signer, vault, market: parseAddress(state.market) }));
  } else {
    throw Object.assign(new Error("Choose commit, launch, refund or LP claim"), { status: 400 });
  }
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
  const transaction = new Transaction({ feePayer: signer, recentBlockhash: blockhash }).add(...instructions);
  if (action === "refund" || action === "claim-lp") {
    const preview = await connection.simulateTransaction(new VersionedTransaction(transaction.compileMessage()), { sigVerify: false });
    if (preview.value.err) throw Object.assign(new Error("Predict could not verify this claim. Check your devnet SOL balance and try again."), { status: 422 });
  }
  return { blockhash, lastValidBlockHeight, transaction: transaction.serialize({ requireAllSignatures: false }).toString("base64") };
}
