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
import { CHAMPIONS, CHAMP_MAP } from '../data/champions.js';
import { makeGameKey, normalizeExplicitRole, normalizeExplicitSide, resolveTwoTeamSides } from './grid-parser.js';

export { normalizeExplicitRole, normalizeExplicitSide, resolveTwoTeamSides };

const TEAM_PALETTE = ['#00aeef', '#f43f5e', '#eab308', '#10b981', '#a855f7', '#f97316', '#38bdf8', '#fb7185'];

export const DATASET_MODES = {
  SYNTHETIC: 'SYNTHETIC DEMO',
  LOCAL_GRID: 'LOCAL GRID DATA',
  METADATA_ONLY: 'METADATA ONLY',
  INCOMPLETE: 'INCOMPLETE FEED'
};

export function resolveChampId(rawName) {
  if (!rawName) return null;
  if (CHAMP_MAP.has(rawName)) return rawName;
  const cleaned = String(rawName).toLowerCase().replace(/[^a-z0-9]/g, '');
  const match = CHAMPIONS.find((c) =>
    c.id.toLowerCase().replace(/[^a-z0-9]/g, '') === cleaned ||
    c.name.toLowerCase().replace(/[^a-z0-9]/g, '') === cleaned
  );
  return match ? match.id : rawName;
}

/**
 * Exact, non-fuzzy curated champion lookup (never matches blanks or 'Unknown').
 * Keeps source `characterId` privacy strictly separate from catalog coverage.
 */
