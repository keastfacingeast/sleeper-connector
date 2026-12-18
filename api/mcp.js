// Sleeper connector for Claude (MCP server, no dependencies).
// Runs as a Vercel serverless function at /api/mcp.
// Reads only public Sleeper data; it never needs a password or key.

const DEFAULT_LEAGUE_ID = "1312100018441695232"; // Made You Look
const API = "https://api.sleeper.app/v1";
const SERVER = { name: "sleeper-fantasy", version: "1.0.0" };
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

// ---------- Sleeper helpers ----------
async function sleeper(path) {
  const r = await fetch(API + path, { headers: { "User-Agent": "claude-sleeper-connector" } });
  if (!r.ok) throw new Error(`Sleeper answered ${r.status} for ${path}`);
  return r.json();
}

// The full player list is about 5 MB, so keep a trimmed copy for 12 hours.
let PLAYERS = null, PLAYERS_AT = 0;
async function players() {
  if (PLAYERS && Date.now() - PLAYERS_AT < 12 * 3600e3) return PLAYERS;
  const all = await sleeper("/players/nfl");
  const slim = {};
  for (const [id, p] of Object.entries(all)) {
    if (!p) continue;
    slim[id] = {
      name: p.full_name || [p.first_name, p.last_name].filter(Boolean).join(" ") || id,
      pos: p.position || null, team: p.team || "FA", age: p.age ?? null,
      years_exp: p.years_exp ?? null, injury: p.injury_status || null, status: p.status || null,
    };
  }
  PLAYERS = slim; PLAYERS_AT = Date.now();
  return PLAYERS;
}
const pName = (P, id) => (P[id] ? `${P[id].name} (${P[id].pos || "?"}, ${P[id].team})` : `Team defense or unknown player ${id}`);
const dec = (s, a, b) => (s?.[a] || 0) + (s?.[b] || 0) / 100;
const leagueId = (a) => String(a?.league_id || DEFAULT_LEAGUE_ID).replace(/\D/g, "");

async function teamNames(lid) {
  const [users, rosters] = await Promise.all([sleeper(`/league/${lid}/users`), sleeper(`/league/${lid}/rosters`)]);
  const byUser = {};
  for (const u of users || []) byUser[u.user_id] = { team: u.metadata?.team_name || u.display_name, manager: u.display_name };
  const byRoster = {};
  for (const r of rosters || []) byRoster[r.roster_id] = byUser[r.owner_id] || { team: `Team ${r.roster_id}`, manager: null };
  return { users, rosters, byRoster };
}

