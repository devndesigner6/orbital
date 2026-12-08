// Route evidence: quotes every route for several stocks, funding assets and sizes at ONE
// pinned Base block via each venue's quoter (eth_call). Read-only; nothing is broadcast.
// node --experimental-strip-types scripts/route-evidence.mts > ../artifacts/base-route-evidence.json
import { createPublicClient, http, formatUnits } from "viem";
import { base } from "viem/chains";
import { quoteStockRoutes, FUNDING_ASSETS, routeFeeWei, parseAmount, executionPrice, premiumBps } from "../lib/stock-routes.ts";

const client = createPublicClient({ chain: base, transport: http(process.env.BASE_STOCKS_RPC_URL || "https://mainnet.base.org", { timeout: 60_000 }), batch: { multicall: { batchSize: 200_000 } } });
const STOCKS = [
  { symbol: "NVDAc", address: "0xb20000000000000000000078ee7ce2fE4908108C", feed: "0x04689a41629776563E6822F76f2e57D148d28513" },
  { symbol: "AAPLc", address: "0xb200000000000000000000C2e324d24d7eEcd1fb", feed: "0x787f13dEa48Db0897CbCDD985de77809D837F988" },
] as const;
const blockNumber = await client.getBlockNumber();
const rows = [];
for (const s of STOCKS) for (const sym of ["USDC", "DAI", "USDS"] as const) for (const size of ["100", "1000", "10000"]) {
  const f = FUNDING_ASSETS[sym];
  const amountIn = parseAmount(size, f.decimals)!;
  const q = await quoteStockRoutes(client, { stock: s.address, funding: f, amountIn, navFeed: s.feed, blockNumber });
  for (const r of q.routes) {
    const price = r.available ? executionPrice(amountIn, f.decimals, r.amountOut, 8) : undefined;
    rows.push({
      stock: s.symbol, funding: sym, size, route: r.label, transactions: r.transactions, available: r.available, reason: r.reason,
      out: r.available ? formatUnits(r.amountOut, 8) : null, pricePerToken: price ?? null,
      reference: q.reference?.price ?? null, premiumBps: price && q.reference ? premiumBps(price, q.reference.price) : null,
      poolFees: r.legs.map((l) => l.feePips / 1e6), pools: r.legs.map((l) => `${l.venue}:${l.tier}:${l.pool}`),
      networkFeeEth: r.available && q.network ? formatUnits(routeFeeWei(r, q.network), 18) : null,
    });
  }
  process.stderr.write(".");
}
console.log(JSON.stringify({ chainId: 8453, blockNumber: blockNumber.toString(), method: "eth_call quoter simulation at one pinned block; not executed", rows }, null, 1));
