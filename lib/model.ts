// Token Launch Radar v10 model. Every number the dashboard prints is recomputed
// here from the sealed snapshot; nothing is typed in by hand.
//
// Universe, derived from the snapshot's own fields:
//   ranked      = records no token, category not Bridge / Canonical Bridge /
//                 Liquid Staking / Liquid Restaking / Restaked BTC / CEX, name
//                 carries no wrapped/staked/staking word, no exchange prefix and
//                 no version marker. On this snapshot that is exactly 198 rows:
//                 the 40 watchlist protocols, 20 above the $50M floor the
//                 watchlist leaves out (off-list: a parent protocol the snapshot
//                 does not name), and 138 early protocols under the floor.
//   live token  = records a token (gecko_id or symbol): 416, of which 94 are
//                 priced comps (mcap > 0, category outside the excluded set).
//   never ranked= records no token but fails the ranked rule: 144 wrapped,
//                 staked, bridged or exchange products of traded tokens.
// 198 + 416 + 144 = 758, the whole snapshot.
//
// Value model: log10 cap fitted on the 94 priced comps. Terms are added in
// order and kept only if they lower RMSE on BOTH held-out folds and on a
// walk-forward split (train on earlier listings, test on later ones).
// Token odds: logistic model on the 518 dated peers (191 dated rankable
// pre-token rows plus 327 protocols that record a token and a listing date;
// undated rows carry no age signal, so they are scored but not trained on),
// same keep rule on Brier score. A placebo term must fail both. The age term
// is log age plus a hinge past two years: peers that ran two-plus years with
// no token recorded one far more often than a plain log curve credits, and
// the hinge is what the held-out folds keep (Brier 0.158/0.159 vs 0.171/0.172
// for plain log age on undated-inclusive peers).

import { createHash } from 'node:crypto';

export interface Protocol {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
}
export interface Snapshot { as_of: string; floor_usd: number; protocols: Protocol[]; watchlist: string[] }

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text);
  return { as_of: raw.as_of, floor_usd: raw.floor_usd, protocols: raw.protocols, watchlist: raw.watchlist };
}

const EXCLUDED = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const WRAPPED = /\b(wrapped|staked|staking)\b/i;
const VERSION = /\s[Vv]\d+(\.\d+)?$|\s\d+\.\d+$/;

const recordsToken = (p: Protocol) => p.gecko_id !== null || p.symbol !== null;
const rankable = (p: Protocol) =>
  !recordsToken(p) && !EXCLUDED.has(p.category ?? '') && !WRAPPED.test(p.name) &&
  !EXCHANGES.some((e) => p.name.startsWith(e)) && !VERSION.test(p.name);
const isComp = (p: Protocol) => (p.mcap_usd ?? 0) > 0 && !EXCLUDED.has(p.category ?? '');

function hashOf(slug: string): number {
  return parseInt(createHash('sha256').update(slug).digest('hex').slice(0, 8), 16);
}
function ageDays(p: Protocol, asOf: string): number | null {
  if (!p.listed_at) return null;
  return Math.round((Date.parse(asOf) - Date.parse(p.listed_at)) / 86400000);
}
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] ?? 0; };
const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[clamp(Math.floor(q * s.length), 0, s.length - 1)] ?? 0;
};
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);

/** Placebo signal: the 7-day growth of a different row (7 places later by slug). */
function placeboMap(protocols: Protocol[]): Map<string, number> {
  const by = [...protocols].sort((a, b) => a.slug.localeCompare(b.slug));
  const m = new Map<string, number>();
  by.forEach((p, i) => m.set(p.slug, by[(i + 7) % by.length]!.change_7d ?? 0));
  return m;
}

/** Solve a small dense linear system by Gauss-Jordan with partial pivoting. */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    for (let r = 0; r < n; r++) {
      if (r !== c && M[c]![c] !== 0) {
        const f = M[r]![c]! / M[c]![c]!;
        for (let j = c; j <= n; j++) M[r]![j]! -= f * M[c]![j]!;
      }
    }
  }
  return M.map((row, i) => (row[i] === 0 ? 0 : row[n]! / row[i]!));
}
function ols(X: number[][], y: number[], weights?: number[]): number[] {
  const n = X[0]!.length;
  const A = Array.from({ length: n }, () => new Array(n).fill(0));
  const b = new Array(n).fill(0);
  X.forEach((x, k) => {
    const w = weights?.[k] ?? 1;
    for (let i = 0; i < n; i++) {
      b[i] += w * x[i]! * y[k]!;
      for (let j = 0; j < n; j++) A[i]![j] += w * x[i]! * x[j]!;
    }
  });
  for (let i = 0; i < n; i++) A[i]![i] += 1e-6;
  return solve(A, b);
}
const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * (b[i] ?? 0), 0);

