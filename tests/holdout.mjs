/**
 * Adversarial Calibration & Grouped Holdout Verification Suite.
 * Tests zero leakage by series AND calendar day, fallback compatibility without dates,
 * Brier/Log Loss edge cases, invalid/missing data coverage, and honest `calibrated: false`.
 */
import assert from 'node:assert/strict';
import {
  sigmoid,
  brierScore,
  brierScoreRaw,
  logLoss,
  logLossRaw,
  calibrationCurve,
  fitLogisticModel,
  predictLogistic,
  evaluateDraftCalibration,
  evaluateSeriesHoldout
} from '../src/engines/calibration-engine.js';
import { buildCalibrationSamples, auditDraftHistory } from '../src/engines/history-audit.js';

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
  assert.equal(res.deltaBrier, Number(res.rawMetrics.deltaBrier.toFixed(4)));
  assert.ok(Math.abs(res.rawMetrics.deltaBrier - (res.rawMetrics.brier - res.rawMetrics.baselineBrier)) < 1e-15);
  assert.equal(res.brierSkillScore, Number(res.rawMetrics.brierSkillScore.toFixed(4)));
  assert.ok(Math.abs(res.rawMetrics.brierSkillScore - (1 - res.rawMetrics.brier / res.rawMetrics.baselineBrier)) < 1e-15);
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

test('Fixed cutoffTs: adding future games or flipping future outcomes never alters prior weights, metrics, or predictions', () => {
  const mkGame = (id, sid, day, x, y) => ({ gameId: id, seriesId: sid, date: `2026-06-${String(day).padStart(2, '0')}T18:00:00Z`, x, y });
  const base = [
    mkGame('g1', 'S1', 1, 2, 1), mkGame('g2', 'S1', 1, -2, 0),
    mkGame('g3', 'S2', 2, 1.5, 1), mkGame('g4', 'S2', 2, -1.5, 0),
    mkGame('g5', 'S3', 3, 2, 1), mkGame('g6', 'S3', 3, -2, 0),
    mkGame('g7', 'S4', 4, 2, 1), mkGame('g8', 'S4', 4, -2, 0),
    mkGame('g9', 'S5', 5, 2, 1), mkGame('g10', 'S5', 5, -2, 0)
  ];
  const cutoff = Date.parse('2026-06-03T23:59:59Z');
  const buildFn = (tr, va) => ({
    train: tr.map((g) => ({ features: [g.x, 0, 0, 0, 0, 0], label: g.y })),
    val: va.map((g) => ({ features: [g.x, 0, 0, 0, 0, 0], label: g.y }))
  });
  const rBase = evaluateSeriesHoldout(base, buildFn, { minSamples: 8, cutoffTs: cutoff });
  const predBase = [2, -2, 1.5].map((x) => predictLogistic(rBase.model, [x, 0, 0, 0, 0, 0]));

  // Flip outcomes after cutoff AND append future games (Days 10-12)
  const mutated = [
    ...base.slice(0, 6),
    mkGame('g7', 'S4', 4, 2, 0), mkGame('g8', 'S4', 4, -2, 1),
    mkGame('g9', 'S5', 5, 2, 0), mkGame('g10', 'S5', 5, -2, 1),
    mkGame('g11', 'S6', 10, 0.5, 0), mkGame('g12', 'S7', 11, -0.5, 1), mkGame('g13', 'S8', 12, 3, 0)
  ];
  const rFuture = evaluateSeriesHoldout(mutated, buildFn, { minSamples: 8, cutoffTs: cutoff });
  const predFuture = [2, -2, 1.5].map((x) => predictLogistic(rFuture.model, [x, 0, 0, 0, 0, 0]));

  assert.deepEqual(rFuture.model.weights, rBase.model.weights, 'Future data must NEVER alter trained weights');
  assert.equal(rFuture.model.bias, rBase.model.bias, 'Future data must NEVER alter trained bias');
  assert.equal(rFuture.priorRate, rBase.priorRate, 'Future data must NEVER alter train priorRate');
  assert.deepEqual(predFuture, predBase, 'Future data must NEVER alter prior predictions');
  assert.equal(rFuture.trainGamesCount, 6);
  assert.equal(rFuture.valGamesCount, 7);

  // Cutoff straddling a multi-day series block must withhold scores cleanly
  const straddle = [...base.slice(0, 4), mkGame('sA', 'SPAN', 3, 2, 1), mkGame('sB', 'SPAN', 4, -2, 0), mkGame('g9', 'S5', 5, 2, 1)];
  const rStrad = evaluateSeriesHoldout(straddle, buildFn, { minSamples: 6, cutoffTs: cutoff });
  assert.equal(rStrad.brier, null);
  assert.match(rStrad.reason, /straddles/i);

  // Chronological inversion: series spanning Day 1 -> Day 5 sorted before Day 2 series -> withheld
  const inverted = [
    mkGame('i1', 'SPAN', 1, 2, 1), mkGame('i2', 'SPAN', 5, -2, 0),
    mkGame('i3', 'S2', 2, 1.5, 1), mkGame('i4', 'S2', 2, -1.5, 0),
    mkGame('i5', 'S3', 6, 2, 1), mkGame('i6', 'S3', 6, -2, 0)
  ];
  const rInv = evaluateSeriesHoldout(inverted, buildFn, { minSamples: 4, trainRatio: 0.35 });
  assert.equal(rInv.leakageAudit.chronologicalOrderValid, false);
  assert.equal(rInv.brier, null);
  assert.equal(rInv.calibrated, false);
});

