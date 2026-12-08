// Executable stock routes on Base mainnet. Everything here reads real pools at a
// single block through each venue's own quoter; nothing turns a reference price
// into a quote. Shared by the server page (initial table) and the wallet client
// (fresh re-quote immediately before signing). Imports only viem so it runs in
// Node tests without the Next.js toolchain.
import {
  encodeFunctionData, encodePacked, getAddress, isAddress, parseAbi, zeroAddress,
  type Address, type Hex, type PublicClient as AnyClient, type Transport,
} from "viem";
import { base } from "viem/chains";

// Base chain formatters (deposit transactions) make the client type chain-specific.
export type PublicClient = AnyClient<Transport, typeof base>;

export const BASE_CHAIN_ID = 8453;
export const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
export const FUNDING_ASSETS = {
  USDC: { symbol: "USDC", address: USDC, decimals: 6 },
  DAI: { symbol: "DAI", address: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", decimals: 18 },
  USDS: { symbol: "USDS", address: "0x820C137fa70C8691f0e44Dc420a5e53c168921Dc", decimals: 18 },
} as const;
export type FundingSymbol = keyof typeof FUNDING_ASSETS;
export type FundingAsset = (typeof FUNDING_ASSETS)[FundingSymbol];

export type VenueKind = "slipstream" | "uniswap-v3";
export type VenueId = "aerodrome" | "aerodrome-initial" | "uniswap-v3";
export type Venue = { id: VenueId; label: string; kind: VenueKind; factory: Address; quoter: Address; router: Address; tiers: readonly number[] };

// Router <-> factory pairing was checked on chain: each router's factory() returns
// the factory listed here (Aerodrome README "Gauges V3" and "Initial" groups,
// Uniswap v3 Base deployments).
export const VENUES: Record<VenueId, Venue> = {
  aerodrome: {
    id: "aerodrome", label: "Aerodrome Slipstream", kind: "slipstream",
    factory: "0xf8f2eB4940CFE7d13603DDDD87f123820Fc061Ef", quoter: "0x514c8B5f54112481E28028F1166Bd78501089259",
    router: "0x698Cb2b6dd822994581fEa6eA4Fc755d1363A92F", tiers: [1, 10, 50, 80, 100, 150, 200, 500, 2000],
  },
  "aerodrome-initial": {
    id: "aerodrome-initial", label: "Aerodrome Slipstream (initial)", kind: "slipstream",
    factory: "0x5e7BB104d84c7CB9B682AaC2F3d509f5F406809A", quoter: "0x254cF9E1E6e233aa1AC962CB9B05b2cfeAaE15b0",
    router: "0xBE6D8f0d05cC4be24d5167a3eF062215bE6D18a5", tiers: [1, 50, 100, 200, 2000],
  },
  "uniswap-v3": {
    id: "uniswap-v3", label: "Uniswap v3", kind: "uniswap-v3",
    factory: "0x33128a8fC17869897dcE68Ed026d694621f6FDfD", quoter: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a",
    router: "0x2626664c2603336E57B271c5C0b26F421741e481", tiers: [100, 500, 3000, 10000],
  },
};
export const VENUE_IDS = Object.keys(VENUES) as VenueId[];

export const ETH_USD_FEED = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70" as const;
const GAS_ORACLE = "0x420000000000000000000000000000000000000F" as const;
// Approximate signed size of a router call, used only for the L1 data fee upper bound.
const TX_BYTES = 600n;
const TX_BASE_GAS = 60_000n;

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
const slipFactoryAbi = parseAbi(["function getPool(address tokenA, address tokenB, int24 tickSpacing) view returns (address)"]);
const uniFactoryAbi = parseAbi(["function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)"]);
const poolFeeAbi = parseAbi(["function fee() view returns (uint24)"]);
const slipQuoterAbi = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, int24 tickSpacing, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);
const uniQuoterAbi = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);
export const slipRouterAbi = parseAbi([
  "function exactInput((bytes path, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
]);
export const uniRouterAbi = parseAbi([
  "function exactInput((bytes path, address recipient, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
]);
const feedAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function decimals() view returns (uint8)",
]);
const gasOracleAbi = parseAbi(["function getL1FeeUpperBound(uint256 unsignedTxSize) view returns (uint256)"]);
const v4QuoterAbi = parseAbi([
  "function quoteExactInputSingle(((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData) params) returns (uint256 amountOut,uint256 gasEstimate)",
]);

