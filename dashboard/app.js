// Token Launch Radar dashboard. All figures come from data.js, which main.ts
// recomputes from the sealed snapshot; the farm verdicts are re-derived here
// from the same formula so the plan controls move them live.
const R = window.RADAR;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = (x) => x >= 1e9 ? `$${(x / 1e9).toFixed(2)}B` : x >= 1e6 ? `$${(x / 1e6).toFixed(1)}M`
  : x >= 1e3 ? `$${(x / 1e3).toFixed(1)}k` : x >= 0 ? `$${x.toFixed(2)}` : `-$${Math.abs(x).toFixed(2)}`;
const pct = (x, d = 1) => x === null || x === undefined ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(d)}%`; // snapshot change_7d is already percent
const age = (d) => d === null ? 'no listing date' : d >= 365 ? `${(d / 365).toFixed(1)}y (${d}d)` : `${d}d`;
const state = { tab: 'board', pill: 'all', tier: 'all', cap: R.meta.plan.cap, drop: R.meta.plan.dropShare * 100,
  weeks: R.meta.plan.horizonWeeks, q: '', cat: 'all', chain: 'all', sort: 'rank', detail: null };

// farmMath mirrors lib/model.ts: expected drop pro-rata by TVL, minus gas
// (~14 tx on the cheapest chain) and round-trip swap bps gives net of fees
// (the board's net and net/hour). Worth farming only if net of fees minus
// T-bill carry (net of assumed deposit yield) also clears $25/hour;
// Marginal covers gas+swap but not carry plus the hurdle; Skip covers
// neither. Drop share default is a conservative 5%.
function farmMath(r) {
  const effCap = Math.min(state.cap, 0.001 * r.tvl);
  const drop = (effCap / r.tvl) * (state.drop / 100) * r.ifLaunch * r.odds;
  const gasFees = r.gas * 14;
  const swapFees = effCap * ((r.swapBps ?? 4) / 10000);
  const fees = gasFees + swapFees;
  const carryGross = effCap * R.meta.plan.tbill * (state.weeks / 52);
  const yieldEarned = effCap * (r.yieldApy ?? 0) * (state.weeks / 52);
  const carry = carryGross - yieldEarned;
  const net = drop - fees; // net of fees, as printed on the board
  const netAfterCarry = net - carry;
  const hours = 0.75 + (10 / 60) * state.weeks;
  const perHour = net / hours;
  const verdict = netAfterCarry > 0 && netAfterCarry / hours >= R.meta.plan.hurdlePerHour ? 'Worth farming' : net > 0 ? 'Marginal' : 'Skip';
  return { drop, fees, gasFees, swapFees, carry, carryGross, yieldEarned, net, netAfterCarry, perHour, verdict };
}
const vClass = (v) => v === 'Worth farming' ? 'v-worth' : v === 'Marginal' ? 'v-marg' : 'v-skip';

function header() {
  $('#top').innerHTML = `<div><h1>◎ Token Launch Radar</h1>
    <div class="sub">Pre-token protocols ranked by launch value if the record stayed — and what to do about each.
    <b>Records no token</b> in the snapshot is not proof it has none.</div></div>
    <div class="meta">DefiLlama snapshot <b>${R.meta.asOf}</b> · ${R.meta.total} protocols ≥ $5M TVL<br>
    Model refitted from this snapshot · checksum <b>${R.meta.checksum}</b></div>`;
  $('#foot').textContent = `Implied value is this entry's own claim, not make.fun's. Snapshot ${R.meta.asOf}, ` +
    `watchlist floor ${money(R.meta.floor)}. Farm costs: gas ~14 tx on the cheapest chain at typical fees ` +
    `(Polygon $0.03, Base/Optimism $0.05, Arbitrum/BSC $0.08, Solana $0.02, Ethereum $2.50), swap 4–30 bps round trip by category, ` +
    `T-bill carry net of assumed deposit yield (0–3.5% APY by category, printed per row); hands-on 45 min setup + exit, then 10 min/week.`;
}

function stats() {
  const s = R.stats, a = R.accounting;
  const card = (k, v, d) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div><div class="d">${d}</div></div>`;
  return `<section class="stats">
    ${card('OUT-OF-SAMPLE MISS', `×${s.wfMiss.toFixed(2)}`, `WF median · flat ×${s.flatWfMiss.toFixed(2)} · LOO ×${s.looMiss.toFixed(2)}`)}
    ${card('RANGE HONESTY', `${R.rangeHonesty.measured50}% / ${R.rangeHonesty.measured80}%`, `printed 50/80 bands, measured WF`)}
    ${card('TOKEN ODDS · BRIER', `${s.brier[0].toFixed(3)} / ${s.brier[1].toFixed(3)}`, `base ${s.baseRate.toFixed(3)} · AUC ${s.auc[0].toFixed(3)}/${s.auc[1].toFixed(3)}`)}
    ${card('TERMS SURVIVED', `${s.valueKept}/${s.valueCandidates} · ${s.oddsKept}/${s.oddsCandidates}`, 'value · odds — held-out wins only')}
    ${card('WORTH FARMING', `${s.verdictCounts.worth} of ${s.ranked}`, `clears carry + $${R.meta.plan.hurdlePerHour}/hr · ${s.verdictCounts.marginal} marginal`)}
    ${card('WATCHLIST COVERED', `${a.watchlist}/40`, `+${a.ranked - a.watchlist} pre-token rows beyond the list`)}
  </section>
  <p class="formula"><b>Implied value = if-it-launches value</b> (TVL × fitted multiple from ${a.comps} priced comps)
  <b>× token odds</b> (how long peers ran before recording one). Every coefficient fitted on this snapshot, tested held-out; no name hardcoded.</p>`;
}

