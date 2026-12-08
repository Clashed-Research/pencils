# Pencils Launch by Clashed

Pencils Launch helps creators open prediction markets with enough liquidity for their intended opening trades. A creator sets a depth target and a funding window. Backers commit liquidity to a Predict vault. Once a funded market launches on Solana, Pencils.buzz and other integrating apps can list that same market and use its pool for trading.

## Built during the hackathon

Clashed built the Solana launch flow during the hackathon, including the pm-AMM depth calculator, Predict commitment-vault integration, public market feed, and the trading, portfolio, and creator resolution screens on Pencils.buzz. The earlier NEAR Testnet project predates this work and is being sunset.

## Why Predict’s pm-AMM

The creator can define opening depth as a concrete trade size and maximum price move. Pencils uses Predict’s pricing math to estimate the collateral needed for both sides, then checks the target again at the actual backer split. The funded vault opens a pool against which traders can execute immediately. The same pool serves Pencils.buzz and other apps through the public market address.

## Resolution and devnet evidence

The published rules specify the source and deadline before funding. The wallet that creates the vault is the on-chain market authority and can sign settlement once trading has closed and the published deadline has passed. For structured Coinbase threshold markets, Pencils checks the specified candle and prepares settlement only for the matching outcome. The creator wallet retains on-chain settlement authority.

The submission runs on Solana devnet with test funds. The ZEC example had 130 mUSDC in opening commitments, a confirmed market launch, a verified post-launch swap, and a confirmed LP claim. These are devnet integration results. The BTC example gives judges a separate market to inspect and trade while its trading window is open.

## Review the live build

- [Pencils Launch](https://pencils.buzz/launch/) for proposal creation, vault funding, and launch readiness.
- [Pencils.buzz](https://pencils.buzz/#markets) for listed markets and direct trading through Predict.
- [BTC/USD market](https://pencils.buzz/solana/market/462f57e5-77b5-4843-8bf5-50a1eff879aa) and its [Predict market account on Solana devnet](https://explorer.solana.com/address/BjEmWoZ2pUUtMqLHdCkFhfJGrS9zwmJokRTZacNduEZu?cluster=devnet).
- [Pitch video](https://pencils.buzz/demovideo/#pitch) for the problem, product, and audience.
- [Technical demo](https://pencils.buzz/demovideo/#technical) for the vault, trading, and API walkthrough.
- [Confirmed ZEC launch](https://pencils.buzz/solana/market/1c3d4c63-b25b-49ff-8a94-74d92287ceb5) and the [Solana devnet market account](https://explorer.solana.com/address/7gq2WzXVs64zVwydjYQftXMmiPFrfpDeCfxsYmKKeYbz?cluster=devnet).
- [Confirmed launch transaction](https://explorer.solana.com/tx/42ysBjcc2hVFpaDJcmeZHWfBYxzRCd5jZQ4ddh4UcasAxbZrs5s9XD2td7MG5Q6trBndDi3p9G3cZmcCqrg7pqTG?cluster=devnet) and a [confirmed post-launch swap](https://explorer.solana.com/tx/489h4JVsjihu6Z9rfcmgEnv1FmXenmcUUiAKW3GNNRWCeyFzPje5GiZT5rToHDTRLe9doRQYDvEKorxsyFukorw3?cluster=devnet).
- [Confirmed LP claim](https://explorer.solana.com/tx/cCFMFnYuNsagW4cmPNYUGzgw7SKuCRCUwa3YVgmzQXrirdEmxMtPfqxW5daq6XhwUoJ38hiuhFHNTeg1pM31xNo?cluster=devnet).
- [Public market feed](https://pencils.buzz/launch/api/v1/markets) and [integration guide](SOLANA.md) for developers.

## Reviewer walkthrough

1. Open Launch and save a private proposal with a question, evidence, rules, a UTC deadline, and an opening-depth goal.
2. Confirm the vault with a Solana devnet wallet, then open the proposal from the Funding tab. Backers can pool mUSDC during the funding window.
3. When funding ends, inspect the on-chain minimum and the depth estimate at the actual split. A ready proposal can be launched with a wallet signature. An eligible failed launch can be refunded by its backers.
4. Open the confirmed market on Pencils.buzz. Active market cards show YES and NO prices and movement since opening. Traders sign Predict swaps from the market page. After the applicable deadline, the creator wallet can publish the final outcome.
5. Open [Portfolio](https://pencils.buzz/#portfolio) to redeem winning shares after settlement, see outcome holdings, claim eligible refunds or LP shares, and review estimated LP returns.

Devnet SOL pays transaction fees. Predict mUSDC supplies the devnet collateral. The confirmed ZEC example can be read without a wallet. Check the live market feed for a market with trading still open.
