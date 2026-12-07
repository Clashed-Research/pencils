import { estimateSwapOutput, phi, phiInv } from "@pm-amm/sdk/math";

export function fundingWindowMinutes({ fundingMinutes, fundingHours = 24 }) {
  const minutes = fundingMinutes === undefined ? Number.isFinite(fundingHours) ? fundingHours * 60 : NaN : fundingMinutes;
  if (![5, 15, 30, 60, 180, 360, 720, 1440, 4320, 10080].includes(minutes)) {
    throw new Error("Choose a supported funding window");
  }
  return minutes;
}

export function resolutionDeadline(rules) {
  const value = /^Deadline: ([^\r\n]+)\r?$/m.exec(rules)?.[1];
  if (value === undefined) return null;
  const utc = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value + "T23:59:59Z" : value;
  return utcInstant(utc);
}

function utcInstant(utc) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(utc)) return NaN;
  const timestamp = Date.parse(utc);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().replace(".000Z", "Z") === utc ? timestamp : NaN;
}

export function vaultTradingSeconds(rules, fundingMinutes, now = Date.now(), tradingClose = null) {
  const deadline = resolutionDeadline(rules);
  if (deadline !== null && !Number.isFinite(deadline)) throw new Error("Use a valid UTC date and time for the resolution deadline");
  const close = tradingClose === null ? deadline : utcInstant(tradingClose);
  if (close === null) return 86_400;
  if (!Number.isFinite(close)) throw new Error("Use a valid UTC date and time for trading close");
  if (deadline === null || close > deadline) throw new Error("Trading must close by the published resolution deadline");
  const seconds = Math.floor((close - now) / 1000) - fundingMinutes * 60;
  if (seconds < 300) throw new Error("Trading close must leave at least 5 minutes of trading after funding closes.");
  if (seconds > 30 * 86_400) {
    const latest = new Date(now + (fundingMinutes * 60 + 30 * 86_400) * 1000).toISOString();
    throw new Error("Predict allows up to 30 days of trading after funding closes. Set Trading close at or before " +
      latest.slice(0, 10) + " " + latest.slice(11, 16) + " UTC.");
  }
  return seconds;
}

function openingMoves(opening, collateral) {
  const p = opening / 100;
  const z = phiInv(p);
  const y = z * p + phi(z);
  const x = y - z;
  const scale = collateral / Math.max(x, y);
  return (order) => {
    if (!order) return { yes: 0, no: 0 };
    const move = (side) => 100 * Math.abs(estimateSwapOutput(x * scale, y * scale, scale, order * 0.98, side).priceAfter - p);
    return { yes: move("yes"), no: move("no") };
  };
}

export function estimateLaunchDepth({ orderUsdc, maxMovePoints, openingYesPercent }) {
  const order = Number(orderUsdc);
  const limit = Number(maxMovePoints);
  const opening = Number(openingYesPercent);
  if (!Number.isFinite(order) || order < 1 || order > 10_000) {
    throw new Error("Use a trade size from 1 to 10,000 USDC");
  }
  if (!Number.isFinite(limit) || limit < 1 || limit > 25) {
    throw new Error("Use a price move limit from 1 to 25 percentage points");
  }
  if (!Number.isFinite(opening) || opening < 1 || opening > 99) {
    throw new Error("Use opening YES odds from 1% to 99%");
  }
  const priceMoves = (collateral) => openingMoves(opening, collateral)(order);
  const fits = (amount) => Object.values(priceMoves(amount)).every((move) => move <= limit);
  let low = 0;
  let high = Math.ceil(order);
  while (!fits(high)) {
    high *= 2;
    if (high > 100_000_000) throw new Error("Couldn't estimate a target for these inputs");
  }
  while (high - low > 1) {
    const middle = Math.floor((high + low) / 2);
    if (fits(middle)) high = middle;
    else low = middle;
  }
  return {
    orderUsdc: order, maxMovePoints: limit, openingYesPercent: opening,
    targetUsdc: high, estimatedMovePoints: priceMoves(high),
  };
}

export function committedDepthCurve(proposal, state) {
  if (!state.estimate || state.status === "launched") return null;
  const collateral = Number(state.committedUsdcRaw) / 1_000_000;
  const order = proposal.depth.orderUsdc;
  const max = Math.max(order * 3, 10);
  const move = openingMoves(state.openingYesPercent, collateral);
  return { points: Array.from({ length: 37 }, (_, i) => move(max * i / 36)), atOrder: move(order) };
}

export function assessVaultDepth(proposal, vault, chainTime) {
  const yes = BigInt(vault.yesTotal.toString());
  const no = BigInt(vault.noTotal.toString());
  const total = yes + no;
  const end = Number(vault.commitEndTs.toString());
  const deadline = Number(vault.marketEndTs.toString()) - 300;
  const thresholdMet = total >= BigInt(vault.minTotal.toString());
  const openingYesPercent = total ? Number(yes * 10_000n / total) / 100 : null;
  const splitSupported = openingYesPercent >= 1 && openingYesPercent <= 99;
  const estimate = splitSupported ? estimateLaunchDepth({ ...proposal.depth, openingYesPercent }) : null;
  const depthMet = estimate !== null && total >= BigInt(estimate.targetUsdc) * 1_000_000n;
  return {
    status: vault.launched ? "launched" : chainTime < end ? "funding" : chainTime >= deadline
      ? "expired" : thresholdMet && depthMet ? "ready" : "shortfall",
    committedUsdcRaw: total.toString(), minimumUsdcRaw: vault.minTotal.toString(), thresholdMet, depthMet, openingYesPercent,
    yesUsdcRaw: yes.toString(), commitCount: vault.commitCount,
    refundOpen: !vault.launched && chainTime >= end && (!thresholdMet || chainTime >= deadline),
    commitEndTs: end, launchDeadlineTs: deadline, estimate,
    market: vault.launched ? vault.market.toBase58() : null,
  };
}
