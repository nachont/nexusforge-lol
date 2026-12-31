/**
 * Comprehensive Multi-Ply Lookahead Test Suite (2–3 legal actions following DRAFT_STEPS).
 * Verifies turn order across ALL 20 draft turns (0..19), double-pick turns, Red-side turns,
 * Fearless lockouts (Hard/Soft/Ironman), strict determinism, non-mutation (including liveContext),
 * invalid state safety, bounds/caps, and full API preservation.
 */
import assert from 'node:assert/strict';
import { CHAMPIONS } from '../src/data/champions.js';
import { buildSyntheticDataset } from '../src/data/synthetic-league.js';
import { computeTeamMetrics } from '../src/engines/macro-analytics.js';
import {
  DRAFT_STEPS,
  createDraftSeries,
  applyDraftAction,
  lockGameAndAdvance
} from '../src/engines/fearless-engine.js';
import { DEFAULT_LOOKAHEAD_CONFIG, runFearlessLookahead, analyzeRecommendationSensitivity } from '../src/engines/draft-lookahead.js';
import { compareDraftStrategies } from '../src/engines/strategy-comparison.js';
import { simulateFullBo5Script } from '../src/engines/bo5-planner.js';

const ds = buildSyntheticDataset(2026);
const teamsById = new Map(ds.teams.map((t) => [t.id, t]));
const blueId = ds.teams[0].id;
const redId = ds.teams[1].id;
const liveContext = {
  allyMetrics: computeTeamMetrics(ds, blueId),
  oppMetrics: computeTeamMetrics(ds, redId)
};

function snapshot(obj) {
  return JSON.stringify(obj);
}

function advanceTo(series, targetStepIdx) {
  let idx = 0;
  while (series.current.stepIdx < targetStepIdx) {
    const res = applyDraftAction(series, CHAMPIONS[idx++].id);
    if (!res.ok) continue;
  }
}

function verifyBestLineLegal(baseSeries, result, expectedMaxDepth) {
  assert.ok(result.candidates.length > 0, 'Expected non-empty candidates');
  for (const cand of result.candidates) {
    assert.ok(Array.isArray(cand.bestLine), 'Missing bestLine array');
    assert.equal(cand.bestLine.length, cand.depthExplored, 'depthExplored mismatch');
    assert.ok(cand.bestLine.length >= 1 && cand.bestLine.length <= expectedMaxDepth, `Unexpected depth ${cand.bestLine.length} > ${expectedMaxDepth}`);
    assert.equal(cand.bestLine[0].champId, cand.champId, 'bestLine[0] must match candidate champId');

    const replay = JSON.parse(snapshot(baseSeries));
    for (const move of cand.bestLine) {
      const step = DRAFT_STEPS[replay.current.stepIdx];
      assert.ok(step, `No DRAFT_STEPS entry at stepIdx=${replay.current.stepIdx}`);
      assert.equal(move.stepLabel, step.label, `Wrong stepLabel: got ${move.stepLabel}, expected ${step.label}`);
      assert.equal(move.side, step.side, `Wrong side at ${step.label}`);
      assert.equal(move.action, step.action, `Wrong action at ${step.label}`);
      const res = applyDraftAction(replay, move.champId);
      assert.equal(res.ok, true, `Illegal move ${move.champId} at ${step.label}: ${res.reason}`);
    }
  }
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

test('API preservation & compareDraftStrategies compatibility', () => {
  for (const k of ['searchDepth', 'beamWidth', 'maxCandidates', 'timeBudgetMs', 'deterministicSeed', 'lambda', 'mu']) {
    assert.ok(k in DEFAULT_LOOKAHEAD_CONFIG, `Missing DEFAULT_LOOKAHEAD_CONFIG.${k}`);
  }
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: blueId, redTeamId: redId });
  const res = runFearlessLookahead(s, teamsById);
  assert.equal(res.method, 'pruned-beam-search');
  assert.ok(/not exact minimax/i.test(res.note));
  assert.equal(typeof res.elapsedMs, 'number');
  assert.ok(res.elapsedMs <= DEFAULT_LOOKAHEAD_CONFIG.timeBudgetMs + 50, `Exceeded budget: ${res.elapsedMs}ms`);
  const c0 = res.candidates[0];
  for (const k of ['champId', 'name', 'roles', 'utility', 'vCurrent', 'vFuture', 'riskScore', 'confidence', 'poolImpact', 'topOppResponse', 'reasons', 'risks', 'evidence']) {
    assert.ok(k in c0, `Missing candidate.${k}`);
  }
  assert.equal(compareDraftStrategies(res).length, 3);
});

