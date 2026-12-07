/* Live bindings for the Clashed design handoff. The supplied visual source stays intact. */
(() => {
  const isLaunchEntry = location.pathname.startsWith("/launch/");
  const prefix = isLaunchEntry || location.hostname === "pencils.buzz" || location.hostname === "www.pencils.buzz" ? "/launch" : "";
  const api = prefix + "/api/v1/proposals";
  const actionsOnProposal = new Set(["vault", "commit", "launch", "claimlp", "refund", "fail"]);
  const unavailable = new Set(["dotrade", "claim", "faucet", "ascreator", "simbackers", "closewin"]);
  const css = document.createElement("style");
  css.textContent = "details.demo{display:none!important} .chain-switch{position:fixed;right:12px;bottom:12px;z-index:80;display:flex;gap:.6rem;align-items:center;border:1px solid #d5d5de;border-radius:999px;padding:.45rem .75rem;background:#fff;color:#17171c;font:600 13px Geist,system-ui,sans-serif;box-shadow:0 3px 12px #17171c22}.chain-switch a{color:#2b3cff;text-decoration:underline}";
  document.head.append(css);
  css.textContent += ".live-actions{display:grid;gap:.6rem}.live-actions select{width:100%;padding:.65rem;border:1px solid var(--line);border-radius:10px;background:white}";
  const switcher = document.createElement("nav");
  switcher.className = "chain-switch";
  switcher.setAttribute("aria-label", "Network");
  switcher.innerHTML = '<span aria-current="true">Solana Devnet</span><a href="/near">NEAR Testnet</a>';
  document.body.append(switcher);
  const footer = document.querySelector(".lfoot");
  if (footer) {
    footer.textContent = "Pencils runs on Solana devnet. Transactions use test funds.";
    const legacy = document.createElement("a");
    legacy.href = "/near";
    legacy.textContent = "Open legacy NEAR markets and balances";
    footer.append(" · ", legacy);
  }

  async function read(url, options) {
    const response = await fetch(url, options);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "The request failed");
    return result;
  }

  const creatorToken = (id) => localStorage.getItem("launch-owner:" + id);
  let connectedWallet = null;
  let connectingWallet = null;
  const proposalPath = location.pathname.match(/\/proposals\/([a-f0-9-]+)$/);
  function updateWalletLabel() {
    document.querySelectorAll("button.wallet[data-act='wallet']").forEach((button) => {
      button.textContent = connectedWallet ? shortA(connectedWallet.address) : "Connect wallet";
      button.classList.toggle("off", !connectedWallet);
    });
    const publishButton = document.querySelector("[data-act='publish']");
    if (publishButton) publishButton.textContent = "Publish proposal";
  }
  async function connectLiveWallet() {
    if (connectedWallet) return connectedWallet;
    const provider = window.phantom?.solana ?? window.solflare ?? window.solana;
    if (!provider?.connect || !provider?.signTransaction) {
      throw new Error("No Solana wallet detected. Open Pencils in Phantom’s browser or install its extension.");
    }
    connectingWallet ??= (async () => {
      const result = await provider.connect();
      const address = (result?.publicKey ?? provider.publicKey)?.toBase58();
      if (!address) throw new Error("The wallet did not return a Solana address");
      connectedWallet = { provider, address };
      updateWalletLabel();
      return connectedWallet;
    })().finally(() => { connectingWallet = null; });
    return connectingWallet;
  }
  async function createLiveVault(id) {
    const token = creatorToken(id);
    if (!token) throw new Error("Open the proposal in the browser that originally published it");
    const { provider, address } = await connectLiveWallet();
    const options = {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ wallet: address }),
    };
    const endpoint = api + "/" + encodeURIComponent(id) + "/vault/";
    const prepared = await read(endpoint + "prepare", options);
    if (prepared.transaction) await signDevnet(provider, prepared);
    await read(endpoint + "link", options);
    await refresh();
  }
  async function signDevnet(provider, prepared) {
    const { Connection, Transaction } = await import("https://esm.sh/@solana/web3.js@1.98.4");
    const connection = new Connection("https://api.devnet.solana.com", "confirmed");
    const bytes = Uint8Array.from(atob(prepared.transaction), (character) => character.charCodeAt(0));
    const signed = await provider.signTransaction(Transaction.from(bytes));
    const signature = await connection.sendRawTransaction(signed.serialize());
    const confirmation = await connection.confirmTransaction(prepared.blockhash ? {
      signature, blockhash: prepared.blockhash, lastValidBlockHeight: prepared.lastValidBlockHeight,
    } : signature, "confirmed");
    if (confirmation.value.err) throw new Error("Solana Devnet rejected the transaction");
    return signature;
  }
  function proposalPanel(wrapper, proposal) {
    const panel = wrapper.querySelector(".pr aside .panel");
    if (!panel) return;
    for (const heading of wrapper.querySelectorAll(".blk h3")) {
      if (heading.textContent.startsWith("Backers")) heading.closest(".blk").hidden = true;
    }
    const refund = wrapper.querySelector(".flow > div:last-child span:last-child");
    if (refund) refund.textContent = "Refund availability depends on the Predict vault’s on-chain state.";
    const share = wrapper.querySelector(".sharebox");
    if (share) {
      const url = new URL(prefix + "/proposals/" + proposal.id, location.origin).href;
      share.querySelector(".u").textContent = url;
      share.querySelector("[data-copy]").dataset.copy = url;
    }
    const badge = wrapper.querySelector(".pmeta .chip:last-child");
    panel.innerHTML = '<div class="ctop"><strong>Launch funding</strong><span class="chip">Solana Devnet</span></div><p class="note" role="status"></p><div class="live-actions"></div>';
    const status = panel.querySelector("[role=status]");
    const actions = panel.querySelector(".live-actions");
    const targetText = "Funding target: " + proposal.targetUsdc + " mUSDC.";
    function action(label, perform) {
      const button = document.createElement("button");
      button.className = "btn dark block lg";
      button.textContent = label;
      button.addEventListener("click", async () => {
        button.disabled = true;
        try { await perform(); } catch (error) { status.textContent = error.message; }
        finally { button.disabled = false; }
      });
      actions.append(button);
    }
    if (!proposal.vault) {
      status.textContent = targetText + " Funding opens when the creator signs to create the Predict vault.";
      if (creatorToken(proposal.id)) action("Create vault with wallet", () => createLiveVault(proposal.id));
      return;
    }
    const endpoint = api + "/" + encodeURIComponent(proposal.id);
    async function submitFunding(actionName, fields = {}) {
      const { address, provider } = await connectLiveWallet();
      const prepared = await read(endpoint + "/funding", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: actionName, wallet: address, ...fields }) });
      const signature = await signDevnet(provider, prepared);
      await update();
      const link = document.createElement("a");
      link.href = "https://explorer.solana.com/tx/" + encodeURIComponent(signature) + "?cluster=devnet";
      link.textContent = "View confirmed transaction";
      status.append(" ", link);
    }
    async function update() {
      const state = await read(endpoint + "/readiness");
      if (badge) badge.textContent = {
        funding: "Funding", ready: "Ready to launch", launched: "Launched", expired: "Expired", shortfall: "Funding closed",
      }[state.status] || "Vault linked";
      const committed = (Number(state.committedUsdcRaw) / 1e6).toLocaleString();
      status.textContent = committed + " mUSDC committed. " + (state.estimate
        ? "Depth target at the current split: " + state.estimate.targetUsdc + " mUSDC."
        : targetText);
      actions.replaceChildren();
      if (state.status === "funding") {
        status.append(" Funding closes " + new Date(state.commitEndTs * 1000).toLocaleString() + ".");
        const amount = document.createElement("input");
        amount.type = "number"; amount.min = "1"; amount.step = "0.000001"; amount.value = "10";
        amount.setAttribute("aria-label", "Commitment in mUSDC");
        const side = document.createElement("select");
        side.setAttribute("aria-label", "Opening price contribution");
        side.add(new Option("Seed YES", "yes")); side.add(new Option("Seed NO", "no"));
        const amountField = document.createElement("label");
        amountField.className = "amt";
        amountField.append(amount, Object.assign(document.createElement("span"), { textContent: "mUSDC" }));
        actions.append(amountField, side);
        action("Commit liquidity", () => submitFunding("commit", { amount: amount.value, side: side.value }));
      } else if (state.status === "ready") {
        action("Launch funded market", () => submitFunding("launch"));
      } else if (state.status === "launched" && state.market) {
        const link = document.createElement("a");
        link.className = "btn yes block lg";
        link.href = "/solana/market/" + encodeURIComponent(proposal.id);
        link.textContent = "Open market on Pencils.buzz";
        actions.append(link);
      } else {
        status.append(" " + (state.status === "expired" ? "Launch window expired." : "Funding or depth requirements were not met."));
      }
      action("Refresh readiness", update);
    }
    status.textContent = "Checking the confirmed Predict vault…";
    update().catch((error) => {
      status.textContent = error.message;
      action("Retry readiness check", update);
    });
  }
  CR.community = { name: "Pencils creator", handle: "Creator", kind: "Creator", color: "#2b3cff" };
  S.wallet = null;
  S.bal = 0;
  S.pos = [];
  S.claimed = {};
  S.asCreator = {};
  S.lpClaimed = {};
  S.refunded = {};
  S.banner = false;
  PR.length = 0;
  MK.length = 0;
  let feedError = "";
  const renderMarkets = vMarkets;
  const renderMarketCard = marketCard;
  const renderMarketDetail = vMarket;
  marketCard = (market) => {
    if (!market.confirmed) return renderMarketCard(market);
    const state = { trading: "Trading", resolved: "Resolved", ended: "Awaiting resolution" }[market.status];
    return `<article class="card">
      <div class="ctop"><span class="who">Solana Devnet</span><span class="chip ${market.status === "trading" ? "trading" : ""}">${state}</span></div>
      <h2 class="q">${esc(market.q)}</h2>
      <div class="cfoot"><span class="mono">${esc(shortA(market.addr))}</span>
      <a class="btn line" href="${esc(market.href)}">Open market</a></div>
    </article>`;
  };
  vMarket = (market) => market.confirmed
    ? `<div class="wrap">${marketCard(market)}</div>`
    : renderMarketDetail(market);
  vMarkets = (preset) => {
    const proposals = PR;
    const launched = new Set(MK.map((market) => market.id));
    PR = proposals.filter((proposal) => !launched.has(proposal.id));
    try {
      return renderMarkets(preset)
        .replace(/<div><b>[^<]*<\/b>USDC volume<\/div>/, "")
        .replace(">Most traded</option>", ">Default</option>")
        .replace(/<option value="deepest"[^>]*>Deepest<\/option>/, "")
        .replace("Sample markets, creators and numbers for the devnet preview.",
          esc(feedError || "Listings are verified on Solana devnet. Trading uses test funds."));
    } finally {
      PR = proposals;
    }
  };
  const renderHandoff = render;
  render = function renderLiveDesign() {
    renderHandoff();
    updateWalletLabel();
    if (!CUR.startsWith("p-")) return;
    const proposal = P(CUR.slice(2));
    const wrapper = document.querySelector("#app .wrap") || document.querySelector(".wrap");
    if (!proposal || !wrapper) return;
    proposalPanel(wrapper, proposal);
  };
  rerender();

  function proposalFromRow(row) {
    const { depth } = row;
    const ruleFields = /^YES: ([\s\S]+?)\r?\nNO: ([\s\S]+?)\r?\nDeadline: (\d{4}-\d{2}-\d{2})\r?\nResolver: ([\s\S]+)$/.exec(row.rules);
    return {
      id: row.id, q: row.question, by: creatorToken(row.id) ? "you" : "community",
      topic: "Communities", order: depth.orderUsdc, move: depth.maxMovePoints,
      p0: depth.openingYesPercent / 100, status: "proposed", commits: [], targetUsdc: depth.targetUsdc,
      ends: 0, created: Date.parse(row.created_at), vault: row.vault,
      yes: ruleFields?.[1] ?? row.rules, no: ruleFields?.[2] ?? "See the published resolution rules.", src: row.source,
      resolver: ruleFields?.[4] ?? "See the published resolution rules.", dl: ruleFields?.[3] ?? "",
    };
  }

  async function refresh() {
    const rows = (await read(api)).filter((row) => row.depth);
    PR.splice(0, PR.length, ...rows.map(proposalFromRow));
    const hash = location.hash.slice(1);
    if (hash.startsWith("p-") && !P(hash.slice(2))) {
      const row = await read(api + "/" + encodeURIComponent(hash.slice(2)));
      if (row.depth) PR.push(proposalFromRow(row));
    }
    rerender();
  }

  async function refreshMarkets() {
    try {
      const rows = await read(prefix + "/api/v1/markets");
      const now = Date.now();
      MK.splice(0, MK.length, ...rows.map((row) => ({
        id: row.proposalId, q: row.question, by: P(row.proposalId)?.by || "community",
        topic: "Communities", confirmed: true,
        addr: row.address, href: row.path, created: row.startsAt * 1000,
        dl: new Date(row.endsAt * 1000).toISOString().slice(0, 10),
        status: row.resolved ? "resolved" : now >= row.endsAt * 1000 ? "ended" : "trading",
        vol: 0,
      })));
      feedError = "";
    } catch (error) {
      feedError = error.message;
    }
    if (CUR === "markets" || CUR === "funding") rerender();
  }

  async function publishLive() {
    const draft = S.draft;
    if (!draft || !qchecks(draft).every(([, valid]) => valid)) throw new Error("Finish the question and rules first");
    const row = await read(api, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question: draft.q,
        rules: `YES: ${draft.yes}\nNO: ${draft.no}\nDeadline: ${draft.dl}\nResolver: ${draft.resolver}`,
        source: draft.src, orderUsdc: draft.order, maxMovePoints: draft.move, openingYesPercent: draft.p0,
      }),
    });
    localStorage.setItem("launch-owner:" + row.id, row.creatorToken);
    PR.unshift(proposalFromRow(row));
    S.draft = null;
    S.wstep = 1;
    go("p-" + row.id);
    toast("Published on Pencils");
  }

  let publishing = false;
  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-act],[data-connect],[data-trade]");
    if (!button) return;
    const { act, connect, trade, id } = button.dataset;
    if (!connect && !trade && act !== "wallet" && act !== "publish" && !unavailable.has(act) && !actionsOnProposal.has(act)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    try {
      if (act === "publish") {
        if (publishing) return;
        publishing = true;
        try { await publishLive(); } finally { publishing = false; }
      } else if (act === "vault" && id && !P(id)?.vault) {
        button.disabled = true;
        try { await createLiveVault(id); } finally { button.disabled = false; }
      } else if (actionsOnProposal.has(act) && id) {
        location.assign(prefix + "/proposals/" + encodeURIComponent(id));
      } else if (connect || act === "wallet") {
        const { address } = await connectLiveWallet();
        closeSheet();
        toast("Wallet connected: " + shortA(address) + " · Solana Devnet");
      } else {
        toast("This action is not available in the design preview.");
      }
    } catch (error) {
      toast(error.message);
    }
  }, true);

  window.addEventListener("hashchange", () => {
    const hash = location.hash.slice(1);
    if (hash.startsWith("p-") && !P(hash.slice(2))) refresh().catch((error) => toast(error.message));
    if (hash === "markets" || hash === "funding") refreshMarkets();
  });
  setInterval(() => {
    if (!document.hidden && (CUR === "markets" || CUR === "funding")) refreshMarkets();
  }, 20_000);
  if (proposalPath && !location.hash) history.replaceState(null, "", "#p-" + proposalPath[1]);
  else if (!location.hash && isLaunchEntry) history.replaceState(null, "", "#launch");
  route();
  refresh().catch((error) => toast(error.message));
  if (location.hash === "#markets" || location.hash === "#funding") refreshMarkets();
})();
