import type { Metadata } from "next";
import { headers } from "next/headers";
import { formatUnits } from "viem";
import { DEPLOYMENTS } from "@/lib/crosschain";
import { baseClient, executionRegion, stockDirectory } from "@/lib/stocks";
import {
  FUNDING_ASSETS, VENUES, executionPrice, isFundingSymbol, parseAmount, premiumBps, quoteStockRoutes, routeFeeWei, routeView,
  type FundingSymbol, type Quote,
} from "@/lib/stock-routes";
import { StockTrade } from "@/components/app/stocks/StockTrade";

export const metadata: Metadata = {
  title: "Tokenized stocks on Base | Orbital",
  description: "Fund Coinbase tokenized stock purchases on Base from USDC, DAI or USDS. Compare executable routes across Aerodrome and Uniswap at one block.",
};

const MAX_PREMIUM_BPS = 1_000;
const inputStyle = "mt-1 w-full border border-white/20 bg-[#121212] px-3 py-3 text-sm text-white";
const one = (value: string | string[] | undefined) => typeof value === "string" ? value : undefined;
const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: n < 1 ? 4 : 2 }).format(n);
const utc = (seconds: number) => new Date(seconds * 1000).toLocaleString("en-GB", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" }) + " UTC";
const age = (s: number) => s < 3600 ? `${Math.round(s / 60)} min` : s < 172800 ? `${(s / 3600).toFixed(1)} h` : `${Math.round(s / 86400)} days`;
const scan = (kind: "address" | "block", v: string) => `https://basescan.org/${kind}/${v}`;

export default async function StocksPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const region = executionRegion((await headers()).get("x-vercel-ip-country"));
  const directory = await stockDirectory().catch(() => null);
  const chosen = one(query.stock)?.toLowerCase();
  const stock = directory?.stocks.find((s) => s.address.toLowerCase() === chosen);
  const fundingParam = one(query.funding);
  const symbol: FundingSymbol = isFundingSymbol(fundingParam) ? fundingParam : "USDC";
  const funding = FUNDING_ASSETS[symbol];
  const input = (one(query.amount) ?? "100").slice(0, 26);
  const amount = parseAmount(input, funding.decimals);
  const orbital = DEPLOYMENTS[8453];
  let quote: Quote | null | undefined;
  if (stock && amount) {
    quote = await quoteStockRoutes(baseClient(), {
      stock: stock.address, funding, amountIn: amount, navFeed: stock.navFeed,
      orbital: orbital ? { orbitalHook: orbital.orbitalHook, quoter: orbital.quoter } : undefined,
    }).catch(() => null);
  }
  const paused = stock?.pausedFeatures.length ? `${stock.symbol} has paused features (${stock.pausedFeatures.join(", ")}). Execution is disabled.` : undefined;
  const ref = quote?.reference;
  // Withhold execution when a route pays more than 10% over a fresh reference: thin pools, not a market price.
  if (quote && ref && !ref.stale && stock && amount) for (const r of quote.routes) {
    const p = r.available ? executionPrice(amount, funding.decimals, r.amountOut, stock.decimals) : undefined;
    if (p && premiumBps(p, ref.price) > MAX_PREMIUM_BPS) Object.assign(r, { available: false, reason: `Price is ${(premiumBps(p, ref.price) / 100).toFixed(1)}% above the reference value; liquidity is too thin for this size` });
  }
  const best = quote?.routes.find((r) => r.available);

  return (
    <section className="mx-auto w-full max-w-4xl py-14 sm:py-20">
      <p className="mb-3 font-mono text-xs uppercase tracking-widest text-[#afe87c]">Base mainnet · chain 8453</p>
      <h1 className="text-4xl tracking-tight sm:text-5xl">Tokenized stocks</h1>
      <p className="mt-3 max-w-2xl text-neutral-300">
        Fund a Coinbase tokenized stock purchase from USDC, DAI or USDS. Orbital compares every executable route across Aerodrome Slipstream and Uniswap v3 at one Base block, then executes the one you pick with minimum-output protection. The stock itself always trades in an existing stock pool.
      </p>

      {!directory ? (
        <p role="status" className="mt-10 border border-white/15 p-5">Coinbase stock listings or Base pool data are unavailable right now. Refresh to try again.</p>
      ) : (
        <>
          <form action="/app/stocks" method="get" className="mt-8 grid gap-4 border border-white/15 bg-[#0d0d0d] p-5 sm:grid-cols-4">
            <label className="text-sm sm:col-span-2">Tokenized stock
              <select name="stock" defaultValue={stock?.address ?? ""} required className={inputStyle}>
                <option value="" disabled>Choose a stock</option>
                {directory.stocks.map((s) => <option key={s.address} value={s.address}>{s.symbol} · {s.name}</option>)}
              </select>
            </label>
            <label className="text-sm">Pay with
              <select name="funding" defaultValue={symbol} className={inputStyle}>
                {Object.keys(FUNDING_ASSETS).map((t) => <option key={t}>{t}</option>)}
              </select>
            </label>
            <label className="text-sm">Amount
              <input name="amount" defaultValue={input} inputMode="decimal" maxLength={26} required aria-describedby="amount-help" className={inputStyle} />
            </label>
            <button className="bg-[#afe87c] px-5 py-3 text-sm font-medium text-black sm:col-span-4">Compare routes</button>
            <p id="amount-help" className="text-xs text-neutral-400 sm:col-span-4">
              {directory.stocks.length} of {directory.total} Coinbase stock tokens have a USDC pool holding at least $100 on these venues (checked at block {directory.blockNumber}). The other {directory.unlisted} are not listed because no executable pool exists.
            </p>
          </form>

          {chosen && !stock && <p role="status" className="mt-4">That token is not in the list of stocks with live Base liquidity.</p>}
          {stock && !amount && <p role="status" className="mt-4">Enter a positive amount up to 1,000,000 within {funding.decimals} decimal places.</p>}
        </>
      )}

      {stock && (
        <div className="mt-8 space-y-5">
          <div className="border border-white/15 p-5">
            <h2 className="text-xl"><a className="underline underline-offset-4" href={scan("address", stock.address)} target="_blank" rel="noopener noreferrer">{stock.name} ({stock.symbol})</a></h2>
            <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm text-neutral-300 sm:grid-cols-2">
              <div><dt className="inline text-neutral-500">Issuer </dt><dd className="inline">Coinbase Onchain SPV Ltd (ADGM), B20 token</dd></div>
              {stock.isin && <div><dt className="inline text-neutral-500">Underlying ISIN </dt><dd className="inline">{stock.isin}</dd></div>}
              <div><dt className="inline text-neutral-500">Token decimals </dt><dd className="inline">{stock.decimals} (confirmed on chain)</dd></div>
              {stock.multiplier !== undefined && <div><dt className="inline text-neutral-500">Shares per token </dt><dd className="inline">{stock.multiplier}</dd></div>}
            </dl>
            <p className="mt-3 text-sm">
              {ref ? <>Reference value {usd(ref.price)} per token from the <a className="underline" href={scan("address", ref.feed)} target="_blank" rel="noopener noreferrer">Chainlink NAV feed</a>, updated {utc(ref.updatedAt)} ({age(ref.ageSeconds)} before the quote block).{ref.stale && " This value is stale; do not rely on it."}</>
                : "No on-chain reference value is published for this token."}
            </p>
            <p className="text-sm text-neutral-400">A reference value is not a price you can trade at. Only the venue quotes below are executable.</p>
          </div>

          {quote === null && <p role="status" className="border border-white/15 p-5">Base quoting failed. No route is shown rather than a guess. Try again.</p>}
          {quote && (
            <>
              <div className="overflow-x-auto border border-white/15">
                <table className="w-full min-w-[720px] text-left text-sm">
                  <caption className="p-4 text-left text-neutral-300">
                    {input} {symbol} into {stock.symbol}, all routes simulated at Base block <a className="underline" href={scan("block", quote.blockNumber.toString())} target="_blank" rel="noopener noreferrer">{quote.blockNumber.toString()}</a> ({utc(quote.blockTimestamp)}).
                  </caption>
                  <thead className="border-y border-white/15 text-neutral-400">
                    <tr><th className="p-3 font-normal">Route</th><th className="p-3 font-normal">You receive</th><th className="p-3 font-normal">Price per token</th><th className="p-3 font-normal">vs reference</th><th className="p-3 font-normal">Pool fees</th><th className="p-3 font-normal">Network fee (est.)</th></tr>
                  </thead>
                  <tbody>
                    {quote.routes.map((r) => {
                      const price = r.available ? executionPrice(amount!, funding.decimals, r.amountOut, stock.decimals) : undefined;
                      const fee = r.available && quote.network ? routeFeeWei(r, quote.network) : undefined;
                      return (
                        <tr key={r.id} className="border-b border-white/10 align-top">
                          <th scope="row" className="p-3 font-normal">
                            {r.label}{r === best && <span className="ml-2 text-[#afe87c]">best output</span>}
                            <span className="block text-xs text-neutral-400">{r.kind === "two-step" || r.kind === "orbital" ? "2 transactions" : "1 atomic transaction"}</span>
                            {r.legs.map((l) => <a key={l.pool + l.tokenIn} className="mr-2 text-xs underline text-neutral-400" href={scan("address", l.pool)} target="_blank" rel="noopener noreferrer">{VENUES[l.venue].label} {VENUES[l.venue].kind === "slipstream" ? `tick ${l.tier}` : `${l.tier / 10_000}%`} pool</a>)}
                          </th>
                          {r.available ? <>
                            <td className="p-3">{formatUnits(r.amountOut, stock.decimals)} {stock.symbol}</td>
                            <td className="p-3">{price ? usd(price) : "—"}</td>
                            <td className={`p-3 ${price && ref && premiumBps(price, ref.price) > 300 ? "text-[#F56868]" : ""}`}>{price && ref && !ref.stale ? `${premiumBps(price, ref.price) > 0 ? "+" : ""}${premiumBps(price, ref.price)} bps` : "—"}</td>
                            <td className="p-3">{r.legs.map((l) => `${l.feePips / 10_000}%`).join(" + ")}</td>
                            <td className="p-3">{fee !== undefined ? <>{Number(formatUnits(fee, 18)).toFixed(7)} ETH{quote.network?.ethUsd ? <span className="block text-xs text-neutral-400">≈ {usd(Number(formatUnits(fee, 18)) * quote.network.ethUsd)}</span> : null}</> : "—"}</td>
                          </> : <td colSpan={5} className="p-3 text-neutral-400">Unavailable: {r.reason}</td>}
                        </tr>
                      );
                    })}
                    {!quote.routes.length && <tr><td colSpan={6} className="p-3 text-neutral-400">No pool on these venues quotes this pair at this block.</td></tr>}
                  </tbody>
                </table>
              </div>
              <p className="text-xs text-neutral-400">
                Price per token treats one unit of {symbol} as $1. Pool fees are included in the output. Network fee estimates use quoter gas, current Base gas price and the L1 data-fee upper bound, and exclude approvals. Quotes move with every block; the wallet step re-quotes before you sign.
              </p>
              <StockTrade
                stock={{ address: stock.address, symbol: stock.symbol, decimals: stock.decimals }}
                funding={symbol} amount={input} amountRaw={amount!.toString()} quotedBlock={quote.blockNumber.toString()}
                routes={quote.routes.map(routeView)} blocked={region.reason ?? paused}
              />
            </>
          )}
        </div>
      )}

      <div className="mt-10 space-y-2 text-xs text-neutral-400">
        <p>Coinbase tokenized stocks are available only to persons in eligible jurisdictions outside the United States. They are certificates giving economic exposure to shares held by Coinbase Onchain SPV Ltd and do not carry shareholder voting rights. Nothing here is investment advice or an offer of securities.</p>
        <p>Orbital is not affiliated with Coinbase, Aerodrome or Uniswap. Swaps execute directly against their public contracts from your wallet.</p>
      </div>
    </section>
  );
}