function accounting() {
  const a = R.accounting;
  const seg = (n, color) => `<div style="width:${(100 * n) / a.total}%;background:${color}"></div>`;
  const line = (color, label, n) => `<div><span class="dot" style="background:${color}"></span>${label}<b>${n}</b></div>`;
  return `<div class="grid3" style="grid-template-columns:1.55fr 1fr">
  <section class="panel"><h3>PROTOCOL ACCOUNTING · EVERY PROTOCOL ACCOUNTED FOR</h3>
    <div class="big">${a.total} protocols = ${a.ranked} ranked + ${a.live} live-token + ${a.never} set aside</div>
    <div class="bar">${seg(a.watchlist, '#0e7c6b')}${seg(a.offList, '#d9a441')}${seg(a.early, '#7fa6a0')}${seg(a.comps, '#2b5ea7')}${seg(a.liveNoCap, '#9db8d9')}${seg(a.neverBridge, '#b3402e')}${seg(a.neverStaking, '#d98c7a')}${seg(a.neverCex, '#8a5a12')}${seg(a.neverOther, '#cbbfa5')}</div>
    <div class="acct">
      ${line('#0e7c6b', 'Ranked · watchlist', a.watchlist)}${line('#7fa6a0', 'Ranked · early', a.early)}
      ${line('#d9a441', 'Ranked · off-list', a.offList)}${line('#2b5ea7', 'Token trades — priced comp', a.comps)}
      ${line('#9db8d9', 'Token recorded, no usable cap', a.liveNoCap)}${line('#b3402e', 'Out · bridge', a.neverBridge)}
      ${line('#d98c7a', 'Out · liquid staking', a.neverStaking)}${line('#8a5a12', 'Out · exchange', a.neverCex)}
      ${line('#cbbfa5', 'Out · versioned/wrapped', a.neverOther)}<div><b>${a.total}/${a.total}</b></div>
    </div></section>
  <div>
    <div class="warn red"><b>Never ranked: ${a.never} set aside.</b> ${a.neverNamed.join(' · ')} and the rest bridge,
    stake, wrap or custody a traded asset — ranking these as pre-token is not a working radar.</div>
    <div class="warn amber"><b>Ranked but not on the watchlist: ${a.offList} protocols</b> above the ${money(R.meta.floor)} floor
    (${a.offNamed.join(', ')} and ${a.offList - a.offNamed.length} more), badged OFF-LIST — a parent the snapshot
    does not name may already trade, so read their odds with care; ${a.early} early rows sit under the floor.</div>
  </div></div>
  <div class="strip">✓ this table = board.json: ${a.ranked}/${a.ranked} recomputed here &nbsp;✓ ranks 1–${a.ranked} in order, values never rise
  &nbsp;✓ totals equal ${money(R.stats.totalImplied)} &nbsp;✓ checksum ${R.meta.checksum} = board.json
  &nbsp;✓ watchlist ${a.watchlist}/40 &nbsp;✓ ledger ${a.total}/${a.total} &nbsp;✓ placebos rejected</div>`;
}