test('ALL 20 draft turns (0..19): legality, exact turn order, determinism, zero mutation', () => {
  const ctxSnap = snapshot(liveContext);
  for (let stepIdx = 0; stepIdx < DRAFT_STEPS.length; stepIdx++) {
    const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: blueId, redTeamId: redId });
    advanceTo(s, stepIdx);
    const before = snapshot(s);
    const expectedDepth = Math.min(3, DRAFT_STEPS.length - stepIdx);

    const r1 = runFearlessLookahead(s, teamsById, liveContext, { searchDepth: 3, beamWidth: 4 });
    const r2 = runFearlessLookahead(s, teamsById, liveContext, { searchDepth: 3, beamWidth: 4 });

    assert.equal(snapshot(s), before, `Mutated series at stepIdx=${stepIdx}`);
    assert.equal(snapshot(liveContext), ctxSnap, `Mutated liveContext at stepIdx=${stepIdx}`);
    assert.equal(r1.rootStepLabel, DRAFT_STEPS[stepIdx].label);
    assert.equal(r1.rootSide, DRAFT_STEPS[stepIdx].side);
    assert.equal(r1.maxDepthReached, expectedDepth, `Depth mismatch at ${DRAFT_STEPS[stepIdx].label}`);
    verifyBestLineLegal(s, r1, expectedDepth);

    // Strict determinism across all 20 turns
    assert.equal(r1.nodesEvaluated, r2.nodesEvaluated, `Node count non-deterministic at ${stepIdx}`);
    assert.deepEqual(
      r1.candidates.map((c) => ({ id: c.champId, u: c.utility, adv: c.adversarialScore, exp: c.expectedScore, line: c.bestLine })),
      r2.candidates.map((c) => ({ id: c.champId, u: c.utility, adv: c.adversarialScore, exp: c.expectedScore, line: c.bestLine })),
      `Output non-deterministic at stepIdx=${stepIdx}`
    );
  }
});

test('3-ply alternating ban phase (BB1 -> RB1 -> BB2)', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: blueId, redTeamId: redId });
  const before = snapshot(s);
  const res = runFearlessLookahead(s, teamsById, null, { searchDepth: 3, beamWidth: 6 });
  assert.equal(snapshot(s), before, 'Mutated input series!');
  assert.equal(res.maxDepthReached, 3);
  assert.deepEqual(res.candidates[0].bestLine.map((m) => m.stepLabel), ['BB1', 'RB1', 'BB2']);
  verifyBestLineLegal(s, res, 3);
});

test('3-ply opponent double-pick turn (BP1 -> RP1 -> RP2) & adversarial <= expected', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: blueId, redTeamId: redId });
  advanceTo(s, 6); // BP1
  const res = runFearlessLookahead(s, teamsById, null, { searchDepth: 3, beamWidth: 6 });
  assert.equal(res.rootStepLabel, 'BP1');
  assert.equal(res.rootSide, 'blue');
  assert.equal(res.maxDepthReached, 3);
  assert.deepEqual(res.candidates[0].bestLine.map((m) => `${m.stepLabel}:${m.side}`), ['BP1:blue', 'RP1:red', 'RP2:red']);
  verifyBestLineLegal(s, res, 3);
  for (const c of res.candidates) {
    assert.ok(c.adversarialScore <= c.expectedScore + 0.2, `Expected adversarial (${c.adversarialScore}) <= expected (${c.expectedScore})`);
  }
});

