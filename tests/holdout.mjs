/**
 * Adversarial Calibration & Grouped Holdout Verification Suite.
 * Tests zero leakage by series AND calendar day, fallback compatibility without dates,
 * Brier/Log Loss edge cases, invalid/missing data coverage, and honest `calibrated: false`.
 */
import assert from 'node:assert/strict';
import {
  sigmoid,
  brierScore,
  logLoss,
  calibrationCurve,
  fitLogisticModel,
  predictLogistic,
  evaluateDraftCalibration,
  evaluateSeriesHoldout
} from '../src/engines/calibration-engine.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

test('brierScore, logLoss, sigmoid & calibrationCurve handle valid and adversarial inputs', () => {
  assert.equal(brierScore([0.8, 0.2], [1, 0]), 0.04);
  assert.equal(brierScore([0.5, 0.5], [1, 0]), 0.25);
  assert.equal(brierScore([], []), null);
  assert.equal(brierScore([0.5], [1, 0]), null);
  assert.equal(brierScore([NaN, 1.5, -0.1], [1, 0, 1]), null);
  assert.equal(brierScore([0.8, NaN, 0.2], [1, 1, 0]), 0.04);

  const ll = logLoss([0.8, 0.2], [1, 0]);
  assert.ok(ll > 0 && ll < 0.25);
  assert.equal(logLoss([0.5, 0.5], [1, 0]), 0.6931);
  assert.equal(logLoss([0, 1], [1, 0]) !== null && Number.isFinite(logLoss([0, 1], [1, 0])), true);
  assert.equal(logLoss([2], [1]), null);
  assert.equal(sigmoid(NaN), 0.5);
  assert.equal(sigmoid(100), sigmoid(20));

  const curve = calibrationCurve([0, 0.5, 1, NaN], [0, 1, 1, 0], 5);
  assert.equal(curve.length, 5);
  assert.equal(curve.reduce((s, b) => s + b.count, 0), 3);
  assert.equal(curve[4].actualRate, 1);
  assert.equal(calibrationCurve([0.5], [1], 0).length, 5);
});

test('fitLogisticModel & predictLogistic drop invalid labels/NaN features safely', () => {
  const dirty = [
    { features: [2, 0, 0, 0, 0, 0], label: 1 },
    { features: [-2, 0, 0, 0, 0, 0], label: 0 },
    { features: [NaN, 0, 0, 0, 0, 0], label: 1 },
    { features: [1, 0, 0, 0, 0, 0], label: 2 },
    null
  ];
  const m = fitLogisticModel(dirty);
  assert.equal(m.trained, true);
  assert.equal(m.sampleCount, 2);
  assert.equal(m.droppedCount, 3);
  assert.ok(predictLogistic(m, [2, 0, 0, 0, 0, 0]) > 0.5);
  assert.ok(predictLogistic(m, [-2, 0, 0, 0, 0, 0]) < 0.5);
  assert.equal(fitLogisticModel([]).trained, false);
});

test('evaluateDraftCalibration preserves index-fallback for original samples without dates or seriesId', () => {
  const plain = Array.from({ length: 40 }, (_, i) => ({
    features: [i % 2 ? 1.8 : -1.8, 0, 0, 0, i % 3 === 0 ? 1 : -1, 0],
    label: i % 2 ? 1 : 0
  }));
  const res = evaluateDraftCalibration(plain, { minSamples: 25 });
  assert.equal(res.splitMode, 'index-fallback');
  assert.equal(res.trainSize, 28);
  assert.equal(res.valSize, 12);
  assert.equal(res.coverage, 1);
  assert.equal(res.calibrated, false);
  assert.equal(res.beatsBaseline, true);
  assert.ok(res.brier < res.baselineBrier && res.logLoss < res.baselineLogLoss);
});

test('Missing/corrupted samples reduce coverage honestly (never hardcoded 1)', () => {
  const mixed = Array.from({ length: 30 }, (_, i) =>
    i % 6 === 0
      ? { features: [NaN, 0, 0, 0, 0, 0], label: 1 }
      : { features: [i % 2 ? 1 : -1, 0, 0, 0, 0, 0], label: i % 2 ? 1 : 0 }
  );
  const res = evaluateDraftCalibration(mixed, { minSamples: 20 });
  assert.equal(res.totalInputSize, 30);
  assert.equal(res.droppedSamples, 5);
  assert.equal(res.sampleSize, 25);
  assert.equal(res.coverage, Number((25 / 30).toFixed(4)));
  assert.equal(res.calibrated, false);
});

