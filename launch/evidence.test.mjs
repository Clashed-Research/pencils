import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCoinbaseRule, priceOutcome, readPriceEvidence } from "./evidence.mjs";

const source = (product) => "https://api.exchange.coinbase.com/products/" + product +
  "/candles?granularity=60&start=2026-12-16T16:00:00Z&end=2026-12-16T16:02:00Z";
const start = Date.UTC(2026, 11, 16, 16);
const api = (rows) => async () => Response.json(rows);

test("the evidence endpoint waits until the candle closes", async () => {
  const result = await readPriceEvidence(source("BTC-USD"), start + 59_999, () => assert.fail("early upstream request"));
  assert.equal(result.status, "scheduled");
  assert.equal(result.candleEndsAt, start + 60_000);
});

test("only the published candle timestamp and closing price count", async () => {
  const time = start / 1000;
  const result = await readPriceEvidence(source("ETH-USD"), start + 120_000, api([
    [time + 60, 103, 107, 105, 106, 4],
    [time, 99, 108, 102, 104, 20],
    [time - 60, 95, 105, 99, 103, 10],
  ]));
  assert.equal(result.status, "observed");
  assert.equal(result.priceUsd, 104);
});

test("missing candles stay pending and an upstream failure is distinguishable", async () => {
  assert.equal((await readPriceEvidence(source("SOL-USD"), start + 60_000, api([]))).status, "pending");
  assert.equal((await readPriceEvidence(source("LTC-USD"), start + 60_000, async () =>
    new Response("", { status: 429 }))).status, "unavailable");
});

test("unrecognized sources and malformed observation windows cause no network request", async () => {
  const never = () => assert.fail("unexpected upstream request");
  const btc = source("BTC-USD");
  assert.equal(await readPriceEvidence(btc.replace("api.exchange.coinbase.com", "example.com"), start, never), null);
  assert.equal(await readPriceEvidence(btc + "&start=2026-12-16T16:01:00Z", start, never), null);
  assert.equal(await readPriceEvidence(btc.replace("16:02", "16:10"), start, never), null);
});

test("a structured rule locks an exact candle and includes equality in YES", () => {
  const rule = parseCoinbaseRule("48000", source("BTC-USD"), start + 300_000, "2026-12-16T15:55:00Z");
  assert.deepEqual(rule, { product: "BTC-USD", candleStartsAt: start, thresholdUsd: "48000.00" });
  assert.equal(priceOutcome(48_000, rule.thresholdUsd), "yes");
  assert.equal(priceOutcome(47_999.999999, rule.thresholdUsd), "no");
});

test("structured rules reject premature settlement dates and trading too close to observation", () => {
  assert.throws(() => parseCoinbaseRule("48000", source("BTC-USD"), start + 59_000, "2026-12-16T15:55:00Z"),
    /at or after/);
  assert.throws(() => parseCoinbaseRule("48000", source("BTC-USD"), start + 60_000, "2026-12-16T15:56:00Z"),
    /at least 5 minutes/);
});