export type Leg = {
  venue: VenueId; pool: Address; tier: number; feePips: number;
  tokenIn: Address; tokenOut: Address; amountIn: bigint; amountOut: bigint; gas: bigint;
};
export type Route = {
  id: string; label: string; kind: "direct" | "atomic" | "two-step" | "orbital";
  legs: Leg[]; amountOut: bigint; gas: bigint; transactions: number;
  available: boolean; reason?: string;
};
export type Reference = { price: number; updatedAt: number; feed: Address; ageSeconds: number; stale: boolean };
export type Quote = {
  blockNumber: bigint; blockTimestamp: number; routes: Route[];
  reference?: Reference; network?: { gasPrice: bigint; l1FeeWei: bigint; ethUsd?: number };
};
export type OrbitalBase = { orbitalHook: Address; quoter: Address };

export function sameAddress(a: string, b: string) {
  return a.toLowerCase() === b.toLowerCase();
}

// Uniswap v3 and Slipstream both pack 20-byte tokens around a 3-byte tier
// (fee pips for Uniswap, tickSpacing for Slipstream).
export function encodePath(kind: VenueKind, legs: Pick<Leg, "tokenIn" | "tokenOut" | "tier">[]): Hex {
  if (!legs.length) throw new Error("Empty route");
  const types: string[] = ["address"];
  const values: (string | number)[] = [legs[0].tokenIn];
  for (let i = 0; i < legs.length; i++) {
    if (i > 0 && !sameAddress(legs[i - 1].tokenOut, legs[i].tokenIn)) throw new Error("Route legs are not contiguous");
    types.push(kind === "slipstream" ? "int24" : "uint24", "address");
    values.push(legs[i].tier, legs[i].tokenOut);
  }
  return encodePacked(types, values);
}

export function minimumOut(amount: bigint, slippageBps: number) {
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 500) throw new Error("Slippage must be 0.01% to 5%");
  return (amount * BigInt(10_000 - slippageBps)) / 10_000n;
}

// One signed call for a run of legs on a single venue: an exactInput multi-hop with
// a deadline. Uniswap's SwapRouter02 takes its deadline through multicall.
export function buildSwap(legs: Leg[], recipient: Address, amountIn: bigint, amountOutMinimum: bigint, deadline: bigint) {
  const venue = VENUES[legs[0].venue];
  if (legs.some((leg) => leg.venue !== venue.id)) throw new Error("A single transaction must stay on one venue");
  const path = encodePath(venue.kind, legs);
  const data = venue.kind === "slipstream"
    ? encodeFunctionData({ abi: slipRouterAbi, functionName: "exactInput", args: [{ path, recipient, deadline, amountIn, amountOutMinimum }] })
    : encodeFunctionData({ abi: uniRouterAbi, functionName: "multicall", args: [deadline, [
      encodeFunctionData({ abi: uniRouterAbi, functionName: "exactInput", args: [{ path, recipient, amountIn, amountOutMinimum }] }),
    ]] });
  return { to: venue.router, data, tokenIn: legs[0].tokenIn, tokenOut: legs[legs.length - 1].tokenOut };
}

// Split a route into signed transactions: consecutive legs on the same venue share one.
export function transactionsFor(route: Pick<Route, "legs">): Leg[][] {
  const groups: Leg[][] = [];
  for (const leg of route.legs) {
    const last = groups[groups.length - 1];
    if (last && last[0].venue === leg.venue) last.push(leg); else groups.push([leg]);
  }
  return groups;
}

// Amount the recipient actually received of `token` in a receipt, from ERC-20 Transfer logs.
export function receivedFromLogs(logs: readonly { address: string; topics: readonly string[]; data: string }[], token: string, recipient: string) {
  const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  let total = 0n;
  for (const log of logs) {
    if (!sameAddress(log.address, token) || log.topics[0] !== TRANSFER || log.topics.length < 3) continue;
    if (!sameAddress(`0x${log.topics[2].slice(26)}`, recipient)) continue;
    total += BigInt(log.data);
  }
  return total;
}

type Pool = { venue: VenueId; tier: number; pool: Address; tokenIn: Address; tokenOut: Address };
type Pair = { tokenIn: Address; tokenOut: Address };