test('3-ply Red-side double-pick turn (RP1 -> RP2 -> BP2)', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: blueId, redTeamId: redId });
  advanceTo(s, 7); // RP1
  const res = runFearlessLookahead(s, teamsById, liveContext, { searchDepth: 3, beamWidth: 5 });
  assert.equal(res.rootSide, 'red');
  assert.equal(res.maxDepthReached, 3);
  assert.deepEqual(res.candidates[0].bestLine.map((m) => `${m.stepLabel}:${m.side}`), ['RP1:red', 'RP2:red', 'BP2:blue']);
  verifyBestLineLegal(s, res, 3);
  for (const c of res.candidates) {
    assert.ok(c.adversarialScore <= c.expectedScore + 0.2, `Red RP1 adversarial (${c.adversarialScore}) > expected (${c.expectedScore})`);
  }
});

test('3-ply ally double-pick turn (BP2 -> BP3 -> RP3)', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: blueId, redTeamId: redId });
  advanceTo(s, 9); // BP2
  const res = runFearlessLookahead(s, teamsById, null, { searchDepth: 3, beamWidth: 6 });
  assert.equal(res.maxDepthReached, 3);
  assert.deepEqual(res.candidates[0].bestLine.map((m) => `${m.stepLabel}:${m.side}`), ['BP2:blue', 'BP3:blue', 'RP3:red']);
  verifyBestLineLegal(s, res, 3);
});

test('Mixed transitions (RB3->BP1->RP1, RP3->RB4->BB4, BB5->RP4->BP4)', () => {
  const cases = [
    [5, ['RB3:ban', 'BP1:pick', 'RP1:pick']],
    [11, ['RP3:pick', 'RB4:ban', 'BB4:ban']],
    [15, ['BB5:ban', 'RP4:pick', 'BP4:pick']]
  ];
  for (const [stepIdx, expected] of cases) {
    const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: blueId, redTeamId: redId });
    advanceTo(s, stepIdx);
    const res = runFearlessLookahead(s, teamsById, null, { searchDepth: 3, beamWidth: 5 });
    assert.deepEqual(res.candidates[0].bestLine.map((m) => `${m.stepLabel}:${m.action}`), expected);
    verifyBestLineLegal(s, res, 3);
  }
});

test('2-ply exact cap when searchDepth=2 and at BP5 (step 18)', () => {
  const sMid = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: blueId, redTeamId: redId });
  advanceTo(sMid, 6);
  const r2 = runFearlessLookahead(sMid, teamsById, null, { searchDepth: 2, beamWidth: 5 });
  assert.equal(r2.maxDepthReached, 2);
  verifyBestLineLegal(sMid, r2, 2);

  const sEnd = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: blueId, redTeamId: redId });
  advanceTo(sEnd, 18); // BP5 -> RP5 only
  const rEnd = runFearlessLookahead(sEnd, teamsById, null, { searchDepth: 3, beamWidth: 5 });
  assert.equal(rEnd.maxDepthReached, 2);
  assert.deepEqual(rEnd.candidates[0].bestLine.map((m) => m.stepLabel), ['BP5', 'RP5']);
  verifyBestLineLegal(sEnd, rEnd, 2);
});

test('Draft end & invalid stepIdx edge cases (step 19, 20, -1, NaN)', () => {
  const s19 = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: blueId, redTeamId: redId });
  advanceTo(s19, 19);
  const r19 = runFearlessLookahead(s19, teamsById, null, { searchDepth: 3, beamWidth: 5 });
  assert.equal(r19.maxDepthReached, 1);
  verifyBestLineLegal(s19, r19, 1);

  for (const badIdx of [20, -1, NaN]) {
    const sb = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: blueId, redTeamId: redId });
    sb.current.stepIdx = badIdx;
    const rb = runFearlessLookahead(sb, teamsById);
    assert.equal(rb.candidates.length, 0);
    assert.equal(rb.nodesEvaluated, 0);
    assert.equal(rb.maxDepthReached, 0);
  }
});

