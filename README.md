# Pencils Launch

**Market creation and liquidity infrastructure for prediction markets on Solana.** Pencils Launch gives creators a way to set opening depth targets, pool backer liquidity, and launch funded markets through Predict’s pm-AMM. Pencils.buzz is the first trading app built on Launch. Other apps can discover and list the same confirmed markets through the public API.

[Create a proposal](https://pencils.buzz/launch/) · [Browse markets](https://pencils.buzz/#markets) · [Watch the pitch](https://pencils.buzz/demovideo/#pitch) · [Watch the technical demo](https://pencils.buzz/demovideo/#technical) · [Read the integration guide](SOLANA.md)

## How it works

1. **Create.** Save a private proposal with resolution criteria, an evidence source, a UTC deadline, and optional additional rules. Confirm the Predict vault with your wallet to publish the proposal for funding.
2. **Fund.** Backers commit devnet mUSDC to the vault. Creators set a depth target based on the effect a typical trade should have on the opening price. At funding close, Launch checks Predict’s minimum and recalculates depth using the actual commitment split.
3. **Launch and list.** Once the readiness checks pass, a wallet signs the launch transaction. The confirmed market is exposed through the listing API and can open on Pencils.buzz.
4. **Trade and resolve.** Market cards show the live YES and NO prices and movement since launch. Traders sign Predict swaps directly from Pencils.buzz. After trading closes and the published deadline passes, the creator wallet signs settlement. For a structured Coinbase threshold market, Pencils checks the observed candle against the locked threshold.
5. **Claim from Portfolio.** Traders can redeem winning shares after settlement. Backers can claim eligible refunds or LP shares and review their estimated LP value and returns.

The hosted app runs on **Solana devnet** and uses test funds. Review a [confirmed launch on Pencils.buzz](https://pencils.buzz/solana/market/1c3d4c63-b25b-49ff-8a94-74d92287ceb5) and its [on-chain market account](https://explorer.solana.com/address/7gq2WzXVs64zVwydjYQftXMmiPFrfpDeCfxsYmKKeYbz?cluster=devnet).

## Run locally

Use Node.js 22.13 or newer.

```sh
npm ci
npm start
npm test
```

Open [Pencils locally](http://127.0.0.1:8788). The default start command loads the public devnet mint from `launch-devnet.env`. Set `LAUNCH_DB` to use a separate SQLite file.

| Source | Purpose |
| --- | --- |
| [launch/server.mjs](launch/server.mjs) | Proposal storage, creator access, and the public API |
| [launch/predict.mjs](launch/predict.mjs) | Predict account reads and wallet-signable transactions |
| [launch/depth.mjs](launch/depth.mjs) | Opening-depth estimates and readiness checks |
| [launch/handoff.html](launch/handoff.html), [launch/design.js](launch/design.js) | Pencils Launch and Pencils.buzz interfaces |
| [SOLANA.md](SOLANA.md), [SUBMISSION.md](SUBMISSION.md) | Integration guide and reviewer walkthrough |

## NEAR Testnet archive

The earlier NEAR Testnet project is being sunset. Its source and [archival documentation](legacy/near/README.md) live under `legacy/near/`.
