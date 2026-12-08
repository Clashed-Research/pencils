import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { estimateLaunchDepth, fundingWindowMinutes, resolutionDeadline, vaultTradingSeconds } from "./depth.mjs";
import { parseCoinbaseRule, readResolutionEvidence } from "./evidence.mjs";
import { checkVault, draftHasVault, listLaunchedMarkets, prepareFundingAction, prepareResolution, prepareTrade, prepareVault, prepareWinningsClaim, readPortfolio, readProposalStates, verifyProposalVault } from "./predict.mjs";

const db = new DatabaseSync(process.env.LAUNCH_DB || "launch.sqlite");
db.exec(`CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY, question TEXT NOT NULL, rules TEXT NOT NULL,
  source TEXT NOT NULL, created_at TEXT NOT NULL
)`);
const get = db.prepare("SELECT * FROM proposals WHERE id = ?");
const insert = db.prepare("INSERT INTO proposals VALUES (?, ?, ?, ?, ?)");
db.exec(`CREATE TABLE IF NOT EXISTS proposal_depth (
  proposal_id TEXT PRIMARY KEY REFERENCES proposals(id), estimate TEXT NOT NULL
)`);
const getDepth = db.prepare("SELECT estimate FROM proposal_depth WHERE proposal_id = ?");
const insertDepth = db.prepare("INSERT INTO proposal_depth VALUES (?, ?)");
db.exec(`CREATE TABLE IF NOT EXISTS proposal_wallet (
  proposal_id TEXT PRIMARY KEY REFERENCES proposals(id),
  token_hash BLOB NOT NULL, vault TEXT UNIQUE
)`);
// Historical test vaults remain addressable and available to Portfolio for claims.
const archivedDiscoveryIds = [
  "211f0773-7385-4424-be91-d6e06fd7b6dc", // Superseded Perijove proposal
  "7954dd6d-f4d2-4076-bc5b-98677b64ea69", // Non-binary BTC test proposal
  "5fd0b6aa-b350-4838-b445-ed0ea6539aa8", // Expired duplicate hackathon proposal
  "12c3d08e-54b1-4018-9163-44495d0e67dd", // Expired duplicate ZEC proposal
];
const list = db.prepare(`SELECT p.* FROM proposals p JOIN proposal_wallet w ON p.id = w.proposal_id
  WHERE w.vault IS NOT NULL AND p.id NOT IN (${archivedDiscoveryIds.map(() => "?").join(", ")})
  ORDER BY p.created_at DESC LIMIT 100`);
const getWallet = db.prepare("SELECT token_hash, vault FROM proposal_wallet WHERE proposal_id = ?");
const insertWallet = db.prepare("INSERT INTO proposal_wallet (proposal_id, token_hash) VALUES (?, ?)");
const linkVault = db.prepare("UPDATE proposal_wallet SET vault = ? WHERE proposal_id = ? AND vault IS NULL");
const deleteDraftWallet = db.prepare("DELETE FROM proposal_wallet WHERE proposal_id = ? AND vault IS NULL");
const deleteDraftDepth = db.prepare("DELETE FROM proposal_depth WHERE proposal_id = ?");
const deleteDraft = db.prepare("DELETE FROM proposals WHERE id = ?");
const updateDraft = db.prepare(`UPDATE proposals SET question = ?, rules = ?, source = ? WHERE id = ?
  AND EXISTS (SELECT 1 FROM proposal_wallet WHERE proposal_id = proposals.id AND vault IS NULL)`);
const updateDraftDepth = db.prepare("UPDATE proposal_depth SET estimate = ? WHERE proposal_id = ?");
const linkedProposals = db.prepare(`SELECT p.id, p.question, w.vault
  FROM proposals p JOIN proposal_wallet w ON p.id = w.proposal_id
  WHERE w.vault IS NOT NULL ORDER BY p.created_at DESC LIMIT 100`);