// ---------- tools ----------
const leagueProp = { league_id: { type: "string", description: `Sleeper league ID. Defaults to ${DEFAULT_LEAGUE_ID}.` } };
const TOOLS = [
  {
    name: "get_league",
    description: "League settings: name, season, status, scoring, roster slots, playoff and draft settings, previous season's league ID.",
    inputSchema: { type: "object", properties: { ...leagueProp } },
    run: async (a) => {
      const l = await sleeper(`/league/${leagueId(a)}`);
      return {
        league_id: l.league_id, name: l.name, season: l.season, status: l.status, total_rosters: l.total_rosters,
        roster_positions: l.roster_positions, previous_league_id: l.previous_league_id,
        settings: l.settings, scoring_settings: l.scoring_settings,
      };
    },
  },
  {
    name: "get_teams",
    description: "Every team in the league: team and manager name, record, points for, max possible points (max PF), points against, and players with position, NFL team, age and injury. Marks starters, taxi squad and injured reserve.",
    inputSchema: { type: "object", properties: { ...leagueProp, include_players: { type: "boolean", description: "List players on each roster (default true)." } } },
    run: async (a) => {
      const lid = leagueId(a), withPlayers = a?.include_players !== false;
      const [{ rosters, byRoster }, P] = await Promise.all([teamNames(lid), withPlayers ? players() : Promise.resolve({})]);
      return rosters.map((r) => {
        const s = r.settings || {}, tx = new Set(r.taxi || []), ir = new Set(r.reserve || []), st = new Set(r.starters || []);
        return {
          roster_id: r.roster_id, team: byRoster[r.roster_id].team, manager: byRoster[r.roster_id].manager,
          wins: s.wins || 0, losses: s.losses || 0, ties: s.ties || 0,
          points_for: +dec(s, "fpts", "fpts_decimal").toFixed(2),
          max_points_for: +dec(s, "ppts", "ppts_decimal").toFixed(2),
          points_against: +dec(s, "fpts_against", "fpts_against_decimal").toFixed(2),
          players: withPlayers ? (r.players || []).map((id) => ({
            id, ...(P[id] || { name: `Unknown ${id}` }),
            slot: tx.has(id) ? "taxi" : ir.has(id) ? "IR" : st.has(id) ? "starter" : "bench",
          })) : undefined,
        };
      }).sort((x, y) => y.wins - x.wins || y.points_for - x.points_for);
    },
  },
  {
    name: "get_traded_picks",
    description: "Draft picks that have changed hands: season, round, whose pick it originally was, and who owns it now.",
    inputSchema: { type: "object", properties: { ...leagueProp } },
    run: async (a) => {
      const lid = leagueId(a);
      const [tp, { byRoster }] = await Promise.all([sleeper(`/league/${lid}/traded_picks`), teamNames(lid)]);
      return tp.map((p) => ({ season: p.season, round: p.round, original_team: byRoster[p.roster_id]?.team, owner_now: byRoster[p.owner_id]?.team, previous_owner: byRoster[p.previous_owner_id]?.team }))
        .sort((x, y) => x.season.localeCompare(y.season) || x.round - y.round);
    },
  },
  {
    name: "get_transactions",
    description: "Trades, waiver claims and free-agent moves, with player names, picks and teams. Leave week empty to get the whole season.",
    inputSchema: { type: "object", properties: { ...leagueProp, week: { type: "integer", description: "Week number (0 for the offseason). Empty for all weeks." }, type: { type: "string", enum: ["trade", "waiver", "free_agent", "all"], description: "Default: trade." } } },
    run: async (a) => {
      const lid = leagueId(a), type = a?.type || "trade";
      const weeks = Number.isInteger(a?.week) ? [a.week] : [...Array(19).keys()];
      const [P, { byRoster }] = await Promise.all([players(), teamNames(lid)]);
      const lists = await Promise.all(weeks.map((w) => sleeper(`/league/${lid}/transactions/${w}`).catch(() => [])));
      const out = [];
      lists.forEach((list, i) => {
        for (const t of list || []) {
          if (t.status !== "complete" || (type !== "all" && t.type !== type)) continue;
          const sides = {};
          const side = (rid) => (sides[rid] ||= { team: byRoster[rid]?.team || `Team ${rid}`, received: [], sent: [] });
          for (const [id, rid] of Object.entries(t.adds || {})) side(rid).received.push(pName(P, id));
          for (const [id, rid] of Object.entries(t.drops || {})) side(rid).sent.push(pName(P, id));
          for (const p of t.draft_picks || []) {
            const label = `${p.season} round ${p.round} pick (originally ${byRoster[p.roster_id]?.team || p.roster_id})`;
            side(p.owner_id).received.push(label); side(p.previous_owner_id).sent.push(label);
          }
          out.push({ week: weeks[i], type: t.type, date: new Date(t.status_updated || t.created).toISOString().slice(0, 10), faab: t.settings?.waiver_bid ?? undefined, teams: Object.values(sides) });
        }
      });
      return out.sort((x, y) => y.date.localeCompare(x.date));
    },
  },
  {
    name: "get_matchups",
    description: "One week's matchups: each team's points, opponent, starters and every player's points.",
    inputSchema: { type: "object", properties: { ...leagueProp, week: { type: "integer", description: "Week number." } }, required: ["week"] },
    run: async (a) => {
      const lid = leagueId(a);
      const [m, P, { byRoster }] = await Promise.all([sleeper(`/league/${lid}/matchups/${a.week}`), players(), teamNames(lid)]);
      return (m || []).map((x) => ({
        matchup_id: x.matchup_id, team: byRoster[x.roster_id]?.team, points: x.points,
        starters: (x.starters || []).map((id) => ({ player: pName(P, id), points: x.players_points?.[id] ?? 0 })),
        bench: (x.players || []).filter((id) => !(x.starters || []).includes(id)).map((id) => ({ player: pName(P, id), points: x.players_points?.[id] ?? 0 })),
      })).sort((p, q) => (p.matchup_id ?? 99) - (q.matchup_id ?? 99));
    },
  },
  {
    name: "get_player_stats",
    description: "Season totals and per-game numbers (full PPR points, targets, carries, snaps) for NFL players, best first. Filter by position or player name.",
    inputSchema: { type: "object", properties: { season: { type: "string", description: "e.g. 2026" }, position: { type: "string", enum: ["QB", "RB", "WR", "TE", "K"] }, name: { type: "string", description: "Part of a player's name." }, limit: { type: "integer", description: "Default 30, at most 150." } }, required: ["season"] },
    run: async (a) => {
      const [st, P] = await Promise.all([sleeper(`/stats/nfl/regular/${String(a.season).replace(/\D/g, "")}`), players()]);
      const q = (a.name || "").toLowerCase(), lim = Math.min(150, a.limit || 30);
      const rows = [];
      for (const [id, s] of Object.entries(st || {})) {
        const p = P[id]; if (!p || !s?.gp) continue;
        if (a.position && p.pos !== a.position) continue;
        if (q && !p.name.toLowerCase().includes(q)) continue;
        rows.push({ player: p.name, pos: p.pos, team: p.team, age: p.age, games: s.gp, ppr_points: +(s.pts_ppr || 0).toFixed(1), ppr_per_game: +((s.pts_ppr || 0) / s.gp).toFixed(1),
          targets_per_game: +((s.rec_tgt || 0) / s.gp).toFixed(1), carries_per_game: +((s.rush_att || 0) / s.gp).toFixed(1),
          snap_share: s.tm_off_snp ? Math.round((s.off_snp || 0) / s.tm_off_snp * 100) + "%" : null, pass_yards: s.pass_yd || 0, rush_yards: s.rush_yd || 0, rec_yards: s.rec_yd || 0 });
      }
      return rows.sort((x, y) => y.ppr_points - x.ppr_points).slice(0, lim);
    },
  },
  {
    name: "search_players",
    description: "Find NFL players by name: Sleeper ID, position, team, age, years in the league and injury status.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    run: async (a) => {
      const P = await players(), q = String(a.name || "").toLowerCase();
      return Object.entries(P).filter(([, p]) => p.name.toLowerCase().includes(q) && p.pos).slice(0, 25).map(([id, p]) => ({ id, ...p }));
    },
  },
  {
    name: "get_drafts",
    description: "The league's drafts (startup and rookie drafts) with every pick: round, pick number, team and player.",
    inputSchema: { type: "object", properties: { ...leagueProp } },
    run: async (a) => {
      const lid = leagueId(a);
      const [ds, { byRoster }] = await Promise.all([sleeper(`/league/${lid}/drafts`), teamNames(lid)]);
      return Promise.all((ds || []).map(async (d) => ({
        season: d.season, type: d.type, status: d.status, rounds: d.settings?.rounds,
        picks: ((await sleeper(`/draft/${d.draft_id}/picks`)) || []).map((p) => ({ round: p.round, pick: p.pick_no, team: byRoster[p.roster_id]?.team, player: `${p.metadata?.first_name || ""} ${p.metadata?.last_name || ""}`.trim(), pos: p.metadata?.position })),
      })));
    },
  },
  {
    name: "get_trending_players",
    description: "Players most added or dropped across all Sleeper leagues recently, with whether each is free in your league.",
    inputSchema: { type: "object", properties: { ...leagueProp, type: { type: "string", enum: ["add", "drop"], description: "Default add." }, hours: { type: "integer", description: "Look-back window, default 24." }, limit: { type: "integer", description: "Default 25." } } },
    run: async (a) => {
      const lid = leagueId(a), type = a?.type || "add";
      const [tr, P, rosters] = await Promise.all([sleeper(`/players/nfl/trending/${type}?lookback_hours=${a?.hours || 24}&limit=${Math.min(100, a?.limit || 25)}`), players(), sleeper(`/league/${lid}/rosters`)]);
      const owned = new Set((rosters || []).flatMap((r) => r.players || []));
      return (tr || []).map((t) => ({ player: pName(P, t.player_id), count: t.count, free_agent_in_league: !owned.has(t.player_id) }));
    },
  },
];

