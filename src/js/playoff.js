// playoff.js: College Football Playoff bracket, shared by the picks page and
// the scoreboard. Layout follows ESPN's playoff bracket page.
//
// Playoff games carry extra fields written by data/import.py:
//   round, bowl, tv, awaySeed/homeSeed, awayId/homeId (ESPN team ids), and
//   awayFrom/homeFrom: the game whose winner fills that side.

export const TBD = "TBD";
const FINAL = "game11";
// Confidence point pools. `uses` is how many games in the pool each value can go
// on. The first three rounds share one pool; the final is always worth 10.
const POOLS = {
  bracket: { rounds: ["first", "quarter", "semi"], values: [2, 4, 6, 8, 10], uses: 2 },
  final: { rounds: ["final"], values: [10], uses: 1 },
  bowl: { rounds: ["bowl"], values: [1, 2, 3], uses: 4 },
};
const poolOf = (game) => Object.values(POOLS).find((p) => p.rounds.includes(game.round));
const ROUNDS = [
  ["first", "First Round"],
  ["quarter", "Quarterfinals"],
  ["semi", "Semifinals"],
  ["final", "National Championship"],
];

export function gameKeys(schedule) {
  return Object.keys(schedule ?? {})
    .filter((k) => /^game\d+$/.test(k))
    .sort((a, b) => parseInt(a.slice(4)) - parseInt(b.slice(4)));
}

// Sidebar bowls, stored next to the bracket as bowl<espnId>.
export function bowlKeys(schedule) {
  return Object.keys(schedule ?? {})
    .filter((k) => k.startsWith("bowl"))
    .sort((a, b) => schedule[a].time - schedule[b].time || a.localeCompare(b));
}

// Points a pick on this game can be worth.
export const pointValues = (schedule, key) => poolOf(schedule[key]).values;

// Most points still reachable, bracket and bowls together. A started game counts
// only if the pick won; a game not picked yet counts as the best value left.
export function potentialPoints(schedule, picks, winners) {
  let total = 0;
  for (const { rounds, values, uses } of Object.values(POOLS)) {
    const keys = [...gameKeys(schedule), ...bowlKeys(schedule)].filter((k) =>
      rounds.includes(schedule[k].round)
    );
    // Every value, repeated for each time it can be used, lowest first.
    const unused = values.flatMap((v) => Array(uses).fill(v));
    const picked = keys.filter((k) => picks[k]?.pick);
    for (const key of picked) {
      const points = Number(picks[key].points);
      const i = unused.indexOf(points);
      if (i >= 0) unused.splice(i, 1);
      if (!hasStarted(schedule[key]) || winners[key] === picks[key].pick) total += points;
    }
    for (const key of keys)
      if (!picked.includes(key) && !hasStarted(schedule[key])) total += unused.pop() ?? 0;
  }
  return total;
}

// Copy of the game with any decided feeder games filled in. `winners` maps
// game key -> winning team name; `schedule` must already hold resolved feeders.
export function resolveGame(schedule, winners, key) {
  const game = { ...schedule[key] };
  for (const side of ["away", "home"]) {
    const feeder = schedule[game[`${side}From`]];
    const winner = winners?.[game[`${side}From`]];
    if (game[side] !== TBD || !feeder || !winner) continue;
    const from = winner === feeder.home ? "home" : winner === feeder.away ? "away" : null;
    if (!from) continue;
    game[side] = winner;
    game[`${side}Seed`] = feeder[`${from}Seed`];
    game[`${side}Id`] = feeder[`${from}Id`];
  }
  return game;
}

// Regular weeks have no awayFrom/homeFrom, so they come back unchanged.
export function resolveSchedule(schedule, winners) {
  const out = { ...schedule };
  for (const key of gameKeys(schedule)) out[key] = resolveGame(out, winners, key);
  return out;
}

export function playoffTeams(schedule) {
  const teams = [];
  for (const key of gameKeys(schedule)) {
    const g = schedule[key];
    for (const side of ["away", "home"])
      if (g[side] !== TBD && !teams.some((t) => t.name === g[side]))
        teams.push({ name: g[side], seed: g[`${side}Seed`] });
  }
  return teams.sort((a, b) => a.seed - b.seed);
}