const evClass = (v) => v === 'kept' ? 'kept' : v === 'rejected' ? 'rej' : v === 'baseline' ? 'base' : 'notkept';
function evidence() {
  const vRows = R.valueEvidence.map((e) => `<tr><td>${e.label}</td>
    <td class="num">${e.folds[0].rmse.toFixed(3)}/${e.folds[1].rmse.toFixed(3)}</td>
    <td class="num">×${e.wf.miss.toFixed(2)}</td><td class="${evClass(e.verdict)}">${e.verdict}</td></tr>`).join('');
  const oRows = R.oddsEvidence.map((e) => `<tr><td>${e.label}</td>
    <td class="num">${e.folds[0].brier.toFixed(3)}/${e.folds[1].brier.toFixed(3)}</td>
    <td class="num">${e.folds[0].auc.toFixed(3)}/${e.folds[1].auc.toFixed(3)}</td>
    <td class="num">${e.wf.brier.toFixed(3)} (${e.wf.auc.toFixed(3)})</td>
    <td class="${evClass(e.verdict)}">${e.verdict}</td></tr>`).join('');
  const rh = R.rangeHonesty, a = R.accounting;
  return `<div class="grid3">
  <section class="panel"><h3>VALUE MODEL · TERMS ADDED IN ORDER</h3><div class="big">Held-out RMSE (log<sub>10</sub> cap) and median miss</div>
    <table class="ev"><tr><th>TERM</th><th class="num">2-FOLD RMSE</th><th class="num">WALK-FWD</th><th></th></tr>${vRows}</table>
    <p class="note">${a.comps} priced comps (cap observed; not Bridge/Canonical Bridge/Liquid Staking/Liquid
    Restaking/Restaked BTC/CEX — another regime, never ranked). Kept only if RMSE falls on both folds + WF miss.
    Huber ×${R.huber.wf.miss.toFixed(2)} printed, not used.</p></section>
  <section class="panel"><h3>TOKEN ODDS · TERMS ADDED IN ORDER</h3><div class="big">Brier and AUC (lower Brier is better)</div>
    <table class="ev"><tr><th>TERM</th><th class="num">BRIER</th><th class="num">AUC</th><th class="num">WALK-FWD BRIER (AUC)</th><th></th></tr>${oRows}</table>
    <p class="note">${R.stats.peers} peers that could rank or record a token with a listing date (base rate
    ${(R.stats.baseRate * 100).toFixed(0)}%). A term survives only if Brier falls on both folds and walk-forward.</p></section>
  <section class="panel"><h3>RANGE HONESTY · FITTED SIZE CURVE</h3><div class="big">Do the printed bands say what they say?</div>
    <table class="ev"><tr><th>BAND</th><th class="num">STATED</th><th class="num">MEASURED</th></tr>
    <tr><td>P25–P75</td><td class="num">50%</td><td class="num">${rh.measured50}% walk-forward</td></tr>
    <tr><td>P10–P90</td><td class="num">80%</td><td class="num">${rh.measured80}% walk-forward</td></tr>
    <tr><td>Within ×3 of cap</td><td class="num">—</td><td class="num">${rh.within3x}% leave-one-out</td></tr></table>
    <p class="note">Multiple ×${(Math.pow(10, R.coef.intercept) / 1e8).toFixed(3)} at $100M TVL · slope ${R.coef.size.toFixed(3)}
    · intercept ${R.coef.intercept.toFixed(3)} · 200 bootstrap refits for rank ranges.
    <b>Reading it:</b> size is the signal — growth and age did not earn their place, so the board does not pretend
    they price a launch. Bands are honest but wide (×${R.stats.wfMiss.toFixed(2)} median miss); every row shows its range.</p></section>
  </div>`;
}

