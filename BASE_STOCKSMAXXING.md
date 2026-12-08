# Orbital for Base Stocks Maxxing

Enter **Build New → Programmable Stock Markets** if the ORBITAL token is still unlaunched. Use **Prototype** for the stock product. If the token has launched, report its actual date and follow the form’s entry criteria for existing tokens. [Application form](https://docs.google.com/forms/d/e/1FAIpQLSeS8uKavZzuH9-vB6bq3oaOsnxTDsrcLtekLBipzW-9x2A3HQ/viewform)

> Orbital helps traders use the stablecoin they already hold to access Coinbase-issued tokenized stocks on Base. It checks an existing stock venue for a direct quote and, where an Orbital pool is available, compares it against converting through Orbital’s shared stablecoin liquidity first.

## What to show

1. Open the Stocks page and pick one supported tokenized equity. Show its issuer address, reference-price timestamp and the matching stock pool on Base. Explain the difference between the reference value and the quote.
2. Start with DAI or USDS. Compare the direct route, an existing venue’s route via USDC, and the route that uses Orbital for the funding leg. Use the same input and block, track output and network costs separately, and show unavailable routes plainly. Keep the stock itself in an equity market, with its own live price and issuer controls.
3. Demonstrate one end-to-end execution if supported. A local Base fork with real deployed asset contracts can validate the full flow without mainnet funds. Label local fork evidence as such. Base permits testnet entries, but any public stock-trading flow must satisfy the program’s geographic eligibility requirements. [Official rules](https://www.base.org/stocksmaxxing/rules)
4. Record three trade sizes, the venues and routes compared, and the difference in output. Report where Orbital helps and where it does not. Publish a usable demo link, a README explaining the change during the campaign, and a short X video tagging `@buildonbase`.

The application form displays December 5, 11:59 p.m. EST (December 6, 10:29 a.m. IST). The program page gives December 12, 11:59 p.m. UTC (December 13, 5:29 a.m. IST) for final submission. A project token is optional. [Application](https://docs.google.com/forms/d/e/1FAIpQLSeS8uKavZzuH9-vB6bq3oaOsnxTDsrcLtekLBipzW-9x2A3HQ/viewform) · [Program](https://www.base.org/stocksmaxxing)

## Current build

`/app/stocks` lists only Coinbase tokenized stocks (B20 tokens on Base) that have a stock/USDC pool holding at least $100 on Aerodrome Slipstream (both Base deployments) or Uniswap v3. 16 of 236 tokens qualified at block 67,658,494: AAPLc, AMZNc, ANTc, GOOGLc, HOODc, LLYc, METAc, MSFTc, MSTRc, MUc, NVDAc, PLTRc, SNDKc, SPCXc, TSLAc and TTWOc. The list comes from the [Coinbase Tokenized Stocks API](https://docs.base.org/sdks/tokenized-stocks/overview), and decimals are confirmed on chain. Reference values come from the Chainlink NAV feed for each token, with their update time, and are never treated as quotes.

For a stock, a funding asset (USDC, DAI or USDS) and an amount, the page quotes every route at one Base block through each venue's own quoter:

- direct pool
- the same venue via USDC, as one atomic `exactInput` multi-hop
- one venue to USDC, then another venue: two transactions, labelled as such
- Orbital to USDC, then a stock venue: disabled until a verified 8453 deployment exists

The wallet panel works as follows:

1. Confirm eligibility.
2. Switch to Base.
3. Approve the exact amount only.
4. Re-quote the same pools right before signing, simulate, and send with minimum output and a 10-minute deadline.
5. Decode the received amount from the receipt and link to Basescan.

For a two-step route, step 2 uses the USDC actually received in step 1. Execution is withheld for U.S. and sanctioned-country visitors detected by IP, when the token has paused features, and for any route priced more than 10% above a fresh reference.

## Route evidence (read-only, block 67,655,562)

Every row is a quoter `eth_call` at the same pinned Base block. Nothing here was broadcast. Full data is in `artifacts/base-route-evidence.json`, regenerated with `node --experimental-strip-types frontend/scripts/route-evidence.mts`. Premium is the execution price against the Chainlink NAV reference (NVDAc 133.98, AAPLc 349.69), treating 1 stablecoin as $1.

| Stock | Pay | Size | Best route | Out | Premium vs ref |
| --- | --- | --- | --- | --- | --- |
| NVDAc | USDC | 100 / 1k / 10k | Uniswap v3 direct (0.3%) | 0.7427 / 7.4185 / 73.3157 | +47 / +59 / +178 bps |
| NVDAc | DAI | 100 / 1k / 10k | Uniswap v3 DAI→USDC→NVDAc, 1 tx | 0.7419 / 7.4099 / 73.2120 | +59 / +71 / +193 bps |
| NVDAc | USDS | 100 | Aerodrome (initial) → Uniswap, 2 tx | 0.7426 | +49 bps |
| NVDAc | USDS | 1k / 10k | Aerodrome (initial) → Uniswap, 2 tx | 3.0319 / 3.0319 | +14,613 / +236,126 bps (blocked) |
| AAPLc | USDC | 100 / 1k / 10k | Aerodrome direct / Uniswap / Uniswap | 0.2862 / 2.8560 / 27.9256 | −7 / +13 / +240 bps |
| AAPLc | DAI | 100 / 1k / 10k | Uniswap→Aerodrome 2 tx / Uniswap 1 tx / Uniswap 1 tx | 0.2859 / 2.8527 / 27.8981 | +4 / +24 / +250 bps |
| AAPLc | USDS | 1k | Aerodrome (initial) → Uniswap, 2 tx | 1.1674 | +14,497 bps (blocked) |

USDC and DAI funding works up to $10k at under 2.5% over reference. USDS funding breaks above about $100 because Base's USDS/USDC pools hold under $2.5k combined. That is the gap the Orbital stablecoin pool is built for, and it is not live yet: no Orbital route is quoted, and no savings are claimed. Network fees were about 0.000001 to 0.00001 ETH per route (L2 gas plus the L1 data-fee upper bound).

## What is not proven yet

- No Orbital hook on Base mainnet. Deploying it needs a controlled deployer keystore, ETH for gas and USDC/USDS/DAI seed capital; see `orbitalHook/BASE_MAINNET.md`.
- No wallet purchase has been broadcast from the UI. Stock tokens are B20 precompiles (bytecode `0xef`), so Anvil forks cannot execute them; end-to-end proof needs one small mainnet purchase from an eligible wallet.
- Geographic handling is an IP check plus self-attestation. A legal review is required before promoting public stock trading.
