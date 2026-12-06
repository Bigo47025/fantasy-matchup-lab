#!/usr/bin/env python3
"""Refresh data/snapshot.json from public, no-key sources.

Sources (all public, no API key):
  * ESPN site API scoreboard   https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard
      -> schedule, final scores, byes, venue (indoor/outdoor), game-time weather, pre-game projected team scores
  * Sleeper public API         https://api.sleeper.app/v1/players/nfl            (names, teams, positions, injury status)
                               https://api.sleeper.com/stats/nfl/{season}/{week}       (weekly player stat lines)
                               https://api.sleeper.com/projections/nfl/{season}/{week} (weekly source projections)

Standard library only.  Usage:
    python3 scripts/refresh_data.py            # season 2026
    python3 scripts/refresh_data.py 2026       # explicit season

Nothing is invented: if a source does not return a number, the field is left out.
"""
import json
import math
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

SEASON = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else 2026
OUT = Path(__file__).resolve().parent.parent / "data" / "snapshot.json"
UA = {"User-Agent": "fantasy-matchup-lab/1.0 (+https://github.com/Bigo47025/fantasy-matchup-lab)"}
ESPN = ("https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard"
        "?dates={season}&seasontype=2&week={week}")
SLP_PLAYERS = "https://api.sleeper.app/v1/players/nfl"
SLP_STATS = "https://api.sleeper.com/stats/nfl/{season}/{week}?season_type=regular"
SLP_PROJ = "https://api.sleeper.com/projections/nfl/{season}/{week}?season_type=regular"
ESPN_TO_SLEEPER = {"WSH": "WAS"}          # ESPN abbreviation -> Sleeper abbreviation
FANTASY_POS = {"QB": "QB", "RB": "RB", "FB": "RB", "WR": "WR", "TE": "TE", "K": "K", "DEF": "DST"}
OUT_STATUSES = {"Out", "IR", "PUP", "Suspended", "NA", "COV"}
FORMS = ("pts_ppr", "pts_half_ppr", "pts_std")
LAST_WEEK = 18


def get(url, tries=4):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=90) as r:
                return json.load(r)
        except Exception as err:  # network hiccup: retry
            print("  retry", i + 1, url[:80], err)
            time.sleep(2 * (i + 1))
    raise RuntimeError("could not fetch " + url)


def tm(abbr):
    return ESPN_TO_SLEEPER.get(abbr, abbr)


def r1(x):
    return math.floor(x * 10 + 0.5) / 10   # round half up, same as the page's JavaScript


def r2(x):
    return round(float(x), 2)


def implied_scores(total, spread_home):
    """Turn a game total and the home team's spread into a projected score for each team.
    spread_home < 0 means home is favoured by that many points."""
    home = r1((total - spread_home) / 2.0)
    return home, r1(total - home)          # the two scores always add up to the total


def build_schedule():
    games, byes, teams = [], {}, {}
    for wk in range(1, LAST_WEEK + 1):
        d = get(ESPN.format(season=SEASON, week=wk))
        byes[wk] = sorted(tm(t["abbreviation"]) for t in d.get("week", {}).get("teamsOnBye", []))
        for ev in d.get("events", []):
            comp = ev["competitions"][0]
            side = {c["homeAway"]: c for c in comp["competitors"]}
            h, a = tm(side["home"]["team"]["abbreviation"]), tm(side["away"]["team"]["abbreviation"])
            for s in (side["home"], side["away"]):
                t = s["team"]
                teams[tm(t["abbreviation"])] = {"name": t["displayName"], "short": t["shortDisplayName"]}
            state = ev["status"]["type"]["state"]          # pre | in | post
            g = {"w": wk, "id": ev["id"], "date": ev["date"], "state": state, "home": h, "away": a,
                 "indoor": bool(comp.get("venue", {}).get("indoor"))}
            if state == "post":
                g["hs"], g["as"] = int(side["home"]["score"]), int(side["away"]["score"])
            wx = ev.get("weather") or {}
            if wx.get("temperature") is not None:
                cond = wx.get("conditionId", "")
                txt = wx.get("displayValue", "")
                # ESPN sometimes puts the wind/condition words in either field; keep the one with letters
                label = next((x for x in (txt, cond) if any(ch.isalpha() for ch in x)), "")
                g["wx"] = {"temp": wx["temperature"], "text": label}
            odds = comp.get("odds") or []
            if odds and odds[0].get("overUnder") is not None and odds[0].get("spread") is not None:
                o = odds[0]
                fav_home = bool(o.get("homeTeamOdds", {}).get("favorite"))
                spread_home = -abs(o["spread"]) if fav_home else abs(o["spread"])
                g["proj"] = dict(zip(("home", "away"), implied_scores(o["overUnder"], spread_home)))
            games.append(g)
        time.sleep(0.2)
    return games, byes, teams


