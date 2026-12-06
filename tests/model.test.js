import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildModel, FORMATS, POS } from "../assets/js/model.js";
import { parseScoreboard, impliedScores } from "../assets/js/live.js";

const snap = JSON.parse(readFileSync(new URL("../data/snapshot.json", import.meta.url)));
const M = buildModel(snap);
const wk = snap.meta.target_week;

// A tiny hand-made league so the arithmetic can be checked by hand.
function tiny() {
  const mk = (w, home, away, hs, as, extra = {}) => ({ w, id: `${w}${home}`, date: "2026-10-01T17:00Z", state: "post", home, away, hs, as, indoor: false, ...extra });
  const games = [mk(1, "AAA", "BBB", 20, 10), mk(2, "BBB", "AAA", 30, 24), mk(3, "AAA", "CCC", 17, 17, { state: "pre", hs: undefined, as: undefined })];
  // WR rows: [week, opp, ppr, half, std, tgt, rush, passatt, snap]
  const players = [
    { id: "1", n: "Wide One", pos: "WR", tm: "AAA", out: false, rows: [[1, "BBB", 20, 17, 14, 10, 0, 0, 90], [2, "BBB", 10, 8, 6, 6, 0, 0, 80]], proj: {} },
    { id: "2", n: "Wide Two", pos: "WR", tm: "AAA", out: false, rows: [[1, "BBB", 5, 4, 3, 4, 0, 0, 60], [2, "BBB", 5, 4, 3, 4, 0, 0, 60]], proj: {} },
  ];
  return { meta: { season: 2026, target_week: 3, current_week: 2, completed_weeks: [1, 2], last_week: 3 },
    teams: { AAA: { name: "A" }, BBB: { name: "B" }, CCC: { name: "C" } }, byes: { "3": ["BBB"] }, games,
    allowed: { BBB: { WR: [[1, 25, 21, 17], [2, 15, 12, 9]] } }, players };
}

test("points allowed averages count every completed game", () => {
  const m = buildModel(tiny());
  const bbb = m.dvp[0].WR.per.BBB;
  assert.equal(bbb.season, 20); // (25 + 15) / 2
  assert.equal(bbb.l4, 20);
  assert.equal(m.dvp[1].WR.per.BBB.season, 16.5); // half-PPR: (21 + 12) / 2
});

test("a bye week is reported, not graded", () => {
  const m = buildModel(tiny());
  const r = m.grade(m.byId.get("1"), 3, "ppr");
  assert.notEqual(r.status, "bye"); // AAA plays week 3
  const bye = buildModel({ ...tiny(), byes: { "3": ["AAA"] } });
  const b = bye.grade(bye.byId.get("1"), 3, "ppr");
  assert.equal(b.status, "bye");
  assert.equal(b.grade, null);
});

test("grade is always 0-100 and has a plain-English reason", () => {
  for (const fmt of Object.keys(FORMATS)) {
    for (const r of M.gradeAll(M.players, wk, fmt)) {
      if (r.grade == null) continue;
      assert.ok(r.grade >= 0 && r.grade <= 100, `${r.name} grade ${r.grade}`);
      assert.ok(r.why.length > 20);
      assert.ok(r.factors.length >= 2);
    }
  }
});

test("a defense that allows more points to WRs gives WRs a better matchup score", () => {
  const per = M.dvp[0].WR.per;
  const teams = Object.keys(per).filter((t) => per[t].rank);
  const best = teams.find((t) => per[t].rank === 1), worst = teams.find((t) => per[t].rank === teams.length);
  assert.ok(per[best].ratio > per[worst].ratio);
});

test("scoring format changes the numbers (PPR vs standard)", () => {
  const rec = M.players.filter((p) => p.pos === "WR" && !p.out).slice(0, 80);
  const a = M.gradeAll(rec, wk, "ppr").map((r) => r.grade).join();
  const b = M.gradeAll(rec, wk, "std").map((r) => r.grade).join();
  assert.notEqual(a, b);
});

test("weather lowers a passing-game player outdoors and does nothing indoors", () => {
  const outdoor = M.players.find((p) => p.pos === "WR" && !p.out && M.gameFor(p.tm, wk) && !M.gameFor(p.tm, wk).g.indoor && !M.isBye(p.tm, wk));
  const indoor = M.players.find((p) => p.pos === "WR" && !p.out && M.gameFor(p.tm, wk) && M.gameFor(p.tm, wk).g.indoor);
  const scen = { ...M.NO_SCEN, weather: 100 };
  assert.ok(M.grade(outdoor, wk, "ppr", scen).grade < M.grade(outdoor, wk, "ppr").grade);
  if (indoor) assert.equal(M.grade(indoor, wk, "ppr", scen).grade, M.grade(indoor, wk, "ppr").grade);
});

