import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  clientView,
  connectAgent,
  finalize,
  openCounter,
  overrideResolution,
  proposeResolution,
  resetAccount,
  setLimit,
  setPerm,
  withLedger,
} from "../engine/book.mjs";
import { attachKnownSources, parseDraft, parseVerdict, publicSourceUrl, publishDraft, publishFromAgent } from "./agents.mjs";
import { quoteUsdc } from "./intents.mjs";
import { keyPair } from "./near.mjs";
import { step } from "./swarm.mjs";
import {
  confirmAgentKey,
  requireAccount,
  settleNear,
  syncBalance,
  takeDeposit,
  takeLockedBet,
  takeWithdraw,
  verifiedCall,
} from "./funds.mjs";
import {
  agentByPlugToken,
  agentKey,
  claimNearTx,
  blankUser,
  insertUser,
  listUsers,
  loadBook,
  openStore,
  recentAccounts,
  saveAgentKey,
  saveBook,
  saveUser,
  endSession,
  startAgentToken,
  startSession,
  userByAccount,
  userByToken,
  userCount,
} from "./store.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const web = path.join(root, "web");
const dataFile = process.env.PENCILS_DATA || path.join(root, "..", "..", "data", "pencils.sqlite");
const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || "0.0.0.0";

openStore(dataFile);
let book = loadBook();
if (attachKnownSources(book)) saveBook(book);
let queue = Promise.resolve();

function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.then(
    () => {},
    () => {},
  );
  return run;
}

