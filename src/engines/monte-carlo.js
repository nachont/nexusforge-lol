/**
 * Bo5 Hard Fearless Pool-Collapse Monte Carlo Simulator (v6).
 *
 * Guarantees:
 *  - ZERO repeated champions across or within games (respects `initialLocked`, prior picks, and `bannedNow`).
 *  - Role-eligible unbanned/unlocked fallback before off-role fallback; clean exhaustion tracking.
 *  - Deduplicated player comfort pools (`new Set`) and side-aware draft turn order (`sidePattern[g]`).
 *  - Strictly deterministic Mulberry32 PRNG (`seed = 0` distinct from default `424242`).
 *  - Exact Bo5 termination at 3 wins; handles already-won (`3-x`, `x-3`) and partial (`2-0`, `2-1`, `2-2`) scores.
 *  - Conditional per-game win% and role-collapse% computed strictly over `reachedCount[g]` (`null` when unreached).
 *  - Honest labeling: uncalibrated runs remain labeled as experimental heuristic/logistic simulations.
 *
 * Public API and return structure preserved identically; adds additive `integrity`, `reachedCounts`,
 * `alreadyDecided`, `startWinsA`, and `startWinsB` fields.
 */
import { CHAMPIONS, CHAMP_MAP, ROLES } from '../data/champions.js';
import { predictLogistic } from './calibration-engine.js';

function mulberry32(seed) {
  let a = (seed === null || seed === undefined || seed === '' || !Number.isFinite(Number(seed)))
    ? 424242
    : (Number(seed) >>> 0);
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampScore(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(3, Math.floor(n)));
}

function dedupeRosterMap(team) {
  const out = {};
  for (const r of ROLES) out[r] = [];
  for (const p of team?.roster || []) {
    if (p?.mainsByRole && typeof p.mainsByRole === 'object') {
      for (const r of ROLES) {
        const seen = new Set(out[r]);
        for (const cid of p.mainsByRole[r] || []) {
          if (cid && !seen.has(cid)) {
            seen.add(cid);
            out[r].push(String(cid));
          }
        }
      }
      continue;
    }
    if (!p?.role || !(p.role in out)) continue;
    const seen = new Set(out[p.role]);
    for (const cid of p.mains || []) {
      if (cid && !seen.has(cid)) {
        seen.add(cid);
        out[p.role].push(String(cid));
      }
    }
  }
  return out;
}

function pickFromPool(avail, roleFallback, globalFallback, locked, bannedNow, rng) {
  if (avail.length) {
    return avail[Math.floor(rng() * Math.min(3, avail.length))];
  }
  for (const cid of roleFallback) {
    if (!locked.has(cid) && !bannedNow.has(cid)) return cid;
  }
  for (const cid of globalFallback) {
    if (!locked.has(cid) && !bannedNow.has(cid)) return cid;
  }
  return null;
}