def main():
    print("ESPN schedule...")
    games, byes, teams = build_schedule()
    done = {(g["w"], t) for g in games if g["state"] == "post" for t in (g["home"], g["away"])}
    completed_weeks = sorted({g["w"] for g in games if g["state"] == "post"})
    cur = max((w for w in range(1, LAST_WEEK + 1)
               if any(g["w"] == w and g["state"] in ("post", "in") for g in games)), default=1)
    target = cur + 1 if (any(g["state"] != "pre" for g in games if g["w"] == cur)) else cur
    target = min(target, LAST_WEEK)
    print("current week", cur, "-> target week", target)

    print("Sleeper players...")
    people = get(SLP_PLAYERS)

    print("Sleeper weekly stats...")
    players, allowed = {}, {}
    for wk in completed_weeks:
        rows = get(SLP_STATS.format(season=SEASON, week=wk))
        for r in rows:
            p = r.get("player") or {}
            pos = FANTASY_POS.get(p.get("position"))
            team, opp = r.get("team"), r.get("opponent")
            if not pos or not team or not opp or (wk, team) not in done:
                continue
            st = r["stats"]
            if not st.get("gp") and pos != "DST":
                continue
            pts = [r2(st.get(k, 0)) for k in FORMS]
            snap = None
            if pos in ("QB", "RB", "WR", "TE") and st.get("tm_off_snp") and st.get("off_snp") is not None:
                snap = round(100.0 * st["off_snp"] / st["tm_off_snp"])
            pid = str(r["player_id"])
            ent = players.setdefault(pid, {"rows": []})
            # row layout: [week, opp, ppr, half, std, targets, rush_att, pass_att, snap_pct]
            ent["rows"].append([wk, opp, *pts, int(st.get("rec_tgt", 0)), int(st.get("rush_att", 0)),
                                int(st.get("pass_att", 0)), snap])
            # fantasy points allowed to a position = what that position scored against the defense
            allowed.setdefault(opp, {}).setdefault(pos, {}).setdefault(wk, [0.0, 0.0, 0.0])
            for i in range(3):
                allowed[opp][pos][wk][i] += pts[i]
        print("  week", wk, len(rows), "rows")
        time.sleep(0.2)

    print("Sleeper projections...")
    proj = {}
    for wk in range(target, LAST_WEEK + 1):
        for r in get(SLP_PROJ.format(season=SEASON, week=wk)):
            pos = FANTASY_POS.get((r.get("player") or {}).get("position"))
            st = r.get("stats") or {}
            if not pos or st.get("pts_ppr") is None or r.get("team") is None:
                continue
            proj.setdefault(str(r["player_id"]), {})[str(wk)] = [r2(st.get(k, 0)) for k in FORMS]
        time.sleep(0.2)

    out_players = []
    for pid, ent in players.items():
        p = people.get(pid) or {}
        pos = FANTASY_POS.get(p.get("position"))
        team = p.get("team")
        if not pos or not team:
            continue
        name = p.get("full_name") or f"{p.get('first_name', '')} {p.get('last_name', '')}".strip()
        if pos == "DST":
            name = f"{teams.get(team, {}).get('short', team)} D/ST"
        ent["rows"].sort()
        out_players.append({"id": pid, "n": name, "pos": pos, "tm": team,
                            "inj": p.get("injury_status"), "out": p.get("injury_status") in OUT_STATUSES,
                            "dc": p.get("depth_chart_order"), "rows": ent["rows"],
                            "proj": proj.get(pid, {})})
    # players with a current projection but no stat line yet (e.g. returning from injury) are skipped on purpose:
    # without any real game data there is nothing honest to grade.
    out_players.sort(key=lambda x: (x["pos"], x["n"]))
    allowed_out = {t: {pos: sorted([[wk, *[round(v, 2) for v in vals]] for wk, vals in wk_map.items()])
                       for pos, wk_map in pm.items()} for t, pm in allowed.items()}

    snap = {
        "meta": {
            "season": SEASON,
            "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "current_week": cur, "target_week": target, "completed_weeks": completed_weeks,
            "last_week": LAST_WEEK,
            "sources": ["ESPN site API (scoreboard)", "Sleeper public API (players, stats, projections)"],
            "row_layout": ["week", "opponent", "pts_ppr", "pts_half_ppr", "pts_std", "targets",
                           "rush_att", "pass_att", "snap_pct"],
        },
        "teams": teams, "byes": {str(k): v for k, v in byes.items()},
        "games": games, "allowed": allowed_out, "players": out_players,
    }
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps(snap, separators=(",", ":")))
    print(f"wrote {OUT} ({OUT.stat().st_size // 1024} KB): {len(out_players)} players, "
          f"{len(games)} games, weeks done {completed_weeks[-1] if completed_weeks else 0}")


if __name__ == "__main__":
    main()
