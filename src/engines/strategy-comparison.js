/**
 * Side-by-Side 3-Strategy Draft Comparator (v5).
 * Generates and scores three distinct draft philosophies strictly from computed lookahead outputs!
 */
import { CHAMP_MAP } from '../data/champions.js';

function bucketLabel(val, high, med) {
  if (val >= high) return 'Strong';
  if (val >= med) return 'Moderate';
  return 'Weak';
}

export function compareDraftStrategies(lookaheadResult) {
  const cands = lookaheadResult?.candidates || [];
  if (!cands.length) return [];

  // Pick 3 distinct candidates emphasizing different profiles:
  // A = Best Overall Utility, B = Highest Early/Current Value, C = Lowest Risk / Highest Future Preservation
  const stratA = cands[0];
  const stratB = [...cands].sort((a, b) => b.vCurrent - a.vCurrent).find((c) => c.champId !== stratA.champId) || stratA;
  const stratC = [...cands].sort((a, b) => (b.vFuture - b.riskScore) - (a.vFuture - a.riskScore)).find((c) => c.champId !== stratA.champId && c.champId !== stratB.champId) || stratB;

  const describe = (title, c) => {
    const ch = CHAMP_MAP.get(c.champId);
    const tf = ch?.stats?.teamfight ?? 5;
    const early = ch?.stats?.early ?? 5;
    const flex = ch?.roles?.length ?? 1;
    return {
      title,
      champId: c.champId,
      name: c.name,
      utility: c.utility,
      teamfight: bucketLabel(tf, 8, 6),
      earlyPressure: bucketLabel(early, 8, 6),
      flexibility: flex >= 3 ? 'High' : flex === 2 ? 'Moderate' : 'Low',
      futurePoolRisk: c.poolImpact?.risk || 'LOW',
      evidenceQuality: c.evidence?.confidence || 'Low'
    };
  };

  return [
    describe('Strategy A — Balanced Optimal', stratA),
    describe('Strategy B — Immediate Power', stratB),
    describe('Strategy C — Future-Safe Pool', stratC)
  ];
}
