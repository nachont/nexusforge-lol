/**
 * Pro LoL Macro Analytics & Scouting KPI Aggregator (v5).
 * Enforces strict missing-data semantics (`available: false`, `value: null`) — NEVER fabricates 0!
 * Integrates Beta-Binomial Bayesian smoothing & configurable recency decay half-life.
 */
import { CHAMP_MAP } from '../data/champions.js';
import { estimateWeightedWinRate, metricValue } from './statistical-confidence.js';
import { resolveExactCuratedId, summarizeRoleCounts } from './dataset-adapter.js';

function firstChronologicalEvent(events, predicate) {
  const hits = [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e && typeof e === 'object' && predicate(e)) hits.push({ e, i });
  }
  if (!hits.length) return null;
  if (hits.length === 1) return hits[0].e;
  if (hits.some(({ e }) => !Number.isFinite(e.sec) || e.sec < 0)) return null;
  hits.sort((a, b) => a.e.sec - b.e.sec || a.i - b.i);
  return hits[0].e;
}

function isTeamInGame(g, teamId) {
  return Boolean(g && g.valid !== false && (
    g.blueTeamId === teamId ||
    g.redTeamId === teamId ||
    (Array.isArray(g.teamIds) && g.teamIds.includes(teamId))
  ));
}

function getTeamPicks(g, teamId, side) {
  if (side === 'blue') return g.bluePicks || g.teamPicksById?.[teamId] || [];
  if (side === 'red') return g.redPicks || g.teamPicksById?.[teamId] || [];
  return g.teamPicksById?.[teamId] || [];
}

function resolveTeamGameOutcome(g, teamId) {
  const side = g.blueTeamId === teamId ? 'blue' : g.redTeamId === teamId ? 'red' : null;
  const ageDays = Number.isFinite(g.ageDays) ? g.ageDays : null;
  const hasWinnerId = g.winnerTeamId !== null && g.winnerTeamId !== undefined && g.winnerTeamId !== '';

  if (!side) {
    const pair = Array.isArray(g.teamIds) && g.teamIds.length === 2 && g.teamIds[0] !== g.teamIds[1] ? g.teamIds : null;
    if (pair && hasWinnerId && (g.winnerTeamId === pair[0] || g.winnerTeamId === pair[1])) {
      return { side: null, hasOutcome: true, won: g.winnerTeamId === teamId, ageDays };
    }
    return { side: null, hasOutcome: false, won: null, ageDays };
  }

  const ws = g.winnerSide === 'blue' || g.winnerSide === 'red' ? g.winnerSide : null;
  let idSide = null;
  if (hasWinnerId) {
    if (g.winnerTeamId === g.blueTeamId) idSide = 'blue';
    else if (g.winnerTeamId === g.redTeamId) idSide = 'red';
  }
  const contradictory = Boolean(ws && idSide && ws !== idSide);
  const validPair = Boolean(g.blueTeamId && g.redTeamId && g.blueTeamId !== g.redTeamId);
  const winnerSide = validPair && !contradictory ? (idSide || (hasWinnerId ? null : ws)) : null;
  const hasOutcome = winnerSide !== null;
  const won = hasOutcome ? winnerSide === side : null;
  return { side, hasOutcome, won, ageDays };
}