// One multicall finds every pool for every requested pair on every venue and tier.
async function findPools(client: PublicClient, blockNumber: bigint, pairs: Pair[]): Promise<Pool[]> {
  const candidates = pairs.flatMap((pair) => VENUE_IDS.flatMap((venue) => VENUES[venue].tiers.map((tier) => ({ ...pair, venue, tier }))));
  const results = await client.multicall({ blockNumber, allowFailure: true, contracts: candidates.map(({ venue, tier, tokenIn, tokenOut }) => {
    const v = VENUES[venue];
    return v.kind === "slipstream"
      ? { address: v.factory, abi: slipFactoryAbi, functionName: "getPool", args: [tokenIn, tokenOut, tier] } as const
      : { address: v.factory, abi: uniFactoryAbi, functionName: "getPool", args: [tokenIn, tokenOut, tier] } as const;
  }) });
  return candidates.flatMap((c, i) => {
    const r = results[i];
    return r.status === "success" && typeof r.result === "string" && r.result !== zeroAddress ? [{ ...c, pool: r.result as Address }] : [];
  });
}

// Quotes many (pool, amount) pairs in one Multicall3 eth_call. Both quoters return
// normally (they catch the swap callback revert internally), so each sub-call either
// returns a quote or fails on its own, e.g. for empty liquidity.
async function quoteMany(client: PublicClient, blockNumber: bigint, requests: { pool: Pool; amountIn: bigint }[]): Promise<(Leg | undefined)[]> {
  if (!requests.length) return [];
  const calls = requests.flatMap(({ pool: p, amountIn }) => {
    const v = VENUES[p.venue];
    const quote = v.kind === "slipstream"
      ? { address: v.quoter, abi: slipQuoterAbi, functionName: "quoteExactInputSingle", args: [{ tokenIn: p.tokenIn, tokenOut: p.tokenOut, amountIn, tickSpacing: p.tier, sqrtPriceLimitX96: 0n }] }
      : { address: v.quoter, abi: uniQuoterAbi, functionName: "quoteExactInputSingle", args: [{ tokenIn: p.tokenIn, tokenOut: p.tokenOut, amountIn, fee: p.tier, sqrtPriceLimitX96: 0n }] };
    return [quote, { address: p.pool, abi: poolFeeAbi, functionName: "fee" }];
  });
  // The quoters are non-view functions; Multicall3 executes them inside eth_call.
  const results = await client.multicall({ blockNumber, allowFailure: true, contracts: calls as never[] }) as { status: string; result?: unknown }[];
  return requests.map(({ pool: p, amountIn }, i) => {
    const q = results[2 * i], fee = results[2 * i + 1];
    if (q.status !== "success" || fee.status !== "success") return undefined;
    const [amountOut, , , gas] = q.result as readonly [bigint, bigint, number, bigint];
    return amountOut > 0n ? { venue: p.venue, pool: p.pool, tier: p.tier, feePips: Number(fee.result), tokenIn: p.tokenIn, tokenOut: p.tokenOut, amountIn, amountOut, gas } : undefined;
  });
}

// Best executable single-pool leg per venue for one pair and amount.
function bestPerVenue(legs: (Leg | undefined)[]) {
  const best = new Map<VenueId, Leg>();
  for (const leg of legs) if (leg && leg.amountOut > (best.get(leg.venue)?.amountOut ?? 0n)) best.set(leg.venue, leg);
  return best;
}

export async function readReference(client: PublicClient, feed: Address, blockNumber: bigint, now: number): Promise<Reference | undefined> {
  try {
    const [round, decimals] = await Promise.all([
      client.readContract({ address: feed, abi: feedAbi, functionName: "latestRoundData", blockNumber }),
      client.readContract({ address: feed, abi: feedAbi, functionName: "decimals", blockNumber }),
    ]);
    const answer = round[1];
    const updatedAt = Number(round[3]);
    if (answer <= 0n || updatedAt <= 0) return undefined;
    const ageSeconds = Math.max(0, now - updatedAt);
    // Feeds hold their last value outside market hours; past ~3 days it is not a usable reference.
    return { price: Number(answer) / 10 ** decimals, updatedAt, feed, ageSeconds, stale: ageSeconds > 72 * 3600 };
  } catch {
    return undefined;
  }
}

const venueLabel = (id: VenueId) => VENUES[id].label;

