/* Live bindings for the Clashed design handoff. The supplied visual source stays intact. */
(() => {
  const isLaunchEntry = location.pathname.startsWith("/launch/");
  const prefix = isLaunchEntry || location.hostname === "pencils.buzz" || location.hostname === "www.pencils.buzz" ? "/launch" : "";
  const api = prefix + "/api/v1/proposals";
  const actionsOnProposal = new Set(["vault", "commit", "launch", "claimlp", "refund", "fail"]);
  const unavailable = new Set(["dotrade", "claim", "faucet", "ascreator", "simbackers", "closewin"]);
  const css = document.createElement("style");
  css.textContent = "details.demo{display:none!important}";
  document.head.append(css);
  css.textContent += ".live-actions{display:grid;gap:.6rem}.live-actions select{width:100%;padding:.65rem;border:1px solid var(--line);border-radius:10px;background:white}";
  const footer = document.querySelector(".lfoot");
  if (footer) {
    footer.textContent = "Pencils runs on Solana devnet. Transactions use test funds.";
  }

  async function read(url, options) {
    const response = await fetch(url, options);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "The request failed");
    return result;
  }

  const creatorToken = (id) => localStorage.getItem("launch-owner:" + id);
  function readProposal(id) {
    const token = creatorToken(id);
    return read(api + "/" + encodeURIComponent(id), token ? { headers: { Authorization: "Bearer " + token } } : undefined);
  }
  let connectedWallet = null;
  let portfolio = null;
  let portfolioError = "";
  let portfolioRequest;
  let portfolioClaim;
  let pollVault;
  let connectingWallet = null;
  let walletEventsOff;
  let refreshWalletPicker;
  const devnet = "solana:devnet";
  const registeredWallets = new Set();
  const walletStandard = Object.freeze({
    register(...wallets) {
      wallets.forEach((wallet) => registeredWallets.add(wallet));
      refreshWalletPicker?.();
      return () => {
        wallets.forEach((wallet) => registeredWallets.delete(wallet));
        refreshWalletPicker?.();
      };
    },
  });
  window.addEventListener("wallet-standard:register-wallet", (event) => {
    if (typeof event.detail === "function") event.detail(walletStandard);
    queueMicrotask(restoreWalletSession);
  });
  window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: walletStandard }));
  const proposalPath = location.pathname.match(/\/proposals\/([a-f0-9-]+)$/);
  const marketPath = location.pathname.match(/^\/solana\/market\/([a-f0-9-]+)$/);
  function updateWalletLabel() {
    document.querySelectorAll("button.wallet[data-act='wallet']").forEach((button) => {
      button.textContent = connectedWallet ? shortA(connectedWallet.address) : "Connect wallet";
      button.classList.toggle("off", !connectedWallet);
    });
    const publishButton = document.querySelector("[data-act='publish']");
    if (publishButton) publishButton.textContent = S.draftId ? "Save draft changes" : "Save private proposal";
    updateResolutionPanel();
  }
  function walletOptions() {
    const options = [...registeredWallets].flatMap((wallet) => {
      const features = wallet.features;
      const signer = features?.["solana:signTransaction"];
      return wallet.chains?.includes(devnet) && features?.["standard:connect"]?.connect
        && signer?.signTransaction && signer.supportedTransactionVersions?.includes("legacy")
        ? [{ name: wallet.name, wallet }] : [];
    });
    const injected = [
      ["Backpack", window.backpack?.solana ?? window.backpack],
      ["Phantom", window.phantom?.solana],
      ["Solflare", window.solflare],
      ["Solana wallet", window.solana],
    ];
    const seen = new Set();
    for (const [name, provider] of injected) {
      if (!provider?.connect || !provider?.signTransaction || seen.has(provider)) continue;
      seen.add(provider);
      if (!options.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) options.push({ name, provider });
    }
    return options;
  }
  function chooseWallet() {
    return new Promise((resolve, reject) => {
      const dialog = document.createElement("dialog");
      dialog.style.cssText = "width:min(92vw,420px);padding:24px;border:1px solid var(--line);border-radius:18px;color:var(--ink)";
      dialog.setAttribute("aria-labelledby", "solana-wallet-title");
      dialog.innerHTML = '<h2 id="solana-wallet-title">Connect a Solana wallet</h2><p class="muted">Pencils uses Solana Devnet.</p><div class="live-actions"></div><button type="button" class="btn line" style="margin-top:16px">Cancel</button>';
      const choices = dialog.querySelector(".live-actions");
      let choice;
      refreshWalletPicker = () => {
        choices.replaceChildren();
        for (const option of walletOptions()) {
          const button = document.createElement("button");
          button.className = "btn dark block";
          button.textContent = option.name;
          button.addEventListener("click", () => { choice = option; dialog.close(); });
          choices.append(button);
        }
        if (!choices.childElementCount) choices.textContent = "No compatible wallet detected. Install a Solana wallet extension or open Pencils in your wallet’s in-app browser.";
      };
      dialog.querySelector(".btn.line").addEventListener("click", () => dialog.close());
      dialog.addEventListener("close", () => {
        refreshWalletPicker = undefined;
        dialog.remove();
        if (choice) resolve(choice);
        else reject(new Error("Wallet selection cancelled"));
      }, { once: true });
      document.body.append(dialog);
      refreshWalletPicker();
      dialog.showModal();
    });
  }
  async function connectLiveWallet(force = false) {
    if (connectedWallet && !force) return connectedWallet;
    connectingWallet ??= (async () => {
      const { wallet, provider } = await chooseWallet();
      const feature = wallet?.features["standard:connect"];
      const result = feature ? await feature.connect() : await provider.connect();
      const account = feature ? result.accounts.find((item) =>
        item.chains.includes(devnet) && item.features.includes("solana:signTransaction")) : null;
      const address = feature ? account?.address : (result?.publicKey ?? provider.publicKey)?.toBase58();
      if (!address) throw new Error("Enable Solana Devnet in your wallet and connect again");
      setWalletSession({ wallet, provider, account, address });
      return connectedWallet;
    })().finally(() => { connectingWallet = null; });
    return connectingWallet;
  }

  function setWalletSession(session) {
    walletEventsOff?.();
    const { wallet, provider, address } = session;
    connectedWallet = session;
    portfolio = null;
    portfolioError = "";
    sessionStorage.setItem("pencils-wallet", address);
    const clear = () => {
      connectedWallet = null;
      portfolio = null;
      portfolioError = "";
      sessionStorage.removeItem("pencils-wallet");
      updateWalletLabel();
      if (CUR === "portfolio") rerender();
    };
    if (wallet) walletEventsOff = wallet.features["standard:events"]?.on("change", ({ accounts }) => {
      if (accounts && !accounts.some((item) => item.address === address && item.chains.includes(devnet))) clear();
    });
    else {
      provider.on?.("disconnect", clear);
      provider.on?.("accountChanged", clear);
      walletEventsOff = () => {
        provider.removeListener?.("disconnect", clear);
        provider.removeListener?.("accountChanged", clear);
      };
    }
    updateWalletLabel();
    if (location.hash === "#portfolio") loadPortfolio();
  }

  function restoreWalletSession() {
    const address = sessionStorage.getItem("pencils-wallet");
    if (!address || connectedWallet) return;
    for (const { wallet, provider } of walletOptions()) {
      const account = wallet?.accounts.find((item) => item.address === address &&
        item.chains.includes(devnet) && item.features.includes("solana:signTransaction"));
      if (account || provider?.publicKey?.toBase58() === address) {
        setWalletSession({ wallet, provider, account, address });
        return;
      }
    }
  }
  async function createLiveVault(id) {
    const token = creatorToken(id);
    if (!token) throw new Error("Open the proposal in the browser that originally published it");
    const session = await connectLiveWallet();
    const { address } = session;
    const options = {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ wallet: address }),
    };
    const endpoint = api + "/" + encodeURIComponent(id) + "/vault/";
    const prepared = await read(endpoint + "prepare", options);
    if (prepared.transaction) await signDevnet(session, prepared);
    await read(endpoint + "link", options);
    await refresh();
  }
  async function signDevnet({ wallet, provider, account }, prepared) {
    const { Connection, Transaction } = await import("https://esm.sh/@solana/web3.js@1.98.4");
    const connection = new Connection("https://api.devnet.solana.com", "confirmed");
    const bytes = Uint8Array.from(atob(prepared.transaction), (character) => character.charCodeAt(0));
    const signed = wallet
      ? (await wallet.features["solana:signTransaction"].signTransaction({ account, chain: devnet, transaction: bytes }))[0]?.signedTransaction
      : (await provider.signTransaction(Transaction.from(bytes))).serialize();
    if (!signed?.length) throw new Error("The wallet did not return a signed transaction");
    const signature = await connection.sendRawTransaction(signed);
    const confirmation = await connection.confirmTransaction(prepared.blockhash ? {
      signature, blockhash: prepared.blockhash, lastValidBlockHeight: prepared.lastValidBlockHeight,
    } : signature, "confirmed");
    if (confirmation.value.err) throw new Error("Solana Devnet rejected the transaction");
    return signature;
  }
  async function signFundingAction(session, id, action, fields = {}) {
    const endpoint = action === "winnings" ? "/winnings" : "/funding";
    const prepared = await read(api + "/" + encodeURIComponent(id) + endpoint, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, wallet: session.address, ...fields }),
    });
    return signDevnet(session, prepared);
  }
  function proposalPanel(wrapper, proposal) {
    const panel = wrapper.querySelector(".pr aside .panel");
    if (!panel) return;
    for (const heading of wrapper.querySelectorAll(".blk h3")) {
      if (heading.textContent.startsWith("Backers")) heading.closest(".blk").hidden = true;
    }
    const refund = wrapper.querySelector(".flow > div:last-child span:last-child");
    if (refund) refund.textContent = "If a vault falls below its on-chain minimum at funding close, or the launch window expires without a launch, connect the wallet that committed and claim your mUSDC here.";
    const share = wrapper.querySelector(".sharebox");
    if (share && !proposal.vault) share.remove();
    if (share && proposal.vault) {
      const url = new URL(prefix + "/proposals/" + proposal.id, location.origin).href;
      share.querySelector(".u").textContent = url;
      share.querySelector("[data-copy]").dataset.copy = url;
    }
    const badge = wrapper.querySelector(".pmeta .chip:last-child");
    panel.innerHTML = '<div class="ctop"><strong data-vault-heading>Launch funding</strong><span class="chip">Solana Devnet</span></div><p class="note" role="status"></p>' +
      '<div data-live-checks aria-live="polite"></div><div class="live-actions"></div>';
    const status = panel.querySelector("[role=status]");
    const actions = panel.querySelector(".live-actions");
    const checks = panel.querySelector("[data-live-checks]");
    const targetText = "Funding target: " + proposal.targetUsdc + " mUSDC.";
    function action(label, perform) {
      const button = document.createElement("button");
      button.className = "btn dark block lg";
      button.textContent = label;
      button.addEventListener("click", async () => {
        const buttons = [...actions.querySelectorAll("button")];
        buttons.forEach((control) => { control.disabled = true; });
        try { await perform(); } catch (error) {
          status.textContent = /InvalidMarketDuration|0x1793/.test(error.message)
            ? "Predict requires 5 minutes to 30 days of trading after funding closes. Edit Trading close in the draft and try again."
            : error.message;
        }
        finally { buttons.forEach((control) => { control.disabled = false; }); }
      });
      actions.append(button);
    }
    if (!proposal.vault) {
      status.textContent = targetText + " Backers have " + fundingWindowLabel(proposal.fundingMinutes)
        + " after the vault is created to commit. This proposal is private to this browser until the vault is confirmed.";
      if (creatorToken(proposal.id)) {
        action("Create vault with wallet", () => createLiveVault(proposal.id));
        action("Edit draft", () => editDraft(proposal.id));
        action("Delete draft", async () => {
          if (!window.confirm("Delete this private proposal draft?")) return;
          await read(api + "/" + encodeURIComponent(proposal.id), {
            method: "DELETE", headers: { Authorization: "Bearer " + creatorToken(proposal.id) },
          });
          localStorage.removeItem("launch-owner:" + proposal.id);
          PR = PR.filter(({ id }) => id !== proposal.id);
          S.ltab = "proposed";
          go("launch");
          toast("Private draft deleted");
        });
      }
      return;
    }
    const endpoint = api + "/" + encodeURIComponent(proposal.id);
    const depthPlot = wrapper.querySelector("[data-depth-plot]");
    const chart = wrapper.querySelector("#pdchart");
    const depthNote = wrapper.querySelector("[data-confirmed-depth]");
    let depthCurve;
    function drawDepth() {
      if (depthCurve && chart) depthChart(chart, { order: proposal.order, move: proposal.move, curve: depthCurve });
    }
    if (chart) fig(chart, drawDepth);
    async function submitFunding(actionName, fields = {}) {
      const session = await connectLiveWallet();
      const signature = await signFundingAction(session, proposal.id, actionName, fields);
      await update();
      const link = document.createElement("a");
      link.href = "https://explorer.solana.com/tx/" + encodeURIComponent(signature) + "?cluster=devnet";
      link.textContent = "View confirmed transaction";
      status.append(" ", link);
    }
    let displayedState;
    let displayedActions;
    async function update(onlyWhenChanged = false) {
      const state = await read(endpoint + "/readiness");
      const claimable = state.refundOpen && BigInt(state.committedUsdcRaw) > 0n;
      const actionKey = state.status + ":" + claimable;
      const key = [actionKey, state.committedUsdcRaw, state.yesUsdcRaw].join(":");
      if (onlyWhenChanged && displayedState === key) return;
      displayedState = key;
      const updateActions = displayedActions !== actionKey;
      displayedActions = actionKey;
      applyProposalState(proposal, state);
      depthCurve = state.depthCurve;
      if (depthPlot) {
        depthPlot.hidden = !depthCurve;
        if (depthCurve) depthPlot.querySelector(".legend span:last-child").textContent = "At the current commitments";
      }
      if (depthNote) {
        depthNote.textContent = "";
        if (depthCurve) {
          const split = state.openingYesPercent.toLocaleString(undefined, { maximumFractionDigits: 2 });
          const points = Math.max(depthCurve.atOrder.yes, depthCurve.atOrder.no).toFixed(2);
          depthNote.textContent = `At the ${split}% YES split, the depth target is ${state.estimate.targetUsdc} mUSDC. With the current commitments, a ${proposal.order} mUSDC buy moves the more sensitive side by about ${points} points.`;
        }
      }
      drawDepth();
      const rail = wrapper.querySelector(".rail");
      if (rail) rail.outerHTML = railHTML(proposal);
      wrapper.querySelector(".ptitle")?.classList.toggle("inked", state.status === "launched");
      panel.querySelector("[data-vault-heading]").textContent = state.status === "launched" ? "Market launched" :
        state.status === "funding" ? "Launch funding" : "Vault status";
      if (badge) badge.textContent = {
        funding: "Funding", ready: "Ready to launch", launched: "Launched", expired: "Expired", shortfall: "Funding closed",
      }[state.status] || "Vault linked";
      const committed = (Number(state.committedUsdcRaw) / 1e6).toLocaleString();
      status.textContent = committed + " mUSDC committed. " + (state.estimate
        ? "Depth target at the current split: " + state.estimate.targetUsdc + " mUSDC."
        : targetText);
      const result = (met) => met ? '<span class="chip ready">Met</span>' : '<span class="chip funding">Not met</span>';
      const minimum = tradeAmount(state.minimumUsdcRaw);
      const depthTargetText = state.estimate ? `${state.estimate.targetUsdc} mUSDC at ${state.openingYesPercent.toFixed(2)}% YES`
        : "Needs YES and NO liquidity within Predict’s 1%–99% opening range";
      const combined = state.thresholdMet && state.depthMet;
      checks.innerHTML = `<dl class="kv">
        <div><dt>Vault minimum <small>${minimum} mUSDC</small></dt><dd>${result(state.thresholdMet)}</dd></div>
        <div><dt>Opening depth <small>${depthTargetText}</small></dt><dd>${result(state.depthMet)}</dd></div>
      </dl>${state.status === "funding" ? `<p class="note">${combined ? "Both checks pass at the current split." : "At least one check is below target."} The split can change until funding closes.</p>` : ""}`;
      if (updateActions) actions.replaceChildren();
      if (state.status === "funding") {
        status.append(" Funding closes " + marketTimeLabel(state.commitEndTs * 1000) + ".");
        if (!updateActions) return;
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
      } else if (state.status === "ready" && updateActions) {
        action("Launch funded market", () => submitFunding("launch"));
      } else if (state.status === "launched" && state.market && updateActions) {
        const link = document.createElement("a");
        link.className = "btn yes block lg";
        link.href = "/solana/market/" + encodeURIComponent(proposal.id);
        link.textContent = "Open market on Pencils.buzz";
        actions.append(link);
      } else if (state.status !== "ready" && state.status !== "launched") {
        status.append(" " + (state.status === "expired"
          ? "Launch window expired. This vault cannot reopen. Create a new proposal and vault to fund it again."
          : "Funding is closed. Funding or depth requirements were not met."));
      }
      if (claimable) {
        status.append(" Eligible backers can claim their full commitment.");
        if (updateActions) action("Claim refund", () => submitFunding("refund"));
      } else if (state.status === "shortfall" && !state.refundOpen) {
        status.append(" Predict opens refunds if this vault is still unlaunched at " +
          marketTimeLabel(state.launchDeadlineTs * 1000) + ".");
      }
      if (updateActions) action("Refresh readiness", () => update());
    }
    pollVault = () => update(true);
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
  S.draft = null;
  S.wstep = 1;
  PR.length = 0;
  MK.length = 0;
  let feedError = "";
  const renderMarkets = vMarkets;
  const renderMarketCard = marketCard;
  const renderLaunchedCard = launchedCard;
  launchedCard = (proposal) => proposal.live ? `<article class="card">
    <div class="ctop"><span class="who">Solana Devnet</span>${stChip.launched}</div>
    <h2 class="q">${esc(proposal.q)}</h2><div class="cfoot"><span>${tradeAmount(String(Math.round(tot(proposal)*1e6)))} mUSDC committed</span>
    <a class="btn line" href="${prefix}/proposals/${encodeURIComponent(proposal.id)}">View launch</a></div></article>` : renderLaunchedCard(proposal);
  const renderMarketDetail = vMarket;
  const renderNotFound = notFound;
  let directMarket;
  let directMarketError;
  let resolutionPending = false;
  let resolutionSignature;

  function showMarketEvidence() {
    const note = document.querySelector("[data-market-evidence]");
    const evidence = directMarket?.evidence;
    if (!note || !evidence) return;
    const ends = marketTimeLabel(evidence.candleEndsAt);
    const messages = {
      scheduled: `Coinbase ${evidence.product} candle closes ${ends}. Evidence will appear after the candle closes.`,
      pending: `Coinbase has not published the specified ${evidence.product} candle yet.`,
      unavailable: "Coinbase evidence is temporarily unavailable. Pencils will retry.",
      observed: `Coinbase ${evidence.product} candle close: ${Number(evidence.priceUsd).toLocaleString(undefined, {
        style: "currency", currency: "USD", maximumFractionDigits: 8,
      })}. Candle ended ${ends}.`,
    };
    note.hidden = false;
    note.textContent = messages[evidence.status];
    if (evidence.outcome) {
      const relation = evidence.outcome === "yes" ? " ≥ " : " < ";
      note.append(` $${evidence.priceUsd}${relation}$${evidence.thresholdUsd} → ${evidence.outcome.toUpperCase()}.`);
    }
  }

  async function loadMarketEvidence(market) {
    if (!market || market.evidenceLoading || market.evidenceNext > Date.now()) return;
    market.evidenceLoading = true;
    try {
      market.evidence = await read(api + "/" + encodeURIComponent(market.proposal.id) + "/evidence");
      market.evidenceNext = market.evidence?.status === "scheduled"
        ? market.evidence.candleEndsAt : market.evidence ? Date.now() + 60_000 : Infinity;
      if (directMarket === market) {
        showMarketEvidence();
        updateResolutionPanel();
      }
    } catch {
      market.evidenceNext = Date.now() + 60_000;
    } finally {
      market.evidenceLoading = false;
    }
  }

  function updateResolutionPanel() {
    const panel = document.querySelector("#market-resolution");
    if (!panel || !directMarket) return;
    const { state, proposal, evidence } = directMarket;
    const note = panel.querySelector("[data-resolver-status]");
    const authority = state.resolutionAuthority;
    const creatorConnected = authority && connectedWallet?.address === authority;
    const form = panel.querySelector("form");
    form.hidden = !creatorConnected || !state.canResolve || !!proposal.priceRule && !evidence?.outcome;
    if (proposal.priceRule && evidence?.outcome) form.elements.side.value = evidence.outcome;
    panel.querySelector("[data-connect-resolver]").style.display = connectedWallet || !state.canResolve ? "none" : "";
    if (state.winningSide) note.textContent = "Resolved " + state.winningSide.toUpperCase() + " on Solana devnet.";
    else if (!state.resolutionOpensAt) note.textContent = "Resolution availability could not be verified.";
    else if (!state.canResolve) note.textContent = "The creator can resolve from " + marketTimeLabel(state.resolutionOpensAt * 1000) + ".";
    else if (!creatorConnected) note.textContent = "Only the wallet that created the vault can resolve this market.";
    else if (proposal.priceRule && !evidence?.outcome) note.textContent = "Waiting for the specified Coinbase candle before preparing settlement.";
    else if (proposal.priceRule) note.textContent = "The published price rule determines the outcome. Review the evidence before signing.";
    else note.textContent = "Check the published evidence and choose the final outcome.";
    if (resolutionSignature) {
      const link = document.createElement("a");
      link.href = "https://explorer.solana.com/tx/" + encodeURIComponent(resolutionSignature) + "?cluster=devnet";
      link.textContent = "View confirmed resolution";
      note.append(" ", link);
    }
  }

  function confirmedMarketDetail() {
    if (!directMarket) {
      return `<div class="wrap"><div class="empty"><p role="status">${esc(directMarketError || "Checking the market on Solana devnet…")}</p><a class="btn line" href="#markets">Explore markets</a></div></div>`;
    }
    const { proposal, state } = directMarket;
    const explorer = "https://explorer.solana.com/address/" + encodeURIComponent(state.market) + "?cluster=devnet";
    const trade = state.marketId == null ? "" : "https://pm-amm-devnet.vercel.app/market/" + encodeURIComponent(state.marketId);
    return `<div class="wrap">
      <div class="crumb"><a href="#markets">Markets</a><span>/</span><span class="chip dev">Solana Devnet</span></div>
      <div class="mk"><div class="mk-h mk-main"><h1 class="mtitle">${esc(proposal.q)}</h1></div><div class="mk-b">
        <section class="blk"><h3>Resolution</h3>
          ${proposal.dl ? `<p class="note">Deadline ${esc(deadlineLabel(proposal.dl))}</p>` : ""}
          <div class="rules"><div class="rule y"><b>Resolves YES if</b><p>${esc(proposal.yes)}</p></div><div class="rule n"><b>Resolves NO if</b><p>${esc(proposal.no)}</p></div></div>
          ${proposal.notes ? `<h4>Additional rules or disclaimer</h4><p style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(proposal.notes)}</p>` : ""}
          <dl class="kv rmeta"><div><dt>Source</dt><dd><a href="${esc(proposal.src)}">View evidence source</a></dd></div><div><dt>Named resolver</dt><dd>${esc(proposal.resolver)}</dd></div></dl>
          <p class="note" data-market-evidence role="status" hidden></p>
        </section>
        <section class="blk"><h3>Launch record</h3><dl class="kv rmeta"><div><dt>Confirmed market</dt><dd style="overflow-wrap:anywhere"><a class="mono" href="${esc(explorer)}">${esc(state.market)}</a></dd></div><div><dt>Proposal</dt><dd><a href="${prefix}/proposals/${encodeURIComponent(proposal.id)}">View on Pencils Launch</a></dd></div></dl></section>
        <section class="blk" id="market-resolution"><h3>Market resolution</h3>
          <p data-resolver-status role="status"></p>
          ${state.resolutionAuthority ? `<dl class="kv rmeta"><div><dt>Creator wallet</dt><dd style="overflow-wrap:anywhere">${esc(state.resolutionAuthority)}</dd></div></dl>` : ""}
          <button type="button" class="btn line" data-act="wallet" data-connect-resolver style="display:none">Connect creator wallet</button>
          <form id="buzz-resolve" hidden>
            <div class="live-actions"><label>Final outcome<select name="side" required ${proposal.priceRule ? "disabled" : ""}><option value="">Choose YES or NO</option><option value="yes">YES</option><option value="no">NO</option></select></label>
            <button class="btn dark" type="submit" ${resolutionPending ? "disabled" : ""}>Resolve market</button></div>
            <p data-resolution-message role="status"></p>
          </form>
        </section>
      </div><aside><section class="tp">
        <h3>Trade on Pencils.buzz</h3>
        <p>Powered by Predict on Solana devnet. Trades use test funds.</p>
        ${state.tradeEndsAt ? `<p>${state.tradeStatus === "open" ? "Trading closes" : "Trading closed"} <time datetime="${new Date(state.tradeEndsAt * 1000).toISOString()}">${esc(marketTimeLabel(state.tradeEndsAt * 1000))}</time></p>` : ""}
        ${state.tradeStatus === "open" ? `<form id="buzz-trade" class="live-actions">
          <label>Action<select name="mode"><option value="buy">Buy</option><option value="sell">Sell</option></select></label>
          <label>Outcome<select name="side"><option value="yes">YES</option><option value="no">NO</option></select></label>
          <label class="field">Amount <span data-trade-unit>in mUSDC</span><input id="buzz-amount" name="amount" inputmode="decimal" required></label>
          <button class="btn dark" type="submit">Review trade</button>
          <p role="status" data-trade-message></p>
        </form>` : `<p>${state.tradeStatus === "resolved" ? "This market is resolved." : "Trading is closed for this market."}</p>`}
        ${trade ? `<a href="${esc(trade)}">View on Predict devnet</a>` : ""}
      </section></aside></div>
    </div>`;
  }

  function isDirectMarket() {
    return marketPath && location.hash === "#m-" + marketPath[1];
  }

  notFound = (kind) => kind === "market" && isDirectMarket() ? confirmedMarketDetail() : renderNotFound(kind);
  function marketPrices(market) {
    if (market.status === "resolved") {
      const winner = market.winningSide === 1 ? "YES" : market.winningSide === 2 ? "NO" : null;
      return winner ? `<p class="market-result ${winner.toLowerCase()}">Resolved ${winner}</p>` : "";
    }
    if (!Number.isFinite(market.yesPrice)) return '<p class="note">Market prices unavailable</p>';
    const yes = Math.round(market.yesPrice * 1000) / 10;
    const no = Math.round((100 - yes) * 10) / 10;
    const move = Number.isFinite(market.openingYesPrice)
      ? Math.round((market.yesPrice - market.openingYesPrice) * 1000) / 10 : null;
    const direction = move > 0 ? "up" : move < 0 ? "down" : "flat";
    const lead = yes === no ? "Even at market price" : yes > no ? "YES favored" : "NO favored";
    return `<div class="market-prices">
      <div class="market-price-label"><span>Market prices</span><span>${lead}</span></div>
      <div class="market-price-sides"><span class="yes">YES <b>${yes}%</b></span><span class="no">NO <b>${no}%</b></span></div>
      <div class="market-price-bar" aria-hidden="true"><span style="width:${yes}%"></span></div>
      ${move === null ? "" : `<div class="market-price-move ${direction}">YES ${move > 0 ? "+" : ""}${move} pts since open</div>`}
    </div>`;
  }
  marketCard = (market) => {
    if (!market.confirmed) return renderMarketCard(market);
    const state = { trading: "Trading", resolved: "Resolved", ended: "Awaiting resolution" }[market.status];
    return `<article class="card">
      <div class="ctop"><span class="who">Solana Devnet</span><span class="chip ${market.status === "trading" ? "trading" : ""}">${state}</span></div>
      <h2 class="q">${esc(market.q)}</h2>
      ${marketPrices(market)}
      <div class="cfoot"><span class="mono">${esc(shortA(market.addr))}</span>
      <a class="btn line" href="${esc(market.href)}">Open market</a></div>
    </article>`;
  };
  vMarket = (market) => isDirectMarket() ? confirmedMarketDetail() : market.confirmed
    ? `<div class="wrap">${marketCard(market)}</div>`
    : renderMarketDetail(market);
  vMarkets = (preset) => {
    const proposals = PR;
    const markets = MK;
    const launched = new Set(markets.map((market) => market.id));
    PR = preset === "funding" ? proposals.filter((proposal) => proposal.vault && !launched.has(proposal.id) && proposal.status !== "launched") : [];
    MK = preset === "funding" ? [] : markets.filter((market) =>
      market.status === "resolved" || market.status === "trading" && market.endsAt > Date.now());
    try {
      return renderMarkets(preset)
        .replace(">Most traded</option>", ">Default</option>")
        .replace(/<option value="deepest"[^>]*>Deepest<\/option>/, "")
        .replace("Sample markets, creators and numbers for the devnet preview.",
          esc(feedError || "Listings are verified on Solana devnet. Trading uses test funds."));
    } finally {
      PR = proposals;
      MK = markets;
    }
  };
  const renderHandoff = render;
  const disconnectedPortfolio = vPortfolio;
  vPortfolio = () => {
    if (!connectedWallet) return disconnectedPortfolio();
    const heading = `<div class="wrap"><div class="ph"><h1>Portfolio</h1><p>Solana Devnet · ${esc(shortA(connectedWallet.address))}</p></div>`;
    if (!portfolio) {
      return heading + `<div class="empty"><p role="status">${esc(portfolioError || "Reading your balances and positions from Solana…")}</p>${portfolioError ? '<button class="btn dark" data-refresh-portfolio>Retry</button>' : ""}</div></div>`;
    }
    const receipt = portfolioClaim?.session === connectedWallet ? portfolioClaim : null;
    const positionRows = (positions) => positions.map((position) => {
      const side = position.side.toUpperCase();
      const outcome = position.winningSide === 1 ? "YES" : "NO";
      const result = position.resolved ? ` · Resolved ${outcome}${outcome === side ? " · Winning shares" : ""}`
        : Date.now() >= position.endsAt * 1000 ? " · Awaiting resolution" : "";
      const canClaim = Number(position.claimable) > 0 && !(receipt?.signature && receipt.action === "winnings" && receipt.id === position.proposalId);
      return `<div class="prow"><div><a class="ti" href="${esc(position.path)}">${esc(position.question)}</a><div class="mt"><span class="side ${position.side}">${side}</span> ${tradeAmount(position.amount)} shares${result}</div>${position.value != null ? `<div class="mt">Estimated value ${displayMoney(position.value)}</div>` : ""}</div>
        ${canClaim ? `<button class="btn dark sm" data-portfolio-claim="${esc(position.proposalId)}" data-claim-action="winnings" ${receipt?.pending ? "disabled" : ""}>Claim ${tradeAmount(position.claimable)} mUSDC</button>` : ""}</div>`;
    }).join("");
    const block = (title, rows, empty) => `<section class="blk"><h3>${title}</h3>${rows || `<div class="empty"><p>${empty}</p></div>`}</section>`;
    const commitments = portfolio.commitments.map((commit) => {
      const result = receipt?.id === commit.id && receipt.action !== "winnings" ? receipt : null;
      const action = commit.claimed ? "" : commit.refundOpen ? "refund" : commit.launched ? "claim-lp" : "";
      const label = commit.claimed ? commit.launched ? "LP claimed" : "Refund claimed"
        : commit.refundOpen ? "Refund available" : commit.launched ? "LP shares available" : "View vault status on Launch";
      return `<div class="prow"><div><a class="ti" href="${prefix}/proposals/${encodeURIComponent(commit.id)}">${esc(commit.question)}</a>
        <div class="mt">${tradeAmount(commit.total)} mUSDC committed · ${label}</div>
        ${result ? `<div role="status">${result.signature ? `<a href="https://explorer.solana.com/tx/${encodeURIComponent(result.signature)}?cluster=devnet">${result.action === "refund" ? "View confirmed refund" : "View confirmed LP claim"}</a>` : esc(result.message)}</div>` : ""}
        </div>${action ? `<button class="btn dark sm" data-portfolio-claim="${esc(commit.id)}" data-claim-action="${action}" ${receipt?.pending ? "disabled" : ""}>${action === "refund" ? "Claim refund" : "Claim LP shares"}</button>` : ""}</div>`;
    }).join("");
    const liquidity = portfolio.liquidity.map((market) => `<div class="prow"><div>
      <a class="ti" href="${esc(market.path)}">${esc(market.question)}</a>
      <dl class="kv">
        <div><dt>LP shares</dt><dd>${displayNumber(market.shares, 6)} · ${displayNumber(market.poolSharePercent)}% of pool</dd></div>
        <div><dt>On-chain deposit basis</dt><dd>${displayMoney(market.deposited)}</dd></div>
        <div><dt>Estimated LP value</dt><dd>${displayMoney(market.currentValue)}</dd></div>
        <div><dt>Estimated LP P&amp;L</dt><dd>${market.pnl == null ? "Unavailable" : `${displaySigned(market.pnl)} mUSDC${market.pnlPercent == null ? "" : ` (${displaySigned(market.pnlPercent)}%)`}`}</dd></div>
        <div><dt>Estimated unclaimed LP proceeds</dt><dd>${displayNumber(market.accruedYes, 6)} YES · ${displayNumber(market.accruedNo, 6)} NO${market.accruedValue == null ? "" : ` · ${displayMoney(market.accruedValue)}`}</dd></div>
      </dl></div></div>`).join("");
    return heading + `<div class="psum"><div>Wallet balance<b>${tradeAmount(portfolio.balance)} mUSDC</b></div></div><button class="btn line sm" data-refresh-portfolio>Refresh portfolio</button>` +
      (portfolioError ? `<p role="status">${esc(portfolioError)}</p>` : "") +
      block("Positions", positionRows(portfolio.positions.filter((position) => !position.resolved)), "No open or pending positions in Pencils markets.") +
      block("Resolved", positionRows(portfolio.positions.filter((position) => position.resolved)), "No resolved positions.") +
      (receipt?.action === "winnings" ? `<p role="status">${receipt.signature
        ? `<a href="https://explorer.solana.com/tx/${encodeURIComponent(receipt.signature)}?cluster=devnet">View confirmed winnings claim</a>`
        : esc(receipt.message)}</p>` : "") +
      block("Launch commitments", commitments, "No liquidity commitments in Pencils vaults.") +
      block("LP positions", liquidity, "No LP shares held. Claim eligible shares under Launch commitments.") +
      `<p class="note">LP value includes estimated unclaimed proceeds. P&amp;L uses the deposit basis and excludes prior withdrawals and claims. Predict distributes swap fees to the protocol and market creator.</p></div>`;
  };

  const displayNumber = (value, digits = 2) => Number(value).toLocaleString(undefined, { maximumFractionDigits: digits });
  const displayMoney = (value) => value == null ? "Unavailable" : displayNumber(value) + " mUSDC";
  const displaySigned = (value) => value.toLocaleString(undefined, { maximumFractionDigits: 2, signDisplay: "exceptZero" });

  async function loadPortfolio() {
    const session = connectedWallet;
    if (!session || portfolioRequest?.session === session) return;
    const request = { session };
    portfolioRequest = request;
    portfolioError = "";
    if (CUR === "portfolio") rerender();
    try {
      const result = await read(prefix + "/api/v1/portfolio?wallet=" + encodeURIComponent(session.address));
      if (connectedWallet === session) portfolio = result;
    } catch (error) {
      if (connectedWallet === session) portfolioError = error.message;
    } finally {
      if (portfolioRequest === request) portfolioRequest = null;
      if (CUR === "portfolio" && connectedWallet === session) rerender();
    }
  }

  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-refresh-portfolio]")) loadPortfolio();
    const button = event.target.closest("[data-portfolio-claim]");
    if (button) claimFromPortfolio(button.dataset.portfolioClaim, button.dataset.claimAction);
  });

  async function claimFromPortfolio(id, action) {
    const session = connectedWallet;
    const commitment = portfolio?.commitments.find((commit) => commit.id === id);
    const eligible = action === "winnings"
      ? portfolio?.positions.some((position) => position.proposalId === id && Number(position.claimable) > 0)
      : commitment && !commitment.claimed &&
        (action === "refund" && commitment.refundOpen || action === "claim-lp" && commitment.launched);
    if (!session || portfolioClaim?.pending || !eligible) return;
    const claim = { session, id, action, pending: true, message: "Approve the claim in your wallet." };
    portfolioClaim = claim;
    rerender();
    try {
      claim.signature = await signFundingAction(session, id, action);
      if (connectedWallet === session) {
        if (action !== "winnings" && commitment) Object.assign(commitment, { claimed: true, refundOpen: false });
        await loadPortfolio();
      }
    } catch (error) {
      claim.message = error.message;
    } finally {
      claim.pending = false;
      if (CUR === "portfolio" && connectedWallet === session) rerender();
    }
  }
  render = function renderLiveDesign() {
    pollVault = null;
    renderHandoff();
    updateWalletLabel();
    if (isDirectMarket()) showMarketEvidence();
    if (!CUR.startsWith("p-")) return;
    const proposal = P(CUR.slice(2));
    const wrapper = document.querySelector("#app .wrap") || document.querySelector(".wrap");
    if (!proposal || !wrapper) return;
    proposalPanel(wrapper, proposal);
  };
  function proposalFromRow(row) {
    const { depth } = row;
    const ruleFields = /^YES: ([\s\S]+?)\r?\nNO: ([\s\S]+?)\r?\nDeadline: (\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}Z)?)\r?\nResolver: ([\s\S]+?)(?:\r?\nAdditional rules or disclaimer: ([\s\S]+))?$/.exec(row.rules);
    const proposal = {
      id: row.id, q: row.question, by: creatorToken(row.id) ? "you" : "community",
      live: true,
      topic: TOPICS.includes(depth.topic) ? depth.topic : "Communities", order: depth.orderUsdc, move: depth.maxMovePoints,
      p0: depth.openingYesPercent / 100, status: "proposed", commits: [], targetUsdc: depth.targetUsdc,
      fundingMinutes: depth.fundingMinutes ?? (depth.fundingHours ?? 24) * 60,
      tradingClose: depth.tradingClose ?? "",
      priceRule: depth.priceRule ?? null,
      ends: 0, created: Date.parse(row.created_at), vault: row.vault,
      yes: ruleFields?.[1] ?? row.rules, no: ruleFields?.[2] ?? "See the published resolution rules.", src: row.source,
      resolver: ruleFields?.[4] ?? "See the published resolution rules.", dl: ruleFields?.[3] ?? "",
      notes: ruleFields?.[5] ?? "",
    };
    if (row.readiness) applyProposalState(proposal, row.readiness);
    return proposal;
  }

  function applyProposalState(proposal, state) {
    proposal.status = { funding: "funding", ready: "closed", launched: "launched", expired: "failed", shortfall: "closed" }[state.status];
    if (state.refundOpen) proposal.status = "failed";
    proposal.ready = state.status === "ready";
    proposal.refundOpen = state.refundOpen;
    proposal.statusLabel = { funding: "Funding", ready: "Ready to launch", launched: "Launched",
      expired: "Expired", shortfall: "Funding closed" }[state.status];
    if (state.refundOpen && BigInt(state.committedUsdcRaw) > 0n) proposal.statusLabel += " · Refunds open";
    proposal.ends = state.commitEndTs * 1000;
    proposal.launchedAt = proposal.created;
    proposal.committedUsdc = Number(state.committedUsdcRaw) / 1e6;
    proposal.yesUsdc = Number(state.yesUsdcRaw) / 1e6;
    proposal.commitCount = state.commitCount;
  }

  async function refresh() {
    const rows = (await read(api + "?readiness=1")).filter((row) => row.depth);
    const hash = location.hash.slice(1);
    const seen = new Set(rows.map(({ id }) => id));
    if (hash === "launch") {
      const mine = Object.keys(localStorage)
        .filter((key) => key.startsWith("launch-owner:"))
        .map((key) => key.slice("launch-owner:".length))
        .filter((id) => !seen.has(id));
      const drafts = await Promise.allSettled(mine.map(readProposal));
      for (const draft of drafts) if (draft.status === "fulfilled" && draft.value.depth && !draft.value.vault) rows.push(draft.value);
    } else if (hash.startsWith("p-") && !seen.has(hash.slice(2))) {
      const row = await readProposal(hash.slice(2));
      if (row.depth) rows.push(row);
    }
    PR.splice(0, PR.length, ...rows.map(proposalFromRow));
    rerender();
  }

  async function loadDirectMarket(id) {
    const url = api + "/" + encodeURIComponent(id);
    try {
      const row = await read(url);
      if (!row.vault) throw new Error("This proposal has no confirmed vault yet.");
      const state = await read(url + "/readiness");
      if (state.status !== "launched" || !state.market) throw new Error("This market has not launched yet.");
      directMarket = { proposal: proposalFromRow(row), state };
    } catch (error) {
      directMarketError = error.message;
    }
    if (isDirectMarket()) rerender();
    if (isDirectMarket()) loadMarketEvidence(directMarket);
  }

  const tradeQuotes = new WeakMap();
  const tradeAmount = (raw) => (Number(raw) / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 6 });

  document.addEventListener("input", ({ target }) => {
    const form = target.closest("#buzz-trade");
    if (!form) return;
    tradeQuotes.delete(form);
    form.querySelector("[data-trade-unit]").textContent = form.elements.mode.value === "buy"
      ? "in mUSDC" : "in " + form.elements.side.value.toUpperCase() + " shares";
    form.querySelector("button").textContent = "Review trade";
    form.querySelector("[data-trade-message]").textContent = "";
  });

  document.addEventListener("submit", async (event) => {
    const form = event.target;
    if (form.id === "buzz-resolve") {
      event.preventDefault();
      const session = connectedWallet;
      const market = directMarket;
      if (resolutionPending || !session || !market?.state.canResolve || session.address !== market.state.resolutionAuthority) return;
      const side = form.elements.side.value;
      if (side !== "yes" && side !== "no") return;
      if (!window.confirm(`Resolve “${market.proposal.q}” as ${side.toUpperCase()}? This result is final.`)) return;
      resolutionPending = true;
      const message = form.querySelector("[data-resolution-message]");
      const button = form.querySelector("button");
      button.disabled = true;
      message.textContent = "Approve the resolution in your wallet.";
      try {
        const prepared = await read(api + "/" + encodeURIComponent(market.proposal.id) + "/resolution", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ wallet: session.address, side }),
        });
        resolutionSignature = await signDevnet(session, prepared);
        await loadDirectMarket(market.proposal.id);
      } catch (error) {
        message.textContent = error.message;
      } finally {
        resolutionPending = false;
        button.disabled = false;
      }
      return;
    }
    if (form.id !== "buzz-trade") return;
    event.preventDefault();
    const button = form.querySelector("button");
    if (button.disabled) return;
    const message = form.querySelector("[data-trade-message]");
    const request = Object.fromEntries(new FormData(form));
    const fields = form.querySelectorAll("input, select, button");
    fields.forEach((field) => { field.disabled = true; });
    try {
      const session = await connectLiveWallet();
      const prior = tradeQuotes.get(form);
      if (prior?.address === session.address && Date.now() < prior.expires) {
        tradeQuotes.delete(form);
        button.textContent = "Review trade";
        message.textContent = "Approve in your wallet and wait for devnet confirmation.";
        const signature = await signDevnet(session, prior.prepared);
        const link = document.createElement("a");
        link.href = "https://explorer.solana.com/tx/" + encodeURIComponent(signature) + "?cluster=devnet";
        link.textContent = "View confirmed trade";
        message.replaceChildren(link);
      } else {
        button.textContent = "Review trade";
        message.textContent = "Getting an on-chain quote…";
        const prepared = await read(api + "/" + encodeURIComponent(directMarket.proposal.id) + "/trade", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...request, wallet: session.address }),
        });
        tradeQuotes.set(form, { address: session.address, expires: Date.now() + 20_000, prepared });
        const unit = request.mode === "sell" ? "mUSDC" : request.side.toUpperCase() + " shares";
        message.textContent = `Estimated ${tradeAmount(prepared.quoted)} ${unit}. Minimum ${tradeAmount(prepared.minimum)} ${unit} after 1% slippage tolerance.`;
        button.textContent = "Sign trade";
      }
    } catch (error) {
      tradeQuotes.delete(form);
      message.textContent = error.message;
      button.textContent = "Review trade";
    } finally {
      fields.forEach((field) => { field.disabled = false; });
    }
  });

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
        endsAt: row.endsAt * 1000,
        yesPrice: row.yesPrice, openingYesPrice: row.openingYesPrice, winningSide: row.winningSide,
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
    const notes = draft.notes?.trim();
    const id = S.draftId;
    const headers = { "Content-Type": "application/json" };
    if (id) headers.Authorization = "Bearer " + creatorToken(id);
    const row = await read(id ? api + "/" + encodeURIComponent(id) : api, {
      method: id ? "PATCH" : "POST", headers,
      body: JSON.stringify({
        question: draft.q,
        rules: `YES: ${draft.yes}\nNO: ${draft.no}\nDeadline: ${draft.dl}:00Z\nResolver: ${draft.resolver}` +
          (notes ? "\nAdditional rules or disclaimer: " + notes : ""),
        source: draft.src, orderUsdc: draft.order, maxMovePoints: draft.move, openingYesPercent: draft.p0,
        fundingMinutes: Math.round((draft.win ?? 1) * 1440), topic: draft.topic,
        tradingClose: draft.tradingClose ? draft.tradingClose + ":00Z" : null,
        priceThresholdUsd: draft.usePrice ? plainUsdThreshold(draft.priceThresholdUsd) : null,
      }),
    });
    if (row.creatorToken) localStorage.setItem("launch-owner:" + row.id, row.creatorToken);
    PR = PR.filter((proposal) => proposal.id !== row.id);
    PR.unshift(proposalFromRow(row));
    S.draft = null;
    S.draftId = null;
    S.wstep = 1;
    go("p-" + row.id);
    toast(id ? "Draft changes saved" : "Private proposal saved");
  }

  async function editDraft(id) {
    if (!creatorToken(id)) throw new Error("Open this draft in the browser that saved it");
    const proposal = proposalFromRow(await readProposal(id));
    if (proposal.vault) throw new Error("This proposal is locked because its vault has been created");
    S.draftId = id;
    S.draft = {
      q: proposal.q, yes: proposal.yes, no: proposal.no, src: proposal.src, resolver: proposal.resolver,
      dl: proposal.dl.length === 10 ? proposal.dl + "T23:59" : proposal.dl.slice(0, 16),
      tradingClose: proposal.tradingClose.slice(0, 16),
      usePrice: !!proposal.priceRule, priceThresholdUsd: proposal.priceRule?.thresholdUsd ?? "",
      notes: proposal.notes, topic: proposal.topic, order: proposal.order, move: proposal.move,
      p0: Math.round(proposal.p0 * 100), win: proposal.fundingMinutes / 1440,
    };
    S.wstep = 1;
    go("launch-new");
  }

  let publishing = false;
  document.addEventListener("click", async (event) => {
    if (event.target.closest('a[href="#launch-new"]')) {
      S.draft = null;
      S.draftId = null;
      S.wstep = 1;
      if (CUR === "launch-new") rerender();
    }
    const edit = event.target.closest("[data-edit-draft]");
    if (edit) {
      edit.disabled = true;
      try { await editDraft(edit.dataset.editDraft); }
      catch (error) { toast(error.message); }
      finally { edit.disabled = false; }
      return;
    }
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
        const { address } = await connectLiveWallet(true);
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
    if (["launch", "markets", "funding"].includes(hash)) refresh().catch((error) => toast(error.message));
    if (hash === "portfolio") {
      if (connectedWallet) loadPortfolio();
      else restoreWalletSession();
    }
  });
  setInterval(() => {
    if (!document.hidden && isDirectMarket()) loadMarketEvidence(directMarket);
    if (!document.hidden && pollVault && CUR.startsWith("p-")) pollVault().catch(() => {});
    if (!document.hidden && ["launch", "markets", "funding"].includes(CUR)) refresh().catch(() => {});
    if (!document.hidden && (CUR === "markets" || CUR === "funding")) refreshMarkets();
  }, 20_000);
  if (proposalPath && !location.hash) history.replaceState(null, "", "#p-" + proposalPath[1]);
  else if (marketPath && !location.hash) history.replaceState(null, "", "#m-" + marketPath[1]);
  else if (!location.hash && isLaunchEntry) history.replaceState(null, "", "#launch");
  route();
  restoreWalletSession();
  window.addEventListener("load", restoreWalletSession, { once: true });
  if (marketPath) loadDirectMarket(marketPath[1]);
  refresh().catch((error) => toast(error.message));
  if (location.hash === "#markets" || location.hash === "#funding") refreshMarkets();
})();
