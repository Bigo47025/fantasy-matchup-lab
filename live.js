// Runtime refresh from public, no-key endpoints (all send CORS headers, so the browser can call them directly).
// The committed snapshot is the fallback: if any call fails, the page keeps working from data/snapshot.json.

// Two ESPN hosts serve the same JSON; some networks and automated browsers get a 403 from one of them.
export const ESPN_HOSTS = ["site.web.api.espn.com", "site.api.espn.com"];
export const ESPN_SCOREBOARD = (season, week, host = ESPN_HOSTS[0]) =>
  `https://${host}/apis/site/v2/sports/football/nfl/scoreboard?dates=${season}&seasontype=2&week=${week}`;
export const SLEEPER_PROJ = (season, week) =>
  `https://api.sleeper.com/projections/nfl/${season}/${week}?season_type=regular`;
const ESPN_TO_SLEEPER = { WSH: "WAS" };
const tm = (a) => ESPN_TO_SLEEPER[a] || a;

// Turn a team's spread + game total into a projected score for each team (spread < 0 = home favoured).
export function impliedScores(total, spreadHome) {
  const r1 = (x) => Math.round(x * 10) / 10;
  const home = r1((total - spreadHome) / 2);
  return { home, away: r1(total - home) }; // the two scores always add up to the total
}

// Mirror of build_schedule() in scripts/refresh_data.py, for one scoreboard response.
export function parseScoreboard(d, week) {
  const byes = (d.week && d.week.teamsOnBye ? d.week.teamsOnBye : []).map((t) => tm(t.abbreviation)).sort();
  const games = [];
  for (const ev of d.events || []) {
    const comp = ev.competitions[0];
    const side = Object.fromEntries(comp.competitors.map((c) => [c.homeAway, c]));
    const g = {
      w: week, id: ev.id, date: ev.date, state: ev.status.type.state,
      home: tm(side.home.team.abbreviation), away: tm(side.away.team.abbreviation),
      indoor: !!(comp.venue && comp.venue.indoor),
    };
    if (g.state === "post") { g.hs = parseInt(side.home.score, 10); g.as = parseInt(side.away.score, 10); }
    const wx = ev.weather;
    if (wx && wx.temperature != null) {
      const label = [wx.displayValue, wx.conditionId].map((x) => (x == null ? "" : String(x))).find((x) => /[A-Za-z]/.test(x)) || "";
      g.wx = { temp: wx.temperature, text: label };
    }
    const o = (comp.odds || [])[0];
    if (o && o.overUnder != null && o.spread != null) {
      const favHome = !!(o.homeTeamOdds && o.homeTeamOdds.favorite);
      g.proj = impliedScores(o.overUnder, favHome ? -Math.abs(o.spread) : Math.abs(o.spread));
    }
    games.push(g);
  }
  return { games, byes };
}

async function getJson(url, ms = 20000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error(url + " -> HTTP " + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

async function getEspn(season, week) {
  let last;
  for (const host of ESPN_HOSTS) {
    try { return await getJson(ESPN_SCOREBOARD(season, week, host)); } catch (e) { last = e; }
  }
  throw last;
}

// Refresh the schedule for the given weeks. Returns {ok, weeks, error}. Mutates snap in place.
export async function refreshSchedule(snap, weeks) {
  const done = [];
  try {
    for (const w of weeks) {
      const d = await getEspn(snap.meta.season, w);
      const { games, byes } = parseScoreboard(d, w);
      if (!games.length) continue;
      const before = new Map(snap.games.filter((g) => g.w === w).map((g) => [g.id, g]));
      for (const g of games) {
        const old = before.get(g.id);
        if (g.state === "post" && old && (old.late || old.state !== "post")) g.late = true; // finished after the snapshot
        else if (old && old.late && g.state === "post") g.late = true;
      }
      snap.games = snap.games.filter((g) => g.w !== w).concat(games);
      snap.byes[String(w)] = byes;
      done.push(w);
    }
    return { ok: done.length > 0, weeks: done };
  } catch (e) {
    return { ok: false, weeks: done, error: String(e.message || e) };
  }
}

// Optional, heavier (~6 MB): refresh the source projections for one week.
export async function refreshProjections(snap, week) {
  const rows = await getJson(SLEEPER_PROJ(snap.meta.season, week), 60000);
  const idx = new Map(snap.players.map((p) => [p.id, p]));
  let n = 0;
  for (const r of rows) {
    const p = idx.get(String(r.player_id));
    const st = r.stats || {};
    if (!p || st.pts_ppr == null) continue;
    p.proj[String(week)] = [st.pts_ppr, st.pts_half_ppr, st.pts_std].map((x) => Math.round((x || 0) * 100) / 100);
    n++;
  }
  return n;
}