export const hasStarted = (game) => Date.now() / 1000 >= Number(game.time);

// ---- rendering -------------------------------------------------------------
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function logo(id) {
  if (!id) return el("span", "po-logo po-logo-tbd");
  const img = el("img", "po-logo");
  img.src = `https://a.espncdn.com/i/teamlogos/ncaa/500/${id}.png`;
  img.alt = "";
  return img;
}

function central(time, options) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    ...options,
  }).format(new Date(Number(time) * 1000));
}
const day = (time) => central(time, { month: "short", day: "numeric" });
const kickoff = (time) =>
  `${day(time)} - ${central(time, { hour: "numeric", minute: "2-digit" })}`;

function teamRow(key, game, side, opts) {
  const name = game[side];
  const known = name !== TBD;
  const winner = opts.winners?.[key];
  const pick = opts.picks?.[key]?.pick;
  const live = opts.live?.[key];
  const canPick = Boolean(opts.onPick) && known && !hasStarted(game);

  const row = el(canPick ? "button" : "div", "po-team");
  if (canPick) {
    row.type = "button";
    row.dataset.focus = `${key}-${side}`;
    row.setAttribute("aria-pressed", String(pick === name));
    row.addEventListener("click", () => opts.onPick(key, name));
  }
  if (!known) row.classList.add("is-tbd");
  if (known && pick === name) row.classList.add("is-picked");
  if (winner) row.classList.add(winner === name ? "is-winner" : "is-loser");

  row.append(logo(game[`${side}Id`]));
  if (game[`${side}Seed`]) row.append(el("span", "po-seed", game[`${side}Seed`]));
  row.append(el("span", "po-name", name));
  if (live && live.state !== "pre") row.append(el("span", "po-score", live[`${side}Score`]));
  return row;
}

function pointsRow(key, schedule, opts) {
  const game = schedule[key];
  const values = pointValues(schedule, key);
  const mine = opts.picks?.[key];
  const row = el("div", "po-points");

  if (hasStarted(game)) {
    const winner = opts.winners?.[key];
    const text = mine?.pick ? `Your pick: ${mine.pick}, ${mine.points} pts` : "No pick made";
    row.append(el("span", "po-locked", text));
    if (winner && mine?.pick) row.classList.add(winner === mine.pick ? "is-right" : "is-wrong");
    return row;
  }
  if (game.away === TBD && game.home === TBD) {
    row.append(el("span", "po-locked", "Opens when teams are set"));
    return row;
  }

  if (values.length === 1) {
    row.append(el("span", "po-locked", `Worth ${values[0]} ${values[0] === 1 ? "pt" : "pts"}`));
    return row;
  }

  const { rounds, uses } = poolOf(game);
  const usedElsewhere = Object.entries(opts.picks ?? {})
    .filter(([k, p]) => k !== key && rounds.includes(schedule[k]?.round) && p?.points != null)
    .map(([, p]) => Number(p.points));
  const label = el("label", null, "Confidence");
  const select = el("select");
  select.id = `po-points-${key}`;
  select.dataset.focus = select.id;
  label.htmlFor = select.id;
  const blank = el("option", null, "Points");
  blank.value = "";
  select.append(blank);
  for (const value of values) {
    const left = uses - usedElsewhere.filter((v) => v === value).length;
    const used = left <= 0;
    const chosen = Number(mine?.points) === value;
    const note = used ? " (used)" : uses > 1 && !chosen ? ` (${left} left)` : "";
    const option = el("option", null, `${value}${note}`);
    option.value = value;
    option.disabled = used;
    select.append(option);
  }
  select.value = mine?.points ?? "";
  select.addEventListener("change", () => opts.onPoints(key, select.value || null));
  row.append(label, select);
  return row;
}

