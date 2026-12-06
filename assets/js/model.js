// Fantasy Matchup Lab: the whole scoring model. Pure functions, no DOM, so it runs in the
// browser and in Node tests. All inputs come from data/snapshot.json (see scripts/refresh_data.py).

export const POS = ["QB", "RB", "WR", "TE", "K", "DST"];
export const FORMATS = { ppr: { i: 0, label: "PPR" }, half: { i: 1, label: "Half-PPR" }, std: { i: 2, label: "Standard" } };
// Starter-level cut used as "replacement level" in a 12-team league (rank of the first player you'd drop).
export const REPLACEMENT_RANK = { QB: 13, RB: 30, WR: 30, TE: 13, K: 13, DST: 13 };

// Weights of the four factors in the 0-100 grade. A factor with no data is dropped and the rest re-weighted.
export const WEIGHTS = {
  QB: { allowed: 0.35, form: 0.25, usage: 0.2, env: 0.2 },
  RB: { allowed: 0.35, form: 0.25, usage: 0.2, env: 0.2 },
  WR: { allowed: 0.35, form: 0.25, usage: 0.2, env: 0.2 },
  TE: { allowed: 0.35, form: 0.25, usage: 0.2, env: 0.2 },
  K: { allowed: 0.3, form: 0.3, env: 0.4 },
  DST: { allowed: 0.4, form: 0.2, env: 0.4 },
};

const clamp = (x, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, x));
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const sum = (a) => a.reduce((s, x) => s + x, 0);
const r1 = (x) => Math.round(x * 10) / 10;
const ord = (n) => n + (["th", "st", "nd", "rd"][(n % 100 >> 3) ^ 1 && n % 10 < 4 ? n % 10 : 0]);

// Position -> label for sentences
const POS_LABEL = { QB: "QBs", RB: "RBs", WR: "WRs", TE: "TEs", K: "kickers", DST: "opposing D/STs" };