let marketFeed;
let marketFeedRequest;
async function readMarketFeed() {
  if (marketFeed && Date.now() - marketFeed.at < 15_000) return marketFeed.rows;
  marketFeedRequest ??= listLaunchedMarkets(linkedProposals.all()).then((rows) => {
    marketFeed = { rows, at: Date.now() };
    return rows;
  }).finally(() => { marketFeedRequest = undefined; });
  return marketFeedRequest;
}
const tokenHash = (token) => createHash("sha256").update(token).digest();
function ownsProposal(req, owner) {
  const token = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  return Boolean(owner && token && timingSafeEqual(owner.token_hash, tokenHash(token)));
}
function withDepth(proposal) {
  const record = getDepth.get(proposal.id);
  return { ...proposal, depth: record ? JSON.parse(record.estimate) : null, vault: getWallet.get(proposal.id)?.vault ?? null };
}
const page = await readFile(new URL("./index.html", import.meta.url));
const handoffSource = await readFile(new URL("./handoff.html", import.meta.url), "utf8");
const designScript = await readFile(new URL("./design.js", import.meta.url), "utf8");
const designAnchor = /route\(\);\r?\n}\r?\n\r?\n<\/script>/;
if (!designAnchor.test(handoffSource)) throw new Error("Pencils handoff script boundary not found");
const handoff = handoffSource
  .replace("dep:m.status==='trading'?", "dep:!m.confirmed&&m.status==='trading'?")
  .replace("const target=p=>Math.floor(depthTarget(p.order,p.move,p.p0).V);", "const target=p=>p.targetUsdc??Math.floor(depthTarget(p.order,p.move,p.p0).V);")
  .replace(designAnchor, () => `${designScript}\n}\n</script>`);

function json(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}

