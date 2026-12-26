/**
 * Zero-dependency Node.js CI Regression Suite (v5) for NexusForge engines.
 * Run with: node tests/node-smoke.mjs
 */
import assert from 'node:assert/strict';
import { CHAMPIONS } from '../src/data/champions.js';
import { buildSyntheticDataset } from '../src/data/synthetic-league.js';
import { DRAFT_STEPS, createDraftSeries, applyDraftAction, undoDraftAction, redoDraftAction, lockGameAndAdvance, getLockedChampions, solveRoleAssignment, getDraftRecommendations } from '../src/engines/fearless-engine.js';
import { evaluateDraftMatchup } from '../src/engines/draft-evaluator.js';
import { runFearlessMonteCarlo } from '../src/engines/monte-carlo.js';
import { computeRemainingPoolByRole, swapSeriesSides, simulateFullBo5Script } from '../src/engines/bo5-planner.js';
import { makeGameKey, mergePartialState, parseGridJsonl, parseGridMetaBundle, parseCsv } from '../src/engines/grid-parser.js';
import { buildDatasetFromGridMeta, buildDatasetFromGridFeed, resolveChampId, DATASET_MODES } from '../src/engines/dataset-adapter.js';
import { auditGridFeedHealth } from '../src/engines/grid-validator.js';
import { computeTeamMetrics } from '../src/engines/macro-analytics.js';
import { detectOpponentExploits } from '../src/engines/opponent-exploits.js';
import { computePairSynergies } from '../src/engines/pair-synergy.js';
import { computeMetaShift } from '../src/engines/telemetry-diff.js';
import { adjustedWinRate, betaCredibleInterval, recencyWeight, effectiveSampleSize, estimateWeightedWinRate, buildContextualPrior, metricValue, formatMetric } from '../src/engines/statistical-confidence.js';
import { computeLaneMatchup } from '../src/engines/matchup-engine.js';
import { brierScore, logLoss, calibrationCurve, evaluateDraftCalibration } from '../src/engines/calibration-engine.js';
import { analyzePoolPressure, evaluatePickPoolImpact } from '../src/engines/pool-pressure.js';
import { predictOpponentResponses } from '../src/engines/opponent-response.js';
import { runFearlessLookahead } from '../src/engines/draft-lookahead.js';
import { compareDraftStrategies } from '../src/engines/strategy-comparison.js';
import { createDecisionLog, appendDecision, exportDecisionLogJson, MODEL_VERSION } from '../src/engines/decision-log.js';
import { exportScoutingCsv, exportWarRoomHtml } from '../src/engines/warroom-export.js';
import { generateCoachingBrief } from '../src/engines/byok-coach.js';

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
}

const ds = buildSyntheticDataset(42);
const tMap = new Map(ds.teams.map((t) => [t.id, t]));

await check('Champion registry & provenance', () => {
  assert.ok(CHAMPIONS.length >= 60);
  assert.ok(CHAMPIONS.every((c) => Boolean(c.roleSource)));
  assert.equal(resolveChampId("Kai'Sa"), 'KaiSa');
  assert.equal(resolveChampId("K'Sante"), 'KSante');
});

await check('Draft 20-step + dup + undo/redo + all 4 Fearless modes', () => {
  assert.equal(DRAFT_STEPS.length, 20);
  for (const [mode, expected] of [['standard', 0], ['soft', 5], ['hard', 10], ['ironman', 20]]) {
    const s = createDraftSeries({ mode, bestOf: 5, blueTeamId: ds.teams[0].id, redTeamId: ds.teams[1].id });
    assert.ok(applyDraftAction(s, CHAMPIONS[0].id).ok);
    assert.equal(applyDraftAction(s, CHAMPIONS[0].id).ok, false);
    assert.ok(undoDraftAction(s));
    assert.ok(redoDraftAction(s));
    for (let i = 1; i < 20; i++) assert.ok(applyDraftAction(s, CHAMPIONS[i].id).ok);
    assert.equal(applyDraftAction(s, CHAMPIONS[20].id).ok, false);
    assert.ok(lockGameAndAdvance(s, 'blue').ok);
    assert.equal(getLockedChampions(s, 'blue').size, expected, `mode=${mode}`);
  }
});