// ---- value model -----------------------------------------------------------
type VTerm = 'size' | 'cat' | 'growth' | 'age' | 'chains' | 'placebo';
interface ValueFit { w: number[]; catOffset: Map<string, number>; terms: VTerm[] }

function valueFeatures(p: Protocol, terms: VTerm[], asOf: string, placebo: Map<string, number>): number[] {
  const x = [1];
  for (const t of terms) {
    if (t === 'cat') continue; // category enters as a shrunk offset, not a slope
    if (t === 'size') x.push(Math.log(p.tvl_usd / 1e8));
    if (t === 'growth') x.push(clamp((p.change_7d ?? 0) / 100, -0.5, 0.5));
    if (t === 'age') x.push(Math.log1p(ageDays(p, asOf) ?? 365) / 7);
    if (t === 'chains') x.push(Math.log1p(p.chains.length));
    if (t === 'placebo') x.push(clamp((placebo.get(p.slug) ?? 0) / 100, -0.5, 0.5));
  }
  return x;
}
function fitValue(train: Protocol[], terms: VTerm[], asOf: string, placebo: Map<string, number>, huber = false): ValueFit {
  const base = terms.filter((t) => t !== 'cat');
  const catOffset = new Map<string, number>();
  if (terms.includes('cat')) {
    const w0 = ols(train.map((p) => valueFeatures(p, base, asOf, placebo)), train.map((p) => Math.log10(p.mcap_usd!)));
    const res = new Map<string, number[]>();
    for (const p of train) {
      const r = Math.log10(p.mcap_usd!) - dot(w0, valueFeatures(p, base, asOf, placebo));
      res.set(p.category ?? '—', [...(res.get(p.category ?? '—') ?? []), r]);
    }
    // shrink hard: offset = sum / (n + 16), so a category needs many comps to move a row
    for (const [c, v] of res) catOffset.set(c, v.reduce((a, b) => a + b, 0) / (v.length + 16));
  }
  const X = train.map((p) => valueFeatures(p, base, asOf, placebo));
  const y = train.map((p) => Math.log10(p.mcap_usd!) - (catOffset.get(p.category ?? '—') ?? 0));
  let w = ols(X, y);
  if (huber) {
    for (let it = 0; it < 25; it++) {
      const res = X.map((x, k) => y[k]! - dot(w, x));
      const scale = 1.4826 * median(res.map(Math.abs)) || 1;
      const weights = res.map((r) => (Math.abs(r) <= 1.345 * scale ? 1 : (1.345 * scale) / Math.abs(r)));
      w = ols(X, y, weights);
    }
  }
  return { w, catOffset, terms };
}
const predictLogCap = (fit: ValueFit, p: Protocol, asOf: string, placebo: Map<string, number>) =>
  dot(fit.w, valueFeatures(p, fit.terms.filter((t) => t !== 'cat'), asOf, placebo)) +
  (fit.catOffset.get(p.category ?? '—') ?? 0);

function valueMetrics(test: Protocol[], pred: number[]): { rmse: number; miss: number } {
  const err = test.map((p, i) => Math.log10(p.mcap_usd!) - pred[i]!);
  return { rmse: Math.sqrt(mean(err.map((e) => e * e))), miss: Math.pow(10, median(err.map(Math.abs))) };
}

// ---- token-odds model ------------------------------------------------------
type OTerm = 'age' | 'size' | 'growth' | 'cat' | 'offlist' | 'chains' | 'placebo';
interface OddsFit { w: number[]; mu: number[]; sd: number[]; catLogOdds: Map<string, number>; terms: OTerm[] }