function gameCard(key, schedule, opts) {
  const game = schedule[key];
  const live = opts.live?.[key];
  const card = el("div", `po-card po-${game.round}`);
  if (game.bowl) card.append(el("div", "po-bowl-name", game.bowl));

  const box = el("div", "po-box");
  box.append(teamRow(key, game, "away", opts), teamRow(key, game, "home", opts));

  const meta = el("div", "po-meta");
  const inPlay = live?.state === "in";
  const when = live && live.state !== "pre" ? live.detail : kickoff(game.time);
  meta.append(el("span", inPlay ? "po-live" : null, when), el("span", null, game.tv ?? ""));
  box.append(meta);
  if (opts.onPick) box.append(pointsRow(key, schedule, opts));
  card.append(box);
  return card;
}

function byeCard(game) {
  const card = el("div", "po-card po-bye");
  const box = el("div", "po-box");
  const text = el("div");
  const name = el("div", "po-bye-name");
  name.append(el("span", "po-seed", game.homeSeed), el("span", "po-name", game.home));
  text.append(name, el("div", "po-bye-label", "BYE"));
  box.append(logo(game.homeId), text);
  card.append(box);
  return card;
}

function championPicker(schedule, opts) {
  const tb = schedule.tiebreaker;
  const box = el("div", "po-champion");
  const label = el("label", null, `Tiebreaker: ${tb.home}`);
  box.append(label);
  const pick = opts.picks?.tb?.pick;
  if (hasStarted(tb)) {
    box.append(el("div", "po-locked", pick ? `Your pick: ${pick}` : "No pick made"));
    return box;
  }
  const select = el("select");
  select.id = "po-champion";
  select.dataset.focus = select.id;
  label.htmlFor = select.id;
  const blank = el("option", null, "Choose a team");
  blank.value = "";
  select.append(blank);
  for (const team of playoffTeams(schedule)) {
    const option = el("option", null, `${team.seed} ${team.name}`);
    option.value = team.name;
    select.append(option);
  }
  select.value = pick ?? "";
  select.addEventListener("change", () => opts.onChampion(select.value || null));
  box.append(select, el("div", "po-hint", `Locks ${kickoff(tb.time)} CT`));
  return box;
}

function bowlSidebar(keys, schedule, opts) {
  const side = el("aside", "po-side");
  const head = el("div", "po-side-head");
  head.append(
    el("strong", null, `Bowl Games (${keys.length})`),
    el("span", null, `Use 1, 2 and 3 points up to ${POOLS.bowl.uses} times each`)
  );
  side.append(head, ...keys.map((k) => gameCard(k, schedule, opts)));
  return side;
}

let onPageScroll = null;

// Small screens only (see playoff.css): jump to the standings table (scoreboard
// only, above the bracket), a round or the bowls.
function tabBar(scroller, side, standings) {
  const bar = el("nav", "po-tabs");
  bar.setAttribute("aria-label", "Jump to");
  const smooth = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  const pageTo = (node) =>
    window.scrollTo({
      top: node.getBoundingClientRect().top + window.scrollY - bar.offsetHeight - 8,
      behavior: smooth,
    });
  const add = (label, go) => {
    const button = el("button", null, label);
    button.type = "button";
    button.addEventListener("click", go);
    bar.append(button);
    return button;
  };

  const standingsTab = standings && add("Standings", () => pageTo(standings));
  const cell = (round) => scroller.querySelector(`.po-cell-${round}`);
  const offset = (round) => cell(round).offsetLeft - cell("first").offsetLeft;
  const rounds = ["first", "quarter", "semi", "final"];
  const buttons = ["Rd 1", "QF", "Semis", "Final"].map((label, i) =>
    add(label, () => {
      scroller.scrollTo({ left: offset(rounds[i]), behavior: smooth });
      // Later rounds sit lower in the bracket, so bring the first card up too.
      pageTo(i ? cell(rounds[i]).querySelector(".po-bowl-name") : scroller);
    })
  );
  const bowlsTab = side && add("Bowls", () => pageTo(side));

  const mark = () => {
    const atEnd = scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 2;
    let current = buttons[0];
    rounds.forEach((round, i) => {
      if (scroller.scrollLeft >= offset(round) - 60) current = buttons[i];
    });
    if (atEnd && scroller.scrollLeft > 0) current = buttons.at(-1);
    const reached = (node) => node.getBoundingClientRect().top < window.innerHeight / 2;
    if (standingsTab && !reached(scroller)) current = standingsTab;
    if (bowlsTab && reached(side)) current = bowlsTab;
    const pageEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
    if (pageEnd && window.scrollY > 0 && bowlsTab) current = bowlsTab;
    for (const b of bar.children) b.setAttribute("aria-current", String(b === current));
  };
  scroller.addEventListener("scroll", mark, { passive: true });
  // The bracket is redrawn often; keep only the newest page listener.
  if (onPageScroll) window.removeEventListener("scroll", onPageScroll);
  onPageScroll = mark;
  window.addEventListener("scroll", mark, { passive: true });
  return { bar, mark };
}

