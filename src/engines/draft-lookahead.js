/**
 * Fearless Future Impact — Bounded Multi-Ply Adversarial Lookahead Engine (v6).
 * Evaluates: U(a) = V_current(a) + lambda * V_future(a) - mu * Risk(a)
 *
 * Implements a real 2–3 legal-action lookahead strictly following `DRAFT_STEPS`:
 *  - Respects exact Blue/Red turn alternation AND double-pick turns (e.g. BP2→BP3, RP1→RP2).
 *  - Validates every simulated action against `applyDraftAction` (Hard/Soft/Ironman Fearless locks).
 *  - Uses adversarial backup (maximizes on `rootSide` turns, minimizes on opponent turns)
 *    with pruned branching, deterministic tie-breaking, node cap, and `timeBudgetMs` guard.
 *  - Distinguishes worst-case (`adversarialScore`) from mean opponent reply (`expectedScore`).
 *  - Non-mutating: operates exclusively on cloned draft states.
 *
 * NOTE: This is a PRUNED BEAM SEARCH (not exact minimax), strictly bounded by config limits.
 */
import { CHAMP_MAP } from '../data/champions.js';
import { DRAFT_STEPS, applyDraftAction, getDraftRecommendations } from './fearless-engine.js';
import { evaluatePickPoolImpact } from './pool-pressure.js';
import { predictOpponentResponses } from './opponent-response.js';
import { evaluateDraftMatchup } from './draft-evaluator.js';

export const DEFAULT_LOOKAHEAD_CONFIG = {
  searchDepth: 3,
  beamWidth: 8,
  maxCandidates: 12,
  timeBudgetMs: 350,
  deterministicSeed: 2026,
  lambda: 0.45, // Weight on remaining-series future utility
  mu: 0.35      // Penalty weight on pool-collapse & counter risk
};

const MAX_SUPPORTED_DEPTH = 3;
const PATH_STEP_SCALE = 0.35;
const MATCHUP_EDGE_SCALE = 1.4;

function cloneSeries(series) {
  return {
    mode: series.mode,
    bestOf: series.bestOf,
    blueTeamId: series.blueTeamId,
    redTeamId: series.redTeamId,
    gameNumber: series.gameNumber,
    completedGames: (series.completedGames || []).map((g) => ({
      ...g,
      blueBans: [...(g.blueBans || [])],
      redBans: [...(g.redBans || [])],
      bluePicks: [...(g.bluePicks || [])],
      redPicks: [...(g.redPicks || [])]
    })),
    current: {
      stepIdx: series.current.stepIdx,
      blueBans: [...(series.current.blueBans || [])],
      redBans: [...(series.current.redBans || [])],
      bluePicks: [...(series.current.bluePicks || [])],
      redPicks: [...(series.current.redPicks || [])]
    },
    history: [],
    future: []
  };
}