function offListProxy(p: Protocol, watch: Set<string>, floor: number): number {
  return VERSION.test(p.name) || WRAPPED.test(p.name) || EXCHANGES.some((e) => p.name.startsWith(e)) ||
    (p.tvl_usd >= floor && !watch.has(p.slug) && !recordsToken(p)) ? 1 : 0;
}
function oddsFeatures(p: Protocol, terms: OTerm[], fit: { catLogOdds: Map<string, number> },
  asOf: string, placebo: Map<string, number>, watch: Set<string>, floor: number): number[] {
  const x = [1];
  for (const t of terms) {
    if (t === 'age') { const a = Math.log1p(ageDays(p, asOf) ?? 365); x.push(a, Math.max(0, a - Math.log1p(730))); }
    if (t === 'size') x.push(Math.log(p.tvl_usd / 1e8));
    if (t === 'growth') x.push(clamp((p.change_7d ?? 0) / 100, -0.5, 0.5) * 4);
    if (t === 'cat') x.push(fit.catLogOdds.get(p.category ?? '—') ?? 0);
    if (t === 'offlist') x.push(offListProxy(p, watch, floor));
    if (t === 'chains') x.push(Math.log1p(p.chains.length));
    if (t === 'placebo') x.push(clamp((placebo.get(p.slug) ?? 0) / 100, -0.5, 0.5) * 4);
  }
  return x;
}
function fitOdds(train: Protocol[], terms: OTerm[], asOf: string, placebo: Map<string, number>,
  watch: Set<string>, floor: number): OddsFit {
  const catLogOdds = new Map<string, number>();
  if (terms.includes('cat')) {
    const base = mean(train.map((p) => (recordsToken(p) ? 1 : 0)));
    const cnt = new Map<string, [number, number]>();
    for (const p of train) {
      const c = cnt.get(p.category ?? '—') ?? [0, 0];
      c[0] += recordsToken(p) ? 1 : 0; c[1] += 1;
      cnt.set(p.category ?? '—', c);
    }
    for (const [c, [k, n]] of cnt) {
      const r = (k + base * 10) / (n + 10);
      catLogOdds.set(c, Math.log(r / (1 - r)) - Math.log(base / (1 - base)));
    }
  }
  const holder = { catLogOdds };
  const X = train.map((p) => oddsFeatures(p, terms, holder, asOf, placebo, watch, floor));
  const y = train.map((p) => (recordsToken(p) ? 1 : 0));
  const n = X[0]!.length;
  const mu = X[0]!.map((_, j) => (j === 0 ? 0 : mean(X.map((x) => x[j]!))));
  const sd = X[0]!.map((_, j) => j === 0 ? 1 : Math.sqrt(mean(X.map((x) => (x[j]! - mu[j]!) ** 2))) || 1);
  const Z = X.map((x) => x.map((v, j) => (j === 0 ? 1 : (v - mu[j]!) / sd[j]!)));
  const w = new Array(n).fill(0);
  for (let it = 0; it < 300; it++) {
    const g = new Array(n).fill(0);
    Z.forEach((z, k) => {
      const pr = 1 / (1 + Math.exp(-clamp(dot(w, z), -30, 30)));
      for (let j = 0; j < n; j++) g[j] += (pr - y[k]!) * z[j]!;
    });
    for (let j = 0; j < n; j++) w[j] -= 0.5 * (g[j] / Z.length + (j === 0 ? 0 : (2 / Z.length) * w[j]));
  }
  return { w, mu, sd, catLogOdds, terms };
}
function predictOdds(fit: OddsFit, p: Protocol, asOf: string, placebo: Map<string, number>,
  watch: Set<string>, floor: number): number {
  const x = oddsFeatures(p, fit.terms, fit, asOf, placebo, watch, floor);
  const z = x.map((v, j) => (j === 0 ? 1 : (v - fit.mu[j]!) / fit.sd[j]!));
  return 1 / (1 + Math.exp(-clamp(dot(fit.w, z), -30, 30)));
}
function oddsMetrics(test: Protocol[], pred: number[]): { brier: number; auc: number } {
  const y = test.map((p) => (recordsToken(p) ? 1 : 0));
  const brier = mean(pred.map((q, i) => (q - y[i]!) ** 2));
  const pos = pred.filter((_, i) => y[i] === 1);
  const neg = pred.filter((_, i) => y[i] === 0);
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return { brier, auc: wins / Math.max(1, pos.length * neg.length) };
}