test('Fearless lockouts respected across Standard, Hard, Soft, and Ironman Game 2', () => {
  for (const mode of ['standard', 'hard', 'soft', 'ironman']) {
    const s = createDraftSeries({ mode, bestOf: 5, blueTeamId: blueId, redTeamId: redId });
    advanceTo(s, 20);
    assert.ok(lockGameAndAdvance(s, 'blue').ok);
    const before = snapshot(s);
    const res = runFearlessLookahead(s, teamsById, null, { searchDepth: 3, beamWidth: 5 });
    assert.equal(snapshot(s), before, `Mutated ${mode} series`);
    assert.equal(res.maxDepthReached, 3);
    verifyBestLineLegal(s, res, 3);
  }
});

test('Bounded node cap and zero timeBudgetMs guard', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: blueId, redTeamId: redId });
  advanceTo(s, 6);
  const capped = runFearlessLookahead(s, teamsById, null, { searchDepth: 3, beamWidth: 8, maxNodes: 10 });
  assert.ok(capped.nodesEvaluated <= 10, `Exceeded node cap: ${capped.nodesEvaluated}`);
  assert.equal(capped.truncatedByNodeCap, true);

  const zero = runFearlessLookahead(s, teamsById, null, { searchDepth: 3, beamWidth: 8, timeBudgetMs: 0 });
  assert.equal(zero.candidates.length, 0);
  assert.equal(zero.truncatedByBudget, true);
  assert.equal(zero.nodesEvaluated, 0);
});

test('Game 4 Hard Fearless (30 picks locked across 3 games) stays strictly legal & fast', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: blueId, redTeamId: redId });
  for (let g = 1; g <= 3; g++) {
    advanceTo(s, 20);
    assert.ok(lockGameAndAdvance(s, g % 2 === 1 ? 'blue' : 'red').ok);
  }
  assert.equal(s.gameNumber, 4);
  assert.equal(s.completedGames.length, 3);
  advanceTo(s, 6); // BP1 in Game 4!
  const before = snapshot(s);
  const res = runFearlessLookahead(s, teamsById, liveContext, { searchDepth: 3, beamWidth: 6 });
  assert.equal(snapshot(s), before);
  assert.equal(res.maxDepthReached, 3);
  verifyBestLineLegal(s, res, 3);
  assert.ok(res.elapsedMs <= 350, `Slow Game 4 search: ${res.elapsedMs}ms`);
});

test('Ban steps never mislabel enemy ban replies as pick counters', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: blueId, redTeamId: redId });
  const res = runFearlessLookahead(s, teamsById, null, { searchDepth: 3, beamWidth: 6 });
  for (const c of res.candidates) {
    if (c.topOppResponse) {
      assert.ok(!c.topOppResponse.reasons.some((r) => /^Counters /i.test(r)), `Ban mislabeled as pick counter on ${c.champId}`);
    }
    assert.ok(!c.risks.some((r) => /^Opponent can respond with /i.test(r)), `Ban risk mislabeled as counter on ${c.champId}`);
  }
});

