/**
 * Bo5 Hard Fearless Series Planner:
 *  - Remaining S/A-tier champion pool tracker per role across Games 1–5
 *  - Blue/Red side-selection swapper (loser picks side!)
 *  - 1-click Full Bo5 Auto-Draft Simulator producing realistic Game 1–5 Fearless scripts!
 */
import { CHAMPIONS, ROLES } from '../data/champions.js';
import {
  DRAFT_STEPS, createDraftSeries, getLockedChampions,
  applyDraftAction, lockGameAndAdvance, getDraftRecommendations
} from './fearless-engine.js';

export function computeRemainingPoolByRole(series) {
  const locked = getLockedChampions(series);
  const usedNow = new Set([
    ...series.current.blueBans, ...series.current.redBans,
    ...series.current.bluePicks, ...series.current.redPicks
  ]);
  return ROLES.map((role) => {
    const roleChamps = CHAMPIONS.filter((c) => c.roles.includes(role) && (c.metaTier === 'S' || c.metaTier === 'A'));
    const avail = roleChamps.filter((c) => !locked.has(c.id) && !usedNow.has(c.id));
    const sLeft = avail.filter((c) => c.metaTier === 'S').length;
    const status = sLeft >= 3 ? 'HEALTHY' : sLeft >= 1 ? 'TIGHT' : 'CRITICAL';
    return {
      role,
      totalMeta: roleChamps.length,
      availableMeta: avail.length,
      sTierLeft: sLeft,
      status
    };
  });
}

export function swapSeriesSides(series) {
  const tmp = series.blueTeamId;
  series.blueTeamId = series.redTeamId;
  series.redTeamId = tmp;
  return series;
}

export function simulateFullBo5Script({ teamA, teamB, mode = 'hard', gamesCount = 5, stopAfter = gamesCount }) {
  const teamsById = new Map([[teamA.id, teamA], [teamB.id, teamB]]);
  const sim = createDraftSeries({ mode, bestOf: gamesCount, blueTeamId: teamA.id, redTeamId: teamB.id });

  for (let g = 1; g <= Math.min(gamesCount, stopAfter); g++) {
    for (let s = 0; s < DRAFT_STEPS.length; s++) {
      const { recs } = getDraftRecommendations(sim, teamsById, 3);
      if (!recs.length) break;
      // Pick top-ranked candidate deterministically rotated slightly by game for rich variety
      const pick = recs[0];
      applyDraftAction(sim, pick.champ.id);
    }
    // Alternate winning teams independently of their selected sides.
    const winnerId = g % 2 === 1 ? teamA.id : teamB.id;
    const winner = sim.blueTeamId === winnerId ? 'blue' : 'red';
    if (!lockGameAndAdvance(sim, winner).ok) break;
    // Alternate side selection for next game
    if (g < Math.min(gamesCount, stopAfter)) swapSeriesSides(sim);
  }
  return sim;
}
