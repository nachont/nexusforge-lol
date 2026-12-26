/**
 * Live Draft Win-Probability & Matchup Rubric Evaluator.
 * Scores both compositions across 6 tactical dimensions after every single pick/ban.
 */
import { CHAMP_MAP } from '../data/champions.js';
import { evaluateComposition, solveRoleAssignment } from './fearless-engine.js';

export function evaluateDraftMatchup(bluePicks, redPicks) {
  const b = evaluateComposition(bluePicks);
  const r = evaluateComposition(redPicks);
  const bFlex = solveRoleAssignment(bluePicks);
  const rFlex = solveRoleAssignment(redPicks);

  // Counter score: how many enemy champs each team counters
  let bCounters = 0, rCounters = 0;
  for (const bp of bluePicks) {
    const ch = CHAMP_MAP.get(bp);
    if (!ch) continue;
    for (const rp of redPicks) {
      if ((CHAMP_MAP.get(rp)?.counters || []).includes(bp)) bCounters++;
      if ((ch.counters || []).includes(rp)) rCounters++;
    }
  }

  // Internal synergy score
  const countSyn = (picks) => {
    let s = 0;
    for (let i = 0; i < picks.length; i++) {
      const ci = CHAMP_MAP.get(picks[i]);
      if (!ci) continue;
      for (let j = i + 1; j < picks.length; j++) {
        if ((ci.synergies || []).includes(picks[j]) || (CHAMP_MAP.get(picks[j])?.synergies || []).includes(picks[i])) s++;
      }
    }
    return s;
  };
  const bSyn = countSyn(bluePicks);
  const rSyn = countSyn(redPicks);

  // Damage balance penalty (heavy skew toward single damage type when >=3 picks)
  const balanceScore = (dmg, count) => {
    if (count < 3) return 0;
    if (dmg.AP === 0 && dmg.MIX === 0) return -6;
    if (dmg.AD === 0 && dmg.MIX === 0) return -6;
    return 4;
  };

  // Rock-paper-scissors macro edge (Engage > Poke, Poke > Pick, Teamfight > Split late)
  const rpsBlue = (b.axes.engage - r.axes.engage) * 0.4 + (b.axes.teamfight - r.axes.teamfight) * 0.6 + (b.axes.early - r.axes.early) * 0.35 + (b.axes.cc - r.axes.cc) * 0.35;
  const rawEdge =
    rpsBlue +
    (bCounters - rCounters) * 3.8 +
    (bSyn - rSyn) * 2.6 +
    (bFlex.flexAmbiguity - rFlex.flexAmbiguity) * 1.1 +
    (balanceScore(b.dmg, bluePicks.length) - balanceScore(r.dmg, redPicks.length));

  const blueWinProb = Math.round(Math.max(22, Math.min(78, 50 + rawEdge * 1.15)) * 10) / 10;
  const redWinProb = Math.round((100 - blueWinProb) * 10) / 10;

  const toGrade = (prob) => prob >= 60 ? 'S+' : prob >= 55 ? 'A+' : prob >= 51 ? 'A' : prob >= 47 ? 'B' : prob >= 43 ? 'C' : 'D';

  return {
    blueWinProb,
    redWinProb,
    blueGrade: toGrade(blueWinProb),
    redGrade: toGrade(redWinProb),
    blueSynergies: bSyn,
    redSynergies: rSyn,
    blueCounters: bCounters,
    redCounters: rCounters,
    blueFlex: bFlex.flexAmbiguity,
    redFlex: rFlex.flexAmbiguity,
    pillars: [
      { label: 'Engage / Dive', blue: b.axes.engage, red: r.axes.engage },
      { label: 'Teamfight 5v5', blue: b.axes.teamfight, red: r.axes.teamfight },
      { label: 'Early Lane Prio', blue: b.axes.early, red: r.axes.early },
      { label: 'Hard CC Density', blue: b.axes.cc, red: r.axes.cc },
      { label: 'Waveclear / Siege', blue: b.axes.waveclear, red: r.axes.waveclear },
      { label: 'Late Scaling', blue: b.axes.scaling, red: r.axes.scaling }
    ]
  };
}
