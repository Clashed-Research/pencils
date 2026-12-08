# Integrate Pencils Launch

Pencils Launch publishes confirmed Solana devnet markets backed by Predict’s pm-AMM. Pencils.buzz uses this market identity to show resolution rules, quote trades, and sign swaps. Integrators can list the same market in their own app and route trades to the same liquidity through the [Predict SDK](https://predict-pm-amm.dev/).

## Discover a market

Fetch the feed from your application server. Each record includes the Solana market address, Predict market ID as a string, proposal ID, and timestamps in Unix seconds.

```js
const launch = "https://pencils.buzz/launch";
const response = await fetch(`${launch}/api/v1/markets`);
if (!response.ok) throw new Error("Pencils Launch market feed unavailable");

const markets = await response.json();
for (const market of markets) {
  console.log(market.question, market.address, market.path);
}
```

| Field | Use |
| --- | --- |
| `proposalId` | Fetch the published rules and vault readiness |
| `address` | Identify the pool on Solana and use it with the Predict SDK |
| `marketId` | Link to the corresponding market in the Predict devnet app |
| `startsAt`, `endsAt` | Show the market’s on-chain trading window |
| `yesPrice`, `openingYesPrice` | Derive the current NO price as `1 - yesPrice` and compare the YES price with its opening value. Prices range from 0 to 1 or are `null` when unavailable. Use settlement fields for the resolved outcome. |
| `resolved`, `winningSide` | Show settlement state. Predict uses `0` for unresolved, `1` for YES, and `2` for NO |
| `path` | Open the market on Pencils.buzz using the relative URL |

Trading close and the published resolution deadline are separate fields. Use the readiness response for the trade state and earliest resolution time.
Creators can optionally choose an earlier UTC trading close when a later resolution deadline would exceed Predict’s 30-day trading limit. Use the market account’s `endsAt` for the confirmed trading close.

## Public reads

All paths are relative to `https://pencils.buzz/launch`.

| Endpoint | Response |
| --- | --- |
| `GET /api/v1/markets` | Confirmed markets, including their settlement status |
| `GET /api/v1/proposals?readiness=1` | Published proposals and on-chain vault state |
| `GET /api/v1/proposals/:id` | Question, rules, evidence URL, depth settings, and linked vault |
| `GET /api/v1/proposals/:id/readiness` | Funding status, depth check, market address, trading status, and resolution authority |
| `GET /api/v1/proposals/:id/evidence` | Candle status and observed close for supported Coinbase Exchange evidence links |
| `GET /api/v1/depth?orderUsdc=3&maxMovePoints=5&openingYesPercent=50` | An estimate of the liquidity needed for an opening trade |

Proposals join the public feed after a Predict vault has been confirmed and linked. The vault's on-chain minimum and the app's depth target are separate readiness checks.
Archived test proposals are omitted from discovery. Their direct proposal and vault-readiness endpoints remain available, and eligible claims remain accessible through Portfolio.

New Coinbase candle markets can specify a USD threshold before funding. The evidence response adds the threshold and calculated outcome once Coinbase publishes the exact candle. Pencils checks that outcome when preparing the creator’s settlement transaction.

## Trade from your app

Use `address` as the Predict market public key and use the collateral mint recorded on that market. Read the current market state and obtain a quote on devnet. Submit a Predict swap with the quoted minimum output and the trader’s wallet signature. Pencils.buzz prepares its own swaps by simulating them, computes a minimum output, and asks the connected wallet to sign.

Market creation, liquidity commitments, redemptions, swaps, and creator settlement use wallet-signed transactions. Pencils stores proposal metadata in SQLite and reads custody and market state from Solana.