await check('Role flex, swap, preview isolation, evaluator', () => {
  assert.equal(Object.keys(solveRoleAssignment(['KSante', 'Sejuani', 'Azir', 'Varus', 'Rell']).assignment).length, 5);
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: ds.teams[0].id, redTeamId: ds.teams[1].id });
  const clone = JSON.parse(JSON.stringify(s));
  applyDraftAction(clone, 'Azir');
  assert.equal(s.current.stepIdx, 0);
  swapSeriesSides(s);
  assert.equal(s.blueTeamId, ds.teams[1].id);
  const ev = evaluateDraftMatchup(['KSante', 'Sejuani', 'Azir', 'Varus', 'Rell'], ['Gnar', 'Maokai', 'Orianna', 'KaiSa', 'Nautilus']);
  assert.ok(Math.abs(ev.blueWinProb + ev.redWinProb - 100) < 0.2);
});

await check('Bayesian smoothing, recency, effectiveN, contextual prior, matchup', () => {
  assert.ok(Math.abs(adjustedWinRate(4, 4, 5, 5) - 9 / 14) < 1e-9);
  assert.equal(adjustedWinRate(NaN, -5, -1, NaN), 0.5);
  assert.equal(estimateWeightedWinRate([]).confidence, 'None');
  assert.ok(Math.abs(recencyWeight(30, 30) - 0.5) < 1e-9);
  assert.ok(Math.abs(effectiveSampleSize([1, 1, 1, 1]) - 4) < 1e-9);
  assert.ok(effectiveSampleSize([1, 0.1, 0.1, 0.1]) < 2);
  const ci = betaCredibleInterval(2, 4, 5, 5);
  assert.ok(ci.low >= 0 && ci.high <= 1);
  const pr = buildContextualPrior([{ gameId: 'a', won: true }, { gameId: 'b', won: false }, { gameId: 'c', won: false }, { gameId: 'd', won: false }], new Set(['a']), 10);
  assert.equal(pr.sampleSize, 3);
  assert.equal(computeLaneMatchup(ds, { role: 'MID', allyChamp: 'Azir', enemyChamp: 'MissingChamp' }).available, false);
  assert.equal(formatMetric(metricValue(null, { available: false })), 'N/A');
});

await check('Pool pressure no double-count, lookahead, response, strategy, decision log', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: ds.teams[0].id, redTeamId: ds.teams[1].id });
  const pp = analyzePoolPressure(s, ds.teams[0]);
  const totalSA = CHAMPIONS.filter((c) => c.metaTier === 'S' || c.metaTier === 'A').length;
  assert.equal(pp.reduce((a, r) => a + r.currentViable, 0), totalSA);
  const imp = evaluatePickPoolImpact(s, ds.teams[0], 'Varus');
  assert.ok(imp.afterPickViable <= imp.currentViable);
  const opp = predictOpponentResponses(s, ds.teams[1], 'blue', 'Azir', 4);
  assert.equal(opp.length, 4);
  const lh = runFearlessLookahead(s, tMap);
  assert.equal(lh.method, 'pruned-beam-search');
  assert.equal(compareDraftStrategies(lh).length, 3);
  const log = createDecisionLog();
  appendDecision(log, { gameNumber: 1, stepLabel: 'BB1', side: 'blue', action: 'ban', champId: 'Azir', champName: 'Azir' });
  assert.equal(JSON.parse(exportDecisionLogJson(log)).model_version, MODEL_VERSION);
  assert.equal(computeRemainingPoolByRole(s).length, 5);
  const sim = simulateFullBo5Script({ teamA: ds.teams[0], teamB: ds.teams[1], mode: 'hard', gamesCount: 5 });
  assert.equal(new Set(sim.completedGames.flatMap((g) => [...g.bluePicks, ...g.redPicks])).size, 50);
});