// Draws the bracket, plus a bowl sidebar if there are any bowls, into `container`. `schedule` should come from
// resolveSchedule. Options: winners, live (scores by game key), and for the
// picks page picks, onPick, onPoints, onChampion. The scoreboard passes
// `standings` (its table, above the bracket) and `tabsIn` (where the tabs go).
export function renderBracket(container, schedule, opts = {}) {
  const focusKey = container.contains(document.activeElement)
    ? document.activeElement.dataset.focus
    : null;
  const scrollLeft = container.querySelector(".po-scroll")?.scrollLeft ?? 0;
  const sideTop = container.querySelector(".po-side")?.scrollTop ?? 0;

  // Walk back from the final so each game sits next to the ones that feed it.
  const final = schedule[FINAL];
  const semis = [final.awayFrom, final.homeFrom];
  const quarters = semis.flatMap((k) => [schedule[k].awayFrom, schedule[k].homeFrom]);
  const columns = {
    first: quarters.flatMap((k) => [
      gameCard(schedule[k].awayFrom, schedule, opts),
      byeCard(schedule[k]),
    ]),
    quarter: quarters.map((k) => gameCard(k, schedule, opts)),
    semi: semis.map((k) => gameCard(k, schedule, opts)),
    final: [gameCard(FINAL, schedule, opts)],
  };
  if (opts.onChampion) columns.final[0].append(championPicker(schedule, opts));

  const heads = el("div", "po-heads");
  const grid = el("div", "po-grid");
  ROUNDS.forEach(([round, title], col) => {
    const times = gameKeys(schedule)
      .filter((k) => schedule[k].round === round)
      .map((k) => Number(schedule[k].time));
    const from = day(Math.min(...times));
    const to = day(Math.max(...times));
    const head = el("div", "po-head");
    head.append(el("strong", null, title), el("span", null, from === to ? from : `${from} - ${to}`));
    heads.append(head);

    const span = 2 ** col;
    columns[round].forEach((card, i) => {
      const cell = el("div", `po-cell po-cell-${round}`);
      cell.style.gridColumn = col + 1;
      cell.style.gridRow = `${i * span + 1} / span ${span}`;
      cell.append(card);
      grid.append(cell);
    });
  });

  const stage = el("div", "po-stage");
  stage.append(heads, grid);
  const scroller = el("div", "po-scroll");
  scroller.append(stage);
  const layout = el("div", "po-layout");
  layout.append(scroller);
  const bowls = bowlKeys(schedule);
  const side = bowls.length ? bowlSidebar(bowls, schedule, opts) : null;
  if (side) {
    layout.classList.add("has-side");
    layout.append(side);
  }
  const tabs = tabBar(scroller, side, opts.standings);
  container.replaceChildren(layout);
  if (opts.tabsIn) opts.tabsIn.replaceChildren(tabs.bar);
  else container.prepend(tabs.bar);
  scroller.scrollLeft = scrollLeft;
  tabs.mark();
  if (side) side.scrollTop = sideTop;
  if (focusKey)
    container.querySelector(`[data-focus="${focusKey}"]`)?.focus({ preventScroll: true });
}
