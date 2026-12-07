# Pencils Launch by Clashed

Pencils Launch helps creators and communities fund prediction markets before
they open. Creators specify a question and opening trade-depth goal. Backers
pool test USDC in a Predict commitment vault. Once a funded market confirms on
Solana, Pencils.buzz or any integrating app can list the same market.

## Demo

Open [Pencils Launch](https://pencils.buzz/launch/) and select **New proposal**.
Publish a question with explicit YES and NO rules, a deadline, a named resolver,
and a verifiable source. The depth estimate uses Predict's pm-AMM math to
estimate the opening liquidity needed for the chosen trade size and maximum price
move. It is an estimate for the specified opening odds.

On the proposal's devnet funding page, use Phantom to create the vault and backers
can commit mock USDC. After the window closes, Pencils checks Predict's minimum
and re-estimates depth using the actual commitment split. A user can then sign
the launch. The Markets feed reads confirmed launches, and the market page
hands off trading to Predict's devnet interface.

Your wallet needs devnet SOL for fees and account creation, plus mock USDC for
commitments or trades. A liquidity commitment can become an LP position. A trader
buys a YES or NO token after launch. The browser demo uses test funds, and the
trade-depth requirement is enforced by Pencils when preparing the launch.

## Integrate

Read confirmed launches from the public feed and display them in your own
market list. Use the Solana address to identify the pool or the numeric
`marketId` to link to Predict's devnet trading page.

```js
const response = await fetch("https://pencils.buzz/launch/api/v1/markets");
if (!response.ok) throw new Error("Pencils Launch feed unavailable");
const markets = await response.json();
```

The feed includes `proposalId`, `question`, `network`, `address`, `marketId`,
`startsAt`, `endsAt`, `resolved`, `winningSide`, and `path`. Fetch from
your app's server. The same API also exposes `GET /api/v1/proposals`,
`GET /api/v1/proposals/:id`, and `GET /api/v1/proposals/:id/readiness` under
the `https://pencils.buzz/launch` base path.

## Run locally

Use Node 24 and install from the lockfile. The mint in `launch-devnet.env` is
public test-network configuration. There are no wallet secrets in the app.

```sh
npm ci
node --env-file=launch-devnet.env launch/server.mjs
npm test
```

The app listens on `http://127.0.0.1:8788`. Set `LAUNCH_DB` for a dedicated
SQLite path. The pre-existing NEAR app runs separately with `npm start`.

## Submission scope

The hackathon work is Pencils Launch and its Solana Devnet integration in
Pencils.buzz. The NEAR Testnet app predates this submission. The deployed
proposal flow and listing API are available for review. A funded launch and
first trade are not presented here as confirmed traction.