test('evaluateSeriesHoldout enforces zero leakage across multi-game series AND overlapping calendar days', () => {
  // Construct 10 days; intentionally put series S4 spanning Day 4 and Day 5 (right at 70% cut!)
  // and shuffle input array order to prove chronological sorting + union-find closure!
  const games = [
    { gameId: 'g1', seriesId: 'S1', date: '2026-02-01T18:00:00Z', x: 2, y: 1 },
    { gameId: 'g2', seriesId: 'S1', date: '2026-02-01T19:00:00Z', x: -2, y: 0 },
    { gameId: 'g3', seriesId: 'S2', date: '2026-02-02T18:00:00Z', x: 1.5, y: 1 },
    { gameId: 'g4', seriesId: 'S2', date: '2026-02-02T19:00:00Z', x: -1.5, y: 0 },
    { gameId: 'g5', seriesId: 'S3', date: '2026-02-03T18:00:00Z', x: 2, y: 1 },
    { gameId: 'g6', seriesId: 'S3', date: '2026-02-03T19:00:00Z', x: -2, y: 0 },
    // Series S4 spans 2026-02-04 -> 2026-02-05, and S5 ALSO plays on 2026-02-05!
    // Atomic closure MUST keep S4 & S5 together on the SAME side of the split!
    { gameId: 'g7', seriesId: 'S4', date: '2026-02-04T23:00:00Z', x: 2, y: 1 },
    { gameId: 'g8', seriesId: 'S4', date: '2026-02-05T01:00:00Z', x: -2, y: 0 },
    { gameId: 'g9', seriesId: 'S5', date: '2026-02-05T18:00:00Z', x: 2, y: 1 },
    { gameId: 'g10', seriesId: 'S5', date: '2026-02-05T19:00:00Z', x: -2, y: 0 },
    { gameId: 'g11', seriesId: 'S6', date: '2026-02-06T18:00:00Z', x: 2, y: 1 },
    { gameId: 'g12', seriesId: 'S6', date: '2026-02-06T19:00:00Z', x: -2, y: 0 },
    { gameId: 'g13', seriesId: 'S7', date: '2026-02-07T18:00:00Z', x: 2, y: 1 },
    { gameId: 'g14', seriesId: 'S7', date: '2026-02-07T19:00:00Z', x: -2, y: 0 }
  ];
  const shuffled = [...games].reverse();

  let seenTrainIds = [];
  let seenValIds = [];
  const res = evaluateSeriesHoldout(
    shuffled,
    (trainGames, valGames) => {
      seenTrainIds = trainGames.map((g) => g.gameId);
      seenValIds = valGames.map((g) => g.gameId);
      const mapFn = (g) => ({ features: [g.x, 0, 0, 0, 0, 0], label: g.y });
      return { train: trainGames.map(mapFn), val: valGames.map(mapFn) };
    },
    { minSamples: 10, trainRatio: 0.7, groupBy: 'series-and-day' }
  );

  assert.equal(res.leakageAudit.ordering, 'timestamp');
  assert.equal(res.leakageAudit.zeroSeriesLeakage, true, `Series leaked: ${res.leakageAudit.sharedSeriesIds}`);
  assert.equal(res.leakageAudit.zeroDayLeakage, true, `Days leaked: ${res.leakageAudit.sharedDays}`);
  assert.equal(seenTrainIds.length + seenValIds.length, 14);
  assert.ok(seenTrainIds.includes('g1') && seenValIds.includes('g14'), 'Must order chronologically earliest->latest');
  assert.equal(res.calibrated, false);
  assert.equal(res.beatsBaseline, true);
  assert.equal(res.deltaBrier, Number((res.brier - res.baselineBrier).toFixed(4)));
  assert.equal(res.brierSkillScore, Number((1 - res.brier / res.baselineBrier).toFixed(4)));
});

test('evaluateSeriesHoldout single-arg buildSamples & single-group rejection', () => {
  const oneSeries = [
    { gameId: 'a1', seriesId: 'ONLY', date: '2026-03-01T10:00:00Z', x: 1, y: 1 },
    { gameId: 'a2', seriesId: 'ONLY', date: '2026-03-01T11:00:00Z', x: -1, y: 0 }
  ];
  const rSingle = evaluateSeriesHoldout(oneSeries, (gs) => gs.map((g) => ({ features: [g.x, 0, 0, 0, 0, 0], label: g.y })), { minSamples: 2 });
  assert.equal(rSingle.valSize, 0);
  assert.equal(rSingle.brier, null);
  assert.equal(rSingle.calibrated, false);

  const many = Array.from({ length: 12 }, (_, i) => ({
    gameId: `m${i}`,
    seriesId: `SER-${Math.floor(i / 2)}`,
    date: `2026-04-0${1 + Math.floor(i / 2)}T12:00:00Z`,
    valid: i !== 5, // exclude 1 invalid game!
    x: i % 2 ? 2 : -2,
    y: i % 2 ? 1 : 0
  }));
  const r1Arg = evaluateSeriesHoldout(many, (gs) => gs.map((g) => ({ features: [g.x, 0, 0, 0, 0, 0], label: g.y })), { minSamples: 8, groupBy: 'series' });
  assert.equal(r1Arg.sampleSize, 11);
  assert.equal(r1Arg.leakageAudit.zeroSeriesLeakage, true);
  assert.equal(r1Arg.coverage, 1);
  const rDefaultParam = evaluateSeriesHoldout(
    many,
    (tr, va = []) => ({ train: tr.map((g) => ({ features: [g.x, 0, 0, 0, 0, 0], label: g.y })), val: va.map((g) => ({ features: [g.x, 0, 0, 0, 0, 0], label: g.y })) }),
    { minSamples: 8, buildMode: 'split' }
  );
  assert.equal(rDefaultParam.sampleSize, 11);
  assert.equal(rDefaultParam.leakageAudit.zeroSeriesLeakage, true);
  assert.throws(() => evaluateSeriesHoldout(many, null), TypeError);
});

test('Adversarial constant-0.5 / noisy labels never falsely report beatsBaseline=true', () => {
  const randomish = Array.from({ length: 32 }, (_, i) => ({
    seriesId: `R-${Math.floor(i / 2)}`,
    day: `2026-05-${String(1 + Math.floor(i / 2)).padStart(2, '0')}`,
    features: [0, 0, 0, 0, 0, 0],
    label: i % 2
  }));
  const res = evaluateDraftCalibration(randomish, { minSamples: 20 });
  assert.equal(res.beatsBaseline, false);
  assert.equal(res.calibrated, false);
  assert.equal(res.leakageAudit.zeroSeriesLeakage, true);
  assert.equal(res.leakageAudit.zeroDayLeakage, true);
});

console.log(`\nALL ${passed} CALIBRATION & HOLDOUT TESTS PASSED`);
