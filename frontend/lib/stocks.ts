import { createPublicClient, getAddress, http, isAddress, parseAbi, zeroAddress, type Address } from "viem";
import { base } from "viem/chains";
import { unstable_cache } from "next/cache";
import { BASE_CHAIN_ID, USDC, VENUES, VENUE_IDS, type VenueId } from "./stock-routes";

// Coinbase Tokenized Stocks API (docs.base.org/sdks/tokenized-stocks). Token records
// carry no chain field; /chains lists Base (8453) as the only chain.
export const STOCK_API = "https://api.coinbase.com/v1/tokenized-stocks";
// A stock is listed only when one of its USDC pools holds at least this much USDC.
const MIN_POOL_USDC = 100n * 10n ** 6n;

export type Stock = {
  address: Address; symbol: string; name: string; decimals: number; isin?: string;
  multiplier?: number; pausedFeatures: string[]; navFeed?: Address; firstMint?: string;
};
export type ListedStock = Stock & { pools: { venue: VenueId; tier: number; pool: Address; usdc: string }[] };
export type StockDirectory = { stocks: ListedStock[]; unlisted: number; total: number; blockNumber: string; checkedAt: string };

export function baseClient() {
  return createPublicClient({ chain: base, transport: http(process.env.BASE_STOCKS_RPC_URL || "https://mainnet.base.org", { timeout: 8000, retryCount: 1 }), batch: { multicall: { batchSize: 200_000 } } });
}

