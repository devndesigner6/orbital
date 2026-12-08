"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useAccount, useConfig, useConnect, useConnectors, usePublicClient, useSwitchChain } from "wagmi";
import { getWalletClient } from "wagmi/actions";
import { base } from "wagmi/chains";
import { BaseError, UserRejectedRequestError, formatUnits, type Address, type Hash } from "viem";
import {
  BASE_CHAIN_ID, FUNDING_ASSETS, VENUES, buildSwap, erc20Abi, minimumOut, receivedFromLogs, requotePath,
  transactionsFor, type FundingSymbol, type Leg, type PublicClient as RoutesClient, type RouteView,
} from "@/lib/stock-routes";

type Props = {
  stock: { address: Address; symbol: string; decimals: number };
  funding: FundingSymbol;
  amount: string;
  amountRaw: string;
  routes: RouteView[];
  quotedBlock: string;
  blocked?: string;
};
type Step = { label: string; state: "pending" | "active" | "done" | "failed"; hash?: Hash; note?: string };

const SLIPPAGE = [10, 50, 100] as const;
const QUOTE_TTL_MS = 30_000;
const explorer = (hash: string) => `https://basescan.org/tx/${hash}`;

function legFromView(l: RouteView["legs"][number]): Leg {
  return { ...l, amountIn: BigInt(l.amountIn), amountOut: BigInt(l.amountOut), gas: BigInt(l.gas) };
}

function message(error: unknown) {
  if (error instanceof BaseError && error.walk((e) => e instanceof UserRejectedRequestError)) return "You rejected the request in your wallet.";
  if (error instanceof BaseError) return error.shortMessage;
  return error instanceof Error ? error.message : "Unexpected error";
}