function round1(val) {
  return Number(val.toFixed(1));
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function resolveBranchLimit(ply, beamWidth, maxCandidates) {
  if (ply === 0) return Math.min(maxCandidates, beamWidth);
  if (ply === 1) return Math.min(4, beamWidth);
  return Math.min(3, beamWidth);
}

function contextForSide(liveContext, stepSide, rootSide) {
  if (!liveContext) return null;
  if (stepSide === rootSide) return liveContext;
  return {
    ...liveContext,
    allyMetrics: liveContext.oppMetrics,
    oppMetrics: liveContext.allyMetrics
  };
}

function sortRecsDeterministic(recs) {
  return [...recs].sort((a, b) => (b.score - a.score) || a.champ.id.localeCompare(b.champ.id));
}

function compareBranches(a, b, isMax) {
  const diff = isMax ? (b.score - a.score) : (a.score - b.score);
  if (Math.abs(diff) > 1e-9) return diff;
  return a.champId.localeCompare(b.champId);
}

function evaluateLeafFromRoot(branch, rootSide, pathValue) {
  const mu = evaluateDraftMatchup(branch.current.bluePicks, branch.current.redPicks);
  const winEdge = rootSide === 'blue' ? (mu.blueWinProb - 50) : (mu.redWinProb - 50);
  return pathValue + winEdge * MATCHUP_EDGE_SCALE;
}

export function runFearlessLookahead(series, teamsById, liveContext = null, config = {}) {
  const rawBudget = Number(config.timeBudgetMs ?? DEFAULT_LOOKAHEAD_CONFIG.timeBudgetMs);
  const timeBudgetMs = Number.isFinite(rawBudget) ? Math.max(0, Math.min(5000, rawBudget)) : DEFAULT_LOOKAHEAD_CONFIG.timeBudgetMs;
  const searchDepth = clampInt(config.searchDepth, 1, MAX_SUPPORTED_DEPTH, DEFAULT_LOOKAHEAD_CONFIG.searchDepth);
  const beamWidth = clampInt(config.beamWidth, 1, 12, DEFAULT_LOOKAHEAD_CONFIG.beamWidth);
  const maxCandidates = clampInt(config.maxCandidates, 1, 20, DEFAULT_LOOKAHEAD_CONFIG.maxCandidates);
  const defaultMaxNodes = 1 + beamWidth + beamWidth * Math.min(4, beamWidth) + beamWidth * Math.min(4, beamWidth) * Math.min(3, beamWidth);
  const maxNodes = config.maxNodes !== undefined
    ? clampInt(config.maxNodes, 1, 1000, defaultMaxNodes)
    : defaultMaxNodes;

  const cfg = {
    ...DEFAULT_LOOKAHEAD_CONFIG,
    ...config,
    searchDepth,
    beamWidth,
    maxCandidates,
    timeBudgetMs
  };
  const t0 = performance.now();

  if (!series?.current || !Number.isInteger(series.current.stepIdx) || series.current.stepIdx < 0 || series.current.stepIdx >= DRAFT_STEPS.length) {
    return {
      method: 'pruned-beam-search',
      note: 'Bounded adversarial beam search (not exact minimax). Weights configurable.',
      elapsedMs: 0,
      candidates: [],
      config: cfg,
      maxDepthReached: 0,
      nodesEvaluated: 0,
      truncatedByBudget: false,
      truncatedByNodeCap: false
    };
  }

  const rootStep = DRAFT_STEPS[series.current.stepIdx];
  const rootSide = rootStep.side;
  const allyTeam = teamsById?.get(rootSide === 'blue' ? series.blueTeamId : series.redTeamId);
  const oppTeam = teamsById?.get(rootSide === 'blue' ? series.redTeamId : series.blueTeamId);
  const allyStats = new Map(((liveContext?.allyMetrics?.topPicks) || []).map((p) => [p.champId, p]));

  let nodesEvaluated = 0;
  let maxDepthReached = 0;
  let truncatedByBudget = false;
  let truncatedByNodeCap = false;

  const canExpand = () => {
    if (timeBudgetMs === 0 || (performance.now() - t0) >= timeBudgetMs) {
      truncatedByBudget = true;
      return false;
    }
    if (nodesEvaluated >= maxNodes) {
      truncatedByNodeCap = true;
      return false;
    }
    return true;
  };

  function searchNode(nodeSeries, ply, depthLeft, pathValue) {
    const stepIdx = nodeSeries.current.stepIdx;
    if (depthLeft <= 0 || stepIdx >= DRAFT_STEPS.length) {
      const leafScore = evaluateLeafFromRoot(nodeSeries, rootSide, pathValue);
      return { score: leafScore, expectedScore: leafScore, line: [], firstOppMove: null };
    }

    const step = DRAFT_STEPS[stepIdx];
    const isMax = step.side === rootSide;
    const nodeCtx = contextForSide(liveContext, step.side, rootSide);
    const limit = resolveBranchLimit(ply, beamWidth, maxCandidates);
    const recList = sortRecsDeterministic(getDraftRecommendations(nodeSeries, teamsById || new Map(), Math.max(limit, maxCandidates), nodeCtx).recs);

    const children = [];
    for (const r of recList) {
      if (children.length >= limit) break;
      if (!canExpand()) break;

      const branch = cloneSeries(nodeSeries);
      const applied = applyDraftAction(branch, r.champ.id);
      if (!applied.ok) continue;

      nodesEvaluated++;
      const depthNow = ply + 1;
      if (depthNow > maxDepthReached) maxDepthReached = depthNow;

      const stepDelta = isMax ? (r.score * PATH_STEP_SCALE) : -(r.score * PATH_STEP_SCALE);
      const nextPathVal = pathValue + stepDelta;
      const move = {
        stepLabel: step.label,
        side: step.side,
        action: step.action,
        champId: r.champ.id,
        name: r.champ.name
      };

      const sub = (depthLeft > 1 && branch.current.stepIdx < DRAFT_STEPS.length && nodesEvaluated < maxNodes && (performance.now() - t0) < timeBudgetMs)
        ? searchNode(branch, ply + 1, depthLeft - 1, nextPathVal)
        : (() => {
            if (depthLeft > 1 && branch.current.stepIdx < DRAFT_STEPS.length) {
              if (nodesEvaluated >= maxNodes) truncatedByNodeCap = true;
              else if ((performance.now() - t0) >= timeBudgetMs) truncatedByBudget = true;
            }
            const leaf = evaluateLeafFromRoot(branch, rootSide, nextPathVal);
            return { score: leaf, expectedScore: leaf, line: [], firstOppMove: null };
          })();

      children.push({
        champId: r.champ.id,
        score: sub.score,
        expectedScore: sub.expectedScore,
        line: [move, ...sub.line],
        firstOppMove: (!isMax && !sub.firstOppMove) ? move : sub.firstOppMove
      });
    }

    if (!children.length) {
      const leafScore = evaluateLeafFromRoot(nodeSeries, rootSide, pathValue);
      return { score: leafScore, expectedScore: leafScore, line: [], firstOppMove: null };
    }

    children.sort((a, b) => compareBranches(a, b, isMax));
    const best = children[0];
    // For opponent turns, expectedScore averages sibling replies to distinguish expected vs worst-case.
    const expectedScore = isMax
      ? best.expectedScore
      : children.reduce((sum, c) => sum + c.score, 0) / children.length;

    return {
      score: best.score,
      expectedScore,
      line: best.line,
      firstOppMove: best.firstOppMove
    };
  }

  const rootLimit = resolveBranchLimit(0, beamWidth, maxCandidates);
  const rootRecs = sortRecsDeterministic(getDraftRecommendations(series, teamsById || new Map(), Math.max(rootLimit, maxCandidates), liveContext).recs);
  const evaluated = [];

  for (const r of rootRecs) {
    if (evaluated.length >= rootLimit) break;
    if (!canExpand()) break;

    const ch = r.champ;
    const branch = cloneSeries(series);
    const applied = applyDraftAction(branch, ch.id);
    if (!applied.ok) continue;

    nodesEvaluated++;
    if (maxDepthReached < 1) maxDepthReached = 1;

    const rootMove = {
      stepLabel: rootStep.label,
      side: rootStep.side,
      action: rootStep.action,
      champId: ch.id,
      name: ch.name
    };
    const rootPathVal = r.score * PATH_STEP_SCALE;

    const sub = (searchDepth > 1 && branch.current.stepIdx < DRAFT_STEPS.length && nodesEvaluated < maxNodes && (performance.now() - t0) < timeBudgetMs)
      ? searchNode(branch, 1, searchDepth - 1, rootPathVal)
      : (() => {
          if (searchDepth > 1 && branch.current.stepIdx < DRAFT_STEPS.length) {
            if (nodesEvaluated >= maxNodes) truncatedByNodeCap = true;
            else if ((performance.now() - t0) >= timeBudgetMs) truncatedByBudget = true;
          }
          const leaf = evaluateLeafFromRoot(branch, rootSide, rootPathVal);
          return { score: leaf, expectedScore: leaf, line: [], firstOppMove: null };
        })();

    const bestLine = [rootMove, ...sub.line];
    const adversarialScore = round1(sub.score);
    const expectedScore = round1(sub.expectedScore);

    // Preserve immediate matchup + pool impact + opponent response structure
    const oppRes = predictOpponentResponses(branch, oppTeam, rootSide, ch.id, 3);
    const worstThreat = oppRes[0]?.threatScore || 0;
    const advMove = sub.firstOppMove;
    const advChamp = advMove ? CHAMP_MAP.get(advMove.champId) : null;
    const advIsPickCounter = rootStep.action === 'pick' && advMove?.action === 'pick' && Boolean(ch.counters?.includes(advMove.champId));
    const topOppResponse = advMove
      ? {
          champId: advMove.champId,
          name: advChamp?.name || advMove.name,
          reasons: [`${advMove.stepLabel} ${advMove.action}`, advIsPickCounter ? `Counters ${ch.name}` : 'Best adversarial reply']
        }
      : (oppRes[0] ? { champId: oppRes[0].champ.id, name: oppRes[0].champ.name, reasons: oppRes[0].reasons } : null);

    const counterRisk = (
      advIsPickCounter ||
      (rootStep.action === 'pick' && oppRes.some((o) => ch.counters?.includes(o.champ.id)))
    ) ? 14 : 4;

    const poolImpact = evaluatePickPoolImpact(series, allyTeam, ch.id);
    const flexBonus = ch.roles.length >= 2 ? 7 : 0;
    const gamesLeft = Math.max(0, (series.bestOf || 5) - series.gameNumber);

    const vCurrent = round1(r.score * 0.4 + adversarialScore * 0.85);
    const vFuture = round1(flexBonus + (poolImpact.projectedG5Viable * 1.8) - (poolImpact.risk === 'HIGH' ? 10 : 0) * Math.min(1, gamesLeft / 2));
    const riskScore = round1(counterRisk + (poolImpact.risk === 'HIGH' ? 12 : poolImpact.risk === 'MODERATE' ? 5 : 0) + worstThreat * 0.08);
    const utility = round1(vCurrent + cfg.lambda * vFuture - cfg.mu * riskScore);

    const statRec = allyStats.get(ch.id);
    const evidence = {
      matches: statRec?.games ?? 0,
      effectiveN: statRec?.effectiveN ?? 0,
      adjWinRate: statRec?.adjWinRate ?? null,
      confidence: statRec?.confidence ?? (ch.verified ? 'Moderate' : 'Low')
    };

    const risks = [];
    if (poolImpact.risk === 'HIGH') risks.push(`${poolImpact.role} G5 pool drops to ${poolImpact.projectedG5Viable} viable`);
    if (advIsPickCounter || (rootStep.action === 'pick' && topOppResponse && ch.counters?.includes(topOppResponse.champId))) {
      risks.push(`Opponent can respond with ${topOppResponse.name}`);
    }
    if ((evidence.matches || 0) < 3) risks.push('Limited recent match sample');

    evaluated.push({
      champId: ch.id,
      name: ch.name,
      roles: ch.roles,
      utility,
      vCurrent,
      vFuture,
      riskScore,
      confidence: r.confidence,
      poolImpact,
      topOppResponse,
      reasons: r.reasons,
      risks: risks.slice(0, 3),
      evidence,
      depthExplored: bestLine.length,
      adversarialScore,
      expectedScore,
      bestLine
    });
  }

  evaluated.sort((a, b) => (b.utility - a.utility) || a.champId.localeCompare(b.champId));

  return {
    method: 'pruned-beam-search',
    note: `Bounded ${searchDepth}-ply adversarial pruned beam search following DRAFT_STEPS turn order (not exact minimax). Distinguishes worst-case (adversarialScore) vs mean opponent reply (expectedScore).`,
    elapsedMs: Math.round(performance.now() - t0),
    config: cfg,
    rootStepLabel: rootStep.label,
    rootSide,
    maxDepthReached,
    nodesEvaluated,
    truncatedByBudget,
    truncatedByNodeCap,
    candidates: evaluated
  };
}
