# Quillet / Nightingale V3 — Benchmark Reports

Live Polish HTML reports (indexed by date, with full exact endgame audit and game viewer):

- **https://themcoo.github.io/quillet-benchmarks/**

## Directory Layout (Dated Reports)

- **[`2026-12-31/`](2026-12-31/index.html)** — 14,000 duplicate-pair games, Nightingale V3 (`aa881e0`) with uniform **6,000 / 6,000 / 6,000 ms** budgets (4,486 affected games replayed from the exact first affected turn `bag <= 3`; 9,514 unchanged games preserved), audited (`5 / 1,724` endgame mistakes). Overall: **55.11%** (`+14.65` spread).
- **[`2026-12-28/`](2026-12-28/index.html)** — 14,000 duplicate-pair games, baseline Nightingale V3 (`e22ec93`) with **6,000 / 5,000 / 8,000 ms** budgets vs Macondo (`HastyBot`, `BestBot`, `FastMlBot`) and `Quackle` (`ChampionshipPlayer`) on `NWL23` and `OSPS53`, audited (`6 / 1,736` endgame mistakes). Overall: **55.17%** (`+14.65` spread).
- **[`pr138/`](pr138/summary.json)** — Raw 3,500-game chunked data and summary for PR #138's 6,000 ms paired evaluation.

Each dated report is self-contained (multi-page static site with chunked 100-game archives under `<date>/data/`) and opens with a **Zakres benchmarku** section explaining what was measured.
