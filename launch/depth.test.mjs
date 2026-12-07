import assert from "node:assert/strict";
import { test } from "node:test";
import { assessVaultDepth, committedDepthCurve, estimateLaunchDepth, fundingWindowMinutes, resolutionDeadline, vaultTradingSeconds } from "./depth.mjs";

const proposal = { depth: { orderUsdc: 3, maxMovePoints: 5, openingYesPercent: 50 } };
const raw = (amount) => BigInt(amount) * 1_000_000n;
test("short funding windows preserve exact minutes alongside existing hour settings", () => {
  for (const minutes of [5, 15, 30]) assert.equal(fundingWindowMinutes({ fundingMinutes: minutes }), minutes);
  assert.equal(fundingWindowMinutes({ fundingHours: 6 }), 360);
  assert.equal(fundingWindowMinutes({}), 1440);
  assert.throws(() => fundingWindowMinutes({ fundingMinutes: 6 }));
});
function vault(yes, no, fields = {}) {
  return {
    yesTotal: raw(yes), noTotal: raw(no), minTotal: raw(18), commitCount: 2,
    commitEndTs: 100, marketEndTs: 1_000, launched: false, ...fields,
  };
}

test("the published depth example keeps both opening trades within five points", () => {
  const quote = estimateLaunchDepth(proposal.depth);
  assert.equal(quote.targetUsdc, 18);
  for (const move of Object.values(quote.estimatedMovePoints)) assert(move <= 5);
  assert.equal(estimateLaunchDepth({ ...proposal.depth, orderUsdc: 20 }).targetUsdc, 119);
});

test("depth quotes reject out-of-range inputs", () => {
  for (const invalid of [{ orderUsdc: 0 }, { maxMovePoints: 26 }, { openingYesPercent: 100 }]) {
    assert.throws(() => estimateLaunchDepth({ ...proposal.depth, ...invalid }));
  }
});

test("a fully funded vault still waits until the commitment window ends", () => {
  assert.equal(assessVaultDepth(proposal, vault(9, 9), 99).status, "funding");
  const closed = assessVaultDepth(proposal, vault(9, 9), 100);
  assert.equal(closed.status, "ready");
  assert.equal(closed.estimate.targetUsdc, 18);
  assert.equal(closed.refundOpen, false);
});

test("a skewed funding split can meet the vault minimum while missing the depth target", () => {
  const state = assessVaultDepth(proposal, vault(17, 1), 100);
  assert.equal(state.status, "shortfall");
  assert.equal(state.thresholdMet, true);
  assert.equal(state.depthMet, false);
  assert(state.estimate.targetUsdc > 18);
});

test("the proposal chart reports the same failing depth check at the committed split", () => {
  const market = { depth: { orderUsdc: 10, maxMovePoints: 3, openingYesPercent: 50 } };
  const state = assessVaultDepth(market, vault(160, 65, { minTotal: raw(101) }), 100);
  assert.equal(state.estimate.targetUsdc, 278);
  assert.equal(state.depthMet, false);
  const chart = committedDepthCurve(market, state);
  assert.equal(chart.points.length, 37);
  assert(chart.atOrder.yes < 3);
  assert(chart.atOrder.no > 3);
});

test("one-sided and unfunded vaults have no executable opening quote", () => {
  assert.equal(assessVaultDepth(proposal, vault(18, 0), 100).estimate, null);
  const empty = assessVaultDepth(proposal, vault(0, 0), 100);
  assert.equal(empty.estimate, null);
  assert.equal(empty.openingYesPercent, null);
});

test("refund eligibility follows the on-chain floor and launch cutoff", () => {
  assert.equal(assessVaultDepth(proposal, vault(8, 9), 99).refundOpen, false);
  assert.equal(assessVaultDepth(proposal, vault(8, 9), 100).refundOpen, true);
  assert.equal(assessVaultDepth(proposal, vault(17, 1), 699).refundOpen, false);
  const expired = assessVaultDepth(proposal, vault(17, 1), 700);
  assert.equal(expired.status, "expired");
  assert.equal(expired.refundOpen, true);
});

test("a confirmed market remains launched after expiry and cannot refund commitments", () => {
  const launched = assessVaultDepth(proposal, vault(10, 10, {
    launched: true, market: { toBase58: () => "confirmed-market" },
  }), 2_000);
  assert.equal(launched.status, "launched");
  assert.equal(launched.market, "confirmed-market");
  assert.equal(launched.refundOpen, false);
});

test("resolution deadlines preserve UTC and accept historical date-only proposals", () => {
  assert.equal(resolutionDeadline("Deadline: 2026-12-31T16:30:00Z"), Date.UTC(2026, 11, 31, 16, 30));
  assert.equal(resolutionDeadline("Deadline: 2026-12-31"), Date.UTC(2026, 11, 31, 23, 59, 59));
  assert.equal(resolutionDeadline("No structured deadline"), null);
  assert(Number.isNaN(resolutionDeadline("Deadline: 2026-02-30T12:00:00Z")));
});

test("the Predict market duration excludes funding and respects both on-chain bounds", () => {
  const now = Date.UTC(2026, 11, 7, 12);
  const rules = (offset) => "Deadline: " + new Date(now + offset * 1000).toISOString().replace(".000Z", "Z");
  assert.equal(vaultTradingSeconds(rules(5 * 60 + 300), 5, now), 300);
  assert.throws(() => vaultTradingSeconds(rules(5 * 60 + 299), 5, now), /at least 5 minutes/);
  assert.equal(vaultTradingSeconds(rules(30 * 60 + 30 * 86_400), 30, now), 30 * 86_400);
  assert.throws(() => vaultTradingSeconds(rules(30 * 60 + 30 * 86_400 + 1), 30, now), /up to 30 days/);
});

test("an earlier trading close accommodates a later published resolution deadline", () => {
  const now = Date.UTC(2026, 11, 7, 12);
  const rules = "Deadline: 2027-03-01T12:00:00Z";
  assert.throws(() => vaultTradingSeconds(rules, 15, now), /up to 30 days/);
  assert.equal(vaultTradingSeconds(rules, 15, now, "2026-12-17T12:00:00Z"), 10 * 86_400 - 15 * 60);
  assert.equal(resolutionDeadline(rules), Date.UTC(2027, 2, 1, 12));
  assert.throws(() => vaultTradingSeconds(rules, 15, now, "2027-03-02T12:00:00Z"), /by the published resolution deadline/);
  assert.throws(() => vaultTradingSeconds(rules, 15, now, "2026-12-17"), /UTC date and time for trading close/);
});
