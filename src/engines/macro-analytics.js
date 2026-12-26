/**
 * Pro LoL Macro Analytics & Scouting KPI Aggregator (v5).
 * Enforces strict missing-data semantics (`available: false`, `value: null`) — NEVER fabricates 0!
 * Integrates Beta-Binomial Bayesian smoothing & configurable recency decay half-life.
 */
import { CHAMP_MAP } from '../data/champions.js';
import { estimateWeightedWinRate, metricValue } from './statistical-confidence.js';

export function computeTeamMetrics(dataset, teamId, { halfLifeDays = 30 } = {}) {
  const games = (dataset?.games || []).filter((g) => g && g.valid !== false && (g.blueTeamId === teamId || g.redTeamId === teamId));
  const src = dataset?.source || 'synthetic-demo';

  if (!games.length) {
    const na = (reason) => metricValue(null, { available: false, source: src, sampleSize: 0, reason });
    return {
      games: 0, wins: 0, winRate: null, adjWinRate: null, wrConfidence: 'None',
      blueWr: null, redWr: null, avgGd15: null, avgDurationMin: null,
      firstDrakePct: null, firstGrubPct: null, firstHeraldPct: null, firstTowerPct: null, baronConvPct: null,
      provenance: {
        winRate: na('No games'),
        gd15: na('No games'),
        duration: na('No games'),
        firstDrake: na('No games'),
        firstGrub: na('No games'),
        firstHerald: na('No games'),
        firstTower: na('No games'),
        baronConv: na('No games'),
        bans: na('No games')
      },
      topPicks: [], bannedAgainst: [], targetBans: [], killCoords: [], objEvents: []
    };
  }

  let wins = 0, decidedGames = 0, blueG = 0, blueW = 0, redG = 0, redW = 0;
  let gd15Sum = 0, gd15N = 0, durSum = 0, durN = 0;
  let fd = 0, fg = 0, fh = 0, ft = 0, evtGames = 0, banGames = 0;
  let baronGot = 0, baronWon = 0;
  const teamObs = [];

  const pickMap = new Map();
  const banAgainst = new Map();
  const killCoords = [];
  const objEvents = [];

  for (const g of games) {
    const side = g.blueTeamId === teamId ? 'blue' : 'red';
    const hasOutcome = g.winnerTeamId !== null && g.winnerTeamId !== undefined && (g.winnerTeamId === g.blueTeamId || g.winnerTeamId === g.redTeamId);
    const won = hasOutcome ? g.winnerTeamId === teamId : null;
    const ageDays = Number.isFinite(g.ageDays) ? g.ageDays : null;
    if (hasOutcome) {
      decidedGames++;
      if (won) wins++;
      teamObs.push({ won, ageDays, gameId: g.gameId });
      if (side === 'blue') { blueG++; if (won) blueW++; } else { redG++; if (won) redW++; }
    }

    if (typeof g.gd15 === 'number') {
      gd15N++;
      gd15Sum += side === 'blue' ? g.gd15 : -g.gd15;
    }
    if (typeof g.durationSec === 'number') {
      durN++;
      durSum += g.durationSec;
    }

    if (Array.isArray(g.events) && g.events.length > 0) {
      evtGames++;
      const first = (type) => g.events.find((e) => e.type === type);
      if (g.events.find((e) => /slay.*(Drake|Dragon)/i.test(e.type || ''))?.side === side) fd++;
      if (first('player-completed-slayVoidGrub')?.side === side) fg++;
      if (first('player-completed-slayRiftHerald')?.side === side) fh++;
      if (first('player-destroyed-tower')?.side === side) ft++;
      const teamBaron = g.events.some((e) => e.type === 'player-completed-slayBaron' && e.side === side);
      if (teamBaron && hasOutcome) { baronGot++; if (won) baronWon++; }
      for (const e of g.events) {
        if (e.type === 'player-killed-player' && e.side === side && e.x != null) killCoords.push({ x: e.x, y: e.y, sec: e.sec });
        if (e.type !== 'player-killed-player' && e.side === side && e.x != null) objEvents.push({ type: e.type, x: e.x, y: e.y, sec: e.sec });
      }
    }

    const oppBans = side === 'blue' ? g.redBans : g.blueBans;
    if (Array.isArray(oppBans)) {
      banGames++;
      for (const b of oppBans) banAgainst.set(b, (banAgainst.get(b) || 0) + 1);
    }

    const picks = side === 'blue' ? g.bluePicks : g.redPicks;
    for (const p of picks || []) {
      if (!pickMap.has(p.champId)) {
        pickMap.set(p.champId, { champId: p.champId, games: 0, wins: 0, obs: [], k: 0, d: 0, a: 0, kdaN: 0, cspmSum: 0, cspmN: 0, role: p.role });
      }
      const st = pickMap.get(p.champId);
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

  const topPicks = [...pickMap.values()]
    .map((p) => {
      const ch = CHAMP_MAP.get(p.champId);
      const est = estimateWeightedWinRate(p.obs, { halfLifeDays });
      return {
        champId: p.champId,
        name: ch?.name || p.champId,
        role: p.role,
        games: p.games,
        wins: p.wins,
        winRate: p.obs.length ? Math.round((p.wins / p.obs.length) * 100) : null,
        adjWinRate: p.obs.length ? Math.round(est.adjustedWr * 1000) / 10 : null,
        effectiveN: est.effectiveN,
        confidence: est.confidence,
        ciLow: Math.round(est.ciLow * 100),
        ciHigh: Math.round(est.ciHigh * 100),
        kda: p.kdaN ? Number(((p.k + p.a) / Math.max(1, p.d)).toFixed(2)) : null,
        cspm: p.cspmN ? Number((p.cspmSum / p.cspmN).toFixed(1)) : null,
        flexScore: ch?.flexScore ?? 2,
        blindScore: ch?.blindScore ?? 5,
        bansAgainst: banGames ? (banAgainst.get(p.champId) || 0) : null
      };
    })
    .sort((a, b) => b.games - a.games || (b.adjWinRate ?? 0) - (a.adjWinRate ?? 0));

  const bannedAgainst = banGames
    ? [...banAgainst.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([champId, count]) => ({
        champId, name: CHAMP_MAP.get(champId)?.name || champId, count, banRate: Math.round((count / banGames) * 100)
      }))
    : [];

  // Target-Ban Priority Formula uses BAYESIAN adjusted win rate (never raw 100% from 1-4 games!)
  const targetBans = topPicks
    .map((p) => ({
      ...p,
      priority: Math.round(
        p.games * 5.5 +
        (p.adjWinRate ?? 50) * 0.45 +
        (p.bansAgainst ?? 0) * 7.5 +
        p.flexScore * 2.5
      )
    }))
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 6);

  const evtReason = 'Event feed required';
  const provenance = {
    winRate: metricValue(decidedGames ? Math.round((wins / decidedGames) * 100) : null, { available: decidedGames > 0, source: src, sampleSize: decidedGames, reason: 'No completed games' }),
    gd15: metricValue(gd15N ? Math.round(gd15Sum / gd15N) : null, { available: gd15N > 0, source: src, sampleSize: gd15N, reason: evtReason }),
    duration: metricValue(durN ? Number((durSum / durN / 60).toFixed(1)) : null, { available: durN > 0, source: src, sampleSize: durN, reason: evtReason }),
    firstDrake: metricValue(evtGames ? Math.round((fd / evtGames) * 100) : null, { available: evtGames > 0, source: src, sampleSize: evtGames, reason: evtReason }),
    firstGrub: metricValue(evtGames ? Math.round((fg / evtGames) * 100) : null, { available: evtGames > 0, source: src, sampleSize: evtGames, reason: evtReason }),
    firstHerald: metricValue(evtGames ? Math.round((fh / evtGames) * 100) : null, { available: evtGames > 0, source: src, sampleSize: evtGames, reason: evtReason }),
    firstTower: metricValue(evtGames ? Math.round((ft / evtGames) * 100) : null, { available: evtGames > 0, source: src, sampleSize: evtGames, reason: evtReason }),
    baronConv: metricValue(baronGot ? Math.round((baronWon / baronGot) * 100) : null, { available: baronGot > 0, source: src, sampleSize: baronGot, reason: evtGames ? 'No Barons taken' : evtReason }),
    bans: metricValue(banGames, { available: banGames > 0, source: src, sampleSize: banGames, reason: 'Draft ban feed required' })
  };

  return {
    games: games.length,
    decidedGames,
    wins,
    winRate: provenance.winRate.value,
    adjWinRate: decidedGames ? Math.round(teamWrEst.adjustedWr * 1000) / 10 : null,
    wrConfidence: teamWrEst.confidence,
    effectiveN: teamWrEst.effectiveN,
    blueWr: blueG ? Math.round((blueW / blueG) * 100) : null,
    redWr: redG ? Math.round((redW / redG) * 100) : null,
    avgGd15: provenance.gd15.value,
    avgDurationMin: provenance.duration.value,
    firstDrakePct: provenance.firstDrake.value,
    firstGrubPct: provenance.firstGrub.value,
    firstHeraldPct: provenance.firstHerald.value,
    firstTowerPct: provenance.firstTower.value,
    baronConvPct: provenance.baronConv.value,
    uniqueChamps: pickMap.size,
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
  const games = (dataset?.games || []).filter((g) => g && g.valid !== false && (g.blueTeamId === teamId || g.redTeamId === teamId));
  const byPlayer = new Map();

  for (const g of games) {
    const side = g.blueTeamId === teamId ? 'blue' : 'red';
    const hasOutcome = g.winnerTeamId !== null && g.winnerTeamId !== undefined && (g.winnerTeamId === g.blueTeamId || g.winnerTeamId === g.redTeamId);
    const won = hasOutcome ? g.winnerTeamId === teamId : null;
    const ageDays = Number.isFinite(g.ageDays) ? g.ageDays : null;
    const picks = side === 'blue' ? g.bluePicks : g.redPicks;
    for (const p of picks || []) {
      if (!byPlayer.has(p.playerId)) {
        byPlayer.set(p.playerId, { id: p.playerId, name: p.playerName, role: p.role, games: 0, wins: 0, obs: [], k: 0, d: 0, a: 0, kdaN: 0, cspmSum: 0, cspmN: 0, champs: new Map() });
      }
      const pl = byPlayer.get(p.playerId);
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

  return [...byPlayer.values()].map((p) => {
    const est = estimateWeightedWinRate(p.obs, { halfLifeDays });
    return {
      ...p,
      winRate: p.obs.length ? Math.round((p.wins / p.obs.length) * 100) : null,
      adjWinRate: p.obs.length ? Math.round(est.adjustedWr * 1000) / 10 : null,
      confidence: est.confidence,
      kda: p.kdaN ? Number(((p.k + p.a) / Math.max(1, p.d)).toFixed(2)) : null,
      cspm: p.cspmN ? Number((p.cspmSum / p.cspmN).toFixed(1)) : null,
      uniqueChamps: p.champs.size,
      topChamps: [...p.champs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([id, cnt]) => ({ id, name: CHAMP_MAP.get(id)?.name || id, cnt }))
    };
  });
}