export function StockTrade({ stock, funding, amount, amountRaw, routes, quotedBlock, blocked }: Props) {
  const executable = routes.filter((r) => r.available && r.legs.length);
  const [routeId, setRouteId] = useState(executable[0]?.id ?? "");
  const [slippage, setSlippage] = useState<number>(50);
  const [eligible, setEligible] = useState(false);
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<string>();
  const [balance, setBalance] = useState<bigint>();
  const mounted = useSyncExternalStore(() => () => {}, () => true, () => false);

  const { address, chainId, isConnected } = useAccount();
  const { connect, isPending: connecting } = useConnect();
  const connectors = useConnectors();
  const { switchChainAsync } = useSwitchChain();
  const publicClient = usePublicClient({ chainId: BASE_CHAIN_ID });
  const config = useConfig();
  const asset = FUNDING_ASSETS[funding];
  const route = useMemo(() => executable.find((r) => r.id === routeId), [executable, routeId]);

  useEffect(() => {
    if (!address || !publicClient) return;
    let live = true;
    publicClient.readContract({ address: asset.address, abi: erc20Abi, functionName: "balanceOf", args: [address] })
      .then((b) => { if (live) setBalance(b); }).catch(() => { if (live) setBalance(undefined); });
    return () => { live = false; };
  }, [address, publicClient, asset.address, result]);

  if (blocked) return <p role="status" className="border border-white/15 p-5 text-sm text-neutral-300">{blocked} Quotes stay visible for reference only.</p>;
  if (!executable.length) return <p role="status" className="border border-white/15 p-5 text-sm text-neutral-300">No executable route at block {quotedBlock}. Try a smaller amount or another funding asset.</p>;

  const amountIn = BigInt(amountRaw);
  const shownBalance = address ? balance : undefined;
  const insufficient = shownBalance !== undefined && shownBalance < amountIn;
  const wrongChain = isConnected && chainId !== BASE_CHAIN_ID;

  async function run() {
    if (!route || !address || !publicClient) return;
    setBusy(true); setError(undefined); setResult(undefined);
    const groups = transactionsFor({ legs: route.legs.map(legFromView) });
    const plan: Step[] = groups.flatMap((g, i) => {
      const venue = VENUES[g[0].venue].label;
      const out = i === groups.length - 1 ? stock.symbol : "USDC";
      return [
        { label: `Approve ${i === 0 ? funding : "USDC"} for ${venue}`, state: "pending" as const },
        { label: `Swap on ${venue} to ${out}`, state: "pending" as const },
      ];
    });
    setSteps(plan);
    const mark = (i: number, patch: Partial<Step>) => setSteps((s) => s.map((step, j) => j === i ? { ...step, ...patch } : step));
    let stepIndex = 0;
    try {
      if (chainId !== BASE_CHAIN_ID) await switchChainAsync({ chainId: BASE_CHAIN_ID });
      // Read the signer after any chain switch so it is bound to Base.
      const signer = await getWalletClient(config, { chainId: BASE_CHAIN_ID });
      if (await publicClient.getChainId() !== BASE_CHAIN_ID) throw new Error("RPC is not Base mainnet");
      let input = amountIn;
      for (let g = 0; g < groups.length; g++) {
        const legs = groups[g];
        const tokenIn = legs[0].tokenIn;
        const router = VENUES[legs[0].venue].router;
        // Approval: exact amount for this swap only, never unlimited.
        const allowance = await publicClient.readContract({ address: tokenIn, abi: erc20Abi, functionName: "allowance", args: [address, router] });
        mark(stepIndex, { state: "active" });
        if (allowance < input) {
          const { request } = await publicClient.simulateContract({ account: address, address: tokenIn, abi: erc20Abi, functionName: "approve", args: [router, input] });
          const hash = await signer.writeContract(request);
          mark(stepIndex, { hash });
          const receipt = await publicClient.waitForTransactionReceipt({ hash });
          if (receipt.status !== "success") throw new Error("Approval reverted");
          mark(stepIndex, { state: "done" });
        } else {
          mark(stepIndex, { state: "done", note: "Existing allowance covers this amount" });
        }
        stepIndex++;

        // Fresh quote on the exact pools, then a protected swap with minimum output and deadline.
        mark(stepIndex, { state: "active" });
        // wagmi types Base explorers as optional; the runtime client is the same viem client.
        const fresh = await requotePath(publicClient as unknown as RoutesClient, legs, input);
        const minOut = minimumOut(fresh.amountOut, slippage);
        const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
        const tx = buildSwap(fresh.legs, address, input, minOut, deadline);
        await publicClient.call({ account: address, to: tx.to, data: tx.data }); // wallet simulation; reverts surface here
        const quotedAt = Date.now();
        const hash = await signer.sendTransaction({ account: address, chain: base, to: tx.to, data: tx.data });
        if (Date.now() - quotedAt > QUOTE_TTL_MS) mark(stepIndex, { note: "Signed after the quote aged; the minimum output still protects this swap." });
        mark(stepIndex, { hash });
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success") throw new Error("Swap reverted. No tokens left your wallet in this step.");
        const received = receivedFromLogs(receipt.logs, tx.tokenOut, address);
        const decimals = g === groups.length - 1 ? stock.decimals : 6;
        const sym = g === groups.length - 1 ? stock.symbol : "USDC";
        mark(stepIndex, { state: "done", note: `Received ${formatUnits(received, decimals)} ${sym} (minimum ${formatUnits(minOut, decimals)})` });
        stepIndex++;
        if (g === groups.length - 1) setResult(`${formatUnits(received, stock.decimals)} ${stock.symbol}`);
        else {
          if (received === 0n) throw new Error("Funding swap returned no USDC");
          input = received;
        }
      }
    } catch (e) {
      mark(stepIndex, { state: "failed" });
      const holding = stepIndex >= 2 && groups.length > 1 ? " Your wallet now holds the USDC from the first transaction; you can retry the stock leg with a direct USDC route." : "";
      setError(message(e) + holding);
    } finally {
      setBusy(false);
    }
  }

  const injected = connectors.find((c) => c.type === "injected") ?? connectors[0];
  const routeTx = route?.transactions ?? 1;

  return (
    <section aria-labelledby="execute-heading" className="space-y-4 border border-white/15 bg-[#0d0d0d] p-5">
      <h2 id="execute-heading" className="text-lg font-medium">Buy {stock.symbol} with {amount} {funding}</h2>
      <fieldset className="space-y-2">
        <legend className="text-sm text-neutral-300">Route</legend>
        {executable.map((r) => (
          <label key={r.id} className="flex items-start gap-3 text-sm">
            <input type="radio" name="route" value={r.id} checked={r.id === routeId} onChange={() => setRouteId(r.id)} disabled={busy} className="mt-1" />
            <span>
              {r.label} · {formatUnits(BigInt(r.amountOut), stock.decimals)} {stock.symbol} at block {quotedBlock}
              <span className="block text-neutral-400">{r.transactions === 1 ? "One atomic transaction plus an approval if needed." : "Two separate transactions. If the second fails or you reject it, you keep USDC."}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset className="flex flex-wrap items-center gap-2 text-sm">
        <legend className="mb-1 w-full text-neutral-300">Maximum slippage per swap</legend>
        {SLIPPAGE.map((bps) => (
          <button key={bps} type="button" aria-pressed={slippage === bps} disabled={busy} onClick={() => setSlippage(bps)}
            className={`border px-3 py-1 ${slippage === bps ? "border-[#afe87c] text-[#afe87c]" : "border-white/20"}`}>{bps / 100}%</button>
        ))}
      </fieldset>
      <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" checked={eligible} onChange={(e) => setEligible(e.target.checked)} disabled={busy} className="mt-1" />
        <span>I am not a U.S. person, I am not in the United States, and Coinbase tokenized stocks are available to me where I live. Tokens give economic exposure only, not shareholder voting rights.</span>
      </label>
      {mounted && !isConnected && (
        <button type="button" onClick={() => injected && connect({ connector: injected })} disabled={connecting || !injected}
          className="w-full bg-[#afe87c] px-5 py-3 text-sm font-medium text-black disabled:opacity-50">{connecting ? "Connecting…" : "Connect wallet"}</button>
      )}
      {mounted && isConnected && (
        <>
          <p className="text-sm text-neutral-400">
            {address?.slice(0, 6)}…{address?.slice(-4)} · {shownBalance === undefined ? "Balance loading" : `${formatUnits(shownBalance, asset.decimals)} ${funding}`}
            {wrongChain ? " · Wallet is on another network" : ""}
          </p>
          <button type="button" onClick={run} disabled={busy || !eligible || !route || insufficient}
            className="w-full bg-[#afe87c] px-5 py-3 text-sm font-medium text-black disabled:opacity-50">
            {busy ? "Waiting for wallet…" : insufficient ? `Insufficient ${funding}` : wrongChain ? "Switch to Base and buy" : routeTx === 1 ? "Review and buy" : "Review and start step 1 of 2"}
          </button>
        </>
      )}
      <p className="text-xs text-neutral-400">Each swap is re-quoted on the same pools right before you sign, simulated, and sent with a minimum output and a 10-minute deadline. Network fees are paid in ETH on Base.</p>
      {steps.length > 0 && (
        <ol className="space-y-1 text-sm" aria-live="polite">
          {steps.map((s, i) => (
            <li key={i}>
              <span className={s.state === "done" ? "text-[#afe87c]" : s.state === "failed" ? "text-[#F56868]" : s.state === "active" ? "text-white" : "text-neutral-500"}>
                {s.state === "done" ? "✓" : s.state === "failed" ? "✕" : s.state === "active" ? "…" : "○"} {s.label}
              </span>
              {s.hash && <> · <a className="underline" href={explorer(s.hash)} target="_blank" rel="noopener noreferrer">Basescan</a></>}
              {s.note && <span className="block text-neutral-400">{s.note}</span>}
            </li>
          ))}
        </ol>
      )}
      {error && <p role="alert" className="text-sm text-[#F56868]">{error}</p>}
      {result && <p role="status" className="text-sm text-[#afe87c]">Done. You received {result}.</p>}
    </section>
  );
}