export async function quoteStockRoutes(client: PublicClient, opts: {
  stock: Address; funding: FundingAsset; amountIn: bigint; navFeed?: Address; orbital?: OrbitalBase; blockNumber?: bigint;
}): Promise<Quote> {
  const [chainId, block] = await Promise.all([client.getChainId(), client.getBlock(opts.blockNumber ? { blockNumber: opts.blockNumber } : {})]);
  if (chainId !== BASE_CHAIN_ID) throw new Error("Stock quotes require Base mainnet (8453)");
  const blockNumber = block.number;
  const now = Number(block.timestamp);
  const stock = getAddress(opts.stock);
  const funding = opts.funding.address as Address;
  const isUsdc = sameAddress(funding, USDC);
  const side = Promise.all([
    opts.navFeed ? readReference(client, opts.navFeed, blockNumber, now) : Promise.resolve(undefined),
    networkCost(client, blockNumber),
  ]);

  const pools = await findPools(client, blockNumber, isUsdc
    ? [{ tokenIn: funding, tokenOut: stock }]
    : [{ tokenIn: funding, tokenOut: stock }, { tokenIn: USDC, tokenOut: stock }, { tokenIn: funding, tokenOut: USDC }]);
  const of = (tokenIn: Address, tokenOut: Address) => pools.filter((p) => sameAddress(p.tokenIn, tokenIn) && sameAddress(p.tokenOut, tokenOut));
  const directPools = of(funding, stock), fundingPools = isUsdc ? [] : of(funding, USDC), stockPools = isUsdc ? [] : of(USDC, stock);

  const [orbitalFunding, firstQuotes] = await Promise.all([
    !isUsdc && opts.orbital ? quoteOrbitalFunding(client, blockNumber, opts.orbital, funding, opts.amountIn) : Promise.resolve(undefined),
    quoteMany(client, blockNumber, [...directPools, ...fundingPools].map((pool) => ({ pool, amountIn: opts.amountIn }))),
  ]);
  const direct = bestPerVenue(firstQuotes.slice(0, directPools.length));
  const fundingBest = bestPerVenue(firstQuotes.slice(directPools.length));

  const routes: Route[] = [];
  for (const v of VENUE_IDS) {
    const leg = direct.get(v);
    if (leg) routes.push({ id: `direct:${v}`, label: `${venueLabel(v)} direct`, kind: "direct", legs: [leg], amountOut: leg.amountOut, gas: leg.gas, transactions: 1, available: true });
    else if (directPools.some((p) => p.venue === v)) routes.push({ id: `direct:${v}`, label: `${venueLabel(v)} direct`, kind: "direct", legs: [], amountOut: 0n, gas: 0n, transactions: 1, available: false, reason: "Pool exists but returned no executable quote" });
  }

  if (!isUsdc) {
    const usdcAmounts = [...fundingBest.values()].map((l) => l.amountOut);
    if (orbitalFunding) usdcAmounts.push(orbitalFunding.usdc);
    const secondRequests = usdcAmounts.flatMap((amountIn) => stockPools.map((pool) => ({ pool, amountIn })));
    const secondQuotes = await quoteMany(client, blockNumber, secondRequests);
    const stockBest = (amountIn: bigint) => bestPerVenue(secondQuotes.filter((q, i) => q && secondRequests[i].amountIn === amountIn));

    for (const [fv, first] of fundingBest) {
      for (const [sv, second] of stockBest(first.amountOut)) {
        const atomic = fv === sv;
        routes.push({
          id: `${fv}>${sv}`, kind: atomic ? "atomic" : "two-step",
          label: atomic ? `${venueLabel(fv)} via USDC` : `${venueLabel(fv)} to USDC, then ${venueLabel(sv)}`,
          legs: [first, second], amountOut: second.amountOut, gas: first.gas + second.gas, transactions: atomic ? 1 : 2, available: true,
        });
      }
    }
    if (orbitalFunding) {
      const second = [...stockBest(orbitalFunding.usdc).values()].reduce<Leg | undefined>((b, q) => q.amountOut > (b?.amountOut ?? 0n) ? q : b, undefined);
      if (second) routes.push({ id: "orbital", label: `Orbital to USDC, then ${venueLabel(second.venue)}`, kind: "orbital",
        legs: [second], amountOut: second.amountOut, gas: orbitalFunding.gas + second.gas, transactions: 2,
        available: false, reason: "Orbital funding quote shown for comparison; wallet execution opens after a verified Base pool" });
    } else {
      routes.push({ id: "orbital", label: "Orbital to USDC, then stock venue", kind: "orbital", legs: [], amountOut: 0n, gas: 0n, transactions: 2,
        available: false, reason: opts.orbital ? "Orbital pool returned no quote" : "No Orbital pool is deployed on Base mainnet yet" });
    }
  }
  routes.sort((a, b) => Number(b.available) - Number(a.available) || (b.amountOut > a.amountOut ? 1 : b.amountOut < a.amountOut ? -1 : 0));
  const [reference, network] = await side;
  return { blockNumber, blockTimestamp: now, routes, reference, network };
}