export function resolveExactCuratedId(rawName) {
  if (typeof rawName !== 'string') return null;
  const trimmed = rawName.trim();
  if (!trimmed || trimmed.toLowerCase() === 'unknown') return null;
  if (CHAMP_MAP.has(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  const matches = CHAMPIONS.filter((c) => c.id.toLowerCase() === lower || c.name.toLowerCase() === lower);
  return matches.length === 1 ? matches[0].id : null;
}

export function summarizeRoleCounts(roleCountsMap, unknownRoleGames = 0) {
  const entries = roleCountsMap instanceof Map
    ? [...roleCountsMap.entries()].filter(([r, n]) => r && r !== 'Unknown' && Number(n) > 0)
    : Object.entries(roleCountsMap || {}).filter(([r, n]) => r && r !== 'Unknown' && Number(n) > 0);
  const sorted = entries.sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
  const roleCounts = Object.fromEntries(
    [...entries].sort((a, b) => String(a[0]).localeCompare(String(b[0]))).map(([r, n]) => [r, n])
  );
  const unk = Math.max(0, Number(unknownRoleGames) || 0);
  if (!sorted.length) {
    return {
      role: 'Unknown',
      observedRole: null,
      roleObserved: false,
      roleSource: 'unknown',
      isFlexRole: false,
      tiedRoles: [],
      roleCounts,
      unknownRoleGames: unk,
      roleLabel: 'N/A'
    };
  }
  const maxCount = sorted[0][1];
  const topTied = sorted.filter(([, n]) => n === maxCount).map(([r]) => r);
  const isFlexRole = sorted.length >= 2;
  const distTxt = sorted.map(([r, n]) => `${r}:${n}`).join(' / ') + (unk > 0 ? `, N/A:${unk}` : '');
  if (topTied.length >= 2) {
    return {
      role: 'FLEX',
      observedRole: null,
      roleObserved: true,
      roleSource: 'multi-explicit',
      isFlexRole: true,
      tiedRoles: topTied,
      roleCounts,
      unknownRoleGames: unk,
      roleLabel: `FLEX (${distTxt})`
    };
  }
  const primary = topTied[0];
  return {
    role: primary,
    observedRole: primary,
    roleObserved: true,
    roleSource: isFlexRole ? 'multi-explicit' : 'explicit',
    isFlexRole,
    tiedRoles: [],
    roleCounts,
    unknownRoleGames: unk,
    roleLabel: isFlexRole ? `${primary} (${distTxt})` : (unk > 0 ? `${primary} (${sorted[0][1]}; ${unk} N/A)` : primary)
  };
}

function recordPlayerObservation(acc, explicitRole, champKey) {
  if (explicitRole) {
    acc.roleCounts.set(explicitRole, (acc.roleCounts.get(explicitRole) || 0) + 1);
    if (champKey) {
      if (!acc.mainsByRole.has(explicitRole)) acc.mainsByRole.set(explicitRole, new Map());
      const rm = acc.mainsByRole.get(explicitRole);
      rm.set(champKey, (rm.get(champKey) || 0) + 1);
    }
  } else {
    acc.unknownRoleGames++;
  }
  if (champKey) acc.counts.set(champKey, (acc.counts.get(champKey) || 0) + 1);
}

function finalizeRosterEntry(p) {
  const rs = summarizeRoleCounts(p.roleCounts, p.unknownRoleGames);
  const mainsByRole = {};
  for (const r of [...p.mainsByRole.keys()].sort()) {
    mainsByRole[r] = [...p.mainsByRole.get(r).entries()]
      .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
      .slice(0, 8)
      .map(([c]) => c);
  }
  return {
    id: p.id,
    name: p.name,
    slotIndex: p.slotIndex,
    ...rs,
    mains: [...p.counts.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, 8).map(([c]) => c),
    mainsByRole
  };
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
  let unknownSideGames = 0;
  let duplicateSideGames = 0;
  let eliminationSideGames = 0;

  for (const g of validRows) {
    const t1 = ensureTeam(g.team1_id, g.team1_name);
    const t2 = ensureTeam(g.team2_id, g.team2_name);
    const distinctTeams = t1.id !== t2.id;
    const sideRes = distinctTeams
      ? resolveTwoTeamSides(t1, g.team1_side, t2, g.team2_side ?? null)
      : { sidesKnown: false, sideSource: 'unknown', sideConflict: false, inferredSideTeamId: null, blueTeam: null, redTeam: null };
    if (sideRes.sideSource === 'elimination') eliminationSideGames++;
    else if (sideRes.sideSource === 'conflict') duplicateSideGames++;
    else if (!sideRes.sidesKnown) unknownSideGames++;

    const winnerId = g.winner_team_id ? String(g.winner_team_id) : null;
    const winnerTeamId = distinctTeams && winnerId && (winnerId === t1.id || winnerId === t2.id) ? winnerId : null;
    const winnerSide = sideRes.sidesKnown && winnerTeamId
      ? (winnerTeamId === sideRes.blueTeam.id ? 'blue' : 'red')
      : null;

    const gKey = makeGameKey('lol', g.series_id, g.session || 1, g.game_id);
    const rawRoster = rosterByGame.get(gKey) || [];

    const buildSidePicks = (tm) => rawRoster
      .filter((r) => String(r.team_id) === tm.id)
      .map((r, i) => {
        const cid = resolveChampId(r.character_name) || 'Unknown';
        const inCat = CHAMP_MAP.has(cid);
        const explicitRole = normalizeExplicitRole(r.role ?? r.lane ?? (typeof r.position === 'string' ? r.position : null));
        const role = explicitRole || 'Unknown';
        const pid = String(r.player_id || `${tm.id}-${r.player_name}`);
        if (!tm._playerChamps.has(pid)) {
          tm._playerChamps.set(pid, { id: pid, name: r.player_name || pid, slotIndex: i, roleCounts: new Map(), unknownRoleGames: 0, counts: new Map(), mainsByRole: new Map() });
        }
        const pc = tm._playerChamps.get(pid);
        recordPlayerObservation(pc, explicitRole, cid !== 'Unknown' ? cid : null);
        return {
          playerId: pid,
          playerName: r.player_name || pid,
          slotIndex: i,
          role,
          observedRole: explicitRole,
          roleObserved: Boolean(explicitRole),
          roleSource: explicitRole ? 'explicit' : 'unknown',
          champId: cid,
          inCatalog: inCat,
          catalogRoleSource: inCat ? (CHAMP_MAP.get(cid).roleSource || 'curated') : 'unknown',
          kills: null, deaths: null, assists: null, cspm: null
        };
      });

    const picksT1 = buildSidePicks(t1);
    const picksT2 = distinctTeams ? buildSidePicks(t2) : [];
    const sortedPair = [t1, t2].sort((a, b) => a.id.localeCompare(b.id));
    const teamIds = sortedPair.map((t) => t.id);
    const teamNamesById = { [t1.id]: t1.name, [t2.id]: t2.name };
    const teamPicksById = { [t1.id]: picksT1 };
    if (distinctTeams) teamPicksById[t2.id] = picksT2;
    const blueT = sideRes.sidesKnown ? sideRes.blueTeam : null;
    const redT = sideRes.sidesKnown ? sideRes.redTeam : null;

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
      sidesKnown: sideRes.sidesKnown,
      sideSource: sideRes.sideSource,
      sideConflict: sideRes.sideConflict,
      inferredSideTeamId: sideRes.inferredSideTeamId,
      teamIds,
      teamNamesById,
      teamPicksById,
      teamBansById: null,
      blueTeamId: blueT ? blueT.id : null,
      blueTeamName: blueT ? blueT.name : null,
      redTeamId: redT ? redT.id : null,
      redTeamName: redT ? redT.name : null,
      winnerTeamId,
      winnerSide,
      bluePicks: blueT ? teamPicksById[blueT.id] : null,
      redPicks: redT ? teamPicksById[redT.id] : null,
      blueBans: null,
      redBans: null,
      goldCurve: null,
      events: null,
      blueJunglePath: null,
      redJunglePath: null,
      gd15: null
    };
    games.push(gObj);

    const sA = blueT || sortedPair[0];
    const sB = redT || sortedPair[1];
    if (!seriesMap.has(gObj.seriesId)) {
      seriesMap.set(gObj.seriesId, {
        seriesId: gObj.seriesId, event: 'GRID Meta Import', stage: `Patch ${gObj.patch}`,
        bestOf: 5, teamAId: sA.id, teamBId: sB.id, teamAName: sA.name, teamBName: sB.name,
        scoreA: 0, scoreB: 0, games: []
      });
    }
    const s = seriesMap.get(gObj.seriesId);
    s.games.push(gObj);
    if (gObj.winnerTeamId && gObj.winnerTeamId === s.teamAId) s.scoreA++;
    else if (gObj.winnerTeamId && gObj.winnerTeamId === s.teamBId) s.scoreB++;
  }

  const teams = [...teamMap.values()].map((t) => {
    const players = [...t._playerChamps.values()]
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .map(finalizeRosterEntry);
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
      unknownSideGames,
      duplicateSideGames,
      eliminationSideGames,
      totalGames: games.length
    }
  };
}

export function buildDatasetFromGridFeed(parsedFeed) {
  const teamMap = new Map();
  const games = [];
  const seriesMap = new Map();
  let unknownSideGames = 0;
  let duplicateSideGames = 0;
  let eliminationSideGames = 0;

  // Detect curated-name collisions across distinct source `characterId`s across the entire feed.
  const curatedNameToSourceIds = new Map();
  for (const vg of parsedFeed.validGames || []) {
    for (const tm of vg?.teams || []) {
      for (const p of tm?.players || []) {
        const charId = typeof p?.characterId === 'string' && p.characterId !== '' ? p.characterId : null;
        const charName = typeof p?.characterName === 'string' && p.characterName.trim()
          ? p.characterName
          : (p?.champion && String(p.champion).trim().toLowerCase() !== 'unknown' ? String(p.champion) : null);
        if (!charId || !charName) continue;
        const exactCat = resolveExactCuratedId(charName);
        if (!exactCat) continue;
        if (!curatedNameToSourceIds.has(exactCat)) curatedNameToSourceIds.set(exactCat, new Set());
        curatedNameToSourceIds.get(exactCat).add(charId);
      }
    }
  }

  for (const vg of parsedFeed.validGames || []) {
    if (!vg.teams || vg.teams.length < 2) continue;
    const raw0 = vg.teams[0];
    const raw1 = vg.teams[1];
    const id0 = String(raw0.id);
    const id1 = String(raw1.id);
    const distinctTeams = id0 !== id1;
    const sideRes = distinctTeams
      ? resolveTwoTeamSides(raw0, raw0.side, raw1, raw1.side)
      : { sidesKnown: false, sideSource: 'unknown', sideConflict: false, inferredSideTeamId: null, blueTeam: null, redTeam: null };
    if (sideRes.sideSource === 'elimination') eliminationSideGames++;
    else if (sideRes.sideSource === 'conflict') duplicateSideGames++;
    else if (!sideRes.sidesKnown) unknownSideGames++;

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
          _playerMap: new Map()
        });
      }
      const tm = teamMap.get(id);
      for (let i = 0; i < (rt.players || []).length; i++) {
        const p = rt.players[i];
        if (!p) continue;
        const pid = String(p.id);
        const explicitRole = normalizeExplicitRole(p.role ?? p.lane ?? (typeof p.position === 'string' ? p.position : null));
        const charId = typeof p.characterId === 'string' && p.characterId !== '' ? p.characterId : null;
        const charName = typeof p.characterName === 'string' && p.characterName.trim()
          ? p.characterName
          : (p.champion && String(p.champion).trim().toLowerCase() !== 'unknown' ? String(p.champion) : null);
        const champKey = charId ? charId : (charName ? resolveChampId(charName) : null);
        if (!tm._playerMap.has(pid)) {
          tm._playerMap.set(pid, {
            id: pid,
            name: p.name || pid,
            slotIndex: i,
            roleCounts: new Map(),
            unknownRoleGames: 0,
            counts: new Map(),
            mainsByRole: new Map()
          });
        }
        recordPlayerObservation(tm._playerMap.get(pid), explicitRole, champKey);
      }
      return tm;
    };

    // Insert teams canonically sorted by ID when sides are unknown so reversing `teams` never swaps team order.
    const sortedRaw = [raw0, raw1].sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const ensOrder = sideRes.sidesKnown ? [sideRes.blueTeam, sideRes.redTeam] : sortedRaw;
    ensure(ensOrder[0]);
    ensure(ensOrder[1]);
    const bt = sideRes.sidesKnown ? teamMap.get(String(sideRes.blueTeam.id)) : null;
    const rt = sideRes.sidesKnown ? teamMap.get(String(sideRes.redTeam.id)) : null;
    const mapPicks = (tObj) => (tObj.players || []).map((p, i) => {
      const charId = typeof p.characterId === 'string' && p.characterId !== '' ? p.characterId : null;
      const charName = typeof p.characterName === 'string' && p.characterName.trim()
        ? p.characterName
        : (p.champion && String(p.champion).trim().toLowerCase() !== 'unknown' ? String(p.champion) : null);
      // Keep external string characterId strictly separate from catalog name — never alias by name when ID is present!
      const cid = charId ? charId : (charName ? (resolveChampId(charName) || 'Unknown') : 'Unknown');
      let catalogChampId = null;
      let catalogMatchKind = 'none';
      if (CHAMP_MAP.has(cid)) {
        catalogChampId = cid;
        catalogMatchKind = 'canonical-id';
      } else if (charId && charName) {
        const exactCat = resolveExactCuratedId(charName);
        if (exactCat) {
          const idSet = curatedNameToSourceIds.get(exactCat);
          if (idSet && idSet.size > 1) {
            catalogMatchKind = 'ambiguous-name';
          } else {
            catalogChampId = exactCat;
            catalogMatchKind = 'exact-name';
          }
        }
      }
      const inCat = Boolean(catalogChampId);
      const explicitRole = normalizeExplicitRole(p.role ?? p.lane ?? (typeof p.position === 'string' ? p.position : null));
      return {
        playerId: String(p.id),
        playerName: p.name || `P${i + 1}`,
        slotIndex: i,
        role: explicitRole || 'Unknown',
        observedRole: explicitRole,
        roleObserved: Boolean(explicitRole),
        roleSource: explicitRole ? 'explicit' : 'unknown',
        champId: cid,
        characterId: charId,
        characterName: charName,
        catalogChampId,
        catalogMatchKind,
        ambiguousCuratedMatch: catalogMatchKind === 'ambiguous-name',
        unknownIdentity: !charId && !charName,
        inCatalog: inCat,
        catalogRoleSource: inCat ? (CHAMP_MAP.get(catalogChampId).roleSource || 'curated') : 'unknown',
        kills: p.kills ?? null, deaths: p.deaths ?? null, assists: p.assists ?? null, cspm: null
      };
    });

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
    const protectedBanIdSet = new Set();
    const banEntriesFor = (rawT) => (vg.draftActions || [])
      .filter((d) => d.action === 'ban' && (d.teamId === String(rawT.id) || (!d.teamId && d.teamName === (rawT.name || String(rawT.id)))))
      .map((d) => {
        const charId = typeof d.characterId === 'string' && d.characterId !== '' ? d.characterId : null;
        const explicitName = d.hasExplicitCharacterName === true
          ? (typeof d.rawCharacterName === 'string' && d.rawCharacterName.trim() ? d.rawCharacterName : (typeof d.characterName === 'string' && d.characterName.trim() ? d.characterName : null))
          : d.hasExplicitCharacterName === false
            ? null
            : (typeof d.characterName === 'string' && d.characterName.trim() && d.characterName !== charId ? d.characterName : null);
        const champId = explicitName ? resolveChampId(explicitName) : charId;
        if (!champId) return null;
        const isProtectedId = !explicitName && Boolean(charId);
        if (isProtectedId) protectedBanIdSet.add(charId);
        return {
          champId,
          characterId: charId,
          characterName: explicitName,
          hasExplicitName: Boolean(explicitName),
          isProtectedId,
          inCatalog: CHAMP_MAP.has(champId)
        };
      })
      .filter(Boolean);
    const banEntries0 = hasBans ? banEntriesFor(raw0) : [];
    const banEntries1 = hasBans && distinctTeams ? banEntriesFor(raw1) : [];
    const teamBanEntriesById = hasBans
      ? (distinctTeams ? { [id0]: banEntries0, [id1]: banEntries1 } : { [id0]: banEntries0 })
      : null;
    const teamPicksById = { [id0]: mapPicks(raw0) };
    if (distinctTeams) teamPicksById[id1] = mapPicks(raw1);
    const teamBansById = hasBans
      ? (distinctTeams ? { [id0]: banEntries0.map((e) => e.champId), [id1]: banEntries1.map((e) => e.champId) } : { [id0]: banEntries0.map((e) => e.champId) })
      : null;
    const protectedBanIds = [...protectedBanIdSet].sort();
    const teamNamesById = { [id0]: raw0.name || id0, [id1]: raw1.name || id1 };
    const teamIds = sortedRaw.map((t) => String(t.id));
    const winnerTeamId = distinctTeams && raw0.won === true && raw1.won !== true
      ? id0
      : distinctTeams && raw1.won === true && raw0.won !== true
        ? id1
        : null;
    const winnerSide = sideRes.sidesKnown && winnerTeamId
      ? (winnerTeamId === bt.id ? 'blue' : 'red')
      : null;

    const gObj = {
      gameKey: vg.gameKey || makeGameKey('lol', vg.seriesId, vg.session ?? 1, vg.gameId),
      seriesId: String(vg.seriesId),
      session: Number(vg.session ?? 1),
      gameId: String(vg.gameId),
      gameNumber: vg.gameNumber == null ? 1 : Number(vg.gameNumber),
      patch: 'Unknown',
      valid: true,
      hasEvents: events.length > 0,
      hasDraftBans: hasBans,
      durationSec: null,
      sidesKnown: sideRes.sidesKnown,
      sideSource: sideRes.sideSource,
      sideConflict: sideRes.sideConflict,
      inferredSideTeamId: sideRes.inferredSideTeamId,
      teamIds,
      teamNamesById,
      teamPicksById,
      teamBansById,
      teamBanEntriesById,
      protectedBanIds,
      blueTeamId: bt ? bt.id : null,
      blueTeamName: bt ? bt.name : null,
      redTeamId: rt ? rt.id : null,
      redTeamName: rt ? rt.name : null,
      winnerTeamId,
      winnerSide,
      bluePicks: bt ? teamPicksById[bt.id] : null,
      redPicks: rt ? teamPicksById[rt.id] : null,
      blueBans: hasBans && bt ? teamBansById[bt.id] : null,
      redBans: hasBans && rt ? teamBansById[rt.id] : null,
      goldCurve: null,
      events,
      blueJunglePath: null,
      redJunglePath: null,
      gd15: null
    };
    games.push(gObj);

    const sA = bt || teamMap.get(String(sortedRaw[0].id));
    const sB = rt || teamMap.get(String(sortedRaw[1].id));
    if (!seriesMap.has(gObj.seriesId)) {
      seriesMap.set(gObj.seriesId, {
        seriesId: gObj.seriesId, event: 'GRID Series Feed', stage: 'Local JSONL',
        bestOf: 5, teamAId: sA.id, teamBId: sB.id, teamAName: sA.name, teamBName: sB.name,
        scoreA: 0, scoreB: 0, games: []
      });
    }
    const s = seriesMap.get(gObj.seriesId);
    s.games.push(gObj);
    if (gObj.winnerTeamId && gObj.winnerTeamId === s.teamAId) s.scoreA++;
    else if (gObj.winnerTeamId && gObj.winnerTeamId === s.teamBId) s.scoreB++;
  }

  const isIncomplete = (parsedFeed.ambiguousEvents > 0) || (parsedFeed.invalidEnvelopes > 0) || (parsedFeed.truncatedLines > 0) || (parsedFeed.sequenceGaps > 0) || (parsedFeed.unknownSessionsFiltered > 0) || duplicateSideGames > 0;
  const teams = [...teamMap.values()].map((t) => {
    const roster = [...t._playerMap.values()]
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .map(finalizeRosterEntry);
    const { _playerMap, ...clean } = t;
    return { ...clean, roster };
  });
  return {
    source: 'grid-feed',
    modeLabel: isIncomplete ? DATASET_MODES.INCOMPLETE : DATASET_MODES.LOCAL_GRID,
    protectedData: true,
    hasEventTelemetry: games.some((g) => g.hasEvents),
    label: `${isIncomplete ? DATASET_MODES.INCOMPLETE : DATASET_MODES.LOCAL_GRID} (${games.length} valid game(s) · ${parsedFeed.totalEvents.toLocaleString()} events)`,
    teams,
    series: [...seriesMap.values()],
    games,
    diagnostics: {
      validSeries: seriesMap.size,
      invalidSessionsFiltered: parsedFeed.invalidSessionsFiltered || 0,
      unknownValidityFiltered: parsedFeed.unknownSessionsFiltered || 0,
      multiSessionFiles: parsedFeed.multiSessionDetected ? 1 : 0,
      rollbackEventsApplied: parsedFeed.rollbacksDetected || 0,
      invalidEnvelopes: parsedFeed.invalidEnvelopes || 0,
      ambiguousEvents: parsedFeed.ambiguousEvents || 0,
      orphanedEvents: parsedFeed.orphanedEvents || 0,
      truncatedLines: parsedFeed.truncatedLines || 0,
      sequenceGaps: parsedFeed.sequenceGaps || 0,
      unknownSideGames,
      duplicateSideGames,
      eliminationSideGames,
      totalGames: games.length
    }
  };
}