async function readJson(req) {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new Error("Expected JSON");
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 10_000) throw new Error("Proposal is too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}

function proposalFields(input) {
  const question = String(input.question ?? "").trim();
  let rules = String(input.rules ?? "").trim();
  const source = new URL(input.source);
  if (!question || Buffer.byteLength(question) > 64) throw new Error("Use a question of 1 to 64 bytes");
  if (!rules || rules.length > 2000) throw new Error("Add up to 2,000 characters of resolution rules");
  if (!["http:", "https:"].includes(source.protocol) || source.username || source.password) {
    throw new Error("Use a public HTTP or HTTPS evidence link");
  }
  const fundingMinutes = fundingWindowMinutes(input);
  const tradingClose = input.tradingClose ?? null;
  if (tradingClose !== null && typeof tradingClose !== "string") throw new Error("Use a valid UTC trading close");
  vaultTradingSeconds(rules, fundingMinutes, Date.now(), tradingClose);
  const priceRule = parseCoinbaseRule(input.priceThresholdUsd, source.href, resolutionDeadline(rules), tradingClose);
  if (priceRule) {
    const metadata = /^Deadline: [^\r\n]+\r?\nResolver: [\s\S]+$/m.exec(rules)?.[0];
    if (!metadata) throw new Error("Add a UTC resolution deadline and creator display name");
    const time = new Date(priceRule.candleStartsAt).toISOString().replace(".000Z", "Z");
    const candle = `The Coinbase Exchange ${priceRule.product} one-minute candle starting at ${time}`;
    rules = `YES: ${candle} closed at or above $${priceRule.thresholdUsd}.\nNO: The same candle closed below $${priceRule.thresholdUsd}.\n${metadata}`;
  }
  const topic = typeof input.topic === "string" ? input.topic.trim().slice(0, 40) : "Communities";
  return { fields: [question, rules, source.href],
    depth: { ...estimateLaunchDepth(input), fundingMinutes, fundingHours: fundingMinutes / 60, topic, tradingClose, priceRule } };
}

createServer(async (req, res) => {
  const { pathname: path, searchParams } = new URL(req.url, "http://localhost");
  if (req.method === "GET" && path === "/api/v1/portfolio") {
    const address = searchParams.get("wallet");
    if (!address || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return json(res, 400, { error: "Enter a valid Solana address" });
    try {
      return json(res, 200, await readPortfolio(address, linkedProposals.all().map(withDepth), await readMarketFeed()));
    } catch (error) {
      return json(res, error.status || 503, { error: error.status ? error.message : "Solana portfolio is temporarily unavailable" });
    }
  }
  if (req.method === "GET" && path === "/api/v1/markets") {
    try {
      return json(res, 200, await readMarketFeed());
    } catch {
      return json(res, 503, { error: "Solana market listings are temporarily unavailable" });
    }
  }
  if (req.method === "GET" && (path === "/" || path === "/design" || /^\/(?:proposals|solana\/market)\/[a-f0-9-]+$/.test(path))) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff" });
    return res.end(handoff);
  }
  if (path === "/api/v1/depth" && req.method === "GET") {
    try {
      return json(res, 200, estimateLaunchDepth(Object.fromEntries(searchParams)));
    } catch (error) {
      return json(res, 400, { error: error.message });
    }
  }
  if (path === "/api/v1/proposals") {
    if (req.method === "GET") {
      const proposals = list.all(...archivedDiscoveryIds).map(withDepth);
      if (searchParams.get("readiness") !== "1") return json(res, 200, proposals);
      try {
        return json(res, 200, await readProposalStates(proposals));
      } catch {
        return json(res, 503, { error: "Solana vault status is temporarily unavailable" });
      }
    }
    if (req.method === "POST") {
      let proposal;
      try {
        proposal = proposalFields(await readJson(req));
      } catch (error) {
        return json(res, 400, { error: error.message });
      }
      const { fields, depth } = proposal;
      const id = randomUUID();
      const creatorToken = randomBytes(32).toString("hex");
      db.exec("BEGIN");
      try {
        insert.run(id, ...fields, new Date().toISOString());
        insertDepth.run(id, JSON.stringify(depth));
        insertWallet.run(id, tokenHash(creatorToken));
        db.exec("COMMIT");
      } catch {
        db.exec("ROLLBACK");
        return json(res, 500, { error: "Could not save the proposal" });
      }
      return json(res, 201, { ...withDepth(get.get(id)), creatorToken });
    }
  }
  const walletAction = path.match(/^\/api\/v1\/proposals\/([a-f0-9-]+)\/vault\/(prepare|link)$/);
  if (req.method === "POST" && walletAction) {
    const [, id, action] = walletAction;
    const owner = getWallet.get(id);
    if (!ownsProposal(req, owner)) {
      return json(res, 404, { error: "Proposal not found. Open your private draft in the browser that saved it." });
    }
    if (owner.vault) return json(res, 200, { vault: owner.vault, transaction: null });
    let body;
    try {
      body = await readJson(req);
      if (typeof body?.wallet !== "string") throw new Error("Connect a Solana wallet");
    } catch (error) {
      return json(res, 400, { error: error.message });
    }
    const proposal = withDepth(get.get(id));
    try {
      if (action === "prepare") return json(res, 200, await prepareVault(proposal, body.wallet));
      const vault = await verifyProposalVault(proposal, body.wallet);
      if (linkVault.run(vault, id).changes) return json(res, 200, { vault });
      const linked = getWallet.get(id)?.vault;
      return linked ? json(res, 200, { vault: linked }) : json(res, 404, { error: "Proposal not found" });
    } catch (error) {
      return json(res, error.status || 502, { error: error.status ? error.message : "Unable to verify the devnet transaction" });
    }
  }
  const match = path.match(/^\/api\/v1\/proposals\/([a-f0-9-]+)$/);
  if (req.method === "PATCH" && match) {
    const id = match[1];
    const owner = getWallet.get(id);
    const row = get.get(id);
    if (!row || !ownsProposal(req, owner)) return json(res, 404, { error: "Proposal not found" });
    if (owner.vault) return json(res, 409, { error: "This proposal is locked because its vault has been created" });
    const proposal = withDepth(row);
    const originalEstimate = getDepth.get(id)?.estimate;
    if (!originalEstimate) return json(res, 409, { error: "This proposal has no saved depth settings" });
    const ruleLine = /^Deadline: [^\r\n]+\r?$/m;
    let update;
    try {
      const input = await readJson(req);
      if (input.deadline !== undefined && input.question === undefined) {
        const { deadline } = input;
        if (typeof deadline !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(deadline) || !ruleLine.test(row.rules)) {
          throw new Error("Enter a valid UTC deadline for this draft");
        }
        const rules = row.rules.replace(ruleLine, "Deadline: " + deadline);
        vaultTradingSeconds(rules, fundingWindowMinutes(proposal.depth), Date.now(), proposal.depth.tradingClose);
        if (proposal.depth.priceRule) parseCoinbaseRule(proposal.depth.priceRule.thresholdUsd, row.source,
          resolutionDeadline(rules), proposal.depth.tradingClose);
        update = { fields: [row.question, rules, row.source], depth: proposal.depth };
      } else {
        update = proposalFields(input);
      }
    } catch (error) {
      return json(res, 400, { error: error.message });
    }
    try {
      if (await draftHasVault(proposal)) return json(res, 409, { error: "This proposal is locked because its vault exists on-chain" });
    } catch {
      return json(res, 502, { error: "Unable to verify the draft vault on Solana devnet" });
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      const latest = get.get(id);
      if (!latest || latest.question !== row.question || latest.rules !== row.rules || latest.source !== row.source ||
          getDepth.get(id)?.estimate !== originalEstimate || !updateDraft.run(...update.fields, id).changes) {
        db.exec("ROLLBACK");
        return json(res, 409, { error: "The proposal changed. Reload the draft and try again." });
      }
      updateDraftDepth.run(JSON.stringify(update.depth), id);
      db.exec("COMMIT");
      return json(res, 200, withDepth(get.get(id)));
    } catch {
      db.exec("ROLLBACK");
      return json(res, 500, { error: "Could not save the draft changes" });
    }
  }
  if (req.method === "DELETE" && match) {
    const id = match[1];
    const owner = getWallet.get(id);
    if (!ownsProposal(req, owner)) return json(res, 404, { error: "Proposal not found" });
    if (owner.vault) return json(res, 409, { error: "A proposal with a confirmed vault cannot be deleted" });
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!deleteDraftWallet.run(id).changes) {
        db.exec("ROLLBACK");
        return json(res, 409, { error: "This proposal is no longer a private draft" });
      }
      deleteDraftDepth.run(id);
      deleteDraft.run(id);
      db.exec("COMMIT");
      return json(res, 200, { deleted: true });
    } catch {
      db.exec("ROLLBACK");
      return json(res, 500, { error: "Could not delete the draft" });
    }
  }
  if (req.method === "GET" && match) {
    const row = get.get(match[1]);
    const owner = row && getWallet.get(match[1]);
    if (!row || !owner?.vault && !ownsProposal(req, owner)) return json(res, 404, { error: "Proposal not found" });
    return json(res, 200, withDepth(row));
  }
  const readiness = path.match(/^\/api\/v1\/proposals\/([a-f0-9-]+)\/readiness$/);
  const evidence = path.match(/^\/api\/v1\/proposals\/([a-f0-9-]+)\/evidence$/);
  if (req.method === "GET" && evidence) {
    const row = get.get(evidence[1]);
    if (!row || !getWallet.get(row.id)?.vault) return json(res, 404, { error: "Proposal not found" });
    return json(res, 200, await readResolutionEvidence(withDepth(row)));
  }
  const resolution = path.match(/^\/api\/v1\/proposals\/([a-f0-9-]+)\/(resolution|winnings)$/);
  if (req.method === "POST" && resolution) {
    const row = get.get(resolution[1]);
    if (!row || !getWallet.get(resolution[1])?.vault) return json(res, 404, { error: "Proposal not found" });
    let body;
    try {
      body = await readJson(req);
      if (typeof body?.wallet !== "string") throw new Error("Connect a Solana wallet");
    } catch (error) {
      return json(res, 400, { error: error.message });
    }
    try {
      const proposal = withDepth(row);
      const prepared = resolution[2] === "resolution" ? await prepareResolution(proposal, body)
        : await prepareWinningsClaim(proposal, body.wallet);
      return json(res, 200, prepared);
    } catch (error) {
      return json(res, error.status || 502, { error: error.status ? error.message : "Unable to prepare the transaction on Solana devnet" });
    }
  }
  const trade = path.match(/^\/api\/v1\/proposals\/([a-f0-9-]+)\/trade$/);
  if (req.method === "POST" && trade) {
    const row = get.get(trade[1]);
    if (!row) return json(res, 404, { error: "Proposal not found" });
    const proposal = withDepth(row);
    if (!proposal.vault) return json(res, 404, { error: "Proposal not found" });
    if (!proposal.depth) return json(res, 409, { error: "This proposal has no launched market" });
    let body;
    try {
      body = await readJson(req);
      if (typeof body?.wallet !== "string") throw new Error("Connect a Solana wallet");
    } catch (error) {
      return json(res, 400, { error: error.message });
    }
    try {
      return json(res, 200, await prepareTrade(proposal, body));
    } catch (error) {
      return json(res, error.status || 502, { error: error.status ? error.message : "Unable to quote this trade on Solana devnet" });
    }
  }
  const funding = path.match(/^\/api\/v1\/proposals\/([a-f0-9-]+)\/funding$/);
  if (req.method === "POST" && funding) {
    const row = get.get(funding[1]);
    if (!row || !getWallet.get(funding[1])?.vault) return json(res, 404, { error: "Proposal not found" });
    let body;
    try {
      body = await readJson(req);
      if (typeof body?.wallet !== "string") throw new Error("Connect a Solana wallet");
    } catch (error) {
      return json(res, 400, { error: error.message });
    }
    try {
      return json(res, 200, await prepareFundingAction(withDepth(row), body));
    } catch (error) {
      return json(res, error.status || 502, { error: error.status ? error.message : "Unable to build the devnet transaction" });
    }
  }
  if (req.method === "GET" && readiness) {
    const row = get.get(readiness[1]);
    if (!row) return json(res, 404, { error: "Proposal not found" });
    const proposal = withDepth(row);
    if (!proposal.vault) return json(res, 404, { error: "Proposal not found" });
    if (!proposal.depth) return json(res, 422, { error: "This proposal has no depth settings" });
    try {
      return json(res, 200, await checkVault(proposal, proposal.vault));
    } catch (error) {
      return json(res, error.status || 502, { error: error.status ? error.message : "Unable to read the devnet vault" });
    }
  }
  if (req.method === "GET" && path === "/classic") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff" });
    return res.end(page);
  }
  return json(res, 404, { error: "Not found" });
}).listen(Number(process.env.LAUNCH_PORT || 8788), process.env.LAUNCH_HOST || "127.0.0.1");
