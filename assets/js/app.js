import { buildModel, FORMATS, POS, WEIGHTS, REPLACEMENT_RANK, gradeColor } from "./model.js";
import { refreshSchedule, refreshProjections } from "./live.js";

// ---------- tiny helpers ----------
const $ = (s, el = document) => el.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith("aria-") && typeof v === "boolean") { el.setAttribute(k, String(v)); continue; }
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v; // only used with static strings in this file
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
const r1 = (x) => (x == null ? "–" : (Math.round(x * 10) / 10).toFixed(1));
const KEY = "fml.v1";
const TABS = [["start", "Start / Sit"], ["compare", "Compare"], ["scenario", "Scenario"], ["trade", "Trade"], ["about", "How it works"]];

const state = {
  snap: null, M: null, tab: "start", fmt: "ppr", week: null, roster: [], compare: [],
  scen: { scope: "ALL", weather: 0, script: 0, out: [], absorb: 0.75 },
  trade: { give: [], get: [], through: 17, method: "stats" },
  live: { text: "", cls: "" },
};
function save() {
  try { localStorage.setItem(KEY, JSON.stringify({ fmt: state.fmt, week: state.week, roster: state.roster, compare: state.compare, trade: state.trade })); } catch {}
}
function load() {
  try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { return {}; }
}

// ---------- boot ----------
async function boot() {
  const saved = load();
  try {
    const res = await fetch("data/snapshot.json");
    if (!res.ok) throw new Error("HTTP " + res.status);
    state.snap = await res.json();
  } catch (e) {
    $("#status").textContent = "Could not load data/snapshot.json: " + e.message;
    return;
  }
  const m = state.snap.meta;
  state.fmt = FORMATS[saved.fmt] ? saved.fmt : "ppr";
  state.week = saved.week >= m.current_week && saved.week <= m.last_week ? saved.week : m.target_week;
  state.roster = Array.isArray(saved.roster) ? saved.roster : [];
  state.compare = Array.isArray(saved.compare) ? saved.compare : [];
  if (saved.trade) Object.assign(state.trade, saved.trade);
  rebuild();
  setStatus();
  buildChrome();
  render();
  // live layer: schedule, weather and projected scores straight from ESPN; the snapshot stays as the fallback
  const weeks = [...new Set([m.current_week, m.target_week])];
  const r = await refreshSchedule(state.snap, weeks);
  state.live = r.ok
    ? { text: `live ESPN schedule loaded for week${r.weeks.length > 1 ? "s" : ""} ${r.weeks.join(", ")}`, cls: "ok" }
    : { text: "live refresh unavailable, showing the saved snapshot" + (r.error ? " (" + r.error + ")" : ""), cls: "warn" };
  rebuild(); setStatus(); render();
}

function rebuild() {
  state.M = buildModel(state.snap);
  const ids = new Set(state.snap.players.map((p) => p.id));
  state.roster = state.roster.filter((id) => ids.has(id));
  state.compare = state.compare.filter((id) => ids.has(id));
  for (const k of ["give", "get"]) state.trade[k] = state.trade[k].filter((id) => ids.has(id));
  state.scen.out = state.scen.out.filter((id) => ids.has(id));
}

