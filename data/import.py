import pandas as pd
from datetime import datetime
import pytz
import json
import re
import sys
import urllib.request
from datetime import timedelta

# True = build the playoff bracket (schedule/cfp); False = a normal weekly slate.
CFP = True

# ---- ESPN matching (mirrors src/js/live.js) --------------------------------
ESPN = "https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard"
ALIASES = {
    "ou": "oklahoma", "unc": "northcarolina", "ut": "texas", "uga": "georgia",
    "psu": "pennstate", "osu": "ohiostate", "msu": "michiganstate", "fsu": "floridastate",
    "tamu": "texasaandm", "texasam": "texasaandm", "miss": "olemiss",
    "ncarolina": "northcarolina", "scarolina": "southcarolina", "wvirginia": "westvirginia",
    "tennesse": "tennessee", "orgeon": "oregon",
}

def normalize(name):
    n = str(name or "").lower().strip().replace("&", " and ")
    n = re.sub(r"\bst\.?$", "state", n)
    n = re.sub(r"[^a-z0-9]", "", n)
    return ALIASES.get(n, n)

def espn_events(dates):
    events = []
    for d in sorted(set(dates)):
        with urllib.request.urlopen(f"{ESPN}?dates={d}&groups=80&limit=300", timeout=20) as r:
            events += json.load(r).get("events", [])
    return events

def team_matches(name, competitor):
    t = competitor["team"]
    cands = {normalize(t.get(k)) for k in ("location", "abbreviation", "shortDisplayName", "displayName")}
    return normalize(name) in cands

def find_espn_id(game, events):
    partial = None
    for ev in events:
        comp = ev["competitions"][0]
        home = next(c for c in comp["competitors"] if c["homeAway"] == "home")
        away = next(c for c in comp["competitors"] if c["homeAway"] == "away")
        h, a = team_matches(game["home"], home), team_matches(game["away"], away)
        if h and a:
            return ev["id"]
        if (h or a) and partial is None:
            ev_time = datetime.fromisoformat(ev["date"].replace("Z", "+00:00")).timestamp()
            if abs(ev_time - game["time"]) < 86400:
                partial = ev["id"]
    return partial

# ---- College Football Playoff ------------------------------------------------
# The sheet needs the 4 first-round games and the 4 bye teams (home filled, away
# blank). Any other row is a bowl game, shown in the sidebar and keyed by ESPN id
# so rows can be added or reordered without disturbing saved picks. Kickoffs, seeds, bowls and the later rounds come from ESPN.
# `awayFrom` / `homeFrom` name the game whose winner fills that slot; the site
# (src/js/playoff.js) advances teams from them, so no re-import between rounds.
SEMI_TOP = "Orange Bowl"     # semifinal fed by the seed 1 and seed 4 quarterfinals
SEMI_BOTTOM = "Sugar Bowl"   # semifinal fed by the seed 2 and seed 3 quarterfinals

def postseason_events(start):
    dates = [(start + timedelta(days=i)).strftime("%Y%m%d") for i in range(45)]
    playoff, bowls = [], []
    for ev in espn_events(dates):
        notes = ev["competitions"][0].get("notes", [])
        note = " ".join(n.get("headline", "") for n in notes)
        (playoff if "College Football Playoff" in note else bowls).append((note, ev))
    return playoff, bowls

