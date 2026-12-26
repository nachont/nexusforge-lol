/**
 * Live GRID Dataset Adapter (v5 — strict missing-data provenance semantics!).
 * Explicit dataset modes:
 *   - SYNTHETIC DEMO
 *   - LOCAL GRID DATA
 *   - METADATA ONLY
 *   - INCOMPLETE FEED
 *
 * When only GRID metadata CSV files are loaded, missing event-derived telemetry
 * (`gd15`, `durationSec`, `blueBans`, `redBans`, `events`, `junglePath`) is set to `null`
 * — NEVER fabricated zeros!
 */
import { CHAMPIONS, CHAMP_MAP, ROLES } from '../data/champions.js';
import { makeGameKey } from './grid-parser.js';

const TEAM_PALETTE = ['#00aeef', '#f43f5e', '#eab308', '#10b981', '#a855f7', '#f97316', '#38bdf8', '#fb7185'];

export const DATASET_MODES = {
  SYNTHETIC: 'SYNTHETIC DEMO',
  LOCAL_GRID: 'LOCAL GRID DATA',
  METADATA_ONLY: 'METADATA ONLY',
  INCOMPLETE: 'INCOMPLETE FEED'
};

export function resolveChampId(rawName) {
  if (!rawName) return 'Gnar';
  if (CHAMP_MAP.has(rawName)) return rawName;
  const cleaned = String(rawName).toLowerCase().replace(/[^a-z0-9]/g, '');
  const match = CHAMPIONS.find((c) =>
    c.id.toLowerCase().replace(/[^a-z0-9]/g, '') === cleaned ||
    c.name.toLowerCase().replace(/[^a-z0-9]/g, '') === cleaned
  );
  return match ? match.id : rawName;
}