await check('Monte Carlo seed determinism, conditional termination & calibration', () => {
  const r1 = runFearlessMonteCarlo({ teamA: ds.teams[0], teamB: ds.teams[1], iterations: 500, seed: 2026 });
  const r2 = runFearlessMonteCarlo({ teamA: ds.teams[0], teamB: ds.teams[1], iterations: 500, seed: 2026 });
  assert.deepEqual(r1.outcomeCounts, r2.outcomeCounts);
  assert.equal(Object.values(r1.outcomeCounts).reduce((a, b) => a + b, 0), 500);
  const done = runFearlessMonteCarlo({ teamA: ds.teams[0], teamB: ds.teams[1], iterations: 100, startWinsA: 3, startWinsB: 0 });
  assert.ok(done.reachProbPct.every((p) => p === 0));
  assert.equal(brierScore([0.8, 0.2], [1, 0]), 0.04);
  assert.ok(logLoss([0.8, 0.2], [1, 0]) < 0.25);
  assert.equal(calibrationCurve([0.1, 0.9], [0, 1], 5).length, 5);
  assert.equal(evaluateDraftCalibration([], { minSamples: 25 }).calibrated, false);
});

await check('GRID contract, partial merge, BOM, CSV quotes, metadata-only null semantics', () => {
  assert.equal(makeGameKey('lol', 2885343, 2, 'g1'), 'lol:2885343:2:g1');
  const csvRows = parseCsv('\uFEFFa,b\n"Org, ""Pro""",val');
  assert.equal(csvRows[0].a, 'Org, "Pro"');
  const merged = mergePartialState(
    { valid: true, games: [{ id: 'g1', teams: [{ id: 't1', name: 'C9', score: 0 }] }, { id: 'g2' }] },
    { games: [{ id: 'g1', teams: [{ id: 't1', score: 1 }] }] }
  );
  assert.equal(merged.games.length, 2);
  assert.equal(merged.games[0].teams[0].name, 'C9');
  assert.equal(merged.games[0].teams[0].score, 1);

  const rawFeed = [
    JSON.stringify({ id: 'e1', seriesId: '2885343', sequenceNumber: 1, occurredAt: '2026-01-01T00:00:00Z', events: [{ type: 'grid-started-feed' }] }),
    JSON.stringify({ id: 'e1', seriesId: '2885343', sequenceNumber: 1, occurredAt: '2026-01-01T00:00:00Z', events: [{ type: 'grid-started-feed' }] }),
    JSON.stringify({ id: 'e2', seriesId: '2885343', sequenceNumber: 2, events: [{ type: 'series-!started-game', target: { id: 'x1' } }] }),
    '{truncated',
    JSON.stringify({ id: 'e3', seriesId: '2885343', sequenceNumber: 4, occurredAt: '2026-01-01T00:20:00Z', events: [{ type: 'series-ended-game', includesFullState: true, seriesState: { valid: true, games: [{ id: 'x1', teams: [] }, { id: 'ok1', sequenceNumber: 1, teams: [{ id: 't1', name: 'C9', side: 'blue', won: true, players: [] }, { id: 't2', name: 'TL', side: 'red', won: false, players: [] }] }] } }] }),
    JSON.stringify({ id: 'e4', seriesId: '2885343', sequenceNumber: 1, events: [{ type: 'grid-started-feed' }] }),
    JSON.stringify({ id: 'e5', seriesId: '2885343', sequenceNumber: 2, events: [{ type: 'grid-ended-feed', includesFullState: true, seriesState: { valid: false, games: [] } }] }),
    JSON.stringify({ id: 'e6', seriesId: '2885343', sequenceNumber: 1, events: [{ type: 'grid-started-feed' }] })
  ].join('\n');
  const pf = parseGridJsonl(rawFeed);
  assert.equal(pf.sessionsCount, 3);
  assert.equal(pf.duplicateEnvelopes, 1);
  assert.equal(pf.truncatedLines, 1);
  assert.equal(pf.sequenceGaps, 1);
  assert.equal(pf.rollbacksDetected, 1);
  assert.equal(pf.invalidSessionsFiltered, 1);
  assert.equal(pf.unknownSessionsFiltered, 1);
  assert.equal(pf.validGames.length, 1);
  assert.equal(auditGridFeedHealth(pf).mode, 'INCOMPLETE FEED');
  assert.equal(buildDatasetFromGridFeed(pf).protectedData, true);

  const gCsv = '\uFEFFtitle,series_id,game_id,game_number,patch,team1_id,team1_name,team2_id,team2_name,team1_side,team2_side,winner_team_id,session_valid\nlol,1,g1,1,26.1,t1,C9,t2,TL,blue,red,t1,true\nlol,2,g2,1,26.1,t1,C9,t2,TL,blue,red,t2,false\nlol,3,g3,1,26.1,t1,C9,t2,TL,blue,red,,maybe';
  const rCsv = 'title,series_id,game_id,team_id,player_id,player_name,character_name\nlol,1,g1,t1,p1,Mid,Azir';
  const meta = buildDatasetFromGridMeta({ gamesRows: parseCsv(gCsv), rosterRows: parseCsv(rCsv) });
  assert.equal(meta.modeLabel, DATASET_MODES.METADATA_ONLY);
  assert.equal(meta.protectedData, true);
  assert.equal(meta.games.length, 1);
  assert.equal(meta.diagnostics.invalidSessionsFiltered, 1);
  assert.equal(meta.diagnostics.unknownValidityFiltered, 1);
  const m1 = computeTeamMetrics(meta, 't1');
  assert.equal(m1.avgGd15, null);
  assert.equal(m1.firstDrakePct, null);
  assert.equal(m1.baronConvPct, null);
  assert.equal(parseGridMetaBundle({ gamesCsv: gCsv, rostersCsv: rCsv }).lolGamesValid, 1);
  assert.equal(computeMetaShift(meta, '26.1', '26.2').available, false);
  assert.ok(Array.isArray(computePairSynergies(meta).botDuos));
  assert.ok(Array.isArray(detectOpponentExploits(meta, 't1', m1)));
  const html = exportWarRoomHtml({ teamA: meta.teams[0], teamB: meta.teams[1], metricsA: m1, metricsB: computeTeamMetrics(meta, 't2'), mc: null, draftSeries: createDraftSeries({ blueTeamId: 't1', redTeamId: 't2' }), datasetMode: meta.modeLabel });
  assert.ok(!html.includes('+null') && !html.includes('null%') && html.includes('N/A'));
  assert.ok(exportScoutingCsv('C9', m1, meta.modeLabel).includes('"N/A"'));
});

await check('Privacy guard blocks external BYOK on protected GRID data', async () => {
  const mA = computeTeamMetrics(ds, ds.teams[0].id);
  const mB = computeTeamMetrics(ds, ds.teams[1].id);
  const brief = await generateCoachingBrief({ teamA: ds.teams[0], teamB: ds.teams[1], metricsA: mA, metricsB: mB, mc: null, draftMode: 'hard', protectedData: true });
  assert.equal(brief.mode, 'local-privacy-guard');
  assert.ok(getDraftRecommendations(createDraftSeries({ blueTeamId: ds.teams[0].id, redTeamId: ds.teams[1].id }), tMap, 6, { allyMetrics: mA, oppMetrics: mB }).recs.length === 6);
});

console.log(`ALL ${passed} NEXUSFORGE v5 NODE SMOKE GROUPS PASSED`);