test('G4->G5 recommendation sensitivity diagnostic is deterministic, non-mutating, uncalibrated, and mode-aware', () => {
  const defDs = buildSyntheticDataset();
  const defTeams = new Map(defDs.teams.map((t) => [t.id, t]));
  const g4Hard = simulateFullBo5Script({ teamA: defDs.teams[0], teamB: defDs.teams[1], mode: 'hard', stopAfter: 3 });
  const g4Ctx = {
    allyMetrics: computeTeamMetrics(defDs, g4Hard.blueTeamId, { halfLifeDays: 30 }),
    oppMetrics: computeTeamMetrics(defDs, g4Hard.redTeamId, { halfLifeDays: 30 })
  };
  const before = snapshot(g4Hard);
  const d1 = analyzeRecommendationSensitivity(g4Hard, defTeams, g4Ctx);
  const d2 = analyzeRecommendationSensitivity(g4Hard, defTeams, g4Ctx);
  assert.equal(snapshot(g4Hard), before, 'Sensitivity diagnostic must never mutate series');
  assert.equal(d1.available, true);
  assert.equal(d1.calibrated, false);
  assert.match(d1.disclaimer, /not a calibrated/i);
  assert.equal(d1.baseline.gameNumber, 4);
  assert.equal(d1.baseline.rootStepLabel, 'BB1');
  assert.equal(d1.totalPerturbations, 6);
  assert.ok(['STABLE', 'SENSITIVE', 'HIGHLY_SENSITIVE'].includes(d1.stability));
  assert.equal(d1.flipsCount, d1.scenarios.filter((sc) => sc.changedFromBaseline).length);
  assert.equal(d1.rankFrequency.reduce((sum, r) => sum + r.top1Count, 0), 7);
  // Deterministic across repeated runs (ignoring elapsedMs)
  assert.deepEqual({ ...d1, elapsedMs: 0 }, { ...d2, elapsedMs: 0 });
  // Hard Fearless ban carryover stays legal in G5
  assert.equal(d1.nextGameCarryover.baseline.guaranteedStatus, 'stays-legal');
  assert.match(d1.nextGameCarryover.baseline.guaranteedLabel, /Hard locks picks, not bans/i);
  console.log(`SENSITIVITY G4 BB1 (Hard): base=${d1.baseline.topChampId} (U=${d1.baseline.utility}, margin=${d1.baseline.marginOverSecond}) flips=${d1.flipsCount}/${d1.totalPerturbations} (${d1.stability}) freq=${JSON.stringify(d1.rankFrequency)} ${d1.elapsedMs}ms`);

  // Verify G4 BP1 (pick step) marks guaranteed locked-both under Hard Fearless
  const g4Pick = structuredClone(g4Hard);
  advanceTo(g4Pick, 6);
  const dPick = analyzeRecommendationSensitivity(g4Pick, defTeams, g4Ctx);
  assert.equal(dPick.available, true);
  assert.equal(dPick.baseline.rootStepLabel, 'BP1');
  assert.equal(dPick.nextGameCarryover.baseline.guaranteedStatus, 'locked-both');
  assert.equal(dPick.calibrated, false);

  // Verify Ironman ban step marks locked-both
  const iron = createDraftSeries({ mode: 'ironman', bestOf: 5, blueTeamId: blueId, redTeamId: redId });
  const dIron = analyzeRecommendationSensitivity(iron, teamsById, liveContext);
  assert.equal(dIron.available, true);
  assert.equal(dIron.nextGameCarryover.baseline.guaranteedStatus, 'locked-both');

  // Verify closed series returns UNAVAILABLE safely
  const closed = createDraftSeries({ mode: 'standard', bestOf: 1, blueTeamId: blueId, redTeamId: redId });
  advanceTo(closed, 20);
  lockGameAndAdvance(closed, 'blue');
  const dClosed = analyzeRecommendationSensitivity(closed, teamsById, null);
  assert.equal(dClosed.available, false);
  assert.equal(dClosed.calibrated, false);
  assert.equal(dClosed.stability, 'UNAVAILABLE');
});