test("marking a player out hands his targets to teammates", () => {
  const team = "DET";
  const wrs = M.players.filter((p) => p.tm === team && p.pos === "WR" && !p.out && !M.isBye(team, wk))
    .sort((a, b) => (M.stat.get(b.id).tgtShare || 0) - (M.stat.get(a.id).tgtShare || 0));
  const [wr1, wr2] = wrs;
  const scen = { ...M.NO_SCEN, out: [wr1.id] };
  const before = M.grade(wr2, wk, "ppr");
  const after = M.gradeAll([wr2], wk, "ppr", scen)[0];
  assert.ok(after.grade >= before.grade, "teammate should not get worse");
  assert.ok(after.usage.tgt > before.usage.tgt, "teammate gets more targets");
  assert.equal(M.gradeAll([wr1], wk, "ppr", scen)[0].status, "out");
});

test("game script moves RBs and pass-catchers in opposite directions", () => {
  const rb = M.players.find((p) => p.pos === "RB" && !p.out && M.gameFor(p.tm, wk));
  const wr = M.players.find((p) => p.pos === "WR" && !p.out && p.tm === rb.tm);
  const lead = { ...M.NO_SCEN, scope: rb.tm, script: 100 };
  assert.ok(M.grade(rb, wk, "ppr", lead).grade >= M.grade(rb, wk, "ppr").grade);
  assert.ok(M.grade(wr, wk, "ppr", lead).grade <= M.grade(wr, wk, "ppr").grade);
});

test("ranking puts the best grade first and byes last", () => {
  const rs = M.rank(M.gradeAll(M.players.filter((p) => p.pos === "RB" && !p.out), wk, "ppr"));
  const graded = rs.filter((r) => r.grade != null);
  for (let i = 1; i < graded.length; i++) assert.ok(graded[i - 1].grade >= graded[i].grade);
  const firstNull = rs.findIndex((r) => r.grade == null);
  if (firstNull >= 0) assert.ok(rs.slice(firstNull).every((r) => r.grade == null));
});

test("trade value: replacement level is subtracted, byes count as zero", () => {
  const p = M.players.find((x) => x.pos === "WR" && M.isBye(x.tm, 14) === false);
  const v = M.rosValue(p, "ppr", 14, 17, "stats");
  assert.equal(v.weeks.length, 4);
  assert.ok(Math.abs(v.vor - (v.total - v.replacementPPG * v.games)) < 1e-9);
  const byeP = M.players.find((x) => x.pos === "WR" && M.isBye(x.tm, 14));
  const vb = M.rosValue(byeP, "ppr", 14, 14, "stats");
  assert.equal(vb.total, 0);
  assert.equal(vb.games, 0);
});

test("trade verdict is symmetric", () => {
  const rb = M.rosValue(M.players.find((p) => p.pos === "RB" && p.rows.length > 8), "ppr", 14, 17);
  const wr = M.rosValue(M.players.find((p) => p.pos === "WR" && p.rows.length > 8), "ppr", 14, 17);
  const a = M.tradeVerdict([rb], [wr]), b = M.tradeVerdict([wr], [rb]);
  assert.ok(Math.abs(a.diff + b.diff) < 1e-9);
  assert.equal(M.tradeVerdict([rb], [rb]).call, "even");
});

test("snapshot sanity: real data for all six positions", () => {
  for (const pos of POS) assert.ok(snap.players.filter((p) => p.pos === pos).length >= 20, pos);
  assert.equal(Object.keys(snap.teams).length, 32);
  assert.ok(snap.games.length >= 270);
});

test("implied team scores add up to the game total", () => {
  const s = impliedScores(44.5, -3); // home favoured by 3
  assert.equal(s.home, 23.8);
  assert.equal(Math.round((s.home + s.away) * 10) / 10, 44.5);
  assert.ok(s.home > s.away);
});

test("parseScoreboard reads a scoreboard event", () => {
  const d = { week: { teamsOnBye: [{ abbreviation: "WSH" }] }, events: [{ id: "9", date: "2026-12-13T18:00Z",
    status: { type: { state: "pre" } },
    competitions: [{ venue: { indoor: true }, competitors: [
      { homeAway: "home", team: { abbreviation: "WSH" }, score: "0" }, { homeAway: "away", team: { abbreviation: "KC" }, score: "0" }],
      odds: [{ overUnder: 50, spread: 4, homeTeamOdds: { favorite: false } }] }],
    weather: { temperature: 30, displayValue: "Snow", conditionId: "22" } }] };
  const { games, byes } = parseScoreboard(d, 15);
  assert.deepEqual(byes, ["WAS"]);
  assert.equal(games[0].home, "WAS"); // ESPN's WSH becomes Sleeper's WAS
  assert.equal(games[0].indoor, true);
  assert.equal(games[0].wx.text, "Snow");
  assert.equal(games[0].proj.home, 23); // home is the underdog by 4, so (50 - 4) / 2
  assert.equal(games[0].proj.away, 27);
});