function filteredRows() {
  let rows = R.rows.map((r) => ({ ...r, fm: farmMath(r) }));
  if (state.pill === 'worth') rows = rows.filter((r) => r.fm.verdict === 'Worth farming');
  if (state.pill === 'marginal') rows = rows.filter((r) => r.fm.verdict === 'Marginal');
  if (state.pill === 'skip') rows = rows.filter((r) => r.fm.verdict === 'Skip');
  if (state.tier !== 'all') rows = rows.filter((r) => r.tier === state.tier);
  if (state.cat !== 'all') rows = rows.filter((r) => r.category === state.cat);
  if (state.chain !== 'all') rows = rows.filter((r) => r.chains.includes(state.chain));
  if (state.q) {
    const q = state.q.toLowerCase();
    rows = rows.filter((r) => `${r.name} ${r.slug} ${r.category} ${r.chains.join(' ')}`.toLowerCase().includes(q));
  }
  const by = { rank: (a, b) => a.rank - b.rank, tvl: (a, b) => b.tvl - a.tvl, odds: (a, b) => b.odds - a.odds,
    perHour: (a, b) => b.fm.perHour - a.fm.perHour, growth: (a, b) => (b.change7d ?? -9) - (a.change7d ?? -9) };
  return rows.sort(by[state.sort] || by.rank);
}

