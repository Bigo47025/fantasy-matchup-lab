<div align="center">

<a href="https://bigo47025.github.io/fantasy-matchup-lab/"><img src="docs/hero.png" alt="Fantasy Matchup Lab screenshot" width="100%"></a>

# Fantasy Matchup Lab

**Grades every fantasy football player 0-100 by matchup so start/sit calls are easier to reason about.**

<a href="https://bigo47025.github.io/fantasy-matchup-lab/"><img alt="Live demo" src="https://img.shields.io/badge/Live_demo-open-22c55e?style=for-the-badge&logo=githubpages&logoColor=white"></a>
<img alt="JavaScript" src="https://img.shields.io/badge/JavaScript-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black">
<img alt="Python" src="https://img.shields.io/badge/Python-3776AB?style=for-the-badge&logo=python&logoColor=white">
<img alt="GitHub Actions" src="https://img.shields.io/badge/GitHub_Actions-2088FF?style=for-the-badge&logo=githubactions&logoColor=white">
<a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/License-MIT-3fb950?style=for-the-badge"></a>

### [Open the live app →](https://bigo47025.github.io/fantasy-matchup-lab/)

</div>

**A decision aid, not advice. No guarantees. Unofficial fan project, not affiliated with the NFL, ESPN or Sleeper.**

Fantasy Matchup Lab gives every NFL fantasy player a **0-100 matchup grade** for the week, with a plain-English reason. It ranks your roster by position, settles "who do I start?" between 2-3 players, lets you drag what-if sliders (a WR1 is out, bad weather, a different game script) and watch the rankings move, and compares trades by rest-of-season value.

## Features

| Tab | What it does |
| --- | --- |
| **Start / Sit** | Search and add players (QB, RB, WR, TE, K, D/ST). Pick PPR, half-PPR or standard. Get a suggested lineup and a ranking per position, each with four factor bars and a "why this grade" note. |
| **Compare** | Pick 2-3 players and get a head-to-head verdict and which factor decided it. |
| **Scenario** | Sliders for weather and game script, "mark a player out" (his targets and carries go to teammates), and how much of that volume teammates absorb. Baseline vs scenario grades and rank changes update live. |
| **Trade** | Players on each side, through week 16/17/18, either "stats + schedule" or the source's own weekly projections. Shows points over replacement level, week by week, with byes counted as zero. |
| **How it works** | The weights, formulas, data sources and limits, inside the app. |

Your roster is stored only in your own browser (`localStorage`). Nothing is sent anywhere.

<p>
<img src="docs/screenshots/compare.png" alt="Head-to-head compare of three receivers" width="49%">
<img src="docs/screenshots/scenario.png" alt="Scenario sliders with baseline vs scenario rankings" width="49%">
</p>
<p>
<img src="docs/screenshots/trade.png" alt="Trade tool showing value over replacement" width="49%">
<img src="docs/screenshots/mobile.png" alt="Mobile layout" width="30%">
</p>

## How it works

### How the grade is built

Each factor is scored 0-100, then combined with these weights. A factor with no public data is dropped and the rest are re-weighted (the player card says what was left out).

| Factor | QB / RB / WR / TE | K | D/ST | How it is scored |
| --- | --- | --- | --- | --- |
| Opponent matchup | 35% | 30% | 40% | Fantasy points the opponent allowed to that position, half season average and half last 4 games, vs the league. 60% league rank, 40% distance from average. |
| Recent form | 25% | 30% | 20% | Points per game over the player's last 4 team games, ranked against the position. |
| Usage | 20% | n/a | n/a | WR/TE: share of team targets + snap share. RB: carries + targets per game + snap share. QB: pass attempts + rushes per game. |
| Game environment | 20% | 40% | 40% | The team's projected score (ESPN's pre-game projection, or a season-average proxy when ESPN has none) and home/away. For a defense it uses the *opponent's* projected score. |

"Fantasy points allowed" is computed by this project from the real weekly stat lines: for each game, what the opposing team's QBs, RBs, WRs, TEs, kicker and defense scored. In the PPR format the totals match the `fan_pts_allow_*` fields Sleeper publishes for defenses.

**What-if sliders are assumptions, not data.** Weather shifts outdoor games only (passing games and kickers down, RBs and defenses up). Game script moves RBs one way and QB/WR/TE the other. "Player out" reassigns his last-4-game targets and carries to teammates in proportion to their own usage, then turns the extra volume into points using the position's average points per target or touch.