async function api(path: string, params: Record<string, string> = {}) {
  const url = new URL(STOCK_API + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const response = await fetch(url, { signal: AbortSignal.timeout(8000), next: { revalidate: 300 } });
  if (!response.ok) throw new Error(`Coinbase tokenized stocks API ${path || "/"} returned ${response.status}`);
  return response.json();
}

const positive = (value: unknown) => {
  const n = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

export async function loadStockRecords(): Promise<Stock[]> {
  const [chains, feeds] = await Promise.all([api("/chains"), api("/nav-feeds")]);
  if (!Array.isArray(chains.chains) || !chains.chains.some((c: { chain_id?: unknown }) => String(c?.chain_id) === String(BASE_CHAIN_ID))) {
    throw new Error("Coinbase tokenized stocks API no longer lists Base");
  }
  const navFeeds = new Map<string, Address>();
  for (const row of Array.isArray(feeds.nav_feeds) ? feeds.nav_feeds : []) {
    if (isAddress(row?.contract_address ?? "", { strict: false }) && isAddress(row?.nav_feed_address ?? "", { strict: false })) {
      navFeeds.set(row.contract_address.toLowerCase(), getAddress(row.nav_feed_address.toLowerCase()));
    }
  }
  const stocks = new Map<Address, Stock>();
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const body = await api("", { page_size: "500", include_zero_supply: "false", ...(cursor ? { page_token: cursor } : {}) });
    if (!Array.isArray(body.tokens)) throw new Error("Coinbase tokenized stocks API returned an unexpected response");
    for (const row of body.tokens) {
      if (!row || typeof row.contract_address !== "string" || !isAddress(row.contract_address, { strict: false })
        || typeof row.symbol !== "string" || typeof row.name !== "string"
        || !Number.isInteger(row.decimals) || row.decimals < 0 || row.decimals > 18) continue;
      const address = getAddress(row.contract_address.toLowerCase());
      stocks.set(address, {
        address, symbol: row.symbol, name: row.name, decimals: row.decimals,
        isin: typeof row.isin === "string" ? row.isin : undefined, multiplier: positive(row.multiplier),
        pausedFeatures: Array.isArray(row.paused_features) ? row.paused_features.filter((f: unknown) => typeof f === "string") : [],
        navFeed: navFeeds.get(address.toLowerCase()), firstMint: typeof row.first_mint_date === "string" ? row.first_mint_date : undefined,
      });
    }
    if (typeof body.next_page_token !== "string" || !body.next_page_token || body.next_page_token === cursor) break;
    cursor = body.next_page_token;
  }
  return [...stocks.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}

const slipFactory = parseAbi(["function getPool(address,address,int24) view returns (address)"]);
const uniFactory = parseAbi(["function getPool(address,address,uint24) view returns (address)"]);
const balanceAbi = parseAbi(["function balanceOf(address) view returns (uint256)"]);

// shortcut: discovery packs ~4k getPool calls into a few large eth_calls; split by venue if an RPC gas cap rejects them.
// Finds every stock/USDC pool on the supported venues and keeps stocks whose pools
// hold real USDC. Token decimals are read on chain to confirm the API record.
async function discover(): Promise<StockDirectory> {
  const records = await loadStockRecords();
  const client = baseClient();
  if (await client.getChainId() !== BASE_CHAIN_ID) throw new Error("RPC is not Base mainnet");
  const blockNumber = await client.getBlockNumber();
  const lookups = records.flatMap((s) => VENUE_IDS.flatMap((venue) => VENUES[venue].tiers.map((tier) => ({ s, venue, tier }))));
  const pools = await client.multicall({ blockNumber, allowFailure: true, contracts: lookups.map(({ s, venue, tier }) => {
    const v = VENUES[venue];
    return v.kind === "slipstream"
      ? { address: v.factory, abi: slipFactory, functionName: "getPool", args: [s.address, USDC, tier] } as const
      : { address: v.factory, abi: uniFactory, functionName: "getPool", args: [s.address, USDC, tier] } as const;
  }) });
  const found = lookups.flatMap((l, i) => {
    const r = pools[i];
    return r.status === "success" && typeof r.result === "string" && r.result !== zeroAddress ? [{ ...l, pool: r.result as Address }] : [];
  });
  const [balances, decimals] = await Promise.all([
    client.multicall({ blockNumber, allowFailure: true, contracts: found.map((f) => ({ address: USDC, abi: balanceAbi, functionName: "balanceOf", args: [f.pool] } as const)) }),
    client.multicall({ blockNumber, allowFailure: true, contracts: records.map((s) => ({ address: s.address, abi: parseAbi(["function decimals() view returns (uint8)"]), functionName: "decimals" } as const)) }),
  ]);
  const onChainDecimals = new Map(records.map((s, i) => [s.address, decimals[i].status === "success" ? Number(decimals[i].result) : undefined]));
  const byStock = new Map<Address, ListedStock>();
  found.forEach((f, i) => {
    const b = balances[i];
    if (b.status !== "success" || (b.result as bigint) < MIN_POOL_USDC) return;
    if (onChainDecimals.get(f.s.address) !== f.s.decimals) return; // API and chain disagree: do not list
    const entry = byStock.get(f.s.address) ?? { ...f.s, pools: [] };
    entry.pools.push({ venue: f.venue, tier: f.tier, pool: f.pool, usdc: (b.result as bigint).toString() });
    byStock.set(f.s.address, entry);
  });
  const stocks = [...byStock.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
  return { stocks, unlisted: records.length - stocks.length, total: records.length, blockNumber: blockNumber.toString(), checkedAt: new Date().toISOString() };
}

export const stockDirectory = unstable_cache(discover, ["base-stock-directory-v1"], { revalidate: 300 });

const SANCTIONED = new Set(["CU", "IR", "KP", "SY"]);
// Coinbase tokenized stocks are offered only outside the United States. Execution is
// withheld for U.S. and sanctioned-country visitors detected at the edge, and every
// other visitor must still confirm eligibility in the wallet panel.
export function executionRegion(country: string | null) {
  const c = (country ?? "").toUpperCase();
  if (c === "US" || c === "PR" || c === "GU" || c === "VI" || c === "AS" || c === "MP" || c === "UM") return { allowed: false, reason: "Tokenized stock execution is not available in the United States or its territories." };
  if (SANCTIONED.has(c)) return { allowed: false, reason: "Tokenized stock execution is not available in your region." };
  return { allowed: true as const, reason: undefined };
}