export function computeTeamMetrics(dataset, teamId, { halfLifeDays = 30 } = {}) {
  const games = (dataset?.games || [])
    .filter((g) => isTeamInGame(g, teamId))
    .slice()
    .sort((a, b) => {
      const aOk = Number.isFinite(a.ageDays);
      const bOk = Number.isFinite(b.ageDays);
      if (aOk && bOk && a.ageDays !== b.ageDays) return b.ageDays - a.ageDays;
      return String(a.gameId || '').localeCompare(String(b.gameId || ''));
    });
  const src = dataset?.source || 'synthetic-demo';

  if (!games.length) {
    const na = (reason) => metricValue(null, { available: false, source: src, sampleSize: 0, reason });
    return {
      games: 0, decidedGames: 0, unknownOutcomes: 0, wins: 0, blueGames: 0, redGames: 0, blueWins: 0, redWins: 0,
      winRate: null, adjWinRate: null, wrConfidence: 'None',
      blueWr: null, redWr: null, avgGd15: null, avgDurationMin: null,
      firstDrakePct: null, firstGrubPct: null, firstHeraldPct: null, firstTowerPct: null, baronConvPct: null,
      provenance: {
        winRate: na('No games'),
        blueWr: na('No games'),
        redWr: na('No games'),
        gd15: na('No games'),
        duration: na('No games'),
        firstDrake: na('No games'),
        firstGrub: na('No games'),
        firstHerald: na('No games'),
        firstTower: na('No games'),
        baronConv: na('No games'),
        bans: na('No games')
      },
      topPicks: [], bannedAgainst: [], targetBans: [], killCoords: [], objEvents: [],
      catalogCoverage: {
        totalUniquePicks: 0,
        curatedPickCount: 0,
        curatedNameMatchedCount: 0,
        ambiguousMatchCount: 0,
        ambiguousSourceIds: [],
        outsideCatalogPickIds: [],
        outsideCatalogBanIds: [],
        outsideCatalogProtectedIds: [],
        protectedSourceIds: [],
        outsideCatalogIds: [],
        unknownIdentityCount: 0,
        hasPartialCoverage: false
      }
    };
  }

  let wins = 0, decidedGames = 0, blueG = 0, blueW = 0, redG = 0, redW = 0;
  let unknownSideGames = 0, eliminationSideGames = 0;
  let gd15Sum = 0, gd15N = 0, durSum = 0, durN = 0;
  let fd = 0, fdDenom = 0, fg = 0, fgDenom = 0, fh = 0, fhDenom = 0, ft = 0, ftDenom = 0, evtGames = 0, banGames = 0;
  let baronGot = 0, baronWon = 0;
  const teamObs = [];

  const pickMap = new Map();
  const banAgainst = new Map();
  const banMetaById = new Map();
  const banProtectedSet = new Set();
  const killCoords = [];
  const objEvents = [];

  for (const g of games) {
    const { side, hasOutcome, won, ageDays } = resolveTeamGameOutcome(g, teamId);
    if (!side || g.sidesKnown === false) unknownSideGames++;
    else if (g.sideSource === 'elimination') eliminationSideGames++;

    if (hasOutcome) {
      decidedGames++;
      if (won) wins++;
      teamObs.push({ won, ageDays, gameId: g.gameId });
      if (side === 'blue') { blueG++; if (won) blueW++; }
      else if (side === 'red') { redG++; if (won) redW++; }
    }

    if (typeof g.gd15 === 'number' && (side === 'blue' || side === 'red')) {
      gd15N++;
      gd15Sum += side === 'blue' ? g.gd15 : -g.gd15;
    }
    if (typeof g.durationSec === 'number') {
      durN++;
      durSum += g.durationSec;
    }

    if (Array.isArray(g.events) && g.events.length > 0 && (side === 'blue' || side === 'red')) {
      evtGames++;
      // Use per-objective denominators and chronological first-event matching so unsorted/kill-only feeds stay honest!
      const firstDrakeEvt = firstChronologicalEvent(g.events, (e) => /slay.*(Drake|Dragon)/i.test(e.type || ''));
      if (firstDrakeEvt) { fdDenom++; if (firstDrakeEvt.side === side) fd++; }
      const firstGrubEvt = firstChronologicalEvent(g.events, (e) => e.type === 'player-completed-slayVoidGrub');
      if (firstGrubEvt) { fgDenom++; if (firstGrubEvt.side === side) fg++; }
      const firstHeraldEvt = firstChronologicalEvent(g.events, (e) => e.type === 'player-completed-slayRiftHerald');
      if (firstHeraldEvt) { fhDenom++; if (firstHeraldEvt.side === side) fh++; }
      const firstTowerEvt = firstChronologicalEvent(g.events, (e) => e.type === 'player-destroyed-tower');
      if (firstTowerEvt) { ftDenom++; if (firstTowerEvt.side === side) ft++; }
      const teamBaron = g.events.some((e) => e.type === 'player-completed-slayBaron' && e.side === side);
      if (teamBaron && hasOutcome) { baronGot++; if (won) baronWon++; }
      for (const e of g.events) {
        if (e.type === 'player-killed-player' && e.side === side && e.x != null) killCoords.push({ x: e.x, y: e.y, sec: e.sec });
        if (e.type !== 'player-killed-player' && e.side === side && e.x != null) objEvents.push({ type: e.type, x: e.x, y: e.y, sec: e.sec });
      }
    }

    const oppTeamId = side === 'blue' ? g.redTeamId : side === 'red' ? g.blueTeamId : (Array.isArray(g.teamIds) ? g.teamIds.find((id) => id !== teamId) : null);
    for (const bid of g.protectedBanIds || []) {
      if (typeof bid === 'string' && bid !== '') banProtectedSet.add(bid);
    }
    const oppBanEntries = oppTeamId && g.teamBanEntriesById ? g.teamBanEntriesById[oppTeamId] : null;
    if (Array.isArray(oppBanEntries)) {
      for (const entry of oppBanEntries) {
        if (!entry?.champId) continue;
        if (entry.isProtectedId) banProtectedSet.add(String(entry.champId));
        if (!banMetaById.has(entry.champId)) {
          banMetaById.set(entry.champId, {
            characterId: entry.characterId || null,
            characterName: entry.characterName || null,
            isProtectedId: Boolean(entry.isProtectedId)
          });
        }
      }
    }
    const oppBans = side === 'blue' ? g.redBans : side === 'red' ? g.blueBans : (oppTeamId && g.teamBansById ? g.teamBansById[oppTeamId] : null);
    if (Array.isArray(oppBans)) {
      banGames++;
      for (const b of oppBans) banAgainst.set(b, (banAgainst.get(b) || 0) + 1);
    }

    const picks = getTeamPicks(g, teamId, side);
    for (let pi = 0; pi < (picks || []).length; pi++) {
      const p = picks[pi];
      const pRole = p.role && p.role !== 'Unknown' ? p.role : 'Unknown';
      const hasCharId = typeof p.characterId === 'string' && p.characterId !== '';
      const hasCharName = typeof p.characterName === 'string' && p.characterName.trim() !== '';
      // Never group distinct unknown identities together (missing id + missing name -> unique per-pick key).
      // Never collapse two distinct characterIds sharing the same display name.
      const isUnnamedMissingId = !hasCharId && (p.unknownIdentity || (!hasCharName && (!p.champId || p.champId === 'Unknown')));
      const groupKey = hasCharId
        ? `id:${p.characterId}`
        : isUnnamedMissingId
          ? `unknown:${g.gameKey || g.gameId || 'g'}:${p.playerId || pi}`
          : String(p.champId);
      if (!pickMap.has(groupKey)) {
        pickMap.set(groupKey, {
          champId: hasCharId ? p.characterId : (p.champId || 'Unknown'),
          characterId: hasCharId ? p.characterId : null,
          characterName: hasCharName ? p.characterName : null,
          unknownIdentity: isUnnamedMissingId,
          roleCounts: new Map(),
          unknownRoleGames: 0,
          games: 0, wins: 0, obs: [], k: 0, d: 0, a: 0, kdaN: 0, cspmSum: 0, cspmN: 0
        });
      }
      const st = pickMap.get(groupKey);
      if (pRole !== 'Unknown') st.roleCounts.set(pRole, (st.roleCounts.get(pRole) || 0) + 1);
      else st.unknownRoleGames++;
      st.games++;
      if (hasOutcome) {
        if (won) st.wins++;
        st.obs.push({ won, ageDays, gameId: g.gameId });
      }
      if (typeof p.kills === 'number' && typeof p.deaths === 'number' && typeof p.assists === 'number') {
        st.k += p.kills; st.d += p.deaths; st.a += p.assists; st.kdaN++;
      }
      if (typeof p.cspm === 'number') {
        st.cspmSum += p.cspm; st.cspmN++;
      }
    }
  }

  const teamWrEst = estimateWeightedWinRate(teamObs, { halfLifeDays });

  // Count distinct external source characterIds per exact curated catalog name across team picks
  // (plus honor dataset-adapter's cross-game `ambiguousCuratedMatch` flag so collisions never resolve!).
  const curatedNameToIds = new Map();
  const ambiguousPickFlagSet = new Set();
  for (const p of pickMap.values()) {
    if (!p.characterId || !p.characterName) continue;
    const exactCat = resolveExactCuratedId(p.characterName);
    if (!exactCat) continue;
    if (!curatedNameToIds.has(exactCat)) curatedNameToIds.set(exactCat, new Set());
    curatedNameToIds.get(exactCat).add(p.characterId);
  }
  for (const g of games) {
    const side = g.blueTeamId === teamId ? 'blue' : g.redTeamId === teamId ? 'red' : null;
    for (const p of getTeamPicks(g, teamId, side) || []) {
      if (p?.ambiguousCuratedMatch && p.characterId) ambiguousPickFlagSet.add(p.characterId);
    }
  }

  const topPicks = [...pickMap.values()]
    .map((p) => {
      let ch = CHAMP_MAP.get(p.champId) || null;
      let catalogChampId = ch ? p.champId : null;
      let catalogMatchKind = ch ? 'canonical-id' : 'none';
      if (!ch && p.characterId && p.characterName) {
        const exactCat = resolveExactCuratedId(p.characterName);
        if (exactCat) {
          const idSet = curatedNameToIds.get(exactCat);
          if (ambiguousPickFlagSet.has(p.characterId) || (idSet && idSet.size > 1)) {
            catalogMatchKind = 'ambiguous-name';
          } else {
            ch = CHAMP_MAP.get(exactCat) || null;
            if (ch) {
              catalogChampId = exactCat;
              catalogMatchKind = 'exact-name';
            }
          }
        }
      }
      const isAmbiguous = catalogMatchKind === 'ambiguous-name';
      const est = estimateWeightedWinRate(p.obs, { halfLifeDays });
      const rs = summarizeRoleCounts(p.roleCounts, p.unknownRoleGames);
      const bansForPick = banGames
        ? (banAgainst.get(p.champId) || (catalogMatchKind === 'exact-name' && catalogChampId ? (banAgainst.get(catalogChampId) || 0) : 0))
        : null;
      return {
        champId: p.champId,
        characterId: p.characterId,
        characterName: p.characterName,
        catalogChampId,
        catalogMatchKind,
        ambiguousCuratedMatch: isAmbiguous,
        hasProtectedSourceId: Boolean(p.characterId),
        unknownIdentity: Boolean(p.unknownIdentity),
        name: ch?.name || p.characterName || (p.characterId ? 'Unknown' : (p.champId || 'Unknown')),
        inCatalog: Boolean(ch),
        roleSource: ch ? (ch.roleSource || 'curated') : 'unknown',
        role: rs.role,
        roleObserved: rs.roleObserved,
        isFlexRole: rs.isFlexRole,
        roleCounts: rs.roleCounts,
        unknownRoleGames: rs.unknownRoleGames,
        roleLabel: rs.roleLabel,
        games: p.games,
        decidedGames: p.obs.length,
        wins: p.wins,
        winRate: p.obs.length ? Math.round((p.wins / p.obs.length) * 100) : null,
        adjWinRate: p.obs.length ? Math.round(est.adjustedWr * 1000) / 10 : null,
        effectiveN: est.effectiveN,
        confidence: est.confidence,
        ciLow: p.obs.length ? Math.round(est.ciLow * 100) : null,
        ciHigh: p.obs.length ? Math.round(est.ciHigh * 100) : null,
        kda: p.kdaN ? Number(((p.k + p.a) / Math.max(1, p.d)).toFixed(2)) : null,
        cspm: p.cspmN ? Number((p.cspmSum / p.cspmN).toFixed(1)) : null,
        flexScore: ch ? ch.flexScore : null,
        blindScore: ch ? ch.blindScore : null,
        bansAgainst: bansForPick
      };
    })
    .sort((a, b) => b.games - a.games || (b.adjWinRate ?? 0) - (a.adjWinRate ?? 0) || String(a.champId).localeCompare(String(b.champId)));

  const bannedAgainst = banGames
    ? [...banAgainst.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, 8).map(([champId, count]) => {
        const meta = banMetaById.get(champId) || null;
        const isProt = Boolean(meta?.isProtectedId || banProtectedSet.has(String(champId)));
        return {
          champId,
          characterId: meta?.characterId || null,
          characterName: meta?.characterName || null,
          isProtectedId: isProt,
          name: CHAMP_MAP.get(champId)?.name || (isProt ? 'Unknown' : champId),
          inCatalog: CHAMP_MAP.has(champId),
          count,
          banRate: Math.round((count / banGames) * 100)
        };
      })
    : [];

  const ambiguousSourceIds = topPicks.filter((p) => p.ambiguousCuratedMatch && p.characterId != null).map((p) => String(p.characterId)).sort();
  const outsideCatalogPickIds = topPicks.filter((p) => !p.inCatalog && !p.unknownIdentity && !p.ambiguousCuratedMatch).map((p) => String(p.champId)).sort();
  const outsideCatalogBanIds = banGames ? [...banAgainst.keys()].filter((cid) => !CHAMP_MAP.has(cid)).map(String).sort() : [];
  const outsideCatalogProtectedIds = [...new Set([
    ...topPicks.filter((p) => !p.inCatalog && p.characterId != null).map((p) => String(p.characterId)),
    ...[...banProtectedSet].filter((id) => !CHAMP_MAP.has(id)).map(String)
  ])].sort();
  const protectedSourceIds = [...new Set([
    ...topPicks.filter((p) => p.characterId != null).map((p) => String(p.characterId)),
    ...outsideCatalogProtectedIds
  ])].sort();
  const outsideCatalogIds = [...new Set([...outsideCatalogPickIds, ...outsideCatalogBanIds])].sort();
  const unknownIdentityCount = topPicks.filter((p) => p.unknownIdentity).length;
  const catalogCoverage = {
    totalUniquePicks: topPicks.length,
    curatedPickCount: topPicks.filter((p) => p.inCatalog && p.roleSource === 'curated').length,
    curatedNameMatchedCount: topPicks.filter((p) => p.catalogMatchKind === 'exact-name').length,
    ambiguousMatchCount: ambiguousSourceIds.length,
    ambiguousSourceIds,
    outsideCatalogPickIds,
    outsideCatalogProtectedIds,
    protectedSourceIds,
    outsideCatalogBanIds,
    outsideCatalogIds,
    unknownIdentityCount,
    hasPartialCoverage: outsideCatalogIds.length > 0 || unknownIdentityCount > 0 || ambiguousSourceIds.length > 0
  };

  // Target-Ban Priority Formula uses BAYESIAN adjusted win rate (never raw 100% from 1-4 games!)
  // Out-of-catalog champions receive 0 flex bonus (never fabricated flexScore=2) and flag `priorityPartial: true`.
  const targetBans = topPicks
    .map((p) => ({
      ...p,
      priorityPartial: p.flexScore == null,
      priority: Math.round(
        p.games * 5.5 +
        (p.adjWinRate ?? 50) * 0.45 +
        (p.bansAgainst ?? 0) * 7.5 +
        (p.flexScore != null ? p.flexScore * 2.5 : 0)
      )
    }))
    .sort((a, b) => b.priority - a.priority || String(a.champId).localeCompare(String(b.champId)))
    .slice(0, 6);

  const evtReason = 'Event feed required';
  const provenance = {
    winRate: metricValue(decidedGames ? Math.round((wins / decidedGames) * 100) : null, { available: decidedGames > 0, source: src, sampleSize: decidedGames, reason: 'No completed games' }),
    blueWr: metricValue(blueG ? Math.round((blueW / blueG) * 100) : null, { available: blueG > 0, source: src, sampleSize: blueG, reason: unknownSideGames > 0 ? 'Side unknown or conflicting in imported game(s)' : 'No decided Blue games' }),
    redWr: metricValue(redG ? Math.round((redW / redG) * 100) : null, { available: redG > 0, source: src, sampleSize: redG, reason: unknownSideGames > 0 ? 'Side unknown or conflicting in imported game(s)' : 'No decided Red games' }),
    gd15: metricValue(gd15N ? Math.round(gd15Sum / gd15N) : null, { available: gd15N > 0, source: src, sampleSize: gd15N, reason: evtReason }),
    duration: metricValue(durN ? Number((durSum / durN / 60).toFixed(1)) : null, { available: durN > 0, source: src, sampleSize: durN, reason: evtReason }),
    firstDrake: metricValue(fdDenom ? Math.round((fd / fdDenom) * 100) : null, { available: fdDenom > 0, source: src, sampleSize: fdDenom, reason: evtGames ? 'No dragon events recorded' : evtReason }),
    firstGrub: metricValue(fgDenom ? Math.round((fg / fgDenom) * 100) : null, { available: fgDenom > 0, source: src, sampleSize: fgDenom, reason: evtGames ? 'No VoidGrub events recorded' : evtReason }),
    firstHerald: metricValue(fhDenom ? Math.round((fh / fhDenom) * 100) : null, { available: fhDenom > 0, source: src, sampleSize: fhDenom, reason: evtGames ? 'No Rift Herald events recorded' : evtReason }),
    firstTower: metricValue(ftDenom ? Math.round((ft / ftDenom) * 100) : null, { available: ftDenom > 0, source: src, sampleSize: ftDenom, reason: evtGames ? 'No tower events recorded' : evtReason }),
    baronConv: metricValue(baronGot ? Math.round((baronWon / baronGot) * 100) : null, { available: baronGot > 0, source: src, sampleSize: baronGot, reason: evtGames ? 'No decided Baron games' : evtReason }),
    bans: metricValue(banGames, { available: banGames > 0, source: src, sampleSize: banGames, reason: 'Draft ban feed required' })
  };

  return {
    games: games.length,
    decidedGames,
    unknownOutcomes: games.length - decidedGames,
    wins,
    blueGames: blueG,
    blueWins: blueW,
    redGames: redG,
    redWins: redW,
    unknownSideGames,
    eliminationSideGames,
    winRate: provenance.winRate.value,
    adjWinRate: decidedGames ? Math.round(teamWrEst.adjustedWr * 1000) / 10 : null,
    wrConfidence: teamWrEst.confidence,
    effectiveN: teamWrEst.effectiveN,
    blueWr: provenance.blueWr.value,
    redWr: provenance.redWr.value,
    avgGd15: provenance.gd15.value,
    avgDurationMin: provenance.duration.value,
    firstDrakePct: provenance.firstDrake.value,
    firstGrubPct: provenance.firstGrub.value,
    firstHeraldPct: provenance.firstHerald.value,
    firstTowerPct: provenance.firstTower.value,
    baronConvPct: provenance.baronConv.value,
    uniqueChamps: pickMap.size,
    catalogCoverage,
    hasEventTelemetry: evtGames > 0,
    hasDraftBans: banGames > 0,
    provenance,
    topPicks,
    bannedAgainst,
    targetBans,
    killCoords,
    objEvents
  };
}

