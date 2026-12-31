/**
 * Side-by-Side 3-Strategy Draft Comparator (v5).
 * Generates and scores three distinct draft philosophies strictly from computed lookahead outputs!
 */
import { CHAMP_MAP, ROLES } from '../data/champions.js';
import { DRAFT_STEPS, evaluateNextGameCarryover, getUnavailableInCurrentGame, seriesScore } from './fearless-engine.js';
import { evaluatePickPoolImpact } from './pool-pressure.js';
import { predictOpponentResponses } from './opponent-response.js';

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

/**
 * Pure, non-destructive side-by-side comparison of two legal draft alternatives.
 * Evaluates per-role pool impact (unique disjoint role slots, zero double-count), likely enemy
 * responses, G(n+1) Fearless rule guarantees vs conditional outcomes, and bounded lookahead metrics
 * when present — NEVER mutates `series`.
 */
export function compareTwoDraftAlternatives(series, teamObj, oppTeamObj, champA, champB, lookaheadResult = null, options = {}) {
  if (!series || seriesScore(series).over || series.current.stepIdx >= DRAFT_STEPS.length) {
    return { ok: false, reason: 'No active legal draft turn.' };
  }
  const catalog = Array.isArray(options.champions) ? options.champions : null;
  const catalogMap = catalog ? new Map(catalog.map((c) => [c.id, c])) : CHAMP_MAP;
  const roles = Array.isArray(options.roles) ? options.roles : ROLES;
  const step = DRAFT_STEPS[series.current.stepIdx];
  const unavail = getUnavailableInCurrentGame(series, step.side);
  const unavailFolded = new Set([...unavail].map((x) => String(x).toLowerCase()));
  const validate = (id) => {
    if (!id || !catalogMap.has(id)) return `Unknown champion: ${String(id || '')}`;
    if (unavailFolded.has(String(id).toLowerCase())) return `${catalogMap.get(id).name} is unavailable on ${step.label}.`;
    return null;
  };
  const errA = validate(champA);
  const errB = validate(champB);
  if (errA) return { ok: false, reason: errA };
  if (errB) return { ok: false, reason: errB };
  if (champA === champB) return { ok: false, reason: 'Select two distinct legal champions to compare.' };

  const candById = new Map((lookaheadResult?.candidates || []).map((c) => [c.champId, c]));
  const inspect = (champId) => {
    const ch = catalogMap.get(champId);
    const poolImpact = evaluatePickPoolImpact(series, teamObj, champId, { ...options, hypotheticalAction: step.action, side: step.side });
    const opponentResponses = predictOpponentResponses(series, oppTeamObj, step.side, champId, 3);
    const nextGameEffect = evaluateNextGameCarryover(series, champId, step.action);
    const la = candById.get(champId) || null;
    const flex = ch?.roles?.length ?? 1;
    const deltaMap = new Map((poolImpact.roleDeltas || []).map((d) => [d.role, d]));
    return {
      champId,
      name: ch.name || ch.id,
      roles: [...(ch.roles || [])],
      teamfight: bucketLabel(ch.stats?.teamfight ?? 5, 8, 6),
      earlyPressure: bucketLabel(ch.stats?.early ?? 5, 8, 6),
      flexibility: flex >= 3 ? 'High' : flex === 2 ? 'Moderate' : 'Low',
      nextGameEffect: {
        guaranteedStatus: nextGameEffect.guaranteedStatus,
        nextGameNumber: nextGameEffect.nextGameNumber,
        guaranteedLabel: nextGameEffect.guaranteedLabel,
        conditionalLabel: nextGameEffect.conditionalLabel,
        shortTag: nextGameEffect.shortTag,
        _leavingOpenFn: nextGameEffect.leavingOpenNote
      },
      poolImpact: {
        role: poolImpact.role,
        projectedG5Viable: poolImpact.projectedG5Viable,
        risk: poolImpact.risk,
        fullRostersBefore: poolImpact.fullRostersBefore,
        fullRostersAfter: poolImpact.fullRostersAfter,
        comfortFullRostersBefore: poolImpact.comfortFullRostersBefore,
        comfortFullRostersAfter: poolImpact.comfortFullRostersAfter,
        simultaneousCoverage: poolImpact.simultaneousCoverage,
        roleDeltas: poolImpact.roleDeltas
      },
      deltaMap,
      opponentResponses: opponentResponses.map((r) => ({
        champId: r.champ.id,
        name: r.champ.name,
        threatScore: r.threatScore,
        reasons: r.reasons
      })),
      lookahead: la ? {
        utility: la.utility,
        vCurrent: la.vCurrent,
        vFuture: la.vFuture,
        riskScore: la.riskScore,
        adversarialScore: la.adversarialScore,
        expectedScore: la.expectedScore,
        bestLine: la.bestLine || [],
        confidence: la.evidence?.confidence || 'Low'
      } : null
    };
  };

  const evalA = inspect(champA);
  const evalB = inspect(champB);
  evalA.nextGameEffect.leavingOpenNote = evalA.nextGameEffect._leavingOpenFn(evalB.name);
  evalB.nextGameEffect.leavingOpenNote = evalB.nextGameEffect._leavingOpenFn(evalA.name);
  delete evalA.nextGameEffect._leavingOpenFn;
  delete evalB.nextGameEffect._leavingOpenFn;
  const roleComparison = roles.map((role) => {
    const dA = evalA.deltaMap.get(role) || { viableDelta: 0, comfortDelta: 0 };
    const dB = evalB.deltaMap.get(role) || { viableDelta: 0, comfortDelta: 0 };
    return {
      role,
      aViableDelta: dA.viableDelta,
      aComfortDelta: dA.comfortDelta,
      bViableDelta: dB.viableDelta,
      bComfortDelta: dB.comfortDelta
    };
  });
  delete evalA.deltaMap;
  delete evalB.deltaMap;

  const scA = evalA.poolImpact.simultaneousCoverage;
  const scB = evalB.poolImpact.simultaneousCoverage;
  let flexTrapWarning = '';
  if (scA?.available && scB?.available) {
    const compConflictA = scA.compositionStatus === 'ROLE_CONFLICT';
    const compConflictB = scB.compositionStatus === 'ROLE_CONFLICT';
    if (compConflictA && !compConflictB) {
      flexTrapWarning = `${evalA.name} creates a role-position conflict (${scA.summary}) while ${evalB.name} keeps the active composition compatible (${scB.compositionStatus}). Coach may still override manually.`;
    } else if (compConflictB && !compConflictA) {
      flexTrapWarning = `${evalB.name} creates a role-position conflict (${scB.summary}) while ${evalA.name} keeps the active composition compatible (${scA.compositionStatus}). Coach may still override manually.`;
    } else if (!scA.singleRoster.complete && scB.singleRoster.complete) {
      flexTrapWarning = `${evalA.name} breaks simultaneous ${roles.length}-role coverage (${scA.summary}) while ${evalB.name} preserves ${scB.singleRoster.size}/${roles.length} distinct roles.`;
    } else if (!scB.singleRoster.complete && scA.singleRoster.complete) {
      flexTrapWarning = `${evalB.name} breaks simultaneous ${roles.length}-role coverage (${scB.summary}) while ${evalA.name} preserves ${scA.singleRoster.size}/${roles.length} distinct roles.`;
    }
  }

  return {
    ok: true,
    mode: series.mode,
    side: step.side,
    action: step.action,
    stepLabel: step.label,
    alternatives: [evalA, evalB],
    roleComparison,
    flexTrapWarning,
    note: 'Non-destructive comparison — draft history and current board stay untouched. Scope: S/A meta remaining pool (excludes active-game picks/bans; lower-tier legal picks remain outside this filter). Next-game lock rules are exact; additional-lineup S/A limits do not block completing the draft or guarantee G5 lockout.'
  };
}
