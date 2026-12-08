// Probe: quote every route for one stock at one Base block and print timings.
// node --experimental-strip-types scripts/quote-probe.mts <stock> <USDC|DAI|USDS> <amount> [navFeed]
import { createPublicClient, custom, http, formatUnits } from "viem";
import { base } from "viem/chains";
import { quoteStockRoutes, FUNDING_ASSETS, routeFeeWei, parseAmount } from "../lib/stock-routes.ts";
const inner = http(process.env.BASE_STOCKS_RPC_URL || "https://mainnet.base.org", { timeout: 60_000 })({ chain: base });
const client = createPublicClient({ chain: base, transport: custom({ async request(args) {
  const t = Date.now(); try { return await inner.request(args); } finally { if (process.env.TRACE) console.error(args.method, Date.now() - t, "ms"); }
} }) });
const [stock, sym, amt, feed] = process.argv.slice(2);
const f = FUNDING_ASSETS[sym as keyof typeof FUNDING_ASSETS];
const t0 = Date.now();
const q = await quoteStockRoutes(client, { stock: stock as `0x${string}`, funding: f, amountIn: parseAmount(amt, f.decimals)!, navFeed: feed as `0x${string}` | undefined });
console.log(JSON.stringify({ ms: Date.now() - t0, block: q.blockNumber.toString(), reference: q.reference, network: q.network && { ...q.network, gasPrice: q.network.gasPrice.toString(), l1FeeWei: q.network.l1FeeWei.toString() } }));
for (const r of q.routes) console.log(r.id, r.available, formatUnits(r.amountOut, 8), r.gas, r.reason ?? "", r.legs.map(l => `${l.venue}:${l.tier}:${l.feePips}:${l.pool}`).join(" "), q.network && r.available ? formatUnits(routeFeeWei(r, q.network), 18) : "");