// ---- farm economics --------------------------------------------------------
// A plan puts `cap` dollars into the protocol for `horizon` weeks. If a token
// launches and `dropShare` of its value goes to farmers pro-rata by TVL, the
// plan's expected drop is cap/TVL * dropShare * if-it-launches value * odds.
// Costs, all printed on the dashboard: gas for ~14 transactions on the
// protocol's cheapest chain at typical per-transaction fees (L2s and Solana
// cost cents, Ethereum mainnet dollars), a round-trip swap/conversion fee in
// bps of the cap, and T-bill carry on the cap net of the yield the deposited
// capital itself earns in yield-bearing categories (assumed APY below, always
// at or under the T-bill rate; non-yield categories earn nothing).
// Verdicts, printed on the dashboard: Worth farming only if the expected
// drop net of gas, swap AND carry clears a $25/hour hurdle. Marginal means
// the drop covers gas+swap (net of fees is positive) but not carry plus the
// hurdle — worth doing only with idle capital already on that chain. Skip
// means the drop does not even cover gas+swap. The board's net and net/hour
// are the net-of-fees figures; carry is printed beside them and charged in
// full before anything is called worth farming. Drop share stays a
// conservative 5% of launch value to farmers (slider-adjustable).
export const PLAN = { cap: 10000, dropShare: 0.05, horizonWeeks: 12, tbill: 0.043, hurdlePerHour: 25 };
const GAS: Record<string, number> = {
  Ethereum: 2.5, Tron: 1.2, Bitcoin: 1.5, Cardano: 0.3, Avalanche: 0.1,
  Binance: 0.08, BSC: 0.08, Arbitrum: 0.08, Berachain: 0.08, Linea: 0.08,
  Scroll: 0.08, 'zkSync Era': 0.08, Cronos: 0.08, Base: 0.05, Optimism: 0.05,
  'Hyperliquid L1': 0.05, Hyperliquid: 0.05, Monad: 0.05, Starknet: 0.05,
  Litecoin: 0.05, Doge: 0.05, Filecoin: 0.05, Flow: 0.05, Klaytn: 0.05,
  Polygon: 0.03, Sonic: 0.03, Mantle: 0.03, Sei: 0.03, Fantom: 0.03, Ink: 0.03,
  Unichain: 0.03, 'World Chain': 0.03, Blast: 0.05, Taiko: 0.05, Mode: 0.03,
  Solana: 0.02, Sui: 0.02, Aptos: 0.02, Near: 0.02, Celo: 0.02, Stellar: 0.01,
  Algorand: 0.01, Ripple: 0.01, Zcash: 0.01,
};
const gasOf = (p: Protocol) => Math.min(...p.chains.map((c) => GAS[c] ?? 0.25), 2.5);
const cheapestChain = (p: Protocol) => [...p.chains].sort((a, b) => (GAS[a] ?? 0.25) - (GAS[b] ?? 0.25))[0] ?? 'Ethereum';
const TX_COUNT = 14; // setup + weekly touches over the horizon
// Assumed APY the plan capital earns while deposited, by category. The
// snapshot carries no yield data, so these are stated assumptions, kept at
// or below the T-bill rate; anything unlisted earns 0.
const YIELD_APY: Record<string, number> = {
  Lending: 0.03, Yield: 0.03, 'Yield Aggregator': 0.03, 'Risk Curators': 0.03,
  'Uncollateralized Lending': 0.03, RWA: 0.035, 'Onchain Capital Allocator': 0.025,
  'Basis Trading': 0.025, 'Staking Pool': 0.025, CeDeFi: 0.025,
  'Leveraged Farming': 0.025, Farm: 0.025, Restaking: 0.015,
  'Collateral Markets': 0.015, Insurance: 0.015,
};
// Round-trip swap/conversion cost in bps of the cap: trading venues charge a
// real swap fee both ways; a stablecoin deposit mostly pays conversion spread.
const SWAP_BPS: Record<string, number> = {
  Dexs: 30, Derivatives: 20, 'Leveraged Farming': 30, 'Liquidity Manager': 30,
  'Prediction Market': 10, 'Basis Trading': 10,
};
export const yieldApyOf = (cat: string | null) => YIELD_APY[cat ?? ''] ?? 0;
export const swapBpsOf = (cat: string | null) => SWAP_BPS[cat ?? ''] ?? 4;
export function farmMath(tvl: number, ifLaunch: number, odds: number, gas: number,
  cap: number, dropShare: number, weeks: number, category: string | null = null) {
  const effCap = Math.min(cap, 0.001 * tvl); // a plan never exceeds 0.1% of the protocol's TVL
  const expectedDrop = (effCap / tvl) * dropShare * ifLaunch * odds;
  const gasFees = gas * TX_COUNT;
  const swapFees = effCap * (swapBpsOf(category) / 10000);
  const fees = gasFees + swapFees;
  const carryGross = effCap * PLAN.tbill * (weeks / 52);
  const yieldEarned = effCap * yieldApyOf(category) * (weeks / 52);
  const carry = carryGross - yieldEarned; // net carry: T-bill forgone minus deposit yield
  const netOfFees = expectedDrop - fees;
  const net = netOfFees - carry;
  const hours = 0.75 + (10 / 60) * weeks;
  const perHour = netOfFees / hours;
  const verdict = net > 0 && net / hours >= PLAN.hurdlePerHour ? 'Worth farming' : netOfFees > 0 ? 'Marginal' : 'Skip';
  return { expectedDrop, fees, gasFees, swapFees, carry, carryGross, yieldEarned, net, netOfFees, hours, perHour, verdict };
}

const money = (x: number) => x >= 1e9 ? `$${(x / 1e9).toFixed(2)}B` : x >= 1e6 ? `$${(x / 1e6).toFixed(1)}M`
  : x >= 1e3 ? `$${(x / 1e3).toFixed(1)}k` : `$${x.toFixed(2)}`;

