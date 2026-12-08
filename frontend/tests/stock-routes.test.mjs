import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData, encodeAbiParameters, pad } from "viem";
import {
  encodePath, minimumOut, buildSwap, transactionsFor, receivedFromLogs, parseAmount, executionPrice, premiumBps,
  routeFeeWei, VENUES, USDC, FUNDING_ASSETS, slipRouterAbi, uniRouterAbi,
} from "../lib/stock-routes.ts";

const NVDA = "0xb20000000000000000000078ee7ce2fE4908108C";
const DAI = FUNDING_ASSETS.DAI.address;
const leg = (venue, tokenIn, tokenOut, tier) => ({ venue, pool: "0x0000000000000000000000000000000000000001", tier, feePips: tier, tokenIn, tokenOut, amountIn: 1n, amountOut: 1n, gas: 1n });

test("paths pack token, 3-byte tier, token for both venue kinds", () => {
  const path = encodePath("uniswap-v3", [leg("uniswap-v3", DAI, USDC, 100), leg("uniswap-v3", USDC, NVDA, 3000)]);
  assert.equal((path.length - 2) / 2, 20 + 3 + 20 + 3 + 20);
  assert.equal(path.slice(42, 48), "000064");
  assert.equal(path.slice(88, 94), "000bb8");
  const slip = encodePath("slipstream", [leg("aerodrome", USDC, NVDA, 10)]);
  assert.equal(slip.slice(42, 48), "00000a");
  assert.throws(() => encodePath("slipstream", [leg("aerodrome", DAI, USDC, 1), leg("aerodrome", DAI, NVDA, 10)]), /contiguous/);
});

test("minimum output applies slippage and rejects unsafe settings", () => {
  assert.equal(minimumOut(10_000n, 50), 9_950n);
  assert.throws(() => minimumOut(1n, 0));
  assert.throws(() => minimumOut(1n, 900));
});

test("Uniswap swaps carry a deadline through multicall; Slipstream inline", () => {
  const recipient = "0x00000000000000000000000000000000000000aa";
  const uni = buildSwap([leg("uniswap-v3", DAI, USDC, 100), leg("uniswap-v3", USDC, NVDA, 3000)], recipient, 5n, 4n, 99n);
  assert.equal(uni.to, VENUES["uniswap-v3"].router);
  const outer = decodeFunctionData({ abi: uniRouterAbi, data: uni.data });
  assert.equal(outer.functionName, "multicall");
  assert.equal(outer.args[0], 99n);
  const inner = decodeFunctionData({ abi: uniRouterAbi, data: outer.args[1][0] });
  assert.equal(inner.args[0].amountOutMinimum, 4n);
  assert.equal(inner.args[0].recipient.toLowerCase(), recipient);
  const slip = buildSwap([leg("aerodrome", USDC, NVDA, 10)], recipient, 5n, 4n, 99n);
  assert.equal(slip.to, VENUES.aerodrome.router);
  const d = decodeFunctionData({ abi: slipRouterAbi, data: slip.data });
  assert.equal(d.args[0].deadline, 99n);
  assert.equal(slip.tokenOut, NVDA);
  assert.throws(() => buildSwap([leg("aerodrome", DAI, USDC, 1), leg("uniswap-v3", USDC, NVDA, 3000)], recipient, 1n, 1n, 1n), /one venue/);
});

test("routes split into one transaction per venue run", () => {
  assert.equal(transactionsFor({ legs: [leg("uniswap-v3", DAI, USDC, 100), leg("uniswap-v3", USDC, NVDA, 3000)] }).length, 1);
  assert.equal(transactionsFor({ legs: [leg("uniswap-v3", DAI, USDC, 100), leg("aerodrome", USDC, NVDA, 10)] }).length, 2);
});

test("received amount comes only from Transfer logs of the right token to the recipient", () => {
  const me = "0x00000000000000000000000000000000000000aa";
  const T = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const log = (address, to, v) => ({ address, topics: [T, pad("0x01"), pad(to)], data: encodeAbiParameters([{ type: "uint256" }], [v]) });
  assert.equal(receivedFromLogs([log(NVDA, me, 7n), log(NVDA, "0x00000000000000000000000000000000000000bb", 9n), log(USDC, me, 3n)], NVDA, me), 7n);
});

test("amount parsing respects decimals and bounds", () => {
  assert.equal(parseAmount("100", 6), 100_000_000n);
  assert.equal(parseAmount("0.000001", 6), 1n);
  assert.equal(parseAmount("0.0000001", 6), undefined);
  assert.equal(parseAmount("0", 18), undefined);
  assert.equal(parseAmount("-1", 18), undefined);
  assert.equal(parseAmount("1e3", 18), undefined);
});

test("execution price and premium against reference", () => {
  const p = executionPrice(1_000_000_000n, 6, 744_182_179n, 8);
  assert.ok(Math.abs(p - 134.3757) < 0.001);
  assert.equal(premiumBps(134.3757, 133.98446147), 29);
  assert.equal(executionPrice(1n, 6, 0n, 8), undefined);
});

test("network fee counts each transaction's overhead and L1 fee", () => {
  const net = { gasPrice: 10n, l1FeeWei: 1000n };
  assert.equal(routeFeeWei({ gas: 100n, transactions: 1 }, net), (100n + 60_000n) * 10n + 1000n);
  assert.equal(routeFeeWei({ gas: 100n, transactions: 2 }, net), (100n + 120_000n) * 10n + 2000n);
});