function setStatus() {
  const m = state.snap.meta;
  const t = new Date(m.generated_at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  const el = $("#status");
  el.replaceChildren(
    h("span", {}, "Stats through ", h("b", {}, `week ${Math.max(...m.completed_weeks)}`), ` (snapshot ${t}). `),
    state.live.text ? h("span", { class: "pill " + state.live.cls }, state.live.text) : null,
  );
}

// ---------- chrome: week + format + tabs ----------
function buildChrome() {
  const m = state.snap.meta;
  const wk = $("#week");
  for (let w = m.current_week; w <= m.last_week; w++) {
    wk.append(h("option", { value: w }, `Week ${w}${w === m.target_week ? " (next up)" : ""}`));
  }
  wk.value = state.week;
  wk.addEventListener("change", () => { state.week = +wk.value; save(); render(); });
  const fm = $("#format");
  for (const [k, v] of Object.entries(FORMATS)) {
    fm.append(h("button", { type: "button", "data-fmt": k, "aria-pressed": k === state.fmt, onclick: () => { state.fmt = k; save(); syncFmt(); render(); } }, v.label));
  }
  const tabs = $("#tabs");
  for (const [k, label] of TABS) {
    tabs.append(h("button", { role: "tab", "data-tab": k, "aria-selected": k === state.tab, onclick: () => { state.tab = k; syncTabs(); render(); } }, label));
  }
}
const syncFmt = () => document.querySelectorAll("#format button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.fmt === state.fmt));
const syncTabs = () => document.querySelectorAll("#tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === state.tab));

// ---------- shared UI ----------
const posTag = (pos) => h("span", { class: "pos " + pos }, pos);
function searchPlayers(q, posFilter, exclude) {
  q = q.trim().toLowerCase();
  if (!q) return [];
  const fi = FORMATS[state.fmt].i;
  const out = [];
  for (const p of state.M.players) {
    if (posFilter && posFilter !== "ALL" && p.pos !== posFilter) continue;
    if (exclude && exclude.includes(p.id)) continue;
    const n = p.n.toLowerCase();
    const idx = n.indexOf(q);
    const alt = p.pos === "DST" && (p.tm.toLowerCase() === q || state.snap.teams[p.tm].name.toLowerCase().includes(q));
    if (idx < 0 && !alt) continue;
    out.push({ p, rank: (idx === 0 || alt ? 0 : n.includes(" " + q) ? 1 : 2), ppg: state.M.stat.get(p.id).ppg[fi] || 0 });
  }
  return out.sort((a, b) => a.rank - b.rank || b.ppg - a.ppg).slice(0, 8).map((x) => x.p);
}
// A search box with a result list. onPick(player) is called when one is chosen.
function picker({ id, placeholder, onPick, exclude, withPos = true }) {
  let pos = "ALL";
  const input = h("input", { type: "search", placeholder, "aria-label": placeholder, autocomplete: "off", "data-pid": id });
  const list = h("ul", { role: "listbox", hidden: true });
  const wrap = h("div", { class: "picker" }, input, list);
  const show = () => {
    const res = searchPlayers(input.value, pos, exclude ? exclude() : []);
    list.replaceChildren(...res.map((p) => h("li", {}, h("button", { type: "button", onclick: () => { input.value = ""; list.hidden = true; onPick(p); } },
      h("span", {}, posTag(p.pos), p.n), h("span", { class: "meta" }, p.tm + (p.out ? " · " + p.inj : ""))))));
    if (input.value.trim() && !res.length) list.replaceChildren(h("li", { class: "empty" }, "No match"));
    list.hidden = !input.value.trim();
  };
  input.addEventListener("input", show);
  input.addEventListener("keydown", (e) => { if (e.key === "Escape") list.hidden = true; if (e.key === "Enter") { const b = $("button", list); if (b) b.click(); } });
  document.addEventListener("click", (e) => { if (!wrap.contains(e.target)) list.hidden = true; });
  const sel = h("select", { "aria-label": "Position filter", onchange: (e) => { pos = e.target.value; show(); } },
    ["ALL", ...POS].map((x) => h("option", { value: x }, x === "ALL" ? "All positions" : x)));
  return h("div", { class: "row" }, wrap, withPos ? sel : null);
}
function chipList(ids, onRemove) {
  return h("div", { class: "chips" }, ids.map((id) => {
    const p = state.M.byId.get(id);
    return h("span", { class: "chip" }, posTag(p.pos), p.n, h("span", { class: "p" }, p.tm),
      h("button", { type: "button", "aria-label": "Remove " + p.n, onclick: () => onRemove(id) }, "×"));
  }));
}
function factorBars(res) {
  const labels = { allowed: "Matchup", form: "Form", usage: "Usage", env: "Game" };
  return h("div", { class: "fbars" }, res.factors.map((f) =>
    h("div", { class: "fb " + (f.score < 40 ? "low" : f.score < 60 ? "midf" : "") },
      h("div", {}, `${labels[f.key]} ${f.score}`), h("div", { class: "bar" }, h("i", { style: `width:${f.score}%` })))));
}
function gameLine(res) {
  if (res.status === "bye") return "BYE week";
  if (!res.opp) return "";
  const g = res.game;
  return `${res.home ? "vs" : "@"} ${res.opp}` + (g && g.state === "post" ? ` · final ${g.hs}-${g.as}` : g && g.state === "in" ? " · in progress" : "");
}
function projText(p) {
  const pr = p.proj && p.proj[state.week];
  return pr ? `Source projection ${r1(pr[FORMATS[state.fmt].i])}` : null;
}
function playerRow(res, n, tagText) {
  const p = state.M.byId.get(res.id);
  const s = state.M.stat.get(res.id);
  const fi = FORMATS[state.fmt].i;
  const meta = [gameLine(res), res.status === "ok" ? `Last 4: ${r1(s.l4ppg[fi])} · Season: ${r1(s.ppg[fi])} pts/game` : null, projText(p)].filter(Boolean).join(" · ");
  return h("div", { class: "pl" },
    h("div", { class: "rank" }, res.grade != null ? n : "–"),
    h("div", { class: "grade " + gradeColor(res.grade), "aria-label": res.grade != null ? "Matchup grade " + res.grade : res.status }, res.grade != null ? res.grade : res.status === "bye" ? "BYE" : res.status === "out" ? "OUT" : "n/a"),
    h("div", {},
      h("div", { class: "name" }, posTag(p.pos), p.n, h("span", { class: "sm" }, " · " + p.tm),
        tagText ? h("span", { class: "tagx" + (tagText === "SIT" ? " red" : "") }, tagText) : null,
        res.flagOut ? h("span", { class: "tagx red" }, p.inj) : null),
      h("div", { class: "sm" }, meta),
      res.factors.length ? factorBars(res) : null,
      h("details", {}, h("summary", {}, "Why this grade"), h("p", { class: "why" }, res.why))));
}
function emptyRoster() {
  return h("div", { class: "empty" },
    h("p", {}, "Add players above, or ",
      h("button", { class: "btn small", type: "button", onclick: () => { state.roster = sampleRoster(); save(); render(); } }, "load a sample roster"), "."),
    h("ul", { class: "empty-points" },
      h("li", {}, h("b", {}, "A grade for every player. "), "Out of 100, so start / sit calls are easy to read."),
      h("li", {}, h("b", {}, "The reasons. "), "Matchup, recent form, usage and the expected game score, each shown as a bar."),
      h("li", {}, h("b", {}, "More tools. "), "Compare two players, try a what-if scenario, or check trade value.")));
}
// A generic mix of strong and borderline starters pulled from this season's data (not anyone's real team).
function sampleRoster() {
  const fi = FORMATS[state.fmt].i;
  const pick = { QB: [5, 8], RB: [7, 11, 17], WR: [6, 10, 15, 23], TE: [4], K: [4], DST: [5] };
  const ids = [];
  for (const [pos, ranks] of Object.entries(pick)) {
    const list = state.M.players.filter((p) => p.pos === pos && !p.out && state.M.stat.get(p.id).games >= 8 && !state.M.isBye(p.tm, state.week))
      .sort((a, b) => state.M.stat.get(b.id).ppg[fi] - state.M.stat.get(a.id).ppg[fi]);
    for (const r of ranks) if (list[r]) ids.push(list[r].id);
  }
  return ids;
}
function note(text) { return h("p", { class: "note" }, text); }

// ---------- views ----------
function render() {
  if (!state.M) return;
  const v = $("#view");
  const fn = { start: viewStart, compare: viewCompare, scenario: viewScenario, trade: viewTrade, about: viewAbout }[state.tab];
  const focus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.pid : null;
  v.replaceChildren(fn());
  if (focus) { const el = v.querySelector(`[data-pid="${focus}"]`); if (el) el.focus(); }
}

function viewStart() {
  const M = state.M;
  const players = state.roster.map((id) => M.byId.get(id));
  const results = M.gradeAll(players, state.week, state.fmt);
  const lineup = M.lineup(results);
  const starters = new Map(lineup.map((x) => [x.r.id, x.slot]));
  const root = h("div");
  root.append(h("section", { class: "card" },
    h("h2", {}, "Your roster"),
    h("p", { class: "sub" }, "Search any player and add them. The roster is saved only in this browser."),
    picker({ id: "roster", placeholder: "Search a player or team defense…", exclude: () => state.roster, onPick: (p) => { state.roster.push(p.id); save(); render(); } }),
    players.length ? chipList(state.roster, (id) => { state.roster = state.roster.filter((x) => x !== id); save(); render(); }) : emptyRoster(),
    players.length ? h("div", { class: "row", style: "margin-top:10px" },
      h("button", { class: "btn small", type: "button", onclick: () => { state.roster = []; save(); render(); } }, "Clear roster")) : null));
  if (!players.length) return root;

  root.append(h("section", { class: "card" },
    h("h2", {}, `Suggested lineup, week ${state.week}`),
    h("p", { class: "sub" }, "Highest grade at each slot (1 QB, 2 RB, 2 WR, 1 TE, 1 FLEX, 1 K, 1 D/ST)."),
    h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Slot"), h("th", {}, "Player"), h("th", {}, "Game"), h("th", {}, "Grade"))),
      h("tbody", {}, lineup.map((x) => h("tr", {}, h("td", {}, x.slot), h("td", {}, x.r.name, h("span", { class: "sm" }, " " + x.r.team)),
        h("td", {}, gameLine(x.r)), h("td", {}, h("b", {}, x.r.grade))))))));

  for (const pos of POS) {
    const rs = M.rank(results.filter((r) => r.pos === pos));
    if (!rs.length) continue;
    let n = 0;
    root.append(h("section", { class: "card" }, h("h2", {}, `${pos} ranking`), h("p", { class: "sub" }, "Best matchup first. START marks the suggested lineup."),
      rs.map((r) => { if (r.grade != null) n++; return playerRow(r, n, r.grade != null ? (starters.has(r.id) ? "START" : "SIT") : null); })));
  }
  return root;
}

function viewCompare() {
  const M = state.M;
  const root = h("div");
  const rosterOpts = state.roster.filter((id) => !state.compare.includes(id));
  root.append(h("section", { class: "card" },
    h("h2", {}, "Who do I start?"),
    h("p", { class: "sub" }, "Pick 2 or 3 players to compare head to head for week " + state.week + "."),
    state.compare.length < 3 ? picker({ id: "compare", placeholder: "Search a player…", exclude: () => state.compare, onPick: (p) => { state.compare.push(p.id); save(); render(); } }) : null,
    rosterOpts.length && state.compare.length < 3 ? h("div", { class: "chips" }, h("span", { class: "sm" }, "From your roster:"), rosterOpts.slice(0, 12).map((id) => {
      const p = M.byId.get(id);
      return h("button", { class: "btn small", type: "button", onclick: () => { state.compare.push(id); save(); render(); } }, "+ " + p.n);
    })) : null,
    state.compare.length ? chipList(state.compare, (id) => { state.compare = state.compare.filter((x) => x !== id); save(); render(); }) : null));
  if (state.compare.length < 2) {
    root.append(h("div", { class: "card empty" }, "Add at least two players to compare."));
    return root;
  }
  const rs = M.gradeAll(state.compare.map((id) => M.byId.get(id)), state.week, state.fmt);
  const ranked = M.rank(rs);
  const [a, b] = ranked;
  let verdict;
  if (a.grade == null) verdict = h("div", { class: "verdict" }, h("h3", {}, "No clear call"), h("p", {}, "None of these players can be graded this week (bye, out, or no data)."));
  else if (b.grade == null) verdict = h("div", { class: "verdict" }, h("h3", {}, `Start ${a.name}`), h("p", {}, `${b.name}: ${b.why}`));
  else {
    const diff = a.grade - b.grade;
    const gaps = a.factors.map((f) => ({ f, d: f.score - ((b.factors.find((x) => x.key === f.key) || {}).score ?? f.score) })).sort((x, y) => y.d - x.d);
    const lab = { allowed: "opponent matchup", form: "recent form", usage: "usage", env: "game environment" };
    verdict = h("div", { class: "verdict" },
      h("h3", {}, diff < 4 ? `Toss-up, slight lean to ${a.name}` : `Start ${a.name}`),
      h("p", {}, `${a.name} grades ${a.grade} vs ${b.grade} for ${b.name}` + (gaps[0].d > 0 ? `, mainly on ${lab[gaps[0].f.key]} (+${gaps[0].d}).` : ".")),
      new Set(ranked.map((r) => r.pos)).size > 1 ? note("Different positions: the grade rates the situation, not how many points each position can score.") : null);
  }
  root.append(verdict);
  root.append(h("div", { class: ranked.length === 3 ? "grid3" : "grid2" }, ranked.map((r) => {
    const p = M.byId.get(r.id);
    return h("section", { class: "card" },
      h("div", { class: "row" }, h("div", { class: "grade " + gradeColor(r.grade) }, r.grade != null ? r.grade : r.status === "bye" ? "BYE" : "n/a"),
        h("div", {}, h("div", { class: "name" }, posTag(p.pos), p.n), h("div", { class: "sm" }, p.tm + " " + gameLine(r)))),
      r.factors.length ? h("table", {}, h("tbody", {}, r.factors.map((f) => h("tr", {}, h("td", {}, h("b", {}, f.label), h("br"), h("span", { class: "sm" }, f.text), ), h("td", {}, h("b", {}, f.score)))))) : null,
      projText(p) ? h("p", { class: "sm" }, projText(p)) : null, h("p", { class: "why" }, r.why));
  })));
  return root;
}

function teamsPlaying() {
  const set = new Set();
  for (const g of state.snap.games) if (g.w === state.week) { set.add(g.home); set.add(g.away); }
  return [...set].sort();
}

function viewScenario() {
  const M = state.M;
  const sc = state.scen;
  const root = h("div");
  if (!state.roster.length) {
    root.append(h("section", { class: "card" }, h("h2", {}, "Scenario mode"), h("p", { class: "sub" }, "Add players on the Start / Sit tab first, then come back and move the sliders."), emptyRoster()));
    return root;
  }
  const results = h("div", { id: "scen-results" });
  const outBox = h("div");
  const teams = teamsPlaying();
  if (sc.scope !== "ALL" && !teams.includes(sc.scope)) sc.scope = "ALL";
  const upd = () => { drawOut(); drawResults(); };
  // scale: slider position = value * scale (the "absorb" share is stored 0-1 but moves 0-100)
  const slider = (label, key, min, max, step, fmt, disabled, scale = 1) => {
    const val = h("span", { class: "val" }, fmt(sc[key]));
    const input = h("input", { type: "range", min, max, step, value: sc[key] * scale, "aria-label": label, disabled: disabled || null,
      oninput: (e) => { sc[key] = +e.target.value / scale; val.textContent = fmt(sc[key]); drawResults(); } });
    return h("div", { class: "slider" }, h("div", { class: "lab" }, h("span", {}, label), val), input);
  };
  const scopeSel = h("select", { "aria-label": "Apply to", onchange: (e) => { sc.scope = e.target.value; render(); } },
    h("option", { value: "ALL" }, "All games (weather only)"),
    teams.map((t) => h("option", { value: t }, `${t} game`)));
  scopeSel.value = sc.scope;
  const scopeGame = sc.scope !== "ALL" ? M.gameFor(sc.scope, state.week) : null;
  const wx = scopeGame && scopeGame.g.wx;
  const wxLabel = (v) => (v === 0 ? "none" : v < 34 ? "light " + v : v < 67 ? "bad " + v : "severe " + v);
  const scriptLabel = (v) => (v === 0 ? "neutral" : v > 0 ? `${sc.scope} leading +${v}` : `${sc.scope} trailing ${v}`);
  const forecastSev = () => {
    const t = String((wx && wx.text) || "").toLowerCase();
    return /snow|sleet|blizzard|ice/.test(t) ? 70 : /thunder|storm/.test(t) ? 60 : /rain|shower|drizzle/.test(t) ? 40 : 0;
  };
  root.append(h("section", { class: "card" },
    h("h2", {}, "What if…?"),
    h("p", { class: "sub" }, "These sliders are your own assumptions, not forecasts. Rankings below update as you move them."),
    h("div", { class: "row" }, h("label", {}, "Apply to "), scopeSel),
    slider("Weather severity (outdoor games only)", "weather", 0, 100, 5, wxLabel),
    scopeGame ? h("div", { class: "row" },
      h("span", { class: "sm" }, scopeGame.g.indoor ? "Indoor stadium: weather has no effect." : wx ? `ESPN forecast: ${wx.temp}°F, ${wx.text}.` : "No forecast listed."),
      !scopeGame.g.indoor && wx ? h("button", { class: "btn small", type: "button", onclick: () => { sc.weather = forecastSev(); render(); } }, "Use forecast") : null) : null,
    slider(`Game script (${sc.scope === "ALL" ? "pick a game above" : sc.scope + " trailing ← → leading"})`, "script", -100, 100, 5, scriptLabel, sc.scope === "ALL"),
    h("h2", { style: "margin-top:18px" }, "Players who are out"),
    h("p", { class: "sub" }, "Mark a player out and their targets and carries move to teammates, in proportion to each teammate's current usage."),
    picker({ id: "out", placeholder: "Search a player to sideline…", exclude: () => sc.out, onPick: (p) => { sc.out.push(p.id); upd(); } }),
    sc.scope !== "ALL" ? h("div", { class: "chips" }, wr1Button(sc.scope, upd)) : null,
    outBox,
    slider("Share of vacated volume teammates absorb", "absorb", 0, 100, 5, (v) => Math.round(v * 100) + "%", false, 100)));
  root.append(h("section", { class: "card" }, h("h2", {}, "Rankings: baseline vs scenario"), results,
    h("div", { class: "row", style: "margin-top:10px" }, h("button", { class: "btn small", type: "button", onclick: () => { Object.assign(sc, { scope: "ALL", weather: 0, script: 0, out: [], absorb: 0.75 }); render(); } }, "Reset scenario"))));

  function drawOut() {
    outBox.replaceChildren(sc.out.length ? chipList(sc.out, (id) => { sc.out = sc.out.filter((x) => x !== id); upd(); }) : h("p", { class: "note" }, "Nobody marked out."));
  }
  function drawResults() {
    const players = state.roster.map((id) => M.byId.get(id));
    const base = M.gradeAll(players, state.week, state.fmt);
    const scn = M.gradeAll(players, state.week, state.fmt, sc);
    const rank = (arr, pos) => M.rank(arr.filter((r) => r.pos === pos)).filter((r) => r.grade != null).map((r) => r.id);
    const tbl = [];
    for (const pos of POS) {
      const bRank = rank(base, pos), sRank = rank(scn, pos);
      for (const r of scn.filter((x) => x.pos === pos)) {
        const b = base.find((x) => x.id === r.id);
        const delta = r.grade != null && b.grade != null ? r.grade - b.grade : null;
        const br = bRank.indexOf(r.id) + 1, sr = sRank.indexOf(r.id) + 1;
        tbl.push({ pos, r, b, delta, br, sr, key: sr || 99 });
      }
    }
    results.replaceChildren(h("table", {}, h("thead", {}, h("tr", {}, ["Player", "Game", "Baseline", "Scenario", "Change", "Rank in pos."].map((x) => h("th", {}, x)))),
      h("tbody", {}, tbl.map((t) => h("tr", {},
        h("td", {}, posTag(t.pos), t.r.name),
        h("td", {}, gameLine(t.r) || t.r.status),
        h("td", {}, t.b.grade != null ? t.b.grade : t.b.status),
        h("td", {}, h("b", {}, t.r.grade != null ? t.r.grade : t.r.status)),
        h("td", { class: t.delta > 0 ? "up" : t.delta < 0 ? "down" : "" }, t.delta == null ? "" : (t.delta > 0 ? "+" : "") + t.delta),
        h("td", {}, t.sr ? (t.sr === t.br ? `#${t.sr}` : h("span", { class: t.sr < t.br ? "up" : "down" }, `#${t.br} → #${t.sr}`)) : "–"))))));
  }
  upd();
  return root;
}
function wr1Button(team, upd) {
  const M = state.M;
  const wrs = M.players.filter((p) => p.tm === team && p.pos === "WR" && !state.scen.out.includes(p.id) && !p.out)
    .sort((a, b) => (M.stat.get(b.id).tgtShare || 0) - (M.stat.get(a.id).tgtShare || 0));
  const top = wrs[0];
  return top ? h("button", { class: "btn small", type: "button", onclick: () => { state.scen.out.push(top.id); upd(); } }, `Sideline ${team}'s WR1 (${top.n})`) : null;
}

function viewTrade() {
  const M = state.M;
  const t = state.trade;
  const root = h("div");
  const m = state.snap.meta;
  const from = state.week, through = Math.max(t.through, from);
  const side = (key, title) => h("section", { class: "card" }, h("h2", {}, title),
    picker({ id: "trade-" + key, placeholder: "Search a player…", exclude: () => [...t.give, ...t.get], onPick: (p) => { t[key].push(p.id); save(); render(); } }),
    t[key].length ? chipList(t[key], (id) => { t[key] = t[key].filter((x) => x !== id); save(); render(); }) : h("p", { class: "empty" }, "No players yet."));
  root.append(h("section", { class: "card" }, h("h2", {}, "Trade value, rest of season"),
    h("p", { class: "sub" }, `Adds up each player's expected points from week ${from} through week ${through}, then subtracts what a replacement-level starter would give you (value over replacement).`),
    h("div", { class: "row" },
      h("label", {}, "Through "), h("select", { "aria-label": "Through week", onchange: (e) => { t.through = +e.target.value; save(); render(); } },
        [14, 15, 16, 17, 18].filter((w) => w >= from).map((w) => h("option", { value: w, selected: w === through }, `Week ${w}` + (w === 17 ? " (typical final)" : "")))),
      h("label", {}, "Method "), h("select", { "aria-label": "Method", onchange: (e) => { t.method = e.target.value; save(); render(); } },
        h("option", { value: "stats", selected: t.method === "stats" }, "Stats + schedule"),
        h("option", { value: "proj", selected: t.method === "proj" }, "Source projections")),
      h("button", { class: "btn small", type: "button", onclick: () => { const s = sampleRoster(); const M2 = M; const by = (pos, i) => s.map((id) => M2.byId.get(id)).filter((p) => p.pos === pos)[i]; t.give = [by("WR", 1).id]; t.get = [by("RB", 1).id]; save(); render(); } }, "Try an example"))));
  root.append(h("div", { class: "grid2" }, side("give", "I give"), side("get", "I get")));
  if (!t.give.length || !t.get.length) { root.append(h("div", { class: "card empty" }, "Add at least one player to each side.")); return root; }
  const val = (id) => M.rosValue(M.byId.get(id), state.fmt, from, through, t.method);
  const gv = t.give.map(val), tv = t.get.map(val);
  const v = M.tradeVerdict(gv, tv);
  const pts = (x) => (x >= 0 ? "+" : "") + r1(x);
  const names = (arr) => arr.map((x) => x.player.n).join(" + ");
  const headline = v.call === "get" ? `Trade looks favorable: you gain ${pts(v.diff)} points over replacement` : v.call === "give" ? `Trade looks unfavorable: you lose ${r1(-v.diff)} points over replacement` : "About even";
  root.append(h("div", { class: "verdict" }, h("h3", {}, headline),
    h("p", {}, `${names(tv)} projects to ${r1(v.get)} points over replacement vs ${r1(v.give)} for ${names(gv)} (weeks ${from}-${through}, ${FORMATS[state.fmt].label}, ${t.method === "stats" ? "stats + schedule" : "source projections"}). Raw totals: ${r1(v.getTotal)} vs ${r1(v.giveTotal)}.`),
    note("Assumes every player is healthy and in the same role. It ignores your roster needs and anything that happens after the window.")));
  const maxExp = Math.max(1, ...[...gv, ...tv].flatMap((x) => x.weeks.map((w) => w.exp)));
  const card = (x) => h("div", { class: "vcol" },
    h("div", { class: "name" }, posTag(x.player.pos), x.player.n, h("span", { class: "sm" }, " " + x.player.tm), x.player.out ? h("span", { class: "tagx red" }, x.player.inj) : null),
    h("div", { class: "sm" }, `${r1(x.total)} pts in ${x.games} games (${r1(x.ppg)}/game) · replacement ${r1(x.replacementPPG)}/game · `, h("b", {}, `value over replacement ${pts(x.vor)}`)),
    h("div", { class: "weeks" }, x.weeks.map((w) => h("div", { class: w.bye ? "bye" : "", style: `height:${Math.max(4, (w.exp / maxExp) * 100)}%`, title: w.bye ? `Week ${w.w}: bye` : `Week ${w.w} ${w.home ? "vs" : "@"} ${w.opp}: ${r1(w.exp)}` }))),
    h("div", { class: "wl" }, x.weeks.map((w) => h("span", {}, w.bye ? "BYE" : w.opp ? w.opp : "–"))),
    h("details", {}, h("summary", {}, "Week by week"),
      h("table", {}, h("tbody", {}, x.weeks.map((w) => h("tr", {}, h("td", {}, "Wk " + w.w), h("td", {}, w.bye ? "Bye" : w.opp ? `${w.home ? "vs" : "@"} ${w.opp}` : "no game"), h("td", {}, r1(w.exp)),
        h("td", { class: "sm" }, w.mult != null ? `matchup ×${w.mult.toFixed(2)}` : "")))))));
  root.append(h("div", { class: "grid2" }, h("section", { class: "card" }, h("h2", {}, "You give"), h("div", { class: "vs" }, gv.map(card))),
    h("section", { class: "card" }, h("h2", {}, "You get"), h("div", { class: "vs" }, tv.map(card)))));
  return root;
}

function viewAbout() {
  const m = state.snap.meta;
  const root = h("div");
  const pct = (w) => Math.round(w * 100) + "%";
  root.append(h("section", { class: "card" }, h("h2", {}, "How the grade works"),
    h("p", { class: "sub" }, "Every player gets a 0-100 matchup grade for the selected week. 100 is a dream spot, 50 is average, and 0 is a nightmare."),
    h("table", {}, h("thead", {}, h("tr", {}, ["Factor", "What it measures", ...POS].map((x) => h("th", {}, x)))),
      h("tbody", {},
        [["allowed", "Opponent matchup", "Fantasy points the opponent allows to that position (half season average, half last four games). Scored 60% on where the defense ranks in the league and 40% on how far it is from the league average."],
         ["form", "Recent form", "Points per game over the player's last four team games, ranked against other players at the position."],
         ["usage", "Usage", "Share of team targets, touches, snap share or dropbacks, ranked against the position."],
         ["env", "Game environment", "The team's projected score from ESPN's pre-game projection (a season-average proxy when ESPN has none), home or away."]]
          .map(([k, a, b]) => h("tr", {}, h("td", {}, h("b", {}, a)), h("td", {}, b), POS.map((p) => h("td", {}, WEIGHTS[p][k] != null ? pct(WEIGHTS[p][k]) : "–")))))),
    note("A factor with no public data is dropped and the others are re-weighted, and the player's card says which one was left out. For a defense, the game factor uses the opponent's projected score (fewer is better).")));
  root.append(h("section", { class: "card" }, h("h2", {}, "The what-if sliders"),
    h("ul", { class: "how" },
      h("li", {}, h("b", {}, "Weather: "), "shifts outdoor games only. Passing games and kickers drop, running backs and defenses rise. Maximum swing is 25 grade points for QB/WR/TE, 35 for kickers, +10 for RBs, +15 for defenses."),
      h("li", {}, h("b", {}, "Game script: "), "a team trailing leans on QB/WR/TE (up to +15 at the extreme); a team leading leans on RB and defense."),
      h("li", {}, h("b", {}, "Players out: "), "their last-four-game targets and carries are handed to teammates in proportion to the teammates' own usage, then converted to points using the position's average points per target or touch."),
      h("li", {}, "These sliders are assumptions you choose. They are not predictions."))));
  root.append(h("section", { class: "card" }, h("h2", {}, "Trade tool"),
    h("p", { class: "sub" }, "For each remaining week: the player's baseline points per game (half season average, half last four) times a matchup multiplier (the opponent's points-allowed ratio, shrunk halfway toward 1). Bye weeks count as zero. Value over replacement subtracts the points per game of the " + Object.entries(REPLACEMENT_RANK).map(([p, n]) => `${p}${n}`).join(", ") + " player. The alternate method just adds up the source's weekly projections.")));
  root.append(h("section", { class: "card" }, h("h2", {}, "Data and limits"),
    h("ul", { class: "how" },
      h("li", {}, "ESPN site API: schedule, scores, byes, stadium type, forecast and pre-game projected scores. Reloaded live when you open the page."),
      h("li", {}, "Sleeper public API: weekly player stat lines (points, targets, carries, snaps), player names, teams and injury status, and weekly projections. These come from the saved snapshot (", h("code", {}, m.generated_at), `), refreshed by scripts/refresh_data.py, so injury news can be out of date.`),
      h("li", {}, "Not used because there is no free public source: advanced stats like air yards share and route participation."),
      h("li", {}, "Only completed games count as stats. Players who haven't played this season can't be graded."),
      h("li", {}, "Decision aid only, with no guarantees. Unofficial and not affiliated with the NFL, ESPN or Sleeper.")),
    h("div", { class: "row" }, h("button", { class: "btn", type: "button", id: "projbtn", onclick: async (e) => {
      e.target.disabled = true; e.target.textContent = "Loading projections…";
      try { const n = await refreshProjections(state.snap, state.week); e.target.textContent = `Updated ${n} projections`; rebuild(); }
      catch (err) { e.target.textContent = "Could not reach Sleeper: " + err.message; }
    } }, "Refresh this week's source projections (about 6 MB)"))));
  return root;
}

boot();
window.__fml = state; // handy for debugging and tests