export function buildDatasetFromGridMeta({ gamesRows = [], rosterRows = [] }) {
  const lolGames = gamesRows.filter((r) => r.title === 'lol');
  const validRows = [];
  let invalidFiltered = 0;
  let unknownValidity = 0;
  for (const r of lolGames) {
    const sv = String(r.session_valid ?? '').trim().toLowerCase();
    if (sv === 'true') validRows.push(r);
    else if (sv === 'false') invalidFiltered++;
    else unknownValidity++;
  }

  const rosterByGame = new Map();
  for (const r of rosterRows) {
    if (r.title !== 'lol') continue;
    const key = makeGameKey('lol', r.series_id, r.session || 1, r.game_id);
    if (!rosterByGame.has(key)) rosterByGame.set(key, []);
    rosterByGame.get(key).push(r);
  }

  const teamMap = new Map();
  const ensureTeam = (id, name) => {
    const tid = String(id || name || 'unknown');
    if (!teamMap.has(tid)) {
      const idx = teamMap.size;
      const tag = String(name || tid).replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || 'TM';
      teamMap.set(tid, {
        id: tid, name: name || tid, tag, region: 'GRID',
        color: TEAM_PALETTE[idx % TEAM_PALETTE.length],
        identity: 'Imported locally from GRID meta/*.csv (event feed not loaded — macro metrics N/A).',
        blueSidePref: 0.5, roster: [], _playerChamps: new Map()
      });
    }
    return teamMap.get(tid);
  };

  const games = [];
  const seriesMap = new Map();

  for (const g of validRows) {
    const t1 = ensureTeam(g.team1_id, g.team1_name);
    const t2 = ensureTeam(g.team2_id, g.team2_name);
    const t1Blue = String(g.team1_side).toLowerCase() === 'blue';
    const blueT = t1Blue ? t1 : t2;
    const redT = t1Blue ? t2 : t1;
    const winnerId = g.winner_team_id ? String(g.winner_team_id) : null;
    const winnerSide = winnerId && winnerId === blueT.id ? 'blue' : winnerId && winnerId === redT.id ? 'red' : null;

    const gKey = makeGameKey('lol', g.series_id, g.session || 1, g.game_id);
    const rawRoster = rosterByGame.get(gKey) || [];

    const buildSidePicks = (tm) => rawRoster
      .filter((r) => String(r.team_id) === tm.id)
      .map((r, i) => {
        const cid = resolveChampId(r.character_name);
        const role = CHAMP_MAP.get(cid)?.primaryRole || ROLES[i % 5];
        const pid = String(r.player_id || `${tm.id}-${r.player_name}`);
        if (!tm._playerChamps.has(pid)) {
          tm._playerChamps.set(pid, { id: pid, name: r.player_name || pid, role, counts: new Map() });
        }
        const pc = tm._playerChamps.get(pid);
        pc.counts.set(cid, (pc.counts.get(cid) || 0) + 1);
        return { playerId: pid, playerName: r.player_name || pid, role, champId: cid, kills: null, deaths: null, assists: null, cspm: null };
      });

    const gObj = {
      gameKey: gKey,
      seriesId: String(g.series_id),
      session: Number(g.session || 1),
      gameId: String(g.game_id),
      gameNumber: Number(g.game_number || 1),
      patch: g.patch || 'Unknown',
      valid: true,
      hasEvents: false,
      hasDraftBans: false,
      durationSec: null,
      blueTeamId: blueT.id, blueTeamName: blueT.name,
      redTeamId: redT.id, redTeamName: redT.name,
      winnerTeamId: winnerSide ? winnerId : null,
      winnerSide,
      bluePicks: buildSidePicks(blueT),
      redPicks: buildSidePicks(redT),
      blueBans: null,
      redBans: null,
      goldCurve: null,
      events: null,
      blueJunglePath: null,
      redJunglePath: null,
      gd15: null
    };
    games.push(gObj);

    if (!seriesMap.has(gObj.seriesId)) {
      seriesMap.set(gObj.seriesId, {
        seriesId: gObj.seriesId, event: 'GRID Meta Import', stage: `Patch ${gObj.patch}`,
        bestOf: 5, teamAId: blueT.id, teamBId: redT.id, teamAName: blueT.name, teamBName: redT.name,
        scoreA: 0, scoreB: 0, games: []
      });
    }
    const s = seriesMap.get(gObj.seriesId);
    s.games.push(gObj);
    if (winnerId && winnerId === s.teamAId) s.scoreA++;
    else if (winnerId && winnerId === s.teamBId) s.scoreB++;
  }

  const teams = [...teamMap.values()].map((t) => {
    const players = [...t._playerChamps.values()].slice(0, 5).map((p, i) => ({
      id: p.id, name: p.name, role: ROLES[i] || p.role,
      mains: [...p.counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([c]) => c)
    }));
    while (players.length < 5) {
      const role = ROLES[players.length];
      players.push({ id: `${t.id}-${role}`, name: `${t.tag} ${role}`, role, mains: [] });
    }
    const { _playerChamps, ...clean } = t;
    return { ...clean, roster: players };
  });

  return {
    source: 'grid-meta',
    modeLabel: DATASET_MODES.METADATA_ONLY,
    protectedData: true,
    hasEventTelemetry: false,
    label: `METADATA ONLY (${validRows.length} valid LoL games · ${teams.length} teams — event feed required for macro KPIs)`,
    teams,
    series: [...seriesMap.values()],
    games,
    diagnostics: {
      validSeries: seriesMap.size,
      invalidSessionsFiltered: invalidFiltered,
      unknownValidityFiltered: unknownValidity,
      multiSessionFiles: 0,
      rollbackEventsApplied: 0,
      totalGames: games.length
    }
  };
}