export function buildModel(snap) {
  const meta = snap.meta;
  const sched = new Map(); // "week|team" -> {g, opp, home}
  const doneWeeks = {}; // team -> [weeks]
  const results = {}; // team -> {week: {pf, pa}}
  const byeSet = new Set();
  for (const [w, list] of Object.entries(snap.byes || {})) for (const t of list) byeSet.add(`${w}|${t}`);
  for (const g of snap.games) {
    sched.set(`${g.w}|${g.home}`, { g, opp: g.away, home: true });
    sched.set(`${g.w}|${g.away}`, { g, opp: g.home, home: false });
    // a game that finished after the snapshot was taken has no stat lines yet, so it is not counted as data
    if (g.state === "post" && !g.late) {
      (doneWeeks[g.home] ||= []).push(g.w);
      (doneWeeks[g.away] ||= []).push(g.w);
      (results[g.home] ||= {})[g.w] = { pf: g.hs, pa: g.as };
      (results[g.away] ||= {})[g.w] = { pf: g.as, pa: g.hs };
    }
  }
  for (const t of Object.keys(doneWeeks)) doneWeeks[t].sort((a, b) => a - b);
  const teams = Object.keys(snap.teams).sort();
  const last4 = (t) => (doneWeeks[t] || []).slice(-4);

  // ---- points allowed to each position (season average and last-4 average), per format ----
  const allowedMap = {}; // team -> pos -> {w: [ppr, half, std]}
  for (const [t, pm] of Object.entries(snap.allowed))
    for (const [pos, rows] of Object.entries(pm)) {
      allowedMap[t] ||= {};
      allowedMap[t][pos] = Object.fromEntries(rows.map((r) => [r[0], r.slice(1)]));
    }
  const allowedAvg = (t, pos, fi) => {
    const m = (allowedMap[t] && allowedMap[t][pos]) || {};
    const val = (w) => (m[w] ? m[w][fi] : 0); // a game where the position scored nothing counts as 0
    const dw = doneWeeks[t] || [];
    return { season: mean(dw.map(val)), l4: mean(last4(t).map(val)), games: dw.length };
  };
  const dvp = {}; // fi -> pos -> {team: {season,l4,blend,rank}, lgSeason, lgL4}
  for (const fi of [0, 1, 2]) {
    dvp[fi] = {};
    for (const pos of POS) {
      const per = {};
      for (const t of teams) per[t] = allowedAvg(t, pos, fi);
      const valid = teams.filter((t) => per[t].season != null);
      const lgSeason = mean(valid.map((t) => per[t].season));
      const lgL4 = mean(valid.map((t) => per[t].l4));
      for (const t of valid) per[t].ratio = 0.5 * per[t].season / lgSeason + 0.5 * per[t].l4 / lgL4;
      const order = [...valid].sort((a, b) => per[b].ratio - per[a].ratio);
      order.forEach((t, i) => (per[t].rank = i + 1));
      dvp[fi][pos] = { per, lgSeason, lgL4, n: valid.length };
    }
  }

  // ---- points scored / allowed by team (for the projected-score fallback) ----
  const teamPF = {}, teamPA = {};
  for (const t of teams) {
    const rs = Object.values(results[t] || {});
    teamPF[t] = mean(rs.map((r) => r.pf));
    teamPA[t] = mean(rs.map((r) => r.pa));
  }
  const leagueAvgPts = mean(teams.map((t) => teamPF[t]).filter((x) => x != null)) ?? 22;

  // ---- team targets / carries per game (for usage shares) ----
  const teamTgt = {}, teamRush = {};
  for (const p of snap.players)
    for (const r of p.rows) {
      (teamTgt[p.tm] ||= {})[r[0]] = (teamTgt[p.tm][r[0]] || 0) + r[5];
      (teamRush[p.tm] ||= {})[r[0]] = (teamRush[p.tm][r[0]] || 0) + r[6];
    }

  // ---- per-player stat summaries ----
  const stat = new Map();
  for (const p of snap.players) {
    const l4w = new Set(last4(p.tm));
    const rows = p.rows;
    const lr = rows.filter((r) => l4w.has(r[0]));
    const pts = (rs, fi) => mean(rs.map((r) => r[2 + fi]));
    const s = {
      games: rows.length,
      l4games: lr.length,
      ppg: [0, 1, 2].map((fi) => pts(rows, fi)),
      l4ppg: [0, 1, 2].map((fi) => pts(lr, fi)),
      tgtpg: mean(lr.map((r) => r[5])),
      rushpg: mean(lr.map((r) => r[6])),
      attpg: mean(lr.map((r) => r[7])),
      snap: mean(lr.map((r) => r[8]).filter((x) => x != null)),
      tgtShare: mean(lr.map((r) => (teamTgt[p.tm][r[0]] ? r[5] / teamTgt[p.tm][r[0]] : 0))),
      rushShare: mean(lr.map((r) => (teamRush[p.tm][r[0]] ? r[6] / teamRush[p.tm][r[0]] : 0))),
    };
    s.oppPG = s.tgtpg != null ? s.tgtpg + s.rushpg : null; // touches proxy for RBs
    s.dropbacks = s.attpg != null ? s.attpg + s.rushpg : null; // QB usage proxy
    stat.set(p.id, s);
  }
  const byId = new Map(snap.players.map((p) => [p.id, p]));
  // pools used for percentiles
  const pools = {};
  for (const pos of POS) {
    pools[pos] = snap.players.filter((p) => p.pos === pos && stat.get(p.id).games >= 4 && stat.get(p.id).l4games >= 2 && !p.out);
  }
  const pctOf = (values, v) => {
    if (!values.length) return null;
    let below = 0, eq = 0;
    for (const x of values) { if (x < v) below++; else if (x === v) eq++; }
    return (100 * (below + eq / 2)) / values.length;
  };
  const poolVals = {}; // pos -> metric -> fi -> sorted
  const metricVals = (pos, key, fi) => {
    const k = `${pos}|${key}|${fi}`;
    if (!poolVals[k]) {
      poolVals[k] = pools[pos].map((p) => {
        const s = stat.get(p.id);
        return key === "l4ppg" ? s.l4ppg[fi] : s[key];
      }).filter((x) => x != null);
    }
    return poolVals[k];
  };
  // average points per opportunity (target for WR/TE, touch for RB) -> used to turn extra volume into points
  const yieldCache = {};
  const yieldFor = (pos, fi) => {
    const k = pos + fi;
    if (yieldCache[k] == null) {
      const ps = pools[pos];
      const pts = sum(ps.map((p) => stat.get(p.id).l4ppg[fi]));
      const opp = sum(ps.map((p) => (pos === "RB" ? stat.get(p.id).oppPG : stat.get(p.id).tgtpg)));
      yieldCache[k] = opp > 0 ? pts / opp : 0;
    }
    return yieldCache[k];
  };

  const gameFor = (team, week) => sched.get(`${week}|${team}`) || null;
  const isBye = (team, week) => byeSet.has(`${week}|${team}`);

  function projectedPoints(team, week) {
    const e = gameFor(team, week);
    if (!e) return null;
    const side = e.home ? "home" : "away";
    if (e.g.proj && e.g.state !== "post") return { pts: e.g.proj[side], src: "ESPN pre-game projection" };
    if (teamPF[team] == null || teamPA[e.opp] == null) return null;
    return { pts: (teamPF[team] + teamPA[e.opp]) / 2, src: "season-average proxy" };
  }

  // Scenario shape: { scope: "ALL" | team, weather: 0-100, script: -100..100 (+ = scope team leading),
  //                   out: [playerId], absorb: 0-1 }
  const NO_SCEN = { scope: "ALL", weather: 0, script: 0, out: [], absorb: 0.75 };

  function vacated(scen) {
    // usage that teammates inherit when a player is marked out
    const boost = new Map(); // playerId -> {dTgt, dRush}
    for (const id of scen.out || []) {
      const x = byId.get(id);
      if (!x || x.pos === "QB" || x.pos === "K" || x.pos === "DST") continue;
      const sx = stat.get(id);
      const mates = snap.players.filter((p) => p.tm === x.tm && p.id !== id && !(scen.out || []).includes(p.id) && ["RB", "WR", "TE"].includes(p.pos));
      const tw = sum(mates.map((p) => stat.get(p.id).tgtpg || 0));
      const rm = mates.filter((p) => p.pos === "RB");
      const rw = sum(rm.map((p) => stat.get(p.id).rushpg || 0));
      for (const m of mates) {
        const sm = stat.get(m.id);
        const b = boost.get(m.id) || { dTgt: 0, dRush: 0 };
        if (tw > 0) b.dTgt += (sx.tgtpg || 0) * scen.absorb * ((sm.tgtpg || 0) / tw);
        if (m.pos === "RB" && rw > 0) b.dRush += (sx.rushpg || 0) * scen.absorb * ((sm.rushpg || 0) / rw);
        boost.set(m.id, b);
      }
    }
    return boost;
  }

  function grade(p, week, fmt, scen = NO_SCEN, boostMap = null) {
    const fi = FORMATS[fmt].i;
    const s = stat.get(p.id);
    const res = { id: p.id, name: p.n, pos: p.pos, team: p.tm, week, grade: null, status: "ok", factors: [], missing: [], why: "" };
    if (isBye(p.tm, week)) return { ...res, status: "bye", why: `${p.tm} is on a bye in week ${week}.` };
    const ge = gameFor(p.tm, week);
    if (!ge) return { ...res, status: "nogame", why: `No ${p.tm} game found for week ${week}.` };
    if (scen.out && scen.out.includes(p.id)) return { ...res, status: "out", why: "Marked out in the scenario." };
    if (p.out) res.flagOut = true;
    if (s.games === 0) return { ...res, status: "nodata", why: "No games played this season in the data." };
    const opp = ge.opp;
    res.opp = opp; res.home = ge.home; res.game = ge.g;
    const w = { ...WEIGHTS[p.pos] };
    const boost = (boostMap && boostMap.get(p.id)) || { dTgt: 0, dRush: 0 };
    const parts = [];

    // 1) opponent points allowed to this position
    const d = dvp[fi][p.pos];
    const o = d.per[opp];
    if (o && o.ratio != null) {
      // 60% where the defense ranks among the league (rank 1 = 100, last = 0), 40% how far its ratio is from average
      const rankScore = d.n > 1 ? (100 * (d.n - o.rank)) / (d.n - 1) : 50;
      const score = clamp(0.6 * rankScore + 0.4 * clamp(50 + 100 * (o.ratio - 1)));
      res.allowed = { season: o.season, l4: o.l4, lgSeason: d.lgSeason, lgL4: d.lgL4, rank: o.rank, n: d.n };
      parts.push({ key: "allowed", label: "Opponent matchup", score, weight: w.allowed,
        text: `${opp}${p.pos === "DST" ? "'s offense has given up" : " has allowed"} the ${ord(o.rank)}-most ${FORMATS[fmt].label} points ${p.pos === "DST" ? "to" : "to"} ${POS_LABEL[p.pos]} (${r1(o.season)}/game this season, ${r1(o.l4)} over the last 4, league average ${r1(d.lgSeason)})`});
    } else res.missing.push("opponent points allowed");

    // 2) recent form
    const baseL4 = s.l4ppg[fi];
    let formPts = baseL4 != null ? baseL4 : s.ppg[fi];
    const formNote = baseL4 != null ? "last 4 games" : "season (no games in the last 4)";
    const yld = p.pos === "RB" ? yieldFor("RB", fi) : yieldFor(p.pos, fi) ;
    const dPts = p.pos === "RB" ? (boost.dRush + boost.dTgt) * yld : boost.dTgt * yld;
    formPts += dPts;
    const fp = pctOf(metricVals(p.pos, "l4ppg", fi), formPts);
    if (fp != null && formPts != null) {
      res.form = { ppg: formPts, season: s.ppg[fi], l4: baseL4, pct: fp, bonus: dPts };
      parts.push({ key: "form", label: "Recent form", score: fp, weight: w.form,
        text: `${r1(formPts)} ${FORMATS[fmt].label} points per game over the ${formNote}${dPts ? ` (including +${r1(dPts)} from vacated volume)` : ""}, better than ${Math.round(fp)}% of ${POS_LABEL[p.pos]}`});
    } else res.missing.push("recent form");

    // 3) usage (targets / carries / snap share / dropbacks)
    if (w.usage != null) {
      let u = null, text = "";
      const snapNote = s.snap != null ? `${Math.round(s.snap)}% of offensive snaps` : null;
      if (p.pos === "WR" || p.pos === "TE") {
        const tcount = teamTgt[p.tm] ? mean(last4(p.tm).map((wk) => teamTgt[p.tm][wk] || 0)) : null;
        const share = s.tgtShare != null ? s.tgtShare + (tcount ? boost.dTgt / tcount : 0) : null;
        const a = share != null ? pctOf(metricVals(p.pos, "tgtShare", fi), share) : null;
        const b = s.snap != null ? pctOf(metricVals(p.pos, "snap", fi), s.snap) : null;
        u = blend([[a, 0.6], [b, 0.4]]);
        if (share != null) { res.usage = { share, snap: s.snap, tgt: (s.tgtpg || 0) + boost.dTgt }; text = `${Math.round(share * 100)}% of team targets (${r1((s.tgtpg || 0) + boost.dTgt)}/game)${snapNote ? ", " + snapNote : ""}`; }
      } else if (p.pos === "RB") {
        const opps = s.oppPG != null ? s.oppPG + boost.dRush + boost.dTgt : null;
        const a = opps != null ? pctOf(metricVals("RB", "oppPG", fi), opps) : null;
        const b = s.snap != null ? pctOf(metricVals("RB", "snap", fi), s.snap) : null;
        u = blend([[a, 0.6], [b, 0.4]]);
        if (opps != null) { res.usage = { touches: opps, carries: (s.rushpg || 0) + boost.dRush, tgt: (s.tgtpg || 0) + boost.dTgt, snap: s.snap }; text = `${r1(opps)} touches per game (${r1((s.rushpg || 0) + boost.dRush)} carries + ${r1((s.tgtpg || 0) + boost.dTgt)} targets)${snapNote ? ", " + snapNote : ""}`; }
      } else if (p.pos === "QB") {
        const db = s.dropbacks;
        u = db != null ? pctOf(metricVals("QB", "dropbacks", fi), db) : null;
        if (db != null) { res.usage = { dropbacks: db, snap: s.snap }; text = `${r1(db)} pass attempts plus rushes per game${snapNote ? ", " + snapNote : ""}`; }
      }
      if (u != null) parts.push({ key: "usage", label: "Usage", score: u, weight: w.usage, text });
      else res.missing.push("usage (targets / carries / snaps)");
    }

    // 4) game environment: projected team score, home/away
    const pp = projectedPoints(p.tm, week);
    const oppPP = projectedPoints(opp, week);
    const wantPts = p.pos === "DST" ? (oppPP ? oppPP.pts : null) : pp ? pp.pts : null;
    if (wantPts != null) {
      const score = clamp(50 + 3.5 * (p.pos === "DST" ? leagueAvgPts - wantPts : wantPts - leagueAvgPts) + (ge.home ? 2 : -2));
      res.env = { team: pp && pp.pts, opp: oppPP && oppPP.pts, src: (p.pos === "DST" ? oppPP : pp).src, home: ge.home, indoor: ge.g.indoor, wx: ge.g.wx, leagueAvg: leagueAvgPts };
      const subject = p.pos === "DST" ? `${opp} is projected for ${r1(wantPts)} points (league average ${r1(leagueAvgPts)}), fewer is better for a defense` : `${p.tm} is projected for ${r1(wantPts)} points (league average ${r1(leagueAvgPts)})`;
      parts.push({ key: "env", label: "Game environment", score, weight: w.env,
        text: `${subject}; playing ${ge.home ? "at home" : "on the road"}${ge.g.indoor ? " indoors" : ge.g.wx ? ` outdoors (${ge.g.wx.temp}°F, ${String(ge.g.wx.text).toLowerCase()})` : " outdoors"} [${(p.pos === "DST" ? oppPP : pp).src}]` });
    } else res.missing.push("game environment (no projected score)");

    if (!parts.length) return { ...res, status: "nodata", why: "Not enough data to grade this player." };
    const tw = sum(parts.map((x) => x.weight));
    let g = sum(parts.map((x) => x.score * x.weight)) / tw;
    res.base = g;
    // what-if sliders: user assumptions, not data. They shift the grade directly.
    const adj = [];
    const inScope = scen.scope === "ALL" || scen.scope === p.tm || scen.scope === opp;
    if (inScope && scen.weather > 0 && !ge.g.indoor) {
      const k = { QB: -0.25, WR: -0.25, TE: -0.25, K: -0.35, RB: 0.1, DST: 0.15 }[p.pos];
      const delta = k * scen.weather;
      adj.push({ label: "Bad weather", delta });
    }
    if (scen.scope !== "ALL" && scen.script !== 0 && (scen.scope === p.tm || scen.scope === opp)) {
      const lead = scen.scope === p.tm ? scen.script : -scen.script; // + means this player's team is leading
      const k = { QB: -0.15, WR: -0.15, TE: -0.15, RB: 0.15, DST: 0.1, K: 0 }[p.pos];
      adj.push({ label: lead > 0 ? "Team leads (run-heavy)" : "Team trails (pass-heavy)", delta: k * lead });
    }
    if (boost.dTgt || boost.dRush) adj.push({ label: "Vacated volume", delta: 0, info: true });
    for (const a of adj) g += a.delta;
    res.grade = Math.round(clamp(g));
    res.factors = parts.map((x) => ({ ...x, score: Math.round(x.score) }));
    res.adjustments = adj;
    res.why = explain(res, p, fmt);
    return res;
  }

  function blend(pairs) {
    const ok = pairs.filter(([v]) => v != null);
    if (!ok.length) return null;
    const w = sum(ok.map(([, k]) => k));
    return sum(ok.map(([v, k]) => v * k)) / w;
  }

  function explain(res, p, fmt) {
    const best = [...res.factors].sort((a, b) => b.score - a.score);
    const lead = res.grade >= 70 ? "Strong spot" : res.grade >= 55 ? "Solid spot" : res.grade >= 40 ? "Middling spot" : "Tough spot";
    const parts = [`${lead}: ${best[0].text}.`];
    if (best.length > 1 && best[best.length - 1].score < 45) parts.push(`Watch out: ${best[best.length - 1].text}.`);
    for (const a of res.adjustments || []) if (!a.info) parts.push(`${a.label} scenario: ${a.delta >= 0 ? "+" : ""}${r1(a.delta)} grade points.`);
    if ((res.adjustments || []).some((a) => a.info)) parts.push("Includes volume inherited from the player marked out.");
    if (res.flagOut) parts.push(`The data source lists ${p.n} as ${p.inj}.`);
    if (res.missing.length) parts.push(`Left out (no public data): ${res.missing.join(", ")}.`);
    return parts.join(" ");
  }

  function gradeAll(players, week, fmt, scen = NO_SCEN) {
    const boostMap = vacated(scen);
    return players.map((p) => grade(p, week, fmt, scen, boostMap));
  }

  function rank(results) {
    // best first; BYE / OUT / no-data last
    const rankable = results.filter((r) => r.grade != null);
    rankable.sort((a, b) => b.grade - a.grade || (b.form ? b.form.ppg : 0) - (a.form ? a.form.ppg : 0));
    const rest = results.filter((r) => r.grade == null);
    return [...rankable, ...rest];
  }

  // ---- rest-of-season value for the trade tool ----
  function rosPlayer(p, fmt, fromWeek, toWeek, method = "stats") {
    const fi = FORMATS[fmt].i;
    const s = stat.get(p.id);
    const base = s.l4ppg[fi] != null && s.ppg[fi] != null ? 0.5 * s.ppg[fi] + 0.5 * s.l4ppg[fi] : s.ppg[fi];
    const weeks = [];
    for (let wk = fromWeek; wk <= toWeek; wk++) {
      if (isBye(p.tm, wk)) { weeks.push({ w: wk, bye: true, exp: 0 }); continue; }
      const ge = gameFor(p.tm, wk);
      if (!ge) { weeks.push({ w: wk, none: true, exp: 0 }); continue; }
      let exp, mult = null;
      if (method === "proj") {
        const pr = p.proj && p.proj[wk];
        exp = pr ? pr[fi] : 0;
      } else {
        const o = dvp[fi][p.pos].per[ge.opp];
        mult = o && o.ratio != null ? 1 + 0.5 * (o.ratio - 1) : 1; // shrink the matchup effect by half
        exp = base != null ? base * mult : 0;
      }
      weeks.push({ w: wk, opp: ge.opp, home: ge.home, exp, mult });
    }
    const played = weeks.filter((x) => !x.bye && !x.none);
    return { player: p, weeks, total: sum(weeks.map((x) => x.exp)), games: played.length };
  }

  const replCache = {};
  function replacement(pos, fmt, fromWeek, toWeek, method) {
    const k = [pos, fmt, fromWeek, toWeek, method].join("|");
    if (replCache[k] == null) {
      const pool = snap.players.filter((p) => p.pos === pos && stat.get(p.id).games >= 6 && !p.out);
      const vals = pool.map((p) => rosPlayer(p, fmt, fromWeek, toWeek, method)).filter((r) => r.games > 0)
        .map((r) => r.total / r.games).sort((a, b) => b - a);
      const rankIdx = Math.min(REPLACEMENT_RANK[pos], vals.length) - 1;
      replCache[k] = vals.length ? vals[rankIdx] : 0;
    }
    return replCache[k];
  }

  function rosValue(p, fmt, fromWeek, toWeek, method = "stats") {
    const r = rosPlayer(p, fmt, fromWeek, toWeek, method);
    const repl = replacement(p.pos, fmt, fromWeek, toWeek, method);
    return { ...r, replacementPPG: repl, vor: r.total - repl * r.games, ppg: r.games ? r.total / r.games : 0 };
  }

  function tradeVerdict(giveVals, getVals) {
    const a = sum(giveVals.map((v) => v.vor)), b = sum(getVals.map((v) => v.vor));
    const diff = b - a;
    const scale = Math.max(Math.abs(a), Math.abs(b), 1);
    let call = "even";
    if (Math.abs(diff) >= Math.max(3, 0.05 * scale)) call = diff > 0 ? "get" : "give";
    return { give: a, get: b, diff, call, giveTotal: sum(giveVals.map((v) => v.total)), getTotal: sum(getVals.map((v) => v.total)) };
  }

  function lineup(results, slots = { QB: 1, RB: 2, WR: 2, TE: 1, FLEX: 1, K: 1, DST: 1 }) {
    const ranked = rank(results).filter((r) => r.grade != null);
    const taken = new Set();
    const out = [];
    for (const pos of ["QB", "RB", "WR", "TE", "K", "DST"]) {
      for (const r of ranked.filter((x) => x.pos === pos).slice(0, slots[pos] || 0)) { out.push({ slot: pos, r }); taken.add(r.id); }
    }
    const flex = ranked.filter((x) => ["RB", "WR", "TE"].includes(x.pos) && !taken.has(x.id)).slice(0, slots.FLEX || 0);
    for (const r of flex) out.push({ slot: "FLEX", r });
    return out;
  }

  return {
    meta, teams, stat, byId, sched, gameFor, isBye, dvp, doneWeeks, leagueAvgPts, projectedPoints,
    grade, gradeAll, rank, rosValue, tradeVerdict, lineup, vacated, NO_SCEN,
    teamName: (t) => (snap.teams[t] ? snap.teams[t].name : t),
    players: snap.players,
  };
}

export function gradeColor(g) {
  if (g == null) return "none";
  return g >= 70 ? "hot" : g >= 55 ? "good" : g >= 40 ? "mid" : "cold";
}