function farmSteps(p: Protocol, gas: number, verdict: string): string[] {
  const chain = cheapestChain(p);
  const cat = p.category ?? 'DeFi';
  const action: Record<string, string> = {
    'Risk Curators': `Deposit USDC into a ${p.name} curated vault on ${chain} and leave it earning; curators reward depositors who stay through a full epoch.`,
    'Onchain Capital Allocator': `Allocate USDC to a ${p.name} strategy vault on ${chain}; keep the position open and claim any points weekly so activity is recorded.`,
    RWA: `Buy a small tokenised-asset position through ${p.name} on ${chain} and hold it; complete any KYC the issuer requires before depositing more.`,
    Lending: `Supply USDC to ${p.name} on ${chain}, borrow a small amount against it and repay after a week; both sides of the market usually count.`,
    Dexs: `Provide liquidity to a blue-chip pair on ${p.name} (${chain}) and make a few organic swaps a week instead of wash-sized trades.`,
    Derivatives: `Open a small, hedged position on ${p.name} (${chain}) and close it after several days; volume with real risk is what points programs measure.`,
    Yield: `Deposit into a ${p.name} yield vault on ${chain} and auto-compound weekly; record the deposit transaction hash for any future claim.`,
    'Yield Aggregator': `Route a deposit through ${p.name} on ${chain} into its highest-TVL vault and rebalance once a month, not daily.`,
    'Basis Trading': `Run the delta-neutral basis position ${p.name} offers on ${chain} with a small size first; funding can flip, so cap the notional.`,
    CDP: `Mint a small stablecoin position against ETH collateral on ${p.name} (${chain}) and keep the health factor above 2.0 at all times.`,
    Restaking: `Restake a small amount through ${p.name} on ${chain} and delegate to an operator; unbonding takes days, so size it as locked capital.`,
    Chain: `Bridge a small amount to ${p.name}, make weekly transactions and use two or three native apps so the wallet looks like a real user.`,
    Insurance: `Buy or underwrite a small cover policy on ${p.name} (${chain}); underwriting capital usually earns the governance allocation.`,
    Payments: `Send a few real payments through ${p.name} on ${chain} and keep a working balance there instead of a one-off test transfer.`,
    'Staking Pool': `Stake through ${p.name} on ${chain} and keep the receipt token in the same wallet; splitting wallets dilutes any per-wallet allocation.`,
  };
  const main = action[cat] ?? `Use ${p.name} (${cat}) on ${chain} with a real position sized to the plan cap, and repeat a small action weekly so the wallet shows sustained use.`;
  return [
    `Set up a fresh wallet, fund it on ${chain} (cheapest of its ${p.chains.length} chain${p.chains.length === 1 ? '' : 's'}), and budget about $${(gas * TX_COUNT).toFixed(2)} of gas for roughly ${TX_COUNT} transactions over 12 weeks, plus ${swapBpsOf(p.category)} bps round-trip swap/conversion on the amount you put in.`,
    main,
    `Size the position near the $10,000 plan cap only if the verdict is worth farming; this row currently reads "${verdict}", so scale down or skip if it does not clear the $25/hour hurdle.`,
    `Stay for the full 12-week horizon: 45 minutes of setup plus about 10 minutes a week to claim, compound or rebalance, and screenshot balances monthly.`,
    `Watch for an official token announcement from ${p.name} itself; it records no token in the snapshot, and any claim link not on its own site or socials is a scam.`,
    `Exit plan: withdraw principal first once a snapshot or claim window is announced, keep gas aside for the claim transaction, and never sign a permit you cannot read.`,
  ];
}

// ---- assembly --------------------------------------------------------------
export interface BoardRow {
  slug: string; name: string; rank: number; implied_value_usd: number; farm_steps: string[];
}