export function buildDatasetFromGridFeed(parsedFeed) {
  const teamMap = new Map();
  const games = [];
  const seriesMap = new Map();

  for (const vg of parsedFeed.validGames || []) {
    if (!vg.teams || vg.teams.length < 2) continue;
    const rawBlue = vg.teams.find((t) => String(t.side).toLowerCase() === 'blue') || vg.teams[0];
    const rawRed = vg.teams.find((t) => t !== rawBlue) || vg.teams[1];

    const ensure = (rt) => {
      const id = String(rt.id);
      if (!teamMap.has(id)) {
        const idx = teamMap.size;
        teamMap.set(id, {
          id, name: rt.name || id,
          tag: String(rt.name || id).replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || 'TM',
          region: 'GRID',
          color: TEAM_PALETTE[idx % TEAM_PALETTE.length],
          identity: 'Live GRID event feed loaded locally in browser.',
          blueSidePref: 0.5,
          roster: (rt.players || []).slice(0, 5).map((p, i) => ({
            id: String(p.id), name: p.name || `P${i + 1}`, role: ROLES[i],
            mains: p.champion ? [resolveChampId(p.champion)] : []
          }))
        });
      }
      return teamMap.get(id);
    };

    const bt = ensure(rawBlue), rt = ensure(rawRed);
    const mapPicks = (tObj) => (tObj.players || []).map((p, i) => ({
      playerId: String(p.id), playerName: p.name || `P${i + 1}`,
      role: ROLES[i % 5], champId: resolveChampId(p.champion),
      kills: p.kills ?? null, deaths: p.deaths ?? null, assists: p.assists ?? null, cspm: null
    }));

    const rawEvts = vg.timelineEvents || [];
    const tsList = rawEvts.map((e) => (e.occurredAt ? Date.parse(e.occurredAt) : NaN)).filter(Number.isFinite);
    const tStart = tsList.length ? Math.min(...tsList) : null;
    const events = rawEvts.map((e, idx) => {
      const tMs = e.occurredAt ? Date.parse(e.occurredAt) : NaN;
      const elapsedSec = (tStart !== null && Number.isFinite(tMs)) ? Math.max(0, Math.round((tMs - tStart) / 1000)) : null;
      return {
        id: `gf-${idx}`,
        sec: elapsedSec,
        clock: e.occurredAt ? e.occurredAt.slice(11, 16) : null,
        type: e.type,
        side: e.teamSide === 'red' ? 'red' : e.teamSide === 'blue' ? 'blue' : 'unknown',
        x: e.x,
        y: e.y,
        detail: e.detail || e.type
      };
    });

    const hasBans = (vg.draftActions || []).some((d) => d.action === 'ban');
    const gObj = {
      gameKey: vg.gameKey || makeGameKey('lol', vg.seriesId, vg.session || 1, vg.gameId),
      seriesId: String(vg.seriesId),
      session: Number(vg.session || 1),
      gameId: String(vg.gameId),
      gameNumber: Number(vg.gameNumber || 1),
      patch: 'Unknown',
      valid: true,
      hasEvents: events.length > 0,
      hasDraftBans: hasBans,
      durationSec: null,
      blueTeamId: bt.id, blueTeamName: bt.name,
      redTeamId: rt.id, redTeamName: rt.name,
      winnerTeamId: rawBlue.won === true && rawRed.won !== true ? bt.id : rawRed.won === true && rawBlue.won !== true ? rt.id : null,
      winnerSide: rawBlue.won === true && rawRed.won !== true ? 'blue' : rawRed.won === true && rawBlue.won !== true ? 'red' : null,
      bluePicks: mapPicks(rawBlue),
      redPicks: mapPicks(rawRed),
      blueBans: hasBans ? (vg.draftActions || []).filter((d) => d.action === 'ban' && (d.teamId === bt.id || (!d.teamId && d.teamName === bt.name))).map((d) => resolveChampId(d.characterName)) : null,
      redBans: hasBans ? (vg.draftActions || []).filter((d) => d.action === 'ban' && (d.teamId === rt.id || (!d.teamId && d.teamName === rt.name))).map((d) => resolveChampId(d.characterName)) : null,
      goldCurve: null,
      events,
      blueJunglePath: null,
      redJunglePath: null,
      gd15: null
    };
    games.push(gObj);

    if (!seriesMap.has(gObj.seriesId)) {
      seriesMap.set(gObj.seriesId, {
        seriesId: gObj.seriesId, event: 'GRID Series Feed', stage: 'Local JSONL',
        bestOf: 5, teamAId: bt.id, teamBId: rt.id, teamAName: bt.name, teamBName: rt.name,
        scoreA: 0, scoreB: 0, games: []
      });
    }
    const s = seriesMap.get(gObj.seriesId);
    s.games.push(gObj);
    if (gObj.winnerTeamId === s.teamAId) s.scoreA++;
    else if (gObj.winnerTeamId === s.teamBId) s.scoreB++;
  }

  const isIncomplete = (parsedFeed.truncatedLines > 0) || (parsedFeed.sequenceGaps > 0) || (parsedFeed.unknownSessionsFiltered > 0);
  return {
    source: 'grid-feed',
    modeLabel: isIncomplete ? DATASET_MODES.INCOMPLETE : DATASET_MODES.LOCAL_GRID,
    protectedData: true,
    hasEventTelemetry: games.some((g) => g.hasEvents),
    label: `${isIncomplete ? DATASET_MODES.INCOMPLETE : DATASET_MODES.LOCAL_GRID} (${games.length} valid game(s) · ${parsedFeed.totalEvents.toLocaleString()} events)`,
    teams: [...teamMap.values()],
    series: [...seriesMap.values()],
    games,
    diagnostics: {
      validSeries: seriesMap.size,
      invalidSessionsFiltered: parsedFeed.invalidSessionsFiltered || 0,
      unknownValidityFiltered: parsedFeed.unknownSessionsFiltered || 0,
      multiSessionFiles: parsedFeed.multiSessionDetected ? 1 : 0,
      rollbackEventsApplied: parsedFeed.rollbacksDetected || 0,
      truncatedLines: parsedFeed.truncatedLines || 0,
      sequenceGaps: parsedFeed.sequenceGaps || 0,
      totalGames: games.length
    }
  };
}
