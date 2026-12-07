const coinbase = "https://api.exchange.coinbase.com";
const requests = new Map();

function candleSource(source) {
  const url = new URL(source);
  const product = /^\/products\/([A-Z0-9]{2,12}-USD)\/candles$/.exec(url.pathname)?.[1];
  if (url.origin !== coinbase || url.username || url.password || !product ||
      url.searchParams.getAll("granularity").join() !== "60" ||
      url.searchParams.getAll("start").length !== 1 || url.searchParams.getAll("end").length !== 1) return null;
  const start = url.searchParams.get("start");
  const end = url.searchParams.get("end");
  const startsAt = Date.parse(start);
  const endsAt = Date.parse(end);
  const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/;
  if (!utc.test(start) || !utc.test(end) || !Number.isFinite(startsAt) || !Number.isFinite(endsAt) ||
      endsAt - startsAt < 60_000 || endsAt - startsAt > 120_000) return null;
  const query = new URLSearchParams({ granularity: "60", start, end });
  return { product, candleStartsAt: startsAt, candleEndsAt: startsAt + 60_000,
    source: coinbase + "/products/" + product + "/candles?" + query };
}

export async function readPriceEvidence(source, now = Date.now(), request = fetch) {
  let candle;
  try { candle = candleSource(source); } catch { return null; }
  if (!candle) return null;
  if (now < candle.candleEndsAt) return { ...candle, status: "scheduled" };

  const previous = requests.get(candle.source);
  if (previous && now < previous.expires) return previous.result;
  if (requests.size >= 128) requests.delete(requests.keys().next().value);
  const result = (async () => {
    try {
      const response = await request(candle.source, {
        signal: AbortSignal.timeout(7_000), redirect: "error", headers: { Accept: "application/json" },
      });
      if (!response.ok) return { ...candle, status: "unavailable" };
      const rows = await response.json();
      if (!Array.isArray(rows)) return { ...candle, status: "unavailable" };
      const matching = rows.filter((row) => Array.isArray(row) && row[0] === candle.candleStartsAt / 1000);
      const close = matching.length === 1 ? matching[0][4] : null;
      if (typeof close !== "number" || !Number.isFinite(close) || close <= 0) return { ...candle, status: "pending" };
      return { ...candle, status: "observed", priceUsd: close };
    } catch {
      return { ...candle, status: "unavailable" };
    }
  })();
  requests.set(candle.source, { expires: now + 60_000, result });
  return result;
}

export function parseCoinbaseRule(threshold, source, deadline, tradingClose) {
  if (threshold == null) return null;
  const candle = candleSource(source);
  if (!candle) throw new Error("Use a Coinbase Exchange USD candle link with an exact one-minute start time");
  if (typeof threshold !== "string" || !/^\d{1,8}(?:\.\d{1,2})?$/.test(threshold) || Number(threshold) <= 0) {
    throw new Error("Enter a positive USD threshold with up to two decimal places");
  }
  if (!Number.isFinite(deadline) || deadline < candle.candleEndsAt) {
    throw new Error("The resolution deadline must be at or after the Coinbase candle closes");
  }
  const close = tradingClose === null ? NaN : Date.parse(tradingClose);
  if (!Number.isFinite(close) || close > candle.candleStartsAt - 300_000) {
    throw new Error("Set Trading close at least 5 minutes before the Coinbase candle starts");
  }
  return { product: candle.product, candleStartsAt: candle.candleStartsAt, thresholdUsd: Number(threshold).toFixed(2) };
}

export async function readResolutionEvidence(proposal) {
  const evidence = await readPriceEvidence(proposal.source);
  const rule = proposal.depth?.priceRule;
  if (!rule || !evidence || evidence.product !== rule.product || evidence.candleStartsAt !== rule.candleStartsAt) return evidence;
  return { ...evidence, thresholdUsd: rule.thresholdUsd,
    outcome: evidence.status === "observed" ? priceOutcome(evidence.priceUsd, rule.thresholdUsd) : null };
}

export function priceOutcome(priceUsd, thresholdUsd) {
  return priceUsd >= Number(thresholdUsd) ? "yes" : "no";
}