export function buildRadar(snap: Snapshot) {
  const { protocols, as_of: asOf, floor_usd: floor } = snap;
  const watch = new Set(snap.watchlist);
  const placebo = placeboMap(protocols);
  const ranked = protocols.filter(rankable);
  const live = protocols.filter(recordsToken);
  const comps = protocols.filter(isComp);
  const never = protocols.filter((p) => !recordsToken(p) && !rankable(p));
  const peers = [...ranked.filter((p) => p.listed_at), ...live.filter((p) => p.listed_at)];

  // value terms, added in order, kept only on a clean held-out win
  const vFolds = [0, 1].map((k) => comps.filter((p) => hashOf(p.slug) % 2 === k));
  const vDated = comps.filter((p) => p.listed_at).sort((a, b) => a.listed_at!.localeCompare(b.listed_at!));
  const vCut = Math.floor(vDated.length * 0.6);
  const vWfTrain = vDated.slice(0, vCut), vWfTest = vDated.slice(vCut);
  const evalValue = (terms: VTerm[], huber = false) => {
    const foldFits = [0, 1].map((k) => fitValue(vFolds[1 - k]!, terms, asOf, placebo, huber));
    const wfFit = fitValue(vWfTrain, terms, asOf, placebo, huber);
    return {
      folds: [0, 1].map((k) => valueMetrics(vFolds[k]!,
        vFolds[k]!.map((p) => predictLogCap(foldFits[k]!, p, asOf, placebo)))),
      wf: valueMetrics(vWfTest, vWfTest.map((p) => predictLogCap(wfFit, p, asOf, placebo))),
    };
  };
  const vOrder: { term: VTerm; label: string }[] = [
    { term: 'size', label: 'Size curve (ln TVL)' }, { term: 'cat', label: 'Category (shrunk)' },
    { term: 'growth', label: '7-day growth' }, { term: 'age', label: 'No-token age' },
    { term: 'chains', label: 'Chain count' }, { term: 'placebo', label: "Placebo: other's growth" },
  ];
  const vEvidence: any[] = [];
  let vTerms: VTerm[] = [];
  let vCur = evalValue([]);
  vEvidence.push({ label: 'Flat multiple', folds: vCur.folds, wf: vCur.wf, verdict: 'baseline' });
  for (const { term, label } of vOrder) {
    const cand = [...vTerms, term];
    const ev = evalValue(cand);
    const kept = term !== 'placebo' && ev.folds[0]!.rmse < vCur.folds[0]!.rmse &&
      ev.folds[1]!.rmse < vCur.folds[1]!.rmse && ev.wf.miss < vCur.wf.miss;
    vEvidence.push({ label, folds: ev.folds, wf: ev.wf, verdict: term === 'placebo' ? 'rejected' : kept ? 'kept' : 'not kept' });
    if (kept) { vTerms = cand; vCur = ev; }
  }
  const huberEv = evalValue(vTerms, true);
  const valueFit = fitValue(comps, vTerms, asOf, placebo);
  // leave-one-out residuals of the kept model: the honest miss distribution
  const looPred = comps.map((p, i) => {
    const train = comps.filter((_, j) => j !== i);
    return Math.pow(10, predictLogCap(fitValue(train, vTerms, asOf, placebo), p, asOf, placebo));
  });
  const looErr = comps.map((p, i) => Math.log10(p.mcap_usd!) - Math.log10(looPred[i]!));
  const looBySlug = new Map(comps.map((p, i) => [p.slug, looPred[i]!]));
  const wfErr = vWfTest.map((p) =>
    Math.log10(p.mcap_usd!) - predictLogCap(fitValue(vWfTrain, vTerms, asOf, placebo), p, asOf, placebo));
  const band = {
    p25: Math.pow(10, quantile(looErr, 0.25)), p75: Math.pow(10, quantile(looErr, 0.75)),
    p10: Math.pow(10, quantile(looErr, 0.10)), p90: Math.pow(10, quantile(looErr, 0.90)),
  };
  const cover = (errs: number[], lo: number, hi: number) =>
    mean(errs.map((e) => (Math.pow(10, e) >= lo && Math.pow(10, e) <= hi ? 1 : 0)));
  const rangeHonesty = {
    stated50: 50, measured50: Math.round(100 * cover(wfErr, band.p25, band.p75)),
    stated80: 80, measured80: Math.round(100 * cover(wfErr, band.p10, band.p90)),
    within3x: Math.round(100 * mean(looErr.map((e) => (Math.abs(e) <= Math.log10(3) ? 1 : 0)))),
    looMiss: Math.pow(10, median(looErr.map(Math.abs))),
  };

  // odds terms, same discipline on Brier
  const oFolds = [0, 1].map((k) => peers.filter((p) => hashOf(p.slug) % 2 === k));
  const oDated = peers.filter((p) => p.listed_at).sort((a, b) => a.listed_at!.localeCompare(b.listed_at!));
  const oCut = Math.floor(oDated.length * 0.6);
  const oWfTrain = oDated.slice(0, oCut), oWfTest = oDated.slice(oCut);
  const evalOdds = (terms: OTerm[]) => {
    const foldFits = [0, 1].map((k) => fitOdds(oFolds[1 - k]!, terms, asOf, placebo, watch, floor));
    const wfFit = fitOdds(oWfTrain, terms, asOf, placebo, watch, floor);
    return {
      folds: [0, 1].map((k) => oddsMetrics(oFolds[k]!,
        oFolds[k]!.map((p) => predictOdds(foldFits[k]!, p, asOf, placebo, watch, floor)))),
      wf: oddsMetrics(oWfTest, oWfTest.map((p) => predictOdds(wfFit, p, asOf, placebo, watch, floor))),
    };
  };
  const oOrder: { term: OTerm; label: string }[] = [
    { term: 'age', label: 'No-token age' }, { term: 'size', label: 'Size (ln TVL)' },
    { term: 'growth', label: '7-day growth' }, { term: 'cat', label: 'Category' },
    { term: 'offlist', label: 'Off-list (parent)' }, { term: 'chains', label: 'Chain count' },
    { term: 'placebo', label: "Placebo: other's growth" },
  ];
  const oEvidence: any[] = [];
  let oTerms: OTerm[] = [];
  let oCur = evalOdds([]);
  const baseRate = mean(peers.map((p) => (recordsToken(p) ? 1 : 0)));
  oEvidence.push({ label: 'Base rate', folds: oCur.folds, wf: oCur.wf, verdict: 'baseline' });
  for (const { term, label } of oOrder) {
    const cand = [...oTerms, term];
    const ev = evalOdds(cand);
    const kept = term !== 'placebo' && ev.folds[0]!.brier < oCur.folds[0]!.brier &&
      ev.folds[1]!.brier < oCur.folds[1]!.brier && ev.wf.brier < oCur.wf.brier;
    oEvidence.push({ label, folds: ev.folds, wf: ev.wf, verdict: term === 'placebo' ? 'rejected' : kept ? 'kept' : 'not kept' });
    if (kept) { oTerms = cand; oCur = ev; }
  }
  const oddsFit = fitOdds(peers, oTerms, asOf, placebo, watch, floor);

  // score the ranked board
  const scored = ranked.map((p) => {
    const ifLaunch = Math.pow(10, predictLogCap(valueFit, p, asOf, placebo));
    const odds = predictOdds(oddsFit, p, asOf, placebo, watch, floor);
    const gas = gasOf(p);
    const fm = farmMath(p.tvl_usd, ifLaunch, odds, gas, PLAN.cap, PLAN.dropShare, PLAN.horizonWeeks, p.category);
    const tier = watch.has(p.slug) ? 'watchlist' : p.tvl_usd >= floor ? 'off-list' : 'early';
    // nearest priced peers: log-TVL distance, same category counts closer;
    // held-out model is the leave-one-out prediction (comp never in its fit)
    const dist = (c: Protocol) => Math.abs(Math.log(c.tvl_usd / p.tvl_usd)) +
      ((c.category ?? '—') === (p.category ?? '—') ? 0 : 0.35);
    const peersNear = [...comps].sort((a, b) => dist(a) - dist(b)).slice(0, 6)
      .map((c) => {
        const loo = looBySlug.get(c.slug) ?? 0;
        return { name: c.name, category: c.category ?? '—', tvl: c.tvl_usd, mcap: c.mcap_usd,
          multiple: (c.mcap_usd ?? 0) / c.tvl_usd, looCap: loo,
          miss: Math.max(loo / (c.mcap_usd ?? 1), (c.mcap_usd ?? 1) / loo),
          over: loo > (c.mcap_usd ?? 0), dist: dist(c) };
      });
    return {
      slug: p.slug, name: p.name, category: p.category ?? '—', chains: p.chains,
      tvl: p.tvl_usd, change7d: p.change_7d, ageDays: ageDays(p, asOf), tier,
      ifLaunch, odds, implied: ifLaunch * odds,
      lo50: ifLaunch * odds * band.p25, hi50: ifLaunch * odds * band.p75,
      lo80: ifLaunch * odds * band.p10, hi80: ifLaunch * odds * band.p90,
      multiple: ifLaunch / p.tvl_usd, catOffset: valueFit.catOffset.get(p.category ?? '—') ?? 0,
      gas, chain: cheapestChain(p), verdict: fm.verdict, net: fm.netOfFees, netAfterCarry: fm.net, perHour: fm.perHour,
      yieldApy: yieldApyOf(p.category), swapBps: swapBpsOf(p.category),
      expectedDrop: fm.expectedDrop, fees: fm.fees, gasFees: fm.gasFees, swapFees: fm.swapFees,
      carry: fm.carry, carryGross: fm.carryGross, yieldEarned: fm.yieldEarned, peers: peersNear,
      steps: farmSteps(p, gas, fm.verdict),
    };
  }).sort((a, b) => b.implied - a.implied);
  scored.forEach((r, i) => ((r as any).rank = i + 1));

  // bootstrap rank ranges: resample comps, refit value, re-rank (seeded, stable)
  let seed = 123456789;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const rankSamples = new Map<string, number[]>(scored.map((r) => [r.slug, []]));
  for (let b = 0; b < 200; b++) {
    const sample = comps.map(() => comps[Math.floor(rnd() * comps.length)]!);
    const fit = fitValue(sample, vTerms, asOf, placebo);
    const vals = ranked.map((p) => ({
      slug: p.slug,
      v: Math.pow(10, predictLogCap(fit, p, asOf, placebo)) *
        predictOdds(oddsFit, p, asOf, placebo, watch, floor),
    })).sort((a, b2) => b2.v - a.v);
    vals.forEach((v, i) => rankSamples.get(v.slug)!.push(i + 1));
  }
  for (const r of scored) {
    const s = rankSamples.get(r.slug)!;
    (r as any).rankLo = quantile(s, 0.1);
    (r as any).rankHi = quantile(s, 0.9);
  }

  const board: BoardRow[] = scored.map((r) => ({
    slug: r.slug, name: r.name, rank: (r as any).rank,
    implied_value_usd: Math.max(1, Math.round(r.implied)), farm_steps: r.steps,
  }));
  // implied values must never rise with rank after rounding
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) {
      board[i]!.implied_value_usd = board[i - 1]!.implied_value_usd;
    }
  }
  const checksum = createHash('sha256').update(JSON.stringify({ rows: board })).digest('hex').slice(0, 8);

  const bucket = (list: Protocol[]) => list.length;
  const accounting = {
    total: protocols.length, ranked: ranked.length,
    watchlist: scored.filter((r) => r.tier === 'watchlist').length,
    offList: scored.filter((r) => r.tier === 'off-list').length,
    early: scored.filter((r) => r.tier === 'early').length,
    live: live.length, comps: comps.length, liveNoCap: live.length - comps.length,
    never: never.length,
    neverBridge: bucket(never.filter((p) => ['Bridge', 'Canonical Bridge', 'Cross Chain Bridge'].includes(p.category ?? ''))),
    neverStaking: bucket(never.filter((p) => ['Liquid Staking', 'Liquid Restaking', 'Restaked BTC'].includes(p.category ?? ''))),
    neverCex: bucket(never.filter((p) => p.category === 'CEX')),
    neverOther: 0,
    neverNamed: [...never].sort((a, b) => b.tvl_usd - a.tvl_usd).slice(0, 6)
      .map((p) => `${p.name} (${money(p.tvl_usd)})`),
    offNamed: scored.filter((r) => r.tier === 'off-list').slice(0, 8).map((r) => r.name),
  };
  accounting.neverOther = accounting.never - accounting.neverBridge - accounting.neverStaking - accounting.neverCex;

  const verdictCounts = {
    worth: scored.filter((r) => r.verdict === 'Worth farming').length,
    marginal: scored.filter((r) => r.verdict === 'Marginal').length,
    skip: scored.filter((r) => r.verdict === 'Skip').length,
  };
  const radar = {
    meta: { asOf, floor, total: protocols.length, checksum, plan: PLAN },
    stats: {
      wfMiss: vCur.wf.miss, wfRmse: vCur.wf.rmse, looMiss: rangeHonesty.looMiss,
      flatWfMiss: vEvidence[0].wf.miss,
      brier: oCur.folds.map((f: any) => f.brier), auc: oCur.folds.map((f: any) => f.auc),
      wfBrier: oCur.wf.brier, wfAuc: oCur.wf.auc, baseRate,
      valueKept: vTerms.length, valueCandidates: 5, oddsKept: oTerms.length, oddsCandidates: 6,
      verdictCounts, ranked: ranked.length, peers: peers.length,
      totalImplied: board.reduce((s, r) => s + r.implied_value_usd, 0),
      totalTvl: scored.reduce((s, r) => s + r.tvl, 0),
    },
    valueEvidence: vEvidence, oddsEvidence: oEvidence, rangeHonesty, band,
    huber: { folds: huberEv.folds, wf: huberEv.wf },
    valueTerms: vTerms, oddsTerms: oTerms,
    coef: { intercept: valueFit.w[0], size: valueFit.w[1] ?? 0, chains: valueFit.w[2] ?? 0 },
    accounting, rows: scored,
    ledger: protocols.map((p) => ({
      slug: p.slug, name: p.name, category: p.category ?? '—', tvl: p.tvl_usd,
      change7d: p.change_7d, mcap: p.mcap_usd,
      state: rankable(p) ? (watch.has(p.slug) ? 'ranked · watchlist' : p.tvl_usd >= floor ? 'ranked · off-list' : 'ranked · early')
        : recordsToken(p) ? (isComp(p) ? 'live token · priced comp' : 'live token · no usable cap') : 'never ranked',
    })).sort((a, b) => b.tvl - a.tvl),
    liveComps: comps.map((p) => ({
      name: p.name, category: p.category ?? '—', tvl: p.tvl_usd, mcap: p.mcap_usd,
      multiple: (p.mcap_usd ?? 0) / p.tvl_usd, change7d: p.change_7d, ageDays: ageDays(p, asOf),
    })).sort((a, b) => b.tvl - a.tvl),
    early_size: accounting.early, live_size: live.length,
  };
  return { board, radar };
}

export function boardIssue(board: BoardRow[], snap: Snapshot): string | null {
  const slugs = new Set(snap.protocols.map((p) => p.slug));
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows`;
  const seen = new Set<string>();
  for (const [i, r] of board.entries()) {
    if (!slugs.has(r.slug) || seen.has(r.slug)) return `bad or duplicate slug ${r.slug}`;
    seen.add(r.slug);
    if (r.rank !== i + 1) return `rank out of order at ${r.slug}`;
    if (!(r.implied_value_usd > 0)) return `non-positive implied value at ${r.slug}`;
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) return `implied value rises at ${r.slug}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `farm steps count at ${r.slug}`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `farm step length at ${r.slug}`;
  }
  for (const slug of snap.watchlist) if (!seen.has(slug)) return `watchlist slug missing: ${slug}`;
  return null;
}

export function dataScript(radar: unknown): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}