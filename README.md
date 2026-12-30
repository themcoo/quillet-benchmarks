# Quillet / Nightingale V3 — Benchmark Reports

Live Polish HTML report (14,000 duplicate-pair games, exact endgame audit):

- **https://themcoo.github.io/quillet-benchmarks/**

## Contents

- **7 pairings × 1,000 exact duplicate pairs (2,000 games/pairing, reversed starting player on identical seeds)**
  - `NWL23` (English): Nightingale V3 vs HastyBot, BestBot, Quackle (`ChampionshipPlayer`), FastMlBot (`macondo-tf`)
  - `OSPS53` (Polish): Nightingale V3 vs HastyBot, BestBot, Quackle (`ChampionshipPlayer`)
- Multi-page static site (`index.html`, `nwl23.html`, `osps53.html`, `endgame.html`, `highlights.html`, `games.html`) with chunked 100-game archives under `data/` so every page loads quickly in the browser.
- Baseline engine snapshot: `main` (`e22ec93`). All `bag == 0` endgame turns audited with `ZeroWindowEndgameSolver`.