function json(res, code, body) {
  const data = JSON.stringify(body);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-length": Buffer.byteLength(data),
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 100_000) {
        reject(Object.assign(new Error("Body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function clientIp(req) {
  const peer = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
  const local = peer === "127.0.0.1" || peer === "::1";
  if (local) {
    const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    if (fwd) return fwd.slice(0, 64);
  }
  return peer || "unknown";
}

function sessionToken(req) {
  const raw = String(req.headers.cookie || "");
  const match = raw.match(/(?:^|;\s*)pencils=([a-f0-9]{64})/);
  return match ? match[1] : "";
}

const writes = new Map();

function rateLimit(ip) {
  const now = Date.now();
  const row = writes.get(ip) || { n: 0, t: now };
  if (now - row.t > 10000) {
    row.n = 0;
    row.t = now;
  }
  row.n += 1;
  writes.set(ip, row);
  if (row.n > 40) {
    throw Object.assign(new Error("Slow down"), { status: 429 });
  }
}

function openAccount(req, res) {
  const ip = clientIp(req);
  const existing = userByToken(sessionToken(req));
  if (existing) return existing;
  if (recentAccounts(ip, Date.now() - 86400000) >= 8) {
    throw Object.assign(new Error("Too many new accounts from this network today"), { status: 429 });
  }
  const user = blankUser();
  insertUser(user, ip);
  const token = startSession(user.id);
  const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  res.setHeader("set-cookie", `pencils=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=34560000${secure}`);
  return user;
}

function okView(user, extra = {}) {
  const state = withLedger(book, user, () => clientView(book));
  return { ok: true, ...extra, state };
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  try {
    if (/^\/api\/agents?(?:\/|$)/.test(url.pathname) || url.pathname === "/api/stake") {
      return json(res, 410, { error: "NEAR agents are disabled" });
    }
    if (url.pathname === "/api/health") {
      return json(res, 200, {
        ok: true,
        service: "pencils",
        ai: "off",
        agentsEnabled: false,
        markets: book.markets.length,
        accounts: userCount(),
        store: "sqlite",
        feeds: (book.feeds || []).length,
        intents: "dry",
        funds: "testnet-near",
        network: process.env.NEAR_NETWORK || "testnet",
        contract: process.env.PENCILS_CONTRACT || "pencilsbuzz.testnet",
      });
    }
    if (url.pathname === "/api/quote" && req.method === "GET") {
      const amount = Number(url.searchParams.get("amount") || 0);
      const chain = url.searchParams.get("chain") || "eth";
      const direction = url.searchParams.get("direction") || "deposit";
      const quote = await quoteUsdc({ amountUsd: amount, chain, direction });
      return json(res, 200, { ok: true, quote });
    }
    if (url.pathname === "/api/state" && req.method === "GET") {
      const user = await serial(() => openAccount(req, res));
      return json(res, 200, withLedger(book, user, () => clientView(book)));
    }
    if (req.method === "POST" && url.pathname === "/api/login") {
      rateLimit(clientIp(req));
      const body = await readBody(req);
      const accountId = String(body.accountId || "").trim().toLowerCase();
      if (!/^[a-z0-9._-]{2,64}$/.test(accountId)) throw new Error("That NEAR account is not valid");
      const call = await verifiedCall(body.txHash, accountId);
      if (call.method !== "register") throw new Error("Sign the Pencils login");
      const result = await serial(async () => {
        const current = openAccount(req, res);
        const existing = userByAccount(accountId);
        const user = existing || current;
        user.accountId = accountId;
        await syncBalance(user);
        claimNearTx(body.txHash, accountId, "register");
        saveUser(user);
        if (existing && existing.id !== current.id) {
          const token = startSession(existing.id);
          const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
          res.setHeader("set-cookie", `pencils=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=34560000${secure}`);
        }
        return okView(user, { accountId });
      });
      return json(res, 200, result);
    }
    if (req.method === "POST" && url.pathname === "/api/logout") {
      rateLimit(clientIp(req));
      endSession(sessionToken(req));
      const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
      res.setHeader("set-cookie", `pencils=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && (url.pathname === "/api/deposit" || url.pathname === "/api/withdraw")) {
      rateLimit(clientIp(req));
      const body = await readBody(req);
      const result = await serial(async () => {
        const user = openAccount(req, res);
        if (url.pathname === "/api/withdraw") await takeWithdraw(user, body.txHash);
        else await takeDeposit(user, body.txHash);
        saveUser(user);
        return okView(user, { balance: user.balance });
      });
      return json(res, 200, result);
    }
    if (req.method === "POST" && url.pathname === "/api/agent/markets") {
      rateLimit(clientIp(req));
      const body = await readBody(req);
      const header = String(req.headers.authorization || "");
      const token = header.slice(0, 7).toLowerCase() === "bearer " ? header.slice(7).trim() : "";
      const result = await serial(() => {
        const found = agentByPlugToken(token);
        if (!found) {
          const err = new Error("That agent token is not valid");
          err.status = 401;
          throw err;
        }
        const created = publishFromAgent(book, found.user, found.agent, body, Date.now());
        saveUser(found.user);
        saveBook(book);
        return { marketId: created.id, title: created.t, feedUrl: created.feedUrl, by: found.agent.name };
      });
      return json(res, 200, result);
    }
    if (req.method === "POST" && url.pathname.startsWith("/api/")) {
      rateLimit(clientIp(req));
      const body = await readBody(req);
      const result = await serial(async () => {
        const user = openAccount(req, res);
        const now = Date.now();
        if (url.pathname === "/api/bet" || url.pathname === "/api/stake") {
          requireAccount(user);
          const marketId = url.pathname === "/api/stake" ? body.marketId : body.marketId;
          const placed = await takeLockedBet(book, user, url.pathname === "/api/stake" ? { ...body, stake: true } : body);
          saveUser(user);
          saveBook(book);
          return { body: okView(user, placed) };
        }
        if (url.pathname === "/api/agents/confirm") {
          requireAccount(user);
          const agent = (user.agents || []).find((a) => a.id === body.id);
          if (!agent) throw new Error("Agent not found");
          await confirmAgentKey(user, agent);
          book.rev = (book.rev || 0) + 1;
          saveUser(user);
          saveBook(book);
          return { body: okView(user, { agent }) };
        }
        if (url.pathname === "/api/finalize") {
          const users = listUsers();
          const mine = users.findIndex((u) => u.id === user.id);
          if (mine >= 0) users[mine] = user;
          book.ledgers = users;
          try {
            finalize(book, { marketId: body.marketId, now });
          } finally {
            delete book.ledgers;
          }
          for (const u of users) saveUser(u);
          saveBook(book);
          return { body: okView(user, {}) };
        }
        let ai = null;
        const payload = withLedger(book, user, () => {
          if (url.pathname === "/api/agents") {
            requireAccount(user);
            const agent = connectAgent(book, { name: body.name, kind: "external", watch: body.watch, parent: user.accountId, now });
            const plugToken = startAgentToken(agent.id, user.id);
            return { agent, plugToken };
          }
          if (url.pathname === "/api/agents/key") {
            requireAccount(user);
            const agent = (user.agents || []).find((a) => a.id === body.id);
            if (!agent) throw new Error("Agent not found");
            if (!agent.publicKey) {
              const keys = keyPair();
              agent.publicKey = keys.publicKey;
              saveAgentKey({
                agentId: agent.id,
                userId: user.id,
                accountId: user.accountId,
                publicKey: keys.publicKey,
                secretKey: keys.secretKey,
              });
            }
            const key = agentKey(agent.id);
            return { agent, publicKey: key?.public_key || agent.publicKey };
          }
          if (url.pathname === "/api/agents/token") {
            requireAccount(user);
            const agent = (user.agents || []).find((a) => a.id === body.id);
            if (!agent) throw new Error("Agent not found");
            return { agent, plugToken: startAgentToken(agent.id, user.id) };
          }
          if (url.pathname === "/api/agents/perm") {
            return { agent: setPerm(book, { id: body.id, perm: body.perm, on: body.on }) };
          }
          if (url.pathname === "/api/agents/limit") {
            return { agent: setLimit(book, { id: body.id, limit: body.limit }) };
          }
          if (url.pathname === "/api/counter") {
            if (!body.agentId || !book.agents.some((a) => a.id === body.agentId)) {
              throw new Error("Only your agent can open a market");
            }
            return { opened: openCounter(book, { marketId: body.marketId, agentId: body.agentId, now }) };
          }
          if (url.pathname === "/api/markets") {
            throw new Error("Only an agent can publish a thesis. Host one and it will read the live feed. You can still bet.");
          }
          if (url.pathname === "/api/override") {
            const updated = overrideResolution(book, { marketId: body.marketId, outcome: body.outcome, now });
            updated.overrideBy = user.id;
            return {};
          }
          if (url.pathname === "/api/source") {
            requireAccount(user);
            const market = book.markets.find((m) => m.id === body.marketId);
            if (!market?.feedUrl) throw new Error("This market has no source to follow");
            const outcome = body.outcome === "no" ? "no" : body.outcome === "yes" ? "yes" : "";
            if (!outcome) throw new Error("Say whether the source shows Yes or No");
            proposeResolution(book, {
              marketId: market.id,
              outcome,
              evidence: `Reviewer checked ${market.feedUrl}`.slice(0, 280),
              now,
            });
            return {};
          }
          if (url.pathname === "/api/reset") {
            return { reset: true };
          }
          const err = new Error("Not found");
          err.status = 404;
          throw err;
        });
        if (payload.reset) resetAccount(user, now);
        saveUser(user);
        saveBook(book);
        const pub = { ...payload };
        delete pub.reset;
        return { body: okView(user, pub), ai };
      });
      return json(res, 200, result.body);
    }
    const rel = decodeURIComponent(url.pathname).replace(/^[/\\]+/, "") || "index.html";
    if (rel.includes("\0")) return json(res, 400, { error: "Bad path" });
    const base = path.resolve(web);
    const file = path.resolve(base, rel);
    if (file !== base && !file.startsWith(base + path.sep)) return json(res, 403, { error: "Forbidden" });
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return json(res, 404, { error: "Not found" });
    const ext = path.extname(file);
    res.writeHead(200, {
      "content-type": TYPES[ext] || "application/octet-stream",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    fs.createReadStream(file).pipe(res);
  } catch (err) {
    if (res.headersSent) return;
    json(res, err.status || 400, { error: err.message || "Request failed" });
  }
});

server.listen(port, host, () => {
  console.log(`Pencils is live at http://${host}:${port}`);
  console.log(`Book is sqlite at ${dataFile}. Balances are testnet NEAR deposited to ${process.env.PENCILS_CONTRACT || "pencilsbuzz.testnet"}.`);
});

setInterval(() => {
  serial(async () => {
    const users = listUsers();
    const before = new Map(users.map((u) => [u.id, JSON.stringify(u)]));
    book.ledgers = users;
    let actions = [];
    try {
      actions = step(book, Math.random, Date.now());
    } finally {
      delete book.ledgers;
    }
    let accounts = [];
    try {
      accounts = await settleNear(book);
    } catch (err) {
      console.error("NEAR settlement failed:", err.message);
    }
    if (actions.length || accounts.length) saveBook(book);
    for (const u of users) {
      if (JSON.stringify(u) !== before.get(u.id)) saveUser(u);
    }
    for (const accountId of accounts) {
      const user = listUsers().find((u) => u.accountId === accountId);
      if (!user) continue;
      try {
        await syncBalance(user);
        saveUser(user);
      } catch (err) {
        console.error("balance sync skipped:", err.message);
      }
    }
  }).catch((err) => console.error("market maintenance failed:", err.message));
}, Number(process.env.SWARM_MS || 8000));