// ---------- MCP plumbing (JSON-RPC over HTTP) ----------
async function handle(msg) {
  const { id, method, params } = msg || {};
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  const fail = (code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  if (method === "initialize") {
    const v = PROTOCOLS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOLS[0];
    return ok({ protocolVersion: v, capabilities: { tools: {} }, serverInfo: SERVER,
      instructions: `Public Sleeper fantasy football data. Leave league_id empty to use the default league (${DEFAULT_LEAGUE_ID}).` });
  }
  if (id === undefined || id === null) return null; // notifications need no answer
  if (method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema, annotations: { readOnlyHint: true } })) });
  if (method === "tools/call") {
    const tool = TOOLS.find((t) => t.name === params?.name);
    if (!tool) return fail(-32602, `Unknown tool: ${params?.name}`);
    try {
      const data = await tool.run(params.arguments || {});
      return ok({ content: [{ type: "text", text: JSON.stringify(data) }] });
    } catch (e) {
      return ok({ content: [{ type: "text", text: `Error: ${e.message}` }], isError: true });
    }
  }
  return fail(-32601, `Method not found: ${method}`);
}

module.exports = async function (req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "content-type, mcp-protocol-version, mcp-session-id, authorization");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method === "GET") {
    if ((req.headers.accept || "").includes("text/event-stream")) return res.status(405).end();
    return res.status(200).json({ ok: true, server: SERVER, message: "Sleeper connector is running. Add this address in Claude as a custom connector." });
  }
  if (req.method !== "POST") return res.status(405).end();
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = null; } }
  if (!body) return res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  const batch = Array.isArray(body);
  const answers = (await Promise.all((batch ? body : [body]).map(handle))).filter(Boolean);
  if (!answers.length) return res.status(202).end();
  res.setHeader("Content-Type", "application/json");
  return res.status(200).send(JSON.stringify(batch ? answers : answers[0]));
};
module.exports.handle = handle;
module.exports.TOOLS = TOOLS;