export function runFearlessMonteCarlo({
  teamA,
  teamB,
  iterations = 1000,
  bansPerGame = 5,
  poisonBan = null,
  startWinsA = 0,
  startWinsB = 0,
  initialLocked = [],
  sidePattern = ['A', 'B', 'A', 'B', 'A'], // which team gets Blue side per game
  seed = 424242,
  logisticModel = null,
  onProgress = null
}) {
  const safeIterations = Math.max(1, Math.floor(Number(iterations) || 1000));
  const safeWinsA = clampScore(startWinsA);
  const safeWinsB = clampScore(startWinsB);
  if (safeWinsA >= 3 && safeWinsB >= 3) {
    throw new RangeError('Invalid Bo5 starting score: both teams cannot already have 3 wins.');
  }
  const safeBansPerSide = Math.max(0, Math.floor((Number.isFinite(Number(bansPerGame)) ? Number(bansPerGame) : 5) / 2));
  const safeSidePattern = Array.isArray(sidePattern) && sidePattern.length ? sidePattern : ['A', 'B', 'A', 'B', 'A'];

  const rng = mulberry32(seed);
  const t0 = performance.now();

  const alreadyDecided = safeWinsA >= 3 || safeWinsB >= 3;
  const startGameIdx = Math.min(4, safeWinsA + safeWinsB);
  const byRoleA = Object.fromEntries(ROLES.map((r) => [r, { total: 0, sumComfort: [0, 0, 0, 0, 0], collapse: [0, 0, 0, 0, 0] }]));
  const byRoleB = Object.fromEntries(ROLES.map((r) => [r, { total: 0, sumComfort: [0, 0, 0, 0, 0], collapse: [0, 0, 0, 0, 0] }]));
  const reachedCount = [0, 0, 0, 0, 0];
  const winSumByGame = [0, 0, 0, 0, 0];
  const outcomeCounts = { '3-0': 0, '3-1': 0, '3-2': 0, '2-3': 0, '1-3': 0, '0-3': 0 };
  let teamASeriesWins = 0;

  let duplicatePicks = 0;
  let bannedPicks = 0;
  let lockedViolations = 0;
  let exhaustedSlots = 0;
  let maxPicksInSingleGame = 0;

  const rA = dedupeRosterMap(teamA);
  const rB = dedupeRosterMap(teamB);
  const uniqueA = [...new Set(ROLES.flatMap((r) => rA[r]))];
  const uniqueB = [...new Set(ROLES.flatMap((r) => rB[r]))];
  ROLES.forEach((r) => {
    byRoleA[r].total = rA[r].length;
    byRoleB[r].total = rB[r].length;
  });

  const allMeta = [...new Set(CHAMPIONS.map((c) => c.id))];
  const roleMeta = Object.fromEntries(ROLES.map((r) => [r, CHAMPIONS.filter((c) => (c.roles || []).includes(r)).map((c) => c.id)]));
  const baseLocked = initialLocked ? [...new Set([...initialLocked].filter(Boolean).map(String))] : [];
  const progressStep = Math.max(100, Math.floor(safeIterations / 10));

  for (let it = 0; it < safeIterations; it++) {
    const locked = new Set(baseLocked);
    let winsA = safeWinsA;
    let winsB = safeWinsB;

    if (!alreadyDecided) {
      for (let g = startGameIdx; g < 5; g++) {
        // Stop IMMEDIATELY once either team reaches 3 victories!
        if (winsA >= 3 || winsB >= 3) break;
        reachedCount[g]++;

        const bannedNow = new Set();
        if (poisonBan && !locked.has(poisonBan)) bannedNow.add(String(poisonBan));

        const banTarget = (uniquePool) => {
          for (let k = 0; k < safeBansPerSide; k++) {
            const allAvail = uniquePool.filter((c) => !locked.has(c) && !bannedNow.has(c));
            if (!allAvail.length) break;
            bannedNow.add(allAvail[Math.floor(rng() * Math.min(4, allAvail.length))]);
          }
        };
        banTarget(uniqueA);
        banTarget(uniqueB);

        const pickedThisGame = new Set();
        const isABlue = safeSidePattern[g % safeSidePattern.length] === 'A';
        let comfortScoreA = 0;
        let comfortScoreB = 0;
        let roleStrA = 0;
        let roleStrB = 0;

        for (const r of ROLES) {
          const availA = rA[r].filter((c) => !locked.has(c) && !bannedNow.has(c));
          const availB = rB[r].filter((c) => !locked.has(c) && !bannedNow.has(c));

          const firstSide = isABlue ? 'A' : 'B';
          let pickA = null;
          let pickB = null;

          const recordPick = (cid, isA) => {
            if (!cid) {
              exhaustedSlots++;
              return;
            }
            if (pickedThisGame.has(cid)) duplicatePicks++;
            if (locked.has(cid)) lockedViolations++;
            if (bannedNow.has(cid)) bannedPicks++;
            pickedThisGame.add(cid);
            locked.add(cid);
            const tier = CHAMP_MAP.get(cid)?.metaTier;
            const val = tier === 'S' ? 1 : tier === 'A' ? 0.6 : 0.3;
            if (isA) roleStrA += val;
            else roleStrB += val;
          };

          if (firstSide === 'A') {
            byRoleA[r].sumComfort[g] += availA.length;
            if (availA.length <= 1) byRoleA[r].collapse[g]++;
            comfortScoreA += availA.length >= 2 ? 1.0 : availA.length === 1 ? 0.5 : -0.6;
            pickA = pickFromPool(availA, roleMeta[r], allMeta, locked, bannedNow, rng);
            recordPick(pickA, true);

            const availB2 = availB.filter((c) => !locked.has(c) && !bannedNow.has(c));
            byRoleB[r].sumComfort[g] += availB2.length;
            if (availB2.length <= 1) byRoleB[r].collapse[g]++;
            comfortScoreB += availB2.length >= 2 ? 1.0 : availB2.length === 1 ? 0.5 : -0.6;
            pickB = pickFromPool(availB2, roleMeta[r], allMeta, locked, bannedNow, rng);
            recordPick(pickB, false);
          } else {
            byRoleB[r].sumComfort[g] += availB.length;
            if (availB.length <= 1) byRoleB[r].collapse[g]++;
            comfortScoreB += availB.length >= 2 ? 1.0 : availB.length === 1 ? 0.5 : -0.6;
            pickB = pickFromPool(availB, roleMeta[r], allMeta, locked, bannedNow, rng);
            recordPick(pickB, false);

            const availA2 = availA.filter((c) => !locked.has(c) && !bannedNow.has(c));
            byRoleA[r].sumComfort[g] += availA2.length;
            if (availA2.length <= 1) byRoleA[r].collapse[g]++;
            comfortScoreA += availA2.length >= 2 ? 1.0 : availA2.length === 1 ? 0.5 : -0.6;
            pickA = pickFromPool(availA2, roleMeta[r], allMeta, locked, bannedNow, rng);
            recordPick(pickA, true);
          }
        }

        if (pickedThisGame.size > maxPicksInSingleGame) {
          maxPicksInSingleGame = pickedThisGame.size;
        }

        let pA;
        if (logisticModel?.trained) {
          const feats = [0, comfortScoreA - comfortScoreB, roleStrA - roleStrB, 0, isABlue ? 1 : -1, 0];
          pA = Math.max(0.15, Math.min(0.85, predictLogistic(logisticModel, feats)));
        } else {
          const blueBonus = isABlue ? 0.03 : -0.03;
          pA = Math.max(0.18, Math.min(0.82, 0.5 + (comfortScoreA - comfortScoreB) * 0.075 + (roleStrA - roleStrB) * 0.04 + blueBonus));
        }

        winSumByGame[g] += pA;
        if (rng() < pA) winsA++; else winsB++;
      }
    }

    const key = `${winsA}-${winsB}`;
    if (key in outcomeCounts) outcomeCounts[key]++;
    if (winsA >= 3) teamASeriesWins++;

    if (onProgress && ((it + 1) % progressStep === 0 || (it + 1) === safeIterations)) {
      onProgress({ done: it + 1, total: safeIterations, pct: Math.round(((it + 1) / safeIterations) * 100) });
    }
  }

  const pSeries = teamASeriesWins / safeIterations;
  const samplingSePct = Number((Math.sqrt((pSeries * (1 - pSeries)) / safeIterations) * 100).toFixed(2));
  const seriesWinPctA = Math.round(pSeries * 100);

  const formatTeam = (src) => ROLES.map((r) => ({
    role: r,
    initialPool: src[r].total,
    avgRemaining: src[r].sumComfort.map((s, g) => reachedCount[g] ? Number((s / reachedCount[g]).toFixed(2)) : null),
    collapsePct: src[r].collapse.map((c, g) => reachedCount[g] ? Math.round((c / reachedCount[g]) * 100) : null)
  }));

  const poisonPills = [];
  for (const r of ROLES) {
    const pool = rB[r] || [];
    if (!pool.length) continue;
    const dispName = CHAMP_MAP.get(pool[0])?.name || pool[0];
    const impact = Math.min(98, Math.round((100 / Math.max(1, pool.length)) * 3.8 + (r === 'MID' || r === 'JGL' ? 14 : 6)));
    poisonPills.push({
      champId: pool[0], role: r, oppPoolSize: pool.length, roiScore: impact,
      rationale: pool.length <= 5
        ? `Thin ${r} pool (${pool.length} champs) — banning ${dispName} forces off-comfort by Game 3–4.`
        : `High-priority anchor (${dispName}) — reduces ${teamB?.tag || 'OPP'}'s early draft stability.`
    });
  }
  poisonPills.sort((a, b) => b.roiScore - a.roiScore);

  return {
    iterations: safeIterations,
    seed,
    elapsedMs: Math.round(performance.now() - t0),
    modelType: logisticModel?.trained ? 'experimental-logistic' : 'experimental-heuristic',
    disclaimer: logisticModel?.trained
      ? 'Estimated Draft Advantage (experimental logistic model)'
      : 'Estimated Draft Advantage — Experimental simulation (not a validated match prediction)',
    samplingSePct,
    reachProbPct: reachedCount.map((c) => Math.round((c / safeIterations) * 100)),
    reachedCounts: [...reachedCount],
    alreadyDecided,
    startWinsA: safeWinsA,
    startWinsB: safeWinsB,
    initialLockedCount: baseLocked.length,
    calibrated: false,
    outcomeCounts,
    integrity: {
      duplicatePicks,
      bannedPicks,
      lockedViolations,
      exhaustedSlots,
      maxPicksInSingleGame
    },
    teamA: { id: teamA.id, name: teamA.name, tag: teamA.tag, seriesWinPct: seriesWinPctA, roles: formatTeam(byRoleA) },
    teamB: { id: teamB.id, name: teamB.name, tag: teamB.tag, seriesWinPct: 100 - seriesWinPctA, roles: formatTeam(byRoleB) },
    winProbCurveA: winSumByGame.map((p, i) => ({
      game: i + 1,
      reachPct: Math.round((reachedCount[i] / safeIterations) * 100),
      pct: reachedCount[i] ? Math.round((p / reachedCount[i]) * 100) : null
    })),
    poisonPills
  };
}