test('Mixed undated games excluded from chronological val split, naive train-prior baseline, date ties & empty N/A', () => {
  // 1) Mixed dated + undated -> undated MUST NOT land in val; coverage drops honestly
  const mixed = [
    ...Array.from({ length: 12 }, (_, i) => ({
      gameId: `d${i}`, seriesId: `DS-${Math.floor(i / 2)}`,
      date: `2026-07-${String(1 + Math.floor(i / 2)).padStart(2, '0')}T12:00:00Z`,
      x: i % 2 ? 2 : -2, y: i % 2 ? 1 : 0
    })),
    { gameId: 'u1', seriesId: 'UNDATED-1', date: null, x: 1, y: 1 },
    { gameId: 'u2', seriesId: 'UNDATED-2', date: '', x: -1, y: 0 }
  ];
  const rMixed = evaluateSeriesHoldout(
    mixed,
    (tr, va) => ({
      train: tr.map((g) => ({ features: [g.x, 0, 0, 0, 0, 0], label: g.y })),
      val: va.map((g) => ({ features: [g.x, 0, 0, 0, 0, 0], label: g.y }))
    }),
    { minSamples: 10 }
  );
  assert.equal(rMixed.leakageAudit.undatedExcluded, 2);
  assert.equal(rMixed.totalInputSize, 14);
  assert.equal(rMixed.sampleSize, 12);
  assert.equal(rMixed.coverage, Number((12 / 14).toFixed(4)));
  assert.equal(rMixed.leakageAudit.chronologicalOrderValid, true);

  // 2) Skewed class prevalence (90% wins): train-prior baseline is stricter than 0.50 coin flip
  const skewed = Array.from({ length: 40 }, (_, i) => ({
    seriesId: `SK-${Math.floor(i / 2)}`,
    day: `2026-08-${String(1 + Math.floor(i / 2)).padStart(2, '0')}`,
    features: [0, 0, 0, 0, 0, 0],
    label: i % 10 === 0 ? 0 : 1
  }));
  const rSkew = evaluateDraftCalibration(skewed, { minSamples: 20 });
  assert.ok(rSkew.priorRate >= 0.85 && rSkew.priorRate <= 0.95);
  assert.ok(rSkew.priorBaselineBrier < rSkew.baselineBrier, 'Train prior baseline must beat 0.50 on 90% skewed labels');
  assert.equal(rSkew.beatsPriorBaseline, false);
  assert.equal(rSkew.calibrated, false);

  // 3) Empty & undated history-audit datasets return N/A (never claim dated or calibrated)
  const rEmpty = auditDraftHistory({ games: [] });
  assert.equal(rEmpty.brier, null);
  assert.equal(rEmpty.calibrated, false);
  assert.match(rEmpty.reason, /N\/A/i);
  const rUndated = auditDraftHistory({ games: [{ ageDays: NaN, winnerSide: 'blue', bluePicks: [], redPicks: [] }] });
  assert.equal(rUndated.brier, null);
  assert.match(rUndated.reason, /No reliable chronology/i);

  // 4) Date ties in buildCalibrationSamples + appending future game / flipping future outcome
  const mkG = (ageDays, blueTeamId, redTeamId, winnerSide) => ({
    ageDays, valid: true, blueTeamId, redTeamId, winnerSide,
    bluePicks: [{ champId: 'Azir' }], redPicks: [{ champId: 'Ahri' }]
  });
  const baseDs = { games: [
    mkG(10, 'A', 'B', 'blue'),
    mkG(5, 'A', 'B', 'red'),
    mkG(5, 'B', 'A', 'blue') // same-day tie
  ] };
  const sBase = buildCalibrationSamples(baseDs);
  const sTieFlip = buildCalibrationSamples({ games: [
    mkG(10, 'A', 'B', 'blue'),
    mkG(5, 'A', 'B', 'red'),
    mkG(5, 'B', 'A', 'red') // flip tied same-day game #2
  ] });
  assert.deepEqual(sTieFlip[1].features, sBase[1].features, 'Same-day tie outcome must not affect sibling features');
  const sFutureAdded = buildCalibrationSamples({ games: [
    ...baseDs.games,
    mkG(1, 'A', 'B', 'red') // future game appended
  ] });
  assert.deepEqual(sFutureAdded.slice(0, 3), sBase, 'Appending future game must leave earlier samples identical');
});

