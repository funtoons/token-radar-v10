# Token Launch Radar

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/c/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/funtoons/token-radar-v10/rank.svg)](https://make.fun/c/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/funtoons/token-radar-v10/reward.svg)](https://make.fun/c/token-radar-01)

Entry for the make.fun [token-radar-01](https://make.fun/c/token-radar-01) bounty:
the best token launch radar.

Pre-token protocols ranked by what their launch would be worth if the record
stayed as it is, and what to do about each one. Every number is recomputed from
the sealed DefiLlama snapshot by `main.ts` (Node 22, standard library only):

- 198 ranked rows = 40 watchlist + 20 off-list above the floor + 138 early,
  out of 758 protocols accounted for exactly (416 live-token, 144 never ranked).
- Value model: size curve + shrunk category offset fitted on 94 priced comps,
  terms kept only on a held-out win (2-fold RMSE and walk-forward median miss).
- Token odds: logistic peer model on 525 peers, Brier/AUC printed held-out.
- Farm verdicts net of gas and T-bill carry against a $25/hour hurdle, with
  plan cap / drop share / horizon controls that move the verdict live.

Run locally:

```
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```