async function quoteOrbitalFunding(client: PublicClient, blockNumber: bigint, orbital: OrbitalBase, funding: Address, amountIn: bigint) {
  const zeroForOne = funding.toLowerCase() < USDC.toLowerCase();
  const [currency0, currency1] = zeroForOne ? [funding, USDC] : [USDC, funding];
  try {
    const { result: [usdc, gas] } = await client.simulateContract({ address: orbital.quoter, abi: v4QuoterAbi, functionName: "quoteExactInputSingle", blockNumber,
      args: [{ poolKey: { currency0, currency1, fee: 0, tickSpacing: 1, hooks: orbital.orbitalHook }, zeroForOne, exactAmount: amountIn, hookData: "0x" }] });
    return usdc > 0n ? { usdc, gas } : undefined;
  } catch {
    return undefined;
  }
}

async function networkCost(client: PublicClient, blockNumber: bigint) {
  try {
    const [gasPrice, l1FeeWei, eth] = await Promise.all([
      client.getGasPrice(),
      client.readContract({ address: GAS_ORACLE, abi: gasOracleAbi, functionName: "getL1FeeUpperBound", args: [TX_BYTES], blockNumber }),
      client.readContract({ address: ETH_USD_FEED, abi: feedAbi, functionName: "latestRoundData", blockNumber }).catch(() => undefined),
    ]);
    return { gasPrice, l1FeeWei, ethUsd: eth && eth[1] > 0n ? Number(eth[1]) / 1e8 : undefined };
  } catch {
    return undefined;
  }
}

// Estimated wallet cost of a route in wei: quoter gas per leg plus a fixed per-
// transaction overhead at the current gas price, plus the L1 data fee upper bound per
// transaction. Approvals are extra and shown separately by the wallet.
export function routeFeeWei(route: Route, network: NonNullable<Quote["network"]>) {
  const txs = BigInt(route.transactions);
  return (route.gas + TX_BASE_GAS * txs) * network.gasPrice + network.l1FeeWei * txs;
}

// Amounts are raw; returns USD per whole stock token, treating one stablecoin as $1.
export function executionPrice(amountIn: bigint, inDecimals: number, amountOut: bigint, outDecimals: number) {
  if (amountOut === 0n) return undefined;
  return (Number(amountIn) / 10 ** inDecimals) / (Number(amountOut) / 10 ** outDecimals);
}

export function premiumBps(price: number, reference: number) {
  return Math.round(((price - reference) / reference) * 10_000);
}

export function parseAmount(value: string, decimals: number): bigint | undefined {
  if (!/^\d{1,7}(\.\d{1,18})?$/.test(value)) return undefined;
  const [whole, frac = ""] = value.split(".");
  if (frac.length > decimals) return undefined;
  const raw = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
  return raw > 0n && raw <= 1_000_000n * 10n ** BigInt(decimals) ? raw : undefined;
}

export function isFundingSymbol(value: unknown): value is FundingSymbol {
  return value === "USDC" || value === "DAI" || value === "USDS";
}

export function checkedAddress(value: unknown): Address | undefined {
  return typeof value === "string" && isAddress(value, { strict: false }) ? getAddress(value.toLowerCase()) : undefined;
}

// Fresh quote along a fixed path (same pools and tiers) immediately before signing.
export async function requotePath(client: PublicClient, legs: Pick<Leg, "venue" | "pool" | "tier" | "tokenIn" | "tokenOut">[], amountIn: bigint) {
  const blockNumber = await client.getBlockNumber();
  let amount = amountIn;
  const fresh: Leg[] = [];
  for (const leg of legs) {
    const [q] = await quoteMany(client, blockNumber, [{ pool: { venue: leg.venue, tier: leg.tier, pool: leg.pool, tokenIn: leg.tokenIn, tokenOut: leg.tokenOut }, amountIn: amount }]);
    if (!q) throw new Error(`${VENUES[leg.venue].label} no longer quotes this leg`);
    fresh.push(q);
    amount = q.amountOut;
  }
  return { blockNumber, legs: fresh, amountOut: amount };
}

// JSON-safe route for passing from the server page to the wallet client.
export type RouteView = Omit<Route, "legs" | "amountOut" | "gas"> & {
  amountOut: string; gas: string;
  legs: (Omit<Leg, "amountIn" | "amountOut" | "gas"> & { amountIn: string; amountOut: string; gas: string })[];
};
export function routeView(route: Route): RouteView {
  return { ...route, amountOut: route.amountOut.toString(), gas: route.gas.toString(),
    legs: route.legs.map((l) => ({ ...l, amountIn: l.amountIn.toString(), amountOut: l.amountOut.toString(), gas: l.gas.toString() })) };
}