export function computePlayerMetrics(dataset, teamId, { halfLifeDays = 30 } = {}) {
  const games = (dataset?.games || [])
    .filter((g) => isTeamInGame(g, teamId))
    .slice()
    .sort((a, b) => {
      const aOk = Number.isFinite(a.ageDays);
      const bOk = Number.isFinite(b.ageDays);
      if (aOk && bOk && a.ageDays !== b.ageDays) return b.ageDays - a.ageDays;
      return String(a.gameId || '').localeCompare(String(b.gameId || ''));
    });
  const byPlayer = new Map();

  for (const g of games) {
    const { side, hasOutcome, won, ageDays } = resolveTeamGameOutcome(g, teamId);
    const picks = getTeamPicks(g, teamId, side);
    for (const p of picks || []) {
      const pRole = p.role && p.role !== 'Unknown' ? p.role : 'Unknown';
      if (!byPlayer.has(p.playerId)) {
        byPlayer.set(p.playerId, { id: p.playerId, name: p.playerName, roleCounts: new Map(), unknownRoleGames: 0, champsByRole: new Map(), games: 0, wins: 0, obs: [], k: 0, d: 0, a: 0, kdaN: 0, cspmSum: 0, cspmN: 0, champs: new Map() });
      }
      const pl = byPlayer.get(p.playerId);
      if (pRole !== 'Unknown') {
        pl.roleCounts.set(pRole, (pl.roleCounts.get(pRole) || 0) + 1);
        if (p.champId) {
          if (!pl.champsByRole.has(pRole)) pl.champsByRole.set(pRole, new Map());
          const rm = pl.champsByRole.get(pRole);
          rm.set(p.champId, (rm.get(p.champId) || 0) + 1);
        }
      } else {
        pl.unknownRoleGames++;
      }
      pl.games++;
      if (hasOutcome) {
        if (won) pl.wins++;
        pl.obs.push({ won, ageDays, gameId: g.gameId });
      }
      if (typeof p.kills === 'number' && typeof p.deaths === 'number' && typeof p.assists === 'number') {
        pl.k += p.kills; pl.d += p.deaths; pl.a += p.assists; pl.kdaN++;
      }
      if (typeof p.cspm === 'number') { pl.cspmSum += p.cspm; pl.cspmN++; }
      pl.champs.set(p.champId, (pl.champs.get(p.champId) || 0) + 1);
    }
  }

  return [...byPlayer.values()]
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    .map((p) => {
      const est = estimateWeightedWinRate(p.obs, { halfLifeDays });
      const rs = summarizeRoleCounts(p.roleCounts, p.unknownRoleGames);
      const champsByRole = {};
      for (const r of [...p.champsByRole.keys()].sort()) {
        champsByRole[r] = Object.fromEntries(
          [...p.champsByRole.get(r).entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])))
        );
      }
      return {
        id: p.id,
        name: p.name,
        ...rs,
        games: p.games,
        wins: p.wins,
        obs: p.obs,
        k: p.k,
        d: p.d,
        a: p.a,
        kdaN: p.kdaN,
        cspmSum: p.cspmSum,
        cspmN: p.cspmN,
        champs: p.champs,
        champsByRole,
        winRate: p.obs.length ? Math.round((p.wins / p.obs.length) * 100) : null,
        adjWinRate: p.obs.length ? Math.round(est.adjustedWr * 1000) / 10 : null,
        confidence: est.confidence,
        kda: p.kdaN ? Number(((p.k + p.a) / Math.max(1, p.d)).toFixed(2)) : null,
        cspm: p.cspmN ? Number((p.cspmSum / p.cspmN).toFixed(1)) : null,
        uniqueChamps: p.champs.size,
        topChamps: [...p.champs.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, 4).map(([id, cnt]) => ({ id, name: CHAMP_MAP.get(id)?.name || id, inCatalog: CHAMP_MAP.has(id), cnt }))
      };
    });
}