test('Full-precision scoring: 1/3 prior, extreme classes, true ties & sub-0.0001 margin separation', () => {
  // 1) Independent full-precision reference for exact 1/3 train prior
  const train3 = [
    { features: [0, 0, 0, 0, 0, 0], label: 1 },
    { features: [0, 0, 0, 0, 0, 0], label: 0 },
    { features: [0, 0, 0, 0, 0, 0], label: 0 }
  ];
  const val3 = [
    { features: [0, 0, 0, 0, 0, 0], label: 1 },
    { features: [0, 0, 0, 0, 0, 0], label: 0 },
    { features: [0, 0, 0, 0, 0, 0], label: 0 }
  ];
  const rThird = evaluateSeriesHoldout(
    [
      ...train3.map((s, i) => ({ gameId: `t${i}`, seriesId: 'TR', date: '2026-09-01T12:00:00Z', s })),
      ...val3.map((s, i) => ({ gameId: `v${i}`, seriesId: 'VA', date: '2026-09-02T12:00:00Z', s }))
    ],
    (tr, va) => ({ train: tr.map((g) => g.s), val: va.map((g) => g.s) }),
    { minSamples: 4, cutoffTs: Date.parse('2026-09-01T23:59:59Z') }
  );
  const pRef = 1 / 3;
  const bRef = ((pRef - 1) ** 2 + 2 * (pRef ** 2)) / 3;
  const llRef = -(Math.log(pRef) + 2 * Math.log(1 - pRef)) / 3;
  const bRoundedBad = ((0.3333 - 1) ** 2 + 2 * (0.3333 ** 2)) / 3;
  const exactExpectedDiff = (1 / 3 - 0.3333) ** 2; // 1.111111e-9 on matched 1/3 validation!
  assert.ok(Math.abs(rThird.rawMetrics.priorRate - pRef) < 1e-15, 'priorRate must stay unrounded before scoring');
  assert.ok(Math.abs(rThird.rawMetrics.priorBaselineBrier - bRef) < 1e-15, 'priorBaselineBrier must match full-precision 2/9');
  assert.ok(Math.abs(rThird.rawMetrics.priorBaselineLogLoss - llRef) < 1e-15, 'priorBaselineLogLoss must match full-precision reference');
  assert.ok(Math.abs((bRoundedBad - rThird.rawMetrics.priorBaselineBrier) - exactExpectedDiff) < 1e-15, 'Exact Brier diff at 1/3 val vs rounded 0.3333 must equal (1/3 - 0.3333)^2 ≈ 1.111111e-9');
  // Second validation set with DIFFERENT prevalence (2/3: [1, 1, 0]) -> first-order O(delta) shift ≈ 2.2222e-5!
  const valTwoThirds = [
    { features: [0, 0, 0, 0, 0, 0], label: 1 },
    { features: [0, 0, 0, 0, 0, 0], label: 1 },
    { features: [0, 0, 0, 0, 0, 0], label: 0 }
  ];
  const rTwoThirds = evaluateSeriesHoldout(
    [
      ...train3.map((s, i) => ({ gameId: `t${i}`, seriesId: 'TR', date: '2026-09-01T12:00:00Z', s })),
      ...valTwoThirds.map((s, i) => ({ gameId: `w${i}`, seriesId: 'VA2', date: '2026-09-02T12:00:00Z', s }))
    ],
    (tr, va) => ({ train: tr.map((g) => g.s), val: va.map((g) => g.s) }),
    { minSamples: 4, cutoffTs: Date.parse('2026-09-01T23:59:59Z') }
  );
  const bRef23 = (2 * ((pRef - 1) ** 2) + (pRef ** 2)) / 3;
  const llRef23 = -(2 * Math.log(pRef) + Math.log(1 - pRef)) / 3;
  const bBad23 = (2 * ((0.3333 - 1) ** 2) + (0.3333 ** 2)) / 3;
  assert.ok(Math.abs(rTwoThirds.rawMetrics.priorBaselineBrier - bRef23) < 1e-15);
  assert.ok(Math.abs(rTwoThirds.rawMetrics.priorBaselineLogLoss - llRef23) < 1e-15);
  assert.ok(Math.abs((bBad23 - rTwoThirds.rawMetrics.priorBaselineBrier) - (2 * (0.3333 - pRef) * (pRef - 2 / 3) + exactExpectedDiff)) < 1e-15);
  assert.ok(Math.abs(bBad23 - rTwoThirds.rawMetrics.priorBaselineBrier) > 2e-5, 'On 2/3 validation set, pre-rounding 1/3 shifts Brier by > 2e-5');
  assert.equal(rThird.priorRate, 0.3333, 'Display priorRate stays rounded to 4 decimals');

  // 2) Extreme probabilities (1e-7 vs 1e-8 and 0.99996 vs 1) preserved in raw helpers
  assert.ok(logLossRaw([1e-7], [1]) < logLossRaw([1e-8], [1]), 'logLossRaw must distinguish 1e-7 from 1e-8');
  assert.ok(brierScoreRaw([0.99996], [1]) > 0 && brierScoreRaw([0.99996], [1]) < 1e-8);
  assert.equal(brierScore([0.99996], [1]), 0, 'Display rounding collapses tiny residual while raw keeps exact value');
  assert.ok(logLossRaw([1 / 100000], [1]) < logLossRaw([0], [1]));

  // 3) True exact tie (zero signal, p === 0.5)
  const rTie = evaluateDraftCalibration(
    Array.from({ length: 20 }, (_, i) => ({
      seriesId: `TIE-${Math.floor(i / 2)}`,
      day: `2026-10-${String(1 + Math.floor(i / 2)).padStart(2, '0')}`,
      features: [0, 0, 0, 0, 0, 0],
      label: i % 2
    })),
    { minSamples: 10 }
  );
  assert.equal(rTie.comparisonStatus, 'tie');
  assert.equal(rTie.strictlyBeatsBaseline, false);
  assert.equal(rTie.beatsBaseline, false);
  assert.equal(rTie.calibrated, false);

  // 4) Real difference < 0.0001: display rounds to equal 0.25/0.6931, raw sees gain, beatsBaseline stays FALSE!
  const tiny = evaluateSeriesHoldout(
    [
      ...Array.from({ length: 10 }, (_, i) => ({ gameId: `a${i}`, seriesId: `A${i}`, date: `2026-11-${String(1 + i).padStart(2, '0')}T12:00:00Z`, x: i % 2 ? 0.0005 : -0.0005, y: i % 2 })),
      ...Array.from({ length: 10 }, (_, i) => ({ gameId: `b${i}`, seriesId: `B${i}`, date: `2026-11-${String(11 + i).padStart(2, '0')}T12:00:00Z`, x: i % 2 ? 0.0005 : -0.0005, y: i % 2 }))
    ],
    (tr, va) => ({
      train: tr.map((g) => ({ features: [g.x, 0, 0, 0, 0, 0], label: g.y })),
      val: va.map((g) => ({ features: [g.x, 0, 0, 0, 0, 0], label: g.y }))
    }),
    { minSamples: 10 }
  );
  assert.equal(tiny.brier, tiny.baselineBrier, 'Display 4-decimal Brier rounds tiny gain to equality');
  assert.ok(tiny.rawMetrics.deltaBrier < 0 && Math.abs(tiny.rawMetrics.deltaBrier) < 0.0001, `Expected sub-0.0001 gain, got ${tiny.rawMetrics.deltaBrier}`);
  assert.equal(tiny.strictlyBeatsBaseline, true, 'Full-precision comparison detects genuine tiny gain');
  assert.equal(tiny.beatsBaseline, false, 'Must NEVER claim advantage for sub-0.001 difference');
  assert.equal(tiny.comparisonStatus, 'negligible-difference');
  assert.match(tiny.label, /do not treat as advantage/i);
  assert.equal(tiny.calibrated, false);
});

console.log(`\nALL ${passed} CALIBRATION & HOLDOUT TESTS PASSED`);