def build_playoff(rows, start):
    events, bowl_events = postseason_events(start)

    def describe(note, ev):
        comp = ev["competitions"][0]
        kick = datetime.fromisoformat(ev["date"].replace("Z", "+00:00")).astimezone(cdt)
        bowl = re.search(r"(\w+ Bowl)", note)
        g = {
            "away": "TBD", "home": "TBD",
            "time": int(kick.timestamp()),
            "humanDate": kick.strftime("%b %d %H:%M"),
            "espnId": ev["id"],
            "tv": "/".join(n for b in comp.get("broadcasts", []) for n in b.get("names", [])),
        }
        if "First Round" in note: g["round"] = "first"
        elif "Quarterfinal" in note: g["round"] = "quarter"
        elif "Semifinal" in note: g["round"] = "semi"
        else: g["round"] = "final"
        if g["round"] == "final": g["bowl"] = "National Championship"
        elif bowl and g["round"] != "first": g["bowl"] = bowl.group(1)
        return g

    def add_team(g, side, name, competitor):
        g[side] = name
        g[side + "Seed"] = competitor["curatedRank"]["current"]
        g[side + "Id"] = competitor["team"]["id"]

    def check_time(g, row):
        if g["time"] != row["time"]:
            print(f"NOTE: {row['away']} at {row['home']}: sheet says {row['humanDate']}, using ESPN kickoff {g['humanDate']}")

    def find_bowl(row):
        for note, ev in bowl_events:
            c1, c2 = ev["competitions"][0]["competitors"]
            # Neutral sites: the sheet may list the teams either way round.
            for home, away in ((c1, c2), (c2, c1)):
                if team_matches(row["home"], home) and team_matches(row["away"], away):
                    g = describe(note, ev)
                    g.update(round="bowl", bowl=note or "Bowl Game")
                    for side, c in (("away", away), ("home", home)):
                        add_team(g, side, row[side], c)
                        if g[side + "Seed"] > 25: del g[side + "Seed"]  # unranked
                    return g
        return None

    res, by_seed, bowls = {}, {}, {}
    for row in rows.values():
        key = f"game{len(res) + 1}"
        bye = row["away"] == "TBD"
        for note, ev in events:
            g = describe(note, ev)
            if g["round"] != ("quarter" if bye else "first"):
                continue
            sides = {c["homeAway"]: c for c in ev["competitions"][0]["competitors"]}
            if bye:
                c = next((c for c in sides.values() if team_matches(row["home"], c)), None)
                if not c: continue
                add_team(g, "home", row["home"], c)
            elif team_matches(row["home"], sides["home"]) and team_matches(row["away"], sides["away"]):
                add_team(g, "home", row["home"], sides["home"])
                add_team(g, "away", row["away"], sides["away"])
            else:
                continue
            check_time(g, row)
            res[key] = g
            by_seed[g["homeSeed"]] = key
            break
        else:
            g = None if bye else find_bowl(row)
            if g:
                check_time(g, row)
                bowls["bowl" + g["espnId"]] = g
                continue
            sys.exit(f"ERROR: no ESPN bowl or playoff game for {row['away']} at {row['home']}; check the spelling in the sheet")

    if sorted(by_seed) != list(range(1, 9)):
        sys.exit(f"ERROR: expected home seeds 1-8, got {sorted(by_seed)}")
    for seed in (1, 2, 3, 4):           # 1 plays 8/9, 2 plays 7/10, 3 plays 6/11, 4 plays 5/12
        res[by_seed[seed]]["awayFrom"] = by_seed[9 - seed]

    later = [describe(n, e) for n, e in events]
    top = next(g for g in later if g["round"] == "semi" and g["bowl"] == SEMI_TOP)
    bottom = next(g for g in later if g["round"] == "semi" and g["bowl"] == SEMI_BOTTOM)
    final = next(g for g in later if g["round"] == "final")
    top.update(awayFrom=by_seed[4], homeFrom=by_seed[1])
    bottom.update(awayFrom=by_seed[3], homeFrom=by_seed[2])
    final.update(awayFrom="game9", homeFrom="game10")
    res.update(game9=top, game10=bottom, game11=final)

    first = min(res.values(), key=lambda g: g["time"])
    res["tiebreaker"] = {
        "home": "Who will win the National Championship?",
        "time": first["time"], "humanDate": first["humanDate"],
        "game": "game11", "type": "champion",
    }
    res.update(sorted(bowls.items(), key=lambda kv: kv[1]["time"]))
    return res

cdt = pytz.timezone('America/Chicago')
df = pd.read_excel('data/import.xlsx')[['date', 'away', 'home']]

date_format = "%Y-%m-%d %H:%M:%S"
df['time'] = df['date'].apply(lambda x: int(cdt.localize(x).astimezone(pytz.utc).timestamp()))
def team_case(name):
    if pd.isna(name): return "TBD"  # bye: opponent not known yet
    # Title-case each word, but keep short all-caps acronyms (LSU, BYU, OU, USC, UCF).
    out = []
    for w in str(name).split():
        core = re.sub(r"[^A-Za-z]", "", w)
        out.append(w.upper() if core.isupper() and len(core) <= 4 else w.title())
    return " ".join(out)

df_start = df['date'].min()
df['away'] = df['away'].apply(team_case)
df['home'] = df['home'].apply(team_case)

df['game'] = [f'game{idx + 1}' for idx in df.index]

df['humanDate'] = df['date'].apply(lambda x: x.strftime("%b %d %H:%M"))
print(df)
df = df.drop(['date'],axis=1)
#df.drop(['date'],axis=1).to_json('data/imports.json',orient='records')
data = df.to_dict(orient='records')
print(data)
res = {}
for obj in data:
    game = obj['game']
    del obj['game']
    res[game] = obj

if CFP:
    res = build_playoff(res, df_start)
    with open("data/imports.json","w") as f: json.dump(res,f)
    for k, g in res.items(): print(k, g)
    sys.exit()

tb_time_str = "2026-12-05 15:00:00"
dt_local = cdt.localize(datetime.strptime(tb_time_str, "%Y-%m-%d %H:%M:%S"))
tb_unix = int(dt_local.astimezone(pytz.utc).timestamp())

# Tiebreaker: `game` is the schedule key it refers to; `type` is "margin"
# (team points minus opponent points, needs `team`) or "total" (home + away).
# Leave TB_GAME = None to keep entering the tiebreaker result by hand.
TB_GAME = "game6"
TB_TYPE = "margin"
TB_TEAM = "Texas"

res["tiebreaker"] = {
    "home": "How many points will Texas win by? (Negative for losses by)",
    "time": tb_unix,
    "humanDate": dt_local.strftime("%b %d %H:%M %Z"),
}
if TB_GAME:
    res["tiebreaker"]["game"] = TB_GAME
    res["tiebreaker"]["type"] = TB_TYPE
    if TB_TYPE == "margin":
        res["tiebreaker"]["team"] = TB_TEAM

# Attach ESPN event ids so the live scoreboard matches games exactly.
eastern = pytz.timezone("America/New_York")
try:
    dates = [datetime.fromtimestamp(g["time"], eastern).strftime("%Y%m%d")
             for k, g in res.items() if k != "tiebreaker"]
    events = espn_events(dates)
    for k, g in res.items():
        if k == "tiebreaker":
            continue
        eid = find_espn_id(g, events)
        if eid:
            g["espnId"] = eid
        else:
            print(f"WARNING: no ESPN match for {k}: {g['away']} at {g['home']}")
except Exception as exc:
    print(f"WARNING: ESPN lookup skipped ({exc}); live scores will match by team name")

with open("data/imports.json","w") as f: json.dump(res,f)