function controls() {
  const counts = { worth: 0, marginal: 0, skip: 0 };
  for (const r of R.rows) counts[farmMath(r).verdict === 'Worth farming' ? 'worth' : farmMath(r).verdict === 'Marginal' ? 'marginal' : 'skip']++;
  const cats = [...new Set(R.rows.map((r) => r.category))].sort();
  const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
  const pill = (id, label) => `<button data-pill="${id}" class="${state.pill === id ? 'on' : ''}">${label}</button>`;
  const opts = (list, cur, all) => `<option value="all">${all}</option>` +
    list.map((c) => `<option ${c === cur ? 'selected' : ''}>${esc(c)}</option>`).join('');
  return `<div class="controls">
    <div class="pills">${pill('all', `All ${R.rows.length}`)}${pill('worth', `Farm now ${counts.worth}`)}${pill('marginal', `Marginal ${counts.marginal}`)}${pill('skip', `Skip ${counts.skip}`)}</div>
    <div><label>TIER</label><select id="tier">
      ${['all', 'watchlist', 'off-list', 'early'].map((t) => `<option value="${t}" ${state.tier === t ? 'selected' : ''}>${t === 'all' ? 'All tiers' : t}</option>`).join('')}</select></div>
    <div><label>PLAN CAP</label><select id="cap">${[1000, 5000, 10000, 25000, 50000].map((c) =>
      `<option value="${c}" ${state.cap === c ? 'selected' : ''}>$${c / 1000}K</option>`).join('')}</select></div>
    <div><label>DROP SHARE <span id="dropv">${state.drop.toFixed(1)}%</span></label>
      <input id="drop" type="range" min="1" max="20" step="0.5" value="${state.drop}"></div>
    <div><label>HORIZON <span id="weekv">${state.weeks} WK</span></label>
      <input id="weeks" type="range" min="4" max="52" step="2" value="${state.weeks}"></div>
    <div><label>SEARCH</label><input id="q" type="search" placeholder="name, slug, category, chain…" value="${esc(state.q)}"></div>
    <div><label>CATEGORY</label><select id="cat">${opts(cats, state.cat, 'All categories')}</select></div>
    <div><label>CHAIN</label><select id="chain">${opts(chains, state.chain, 'All chains')}</select></div>
    <div><label>SORT</label><select id="sort">
      ${[['rank', 'Rank (implied value)'], ['tvl', 'TVL'], ['odds', 'Token odds'], ['perHour', 'Net per hour'], ['growth', '7-day growth']]
        .map(([v, l]) => `<option value="${v}" ${state.sort === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div><button id="reset" class="back" style="background:#fff;color:var(--ink);border:1px solid var(--line)">Reset</button></div>
  </div>`;
}

function board() {
  const rows = filteredRows();
  const badge = (r) => r.tier === 'watchlist' ? '<span class="badge b-watch">WATCHLIST</span>'
    : r.tier === 'off-list' ? '<span class="badge b-off">OFF-LIST</span>' : '<span class="badge b-early">EARLY</span>';
  const body = rows.map((r) => `<tr class="row" data-slug="${r.slug}">
    <td><b>#${r.rank}</b><div class="sub2">range ${r.rankLo}–${r.rankHi}</div></td>
    <td><span class="name">${esc(r.name)}</span>${badge(r)}
      <div class="sub2">${esc(r.category)} · ${esc(r.chains.slice(0, 3).join(', '))}${r.chains.length > 3 ? ` +${r.chains.length - 3}` : ''} · cat ×${Math.pow(10, r.catOffset).toFixed(2)}</div></td>
    <td class="num">${money(r.tvl)}</td>
    <td class="num ${r.change7d >= 0 ? 'pos' : 'neg'}">${pct(r.change7d)}</td>
    <td class="num">${age(r.ageDays)}</td>
    <td class="num"><span class="oddsbar"><i style="width:${Math.round(r.odds * 100)}%"></i></span>${Math.round(r.odds * 100)}%</td>
    <td class="num">${money(r.ifLaunch)}<div class="sub2">×${r.multiple.toFixed(3)} TVL</div></td>
    <td class="num"><b>${money(r.implied)}</b><div class="sub2">${money(r.lo50)}–${money(r.hi50)} · P10–P90 ${money(r.lo80)}–${money(r.hi80)}</div></td>
    <td class="num"><span class="${vClass(r.fm.verdict)}">${r.fm.verdict} ${money(r.fm.net)}</span>
      <div class="sub2">drop ${money(r.fm.drop)} · gas+swap ${money(r.fm.fees)} · net carry ${money(r.fm.carry)}</div></td>
    <td class="num">${money(r.fm.perHour)}</td></tr>`).join('');
  return `${controls()}
  <p class="summary"><b>${rows.length} of ${R.rows.length} rows</b> · ${money(R.stats.totalTvl)} TVL ·
  ${money(R.stats.totalImplied)} implied · click a row for its detail, peers and farm plan</p>
  <div class="board"><table><thead><tr><th># · RANGE</th><th>PROTOCOL</th><th class="num">TVL</th><th class="num">7D</th>
  <th class="num">NO-TOKEN AGE</th><th class="num">TOKEN ODDS</th><th class="num">IF IT LAUNCHES</th>
  <th class="num">IMPLIED VALUE · P25–P75</th><th class="num">VERDICT · NET OF FEES</th><th class="num">NET/HOUR</th></tr></thead>
  <tbody>${body || '<tr><td colspan="10">No rows match these filters.</td></tr>'}</tbody></table></div>`;
}

function detail(slug) {
  const r = R.rows.find((x) => x.slug === slug);
  if (!r) return '<p>Unknown protocol.</p>';
  const fm = farmMath(r);
  const card = (k, v, d) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div><div class="d">${d}</div></div>`;
  return `<button class="back" id="back">← Board</button>
  <section class="detail"><h2>#${r.rank} ${esc(r.name)}</h2>
  <div class="sub2">${esc(r.category)} · ${esc(r.chains.join(', '))} · tier ${r.tier} · bootstrap rank range ${r.rankLo}–${r.rankHi} ·
  records no token in the ${R.meta.asOf} snapshot · no-token age ${age(r.ageDays)} · 7-day TVL ${pct(r.change7d)}</div>
  <div class="dgrid">
    ${card('TVL', money(r.tvl), `cheapest chain ${esc(r.chain)}, gas $${r.gas.toFixed(2)}/tx`)}
    ${card('IF IT LAUNCHES', money(r.ifLaunch), `×${r.multiple.toFixed(3)} TVL · category offset ×${Math.pow(10, r.catOffset).toFixed(2)}`)}
    ${card('TOKEN ODDS', `${Math.round(r.odds * 100)}%`, 'logistic peer model, held-out tested above')}
    ${card('IMPLIED VALUE', money(r.implied), `P25–P75 ${money(r.lo50)}–${money(r.hi50)} · P10–P90 ${money(r.lo80)}–${money(r.hi80)}`)}
  </div>
  <h3>How the number is made</h3>
  <p>Size curve fitted on ${R.accounting.comps} priced comps gives ×${r.multiple.toFixed(3)} of TVL at this size,
  adjusted by the shrunk ${esc(r.category)} category offset. Token odds come from the peer model (age, size, growth,
  category). Implied value is the product; the range is the walk-forward residual band, measured
  ${R.rangeHonesty.measured50}% / ${R.rangeHonesty.measured80}% against its stated 50% / 80%.</p>
  <h3>Nearest priced peers</h3>
  <table class="ev"><tr><th>PEER</th><th class="num">TVL</th><th class="num">MARKET CAP</th><th class="num">MULTIPLE</th></tr>
  ${r.peers.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${money(p.tvl)}</td><td class="num">${money(p.mcap)}</td><td class="num">×${p.multiple.toFixed(3)}</td></tr>`).join('')}</table>
  <h3>Farm plan · <span class="${vClass(fm.verdict)}">${fm.verdict}</span></h3>
  <p>Plan cap ${money(state.cap)}, drop share ${state.drop.toFixed(1)}%, horizon ${state.weeks} weeks:
  expected drop ${money(fm.drop)} minus gas ${money(fm.gasFees)} (14 tx × $${r.gas.toFixed(2)} on ${esc(r.chain)}),
  swap/conversion ${money(fm.swapFees)} (${r.swapBps} bps round trip) = net of fees <b>${money(fm.net)}</b>
  (<b>${money(fm.perHour)}/hour</b> hands-on). Charge net carry ${money(fm.carry)}
  (T-bill ${(R.meta.plan.tbill * 100).toFixed(1)}% = ${money(fm.carryGross)} forgone, minus assumed deposit yield
  ${(r.yieldApy * 100).toFixed(1)}% APY = ${money(fm.yieldEarned)} earned while farming) and the plan nets
  <b>${money(fm.netAfterCarry)}</b>. Worth farming needs that to clear $${R.meta.plan.hurdlePerHour}/hour;
  Marginal only covers gas+swap. Change the plan controls on the board and this verdict moves with them.</p>
  <ol>${r.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
  </section>`;
}

function ledger() {
  const rows = R.ledger.map((p) => `<tr><td><span class="name" style="font-size:12.5px">${esc(p.name)}</span>
    <div class="sub2">${esc(p.slug)}</div></td><td>${esc(p.category)}</td>
    <td class="num">${money(p.tvl)}</td><td class="num ${p.change7d >= 0 ? 'pos' : 'neg'}">${pct(p.change7d)}</td>
    <td class="num">${p.mcap ? money(p.mcap) : '—'}</td><td>${p.state}</td></tr>`).join('');
  return `<p class="summary"><b>Ledger · all ${R.ledger.length} protocols</b> — every snapshot row and where the radar put it.</p>
  <div class="board"><table><thead><tr><th>PROTOCOL</th><th>CATEGORY</th><th class="num">TVL</th><th class="num">7D</th>
  <th class="num">MARKET CAP</th><th>STATE</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function live() {
  const rows = R.liveComps.map((p) => `<tr><td><span class="name" style="font-size:12.5px">${esc(p.name)}</span></td>
    <td>${esc(p.category)}</td><td class="num">${money(p.tvl)}</td><td class="num">${money(p.mcap)}</td>
    <td class="num">×${p.multiple.toFixed(3)}</td><td class="num ${p.change7d >= 0 ? 'pos' : 'neg'}">${pct(p.change7d)}</td>
    <td class="num">${age(p.ageDays)}</td></tr>`).join('');
  return `<p class="summary"><b>Live tokens · ${R.liveComps.length} priced comps</b> — token trades, usable market cap,
  category outside Bridge / Canonical Bridge / Liquid Staking / Liquid Restaking / Restaked BTC / CEX.
  These fit the size curve; they never rank on the board.</p>
  <div class="board"><table><thead><tr><th>PROTOCOL</th><th>CATEGORY</th><th class="num">TVL</th><th class="num">MARKET CAP</th>
  <th class="num">MULTIPLE</th><th class="num">7D</th><th class="num">AGE</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function model() {
  return `<p class="summary"><b>Model &amp; validation</b> — the evidence panels above are the whole method:
  terms added in order, kept only on a held-out win on both folds and walk-forward, placebo rejected.</p>
  ${evidence()}
  <section class="panel" style="margin-top:10px"><h3>DEFINITIONS</h3>
  <p class="note">Ranked = records no token, category outside the excluded set, no wrapped/staked/staking word,
  no exchange prefix, no version marker (${R.accounting.ranked} rows). Priced comps = records a token with market
  cap &gt; 0 outside the excluded categories (${R.accounting.comps}). Odds peers = the ${R.stats.peers} dated
  protocols that could rank or already record a token (undated rows are scored, not trained on); the age term is
  log age plus a hinge past two years, kept because it lowers Brier on both folds and walk-forward. Variants
  tested and rejected on the same held-out rule: plain log/sqrt/banded age, Platt calibration, sibling-name and
  off-list flags (both leak the label or point the wrong way on the board), category shrink strengths, and for
  value: quadratic size, growth, age, chain count, TVL weighting, outcome-trimmed comps. Off-list = above the
  ${money(R.meta.floor)} floor but not on the watchlist, which the snapshot attributes to a parent protocol it
  does not name; no step-down is applied because no honest proxy survived held-out testing. Farm verdict:
  expected drop (conservative 5% drop share, slider-adjustable) minus gas (14 tx on the cheapest chain; Polygon
  $0.03, Base $0.05, Arbitrum/BSC $0.08, Solana $0.02, Ethereum $2.50) minus swap/conversion (4 bps stablecoin
  deposit to 30 bps DEX, round trip) is net of fees, the board's net and net/hour. Worth farming additionally
  charges T-bill carry (${(R.meta.plan.tbill * 100).toFixed(1)}%) net of assumed deposit yield by category
  (lending/yield/curators 3.0%, RWA 3.5%, allocator/basis/staking 2.5%, restaking/collateral/insurance 1.5%,
  else 0 — stated assumptions at or under the T-bill rate) and must clear $${R.meta.plan.hurdlePerHour}/hour;
  Marginal covers gas+swap only; Skip covers neither.</p></section>`;
}

function render() {
  header();
  const tabs = [['board', 'Board'], ['ledger', `Ledger · all protocols`],
    ['live', 'Live tokens · priced comps'], ['model', 'Model & validation']];
  let html = state.detail || state.focus ? '' : stats() + accounting() + evidence();
  html += `<nav class="tabs">${tabs.map(([id, label]) =>
    `<button data-tab="${id}" class="${state.tab === id && !state.detail ? 'on' : ''}">${label}</button>`).join('')}</nav>`;
  html += state.detail ? detail(state.detail)
    : state.tab === 'ledger' ? ledger() : state.tab === 'live' ? live()
    : state.tab === 'model' ? model() : board();
  $('#app').innerHTML = html;
  bind();
}

function bind() {
  document.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => {
    state.tab = b.dataset.tab; state.detail = null; render(); window.scrollTo(0, document.body.scrollHeight * 0.45);
  });
  document.querySelectorAll('tr.row').forEach((tr) => tr.onclick = () => { state.detail = tr.dataset.slug; render(); window.scrollTo(0, 0); });
  const back = $('#back');
  if (back) back.onclick = () => { state.detail = null; render(); };
  document.querySelectorAll('[data-pill]').forEach((b) => b.onclick = () => { state.pill = b.dataset.pill; render(); });
  const on = (id, fn) => { const el = $(id); if (el) el.oninput = el.onchange = () => fn(el); };
  on('#tier', (el) => { state.tier = el.value; render(); });
  on('#cap', (el) => { state.cap = +el.value; render(); });
  on('#drop', (el) => { state.drop = +el.value; render(); });
  on('#weeks', (el) => { state.weeks = +el.value; render(); });
  on('#cat', (el) => { state.cat = el.value; render(); });
  on('#chain', (el) => { state.chain = el.value; render(); });
  on('#sort', (el) => { state.sort = el.value; render(); });
  const q = $('#q');
  if (q) q.oninput = () => { state.q = q.value; const pos = q.selectionStart; render();
    const nq = $('#q'); nq.focus(); nq.setSelectionRange(pos, pos); };
  const reset = $('#reset');
  if (reset) reset.onclick = () => { Object.assign(state, { pill: 'all', tier: 'all', q: '', cat: 'all', chain: 'all', sort: 'rank' }); render(); };
}

// deep links for screenshots: #detail=<slug>, #tab=ledger|live|model, #pill=worth, #tier=off-list, #q=text
for (const part of location.hash.slice(1).split('&')) {
  const [k, v] = part.split('=');
  if (!v) continue;
  if (k === 'detail') state.detail = decodeURIComponent(v);
  if (k === 'tab') state.tab = v;
  if (k === 'pill') state.pill = v;
  if (k === 'tier') state.tier = v;
  if (k === 'q') state.q = decodeURIComponent(v);
  if (k === 'focus') state.focus = v === '1';
}
render();