test('Stage 2: G4 BB1 SENSITIVE vs G4 BB2 STABLE + Beam vs Simple 1-ply reproducible comparison (no invented gains)', () => {
  const defDs = buildSyntheticDataset();
  const defTeams = new Map(defDs.teams.map((t) => [t.id, t]));
  const g4 = simulateFullBo5Script({ teamA: defDs.teams[0], teamB: defDs.teams[1], mode: 'hard', stopAfter: 3 });
  const ctxAt = (s, dSet) => {
    const st = DRAFT_STEPS[s.current.stepIdx];
    return {
      allyMetrics: computeTeamMetrics(dSet, st.side === 'blue' ? s.blueTeamId : s.redTeamId, { halfLifeDays: 30 }),
      oppMetrics: computeTeamMetrics(dSet, st.side === 'blue' ? s.redTeamId : s.blueTeamId, { halfLifeDays: 30 })
    };
  };

  // BB1 flips 2/6 (SENSITIVE: depth=2 & no-live-wr flip Corki -> Maokai)
  const bb1 = analyzeRecommendationSensitivity(g4, defTeams, ctxAt(g4, defDs));
  assert.equal(bb1.baseline.topChampId, 'Corki');
  assert.equal(bb1.stability, 'SENSITIVE');
  assert.equal(bb1.flipsCount, 2);
  assert.deepEqual(bb1.scenarios.filter((x) => x.changedFromBaseline).map((x) => x.id), ['shallow-depth', 'no-live-wr']);
  assert.match(bb1.plainHeadline, /Corki leads #2 by \+0\.4 utility pts \(not win%\)/i);
  assert.match(bb1.plainHeadline, /flips to Maokai when/i);
  assert.match(bb1.plainHeadline, /shallower search \(2-ply\)/i);
  assert.match(bb1.plainHeadline, /ignoring small-sample live win-rate history/i);
  assert.match(bb1.g5Consequence, /G5 \(HARD\):.*Maokai stays legal.*Corki left open/i);
  assert.match(bb1.sampleUncertainty.label, /4g decided.*Low confidence/i);
  assert.equal(bb1.decisionSnapshot.calibrated, false);
  assert.equal(bb1.decisionSnapshot.plainHeadline, bb1.plainHeadline);

  // Advance BB1 (Corki) + RB1 (Ambessa) -> BB2 is genuinely STABLE (0/6 flips, Maokai margin > 10)
  const g4Bb2 = structuredClone(g4);
  applyDraftAction(g4Bb2, bb1.baseline.topChampId);
  const rb1 = analyzeRecommendationSensitivity(g4Bb2, defTeams, ctxAt(g4Bb2, defDs));
  applyDraftAction(g4Bb2, rb1.baseline.topChampId);
  const bb2 = analyzeRecommendationSensitivity(g4Bb2, defTeams, ctxAt(g4Bb2, defDs));
  assert.equal(bb2.baseline.rootStepLabel, 'BB2');
  assert.equal(bb2.baseline.topChampId, 'Maokai');
  assert.equal(bb2.stability, 'STABLE');
  assert.equal(bb2.flipsCount, 0);
  assert.ok(bb2.baseline.marginOverSecond >= 5);
  assert.match(bb2.plainHeadline, /Maokai stayed #1 across all 6 tested assumptions.*utility pts \(not win%\)/i);

  // Compare Beam (depth=3, λ=0.45, μ=0.35) vs Simple 1-ply (depth=1, λ=0, μ=0) across 3 reproducible seeds
  const rows = [];
  for (const seed of [202612, 42, 777]) {
    const dSeed = buildSyntheticDataset(seed);
    const tMap = new Map(dSeed.teams.map((t) => [t.id, t]));
    const sG4 = simulateFullBo5Script({ teamA: dSeed.teams[0], teamB: dSeed.teams[1], mode: 'hard', stopAfter: 3 });
    for (const target of [0, 6]) {
      const tmp = structuredClone(sG4);
      for (let k = 0; k < target; k++) {
        applyDraftAction(tmp, runFearlessLookahead(tmp, tMap, null, { searchDepth: 1, lambda: 0, mu: 0 }).candidates[0].champId);
      }
      const ctx = ctxAt(tmp, dSeed);
      const beam = runFearlessLookahead(tmp, tMap, ctx, { searchDepth: 3, lambda: 0.45, mu: 0.35 }).candidates[0];
      const simple = runFearlessLookahead(tmp, tMap, ctx, { searchDepth: 1, lambda: 0, mu: 0 }).candidates[0];
      assert.equal(applyDraftAction(structuredClone(tmp), beam.champId).ok, true);
      assert.equal(applyDraftAction(structuredClone(tmp), simple.champId).ok, true);
      rows.push({ seed, step: DRAFT_STEPS[tmp.current.stepIdx].label, beam: beam.champId, simple: simple.champId, same: beam.champId === simple.champId });
    }
  }
  assert.equal(rows.length, 6);
  assert.ok(rows.some((r) => r.same) && rows.some((r) => !r.same), 'Suite must capture both agreement and divergence trade-offs');
});

console.log(`\nALL ${passed} LOOKAHEAD MULTI-PLY TESTS PASSED`);