**Trade value:** for each remaining week, baseline points per game (half season, half last 4) × a matchup multiplier (the opponent's points-allowed ratio, shrunk halfway to 1). Then it subtracts a replacement-level player (QB13, RB30, WR30, TE13, K13, D/ST13 in a 12-team league). Healthy and same role are assumed.

## Tech

- JavaScript
- Python
- GitHub Actions
- No build step, no framework, no server: static files on GitHub Pages

## Run locally

```sh
git clone https://github.com/Bigo47025/fantasy-matchup-lab.git
cd fantasy-matchup-lab
```

No build step and no packages. Any static server works (the page uses ES modules, so it must be served, not opened as a file).

```bash
python3 -m http.server 8000     # then open http://localhost:8000
python3 scripts/refresh_data.py # optional: refresh the data snapshot
node --test                     # model and parser tests (Node 20+)
python3 -m unittest discover tests
```

## Project structure

```text
fantasy-matchup-lab/
├── assets/
│   ├── css/  # styles
│   │   └── styles.css  # The interface
│   ├── img/  # icons and images
│   │   ├── banner.svg
│   │   └── icon.svg
│   └── js/  # app code
│       ├── app.js  # The interface
│       ├── live.js  # Runtime ESPN and Sleeper calls, with the snapshot as fallback
│       └── model.js  # The whole scoring model: grades, rankings, scenarios, trade value.…
├── data/  # data files the app reads
│   └── snapshot.json  # Cached data (about 370 KB)
├── docs/
│   ├── screenshots/  # screenshots used in this README
│   │   ├── compare.png
│   │   ├── mobile.png
│   │   ├── rankings.png
│   │   ├── scenario.png
│   │   ├── start-sit.png
│   │   └── trade.png
│   ├── hero.png  # README hero image
│   └── social-preview.png  # 1280×640 link preview image
├── scripts/
│   └── refresh_data.py  # Rebuilds the snapshot from the public endpoints
├── tests/  # Model checks (node --test) and refresh-script checks (unittest)
│   ├── model.test.js
│   └── test_refresh.py
├── index.html  # the page (GitHub Pages serves it from the repo root)
├── LICENSE  # MIT
├── package.json
└── README.md
```

## Notes and limits

### Honest limits

- It is a simple, transparent model, not a forecast. A high grade means a favorable situation. It does not know about game-day inactives, coaching changes or the weather after ESPN's forecast.
- Grades describe the *situation*. A depth player with a great matchup can outrank a star with a hard one, so look at the form and source-projection numbers on each card too.
- Only completed games count as stats, and a player with no games this season can't be graded.
- Data is third-party and can be wrong or late.

## Credits and sources

### Data sources (public, no API key)

| Source | Used for | Endpoint |
| --- | --- | --- |
| ESPN site API | Schedule, final scores, byes, indoor/outdoor, game-time forecast, pre-game projected team scores (converted from ESPN's published game total and margin; no lines are shown or linked) | `https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=2026&seasontype=2&week=N` |
| Sleeper public API | Weekly player stat lines (points, targets, carries, pass attempts, snaps), names, teams, injury status | `https://api.sleeper.com/stats/nfl/2026/N?season_type=regular`, `https://api.sleeper.app/v1/players/nfl` |
| Sleeper public API | Weekly source projections (shown next to the grade and used by the trade tool's "source projections" method) | `https://api.sleeper.com/projections/nfl/2026/N?season_type=regular` |

**At runtime** the page loads `data/snapshot.json` (a committed cache) and then calls ESPN directly from your browser to refresh the schedule, byes, forecast and projected scores for the current and next week. If that call fails, the snapshot is used and the banner says so. The "How it works" tab has a button to pull fresh Sleeper projections too (about 6 MB).

**Snapshot refresh:** `python3 scripts/refresh_data.py` rebuilds `data/snapshot.json`. The GitHub Action in `.github/workflows/refresh-data.yml` runs it every morning from September to January, runs the tests, and commits the file if it changed.

#### What is *not* in the model

No public free source gives these, so they are left out rather than guessed: air-yards share, route participation, red-zone target share, offensive-line or cornerback matchups, and live injury reports after the snapshot time. The snapshot's injury status is shown as a tag; check an official injury report before lock.

## License

Released under the [MIT License](LICENSE).

MIT. See [LICENSE](LICENSE).
