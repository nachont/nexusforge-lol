/**
 * Regularized Logistic Regression, Calibration & Leak-Free Grouped Holdout Engine (v6).
 *
 * Key guarantees:
 *  - Chronological atomic grouping by `seriesId` AND/OR calendar day (`YYYY-MM-DD`) so no
 *    series or match day ever leaks across train/validation splits.
 *  - Supports leak-free feature construction via `evaluateSeriesHoldout(games, buildSamples, options)`.
 *  - Backward-compatible `evaluateDraftCalibration(samples, options)` with clean index-split
 *    fallback when samples carry neither dates nor series IDs.
 *  - Strict numeric & label validation in `brierScore`, `logLoss`, `calibrationCurve`, and `fitLogisticModel`.
 *  - Honest reporting: `calibrated` stays `false` until validated externally on independent real history;
 *    `beatsBaseline` reports strictly whether the model beat constant 0.50 on the holdout.
 */

const FEATURE_NAMES = [
  'teamRatingDiff',
  'comfortDiff',
  'roleStrengthDiff',
  'synergyDiff',
  'sideBlue',
  'dmgBalanceDiff'
];

export function sigmoid(z) {
  if (!Number.isFinite(z)) return 0.5;
  const clamped = Math.max(-20, Math.min(20, z));
  return 1 / (1 + Math.exp(-clamped));
}

function isValidPair(p, y) {
  return Number.isFinite(p) && p >= 0 && p <= 1 && (y === 0 || y === 1);
}

function filterValidPairs(preds, labels) {
  if (!Array.isArray(preds) || !Array.isArray(labels) || preds.length !== labels.length) {
    return null;
  }
  const cleanP = [];
  const cleanY = [];
  for (let i = 0; i < preds.length; i++) {
    if (isValidPair(preds[i], labels[i])) {
      cleanP.push(preds[i]);
      cleanY.push(labels[i]);
    }
  }
  return { preds: cleanP, labels: cleanY, dropped: preds.length - cleanP.length };
}

export function brierScore(preds, labels) {
  const clean = filterValidPairs(preds, labels);
  if (!clean || !clean.preds.length) return null;
  let sum = 0;
  for (let i = 0; i < clean.preds.length; i++) {
    const d = clean.preds[i] - clean.labels[i];
    sum += d * d;
  }
  return Number((sum / clean.preds.length).toFixed(4));
}

export function logLoss(preds, labels) {
  const clean = filterValidPairs(preds, labels);
  if (!clean || !clean.preds.length) return null;
  const eps = 1e-6;
  let sum = 0;
  for (let i = 0; i < clean.preds.length; i++) {
    const p = Math.max(eps, Math.min(1 - eps, clean.preds[i]));
    sum += -(clean.labels[i] * Math.log(p) + (1 - clean.labels[i]) * Math.log(1 - p));
  }
  return Number((sum / clean.preds.length).toFixed(4));
}

export function calibrationCurve(preds, labels, bins = 5) {
  const binCount = Number.isInteger(bins) && bins >= 1 ? Math.min(20, bins) : 5;
  const buckets = Array.from({ length: binCount }, (_, i) => ({
    range: `${Math.round((i / binCount) * 100)}–${Math.round(((i + 1) / binCount) * 100)}%`,
    count: 0, sumPred: 0, sumActual: 0
  }));
  const clean = filterValidPairs(preds, labels);
  if (clean) {
    for (let i = 0; i < clean.preds.length; i++) {
      const idx = Math.min(binCount - 1, Math.max(0, Math.floor(clean.preds[i] * binCount)));
      buckets[idx].count++;
      buckets[idx].sumPred += clean.preds[i];
      buckets[idx].sumActual += clean.labels[i];
    }
  }
  return buckets.map((b) => ({
    range: b.range,
    count: b.count,
    avgPredicted: b.count ? Number((b.sumPred / b.count).toFixed(3)) : null,
    actualRate: b.count ? Number((b.sumActual / b.count).toFixed(3)) : null
  }));
}

function normalizeSample(s) {
  if (!s || (s.label !== 0 && s.label !== 1) || !Array.isArray(s.features)) return null;
  const d = FEATURE_NAMES.length;
  const feats = new Array(d);
  for (let j = 0; j < d; j++) {
    const v = s.features[j] ?? 0;
    if (!Number.isFinite(v)) return null;
    feats[j] = v;
  }
  return { ...s, features: feats };
}

/**
 * Train L2-regularized logistic regression via batch gradient descent.
 * Expects samples: [{ features: number[6], label: 0|1 }].
 */
export function fitLogisticModel(samples, { l2 = 1.2, lr = 0.08, epochs = 180 } = {}) {
  const d = FEATURE_NAMES.length;
  const weights = new Array(d).fill(0);
  let bias = 0;
  const clean = Array.isArray(samples) ? samples.map(normalizeSample).filter(Boolean) : [];
  if (!clean.length) {
    return { weights, bias, featureNames: FEATURE_NAMES, trained: false, sampleCount: 0, droppedCount: Array.isArray(samples) ? samples.length : 0 };
  }

  const safeL2 = Number.isFinite(l2) && l2 >= 0 ? l2 : 1.2;
  const safeLr = Number.isFinite(lr) && lr > 0 ? Math.min(2, lr) : 0.08;
  const safeEpochs = Number.isInteger(epochs) && epochs > 0 ? Math.min(5000, epochs) : 180;
  const n = clean.length;

  for (let ep = 0; ep < safeEpochs; ep++) {
    const grad = new Array(d).fill(0);
    let gBias = 0;
    for (const s of clean) {
      let z = bias;
      for (let j = 0; j < d; j++) z += weights[j] * s.features[j];
      const err = sigmoid(z) - s.label;
      for (let j = 0; j < d; j++) grad[j] += err * s.features[j];
      gBias += err;
    }
    for (let j = 0; j < d; j++) {
      weights[j] -= safeLr * ((grad[j] / n) + (safeL2 * weights[j]) / n);
    }
    bias -= safeLr * (gBias / n);
  }
  return { weights, bias, featureNames: FEATURE_NAMES, trained: true, sampleCount: n, droppedCount: samples.length - n };
}

export function predictLogistic(model, features) {
  let z = Number.isFinite(model?.bias) ? model.bias : 0;
  const ws = model?.weights || [];
  for (let j = 0; j < ws.length; j++) {
    const fv = Array.isArray(features) && Number.isFinite(features[j]) ? features[j] : 0;
    z += (Number.isFinite(ws[j]) ? ws[j] : 0) * fv;
  }
  return sigmoid(z);
}

function parseTimestampMs(item) {
  if (!item || typeof item !== 'object') return null;
  const raw = item.timestamp ?? item.occurredAt ?? item.startedAt ?? item.date ?? item.day;
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : null;
}

function extractDayKey(item) {
  if (!item || typeof item !== 'object') return null;
  if (typeof item.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.day.trim())) return item.day.trim();
  const ts = parseTimestampMs(item);
  if (ts === null) return null;
  return new Date(ts).toISOString().slice(0, 10);
}

function extractSeriesKey(item) {
  if (!item || typeof item !== 'object') return null;
  const raw = item.seriesId ?? item.series_id ?? item.matchId;
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  return String(raw).trim();
}

/**
 * Partition records into atomic chronological blocks so neither `seriesId` nor calendar `day`
 * ever crosses the train/validation boundary (union-find closure for overlapping series & days).
 */
function buildAtomicChronologicalBlocks(items, groupBy = 'series-and-day') {
  const n = items.length;
  const annotated = items.map((item, idx) => ({
    item,
    idx,
    ts: parseTimestampMs(item),
    seriesKey: extractSeriesKey(item),
    dayKey: extractDayKey(item)
  }));

  const hasAnyTs = annotated.some((a) => a.ts !== null);
  const hasAnySeries = annotated.some((a) => a.seriesKey !== null);
  const hasAnyDay = annotated.some((a) => a.dayKey !== null);

  if (!hasAnySeries && !hasAnyDay) {
    return {
      blocks: annotated.map((a) => [a]),
      ordering: hasAnyTs ? 'timestamp' : 'fallback-index',
      hasGrouping: false
    };
  }

  // Union-find across indices sharing same seriesId and/or same calendar day
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const unite = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const useSeries = groupBy === 'series' || groupBy === 'series-and-day';
  const useDay = groupBy === 'day' || groupBy === 'series-and-day';

  const seenSeries = new Map();
  const seenDay = new Map();
  for (let i = 0; i < n; i++) {
    const a = annotated[i];
    if (useSeries && a.seriesKey !== null) {
      if (seenSeries.has(a.seriesKey)) unite(i, seenSeries.get(a.seriesKey));
      else seenSeries.set(a.seriesKey, i);
    }
    if (useDay && a.dayKey !== null) {
      if (seenDay.has(a.dayKey)) unite(i, seenDay.get(a.dayKey));
      else seenDay.set(a.dayKey, i);
    }
  }

  const groupMap = new Map();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    if (!groupMap.has(root)) groupMap.set(root, []);
    groupMap.get(root).push(annotated[i]);
  }

  const blocks = [...groupMap.values()].map((members) => {
    members.sort((a, b) => {
      if (a.ts !== null && b.ts !== null && a.ts !== b.ts) return a.ts - b.ts;
      return a.idx - b.idx;
    });
    const tsValues = members.map((m) => m.ts).filter((t) => t !== null);
    return {
      members,
      earliestTs: tsValues.length ? Math.min(...tsValues) : null,
      earliestIdx: Math.min(...members.map((m) => m.idx))
    };
  });

  // Strict chronological ordering by earliest timestamp (falling back to original array order).
  blocks.sort((a, b) => {
    if (a.earliestTs !== null && b.earliestTs !== null && a.earliestTs !== b.earliestTs) {
      return a.earliestTs - b.earliestTs;
    }
    if (a.earliestTs !== null && b.earliestTs === null) return -1;
    if (a.earliestTs === null && b.earliestTs !== null) return 1;
    return a.earliestIdx - b.earliestIdx;
  });

  return {
    blocks: blocks.map((b) => b.members),
    ordering: hasAnyTs ? 'timestamp' : 'fallback-index',
    hasGrouping: true
  };
}

function chooseBlockSplit(blocks, trainRatio = 0.7) {
  if (blocks.length < 2) return null;
  const total = blocks.reduce((sum, b) => sum + b.length, 0);
  const target = total * Math.max(0.1, Math.min(0.9, trainRatio));
  let cum = 0;
  let bestCut = 1;
  let bestDist = Infinity;
  for (let cut = 1; cut < blocks.length; cut++) {
    cum += blocks[cut - 1].length;
    const dist = Math.abs(cum - target);
    if (dist < bestDist) {
      bestDist = dist;
      bestCut = cut;
    }
  }
  return bestCut;
}

function computeLeakageAudit(trainItems, valItems, ordering, groupsTrain, groupsVal) {
  const trainSeries = new Set(trainItems.map(extractSeriesKey).filter(Boolean));
  const valSeries = new Set(valItems.map(extractSeriesKey).filter(Boolean));
  const sharedSeriesIds = [...trainSeries].filter((id) => valSeries.has(id)).sort();

  const trainDays = new Set(trainItems.map(extractDayKey).filter(Boolean));
  const valDays = new Set(valItems.map(extractDayKey).filter(Boolean));
  const sharedDays = [...trainDays].filter((d) => valDays.has(d)).sort();

  return {
    ordering,
    groupsTrain,
    groupsVal,
    sharedSeriesIds,
    sharedDays,
    zeroSeriesLeakage: sharedSeriesIds.length === 0,
    zeroDayLeakage: sharedDays.length === 0
  };
}

function scoreHoldout(trainSamples, valSamples, { totalInputCount, splitMode, leakageAudit, minSamples, reasonPrefix = '' }) {
  const cleanTrain = trainSamples.map(normalizeSample).filter(Boolean);
  const cleanVal = valSamples.map(normalizeSample).filter(Boolean);
  const validTotal = cleanTrain.length + cleanVal.length;
  const coverage = totalInputCount > 0 ? Number((validTotal / totalInputCount).toFixed(4)) : 0;

  if (validTotal < minSamples || !cleanTrain.length || !cleanVal.length) {
    return {
      calibrated: false,
      beatsBaseline: false,
      splitMode,
      label: 'Estimated Draft Advantage — Experimental simulation (not a validated match prediction)',
      sampleSize: validTotal,
      totalInputSize: totalInputCount,
      droppedSamples: Math.max(0, totalInputCount - validTotal),
      trainSize: cleanTrain.length,
      valSize: cleanVal.length,
      coverage,
      brier: null,
      logLoss: null,
      baselineBrier: null,
      baselineLogLoss: null,
      deltaBrier: null,
      deltaLogLoss: null,
      brierSkillScore: null,
      curve: [],
      model: fitLogisticModel([]),
      leakageAudit,
      reason: reasonPrefix || `Need >= ${minSamples} valid samples with non-empty grouped train/val splits (found ${validTotal}, train=${cleanTrain.length}, val=${cleanVal.length}).`
    };
  }

  const model = fitLogisticModel(cleanTrain);
  const preds = cleanVal.map((s) => predictLogistic(model, s.features));
  const labels = cleanVal.map((s) => s.label);
  const basePreds = cleanVal.map(() => 0.5);

  const mBrier = brierScore(preds, labels);
  const bBrier = brierScore(basePreds, labels);
  const mLog = logLoss(preds, labels);
  const bLog = logLoss(basePreds, labels);
  const beatsBaseline = mBrier !== null && bBrier !== null && mLog !== null && bLog !== null && mBrier < bBrier && mLog < bLog;
  const deltaBrier = (mBrier !== null && bBrier !== null) ? Number((mBrier - bBrier).toFixed(4)) : null;
  const deltaLogLoss = (mLog !== null && bLog !== null) ? Number((mLog - bLog).toFixed(4)) : null;
  const brierSkillScore = (mBrier !== null && bBrier !== null && bBrier > 0) ? Number((1 - mBrier / bBrier).toFixed(4)) : null;

  return {
    calibrated: false,
    beatsBaseline,
    splitMode,
    label: beatsBaseline
      ? 'Experimental logistic fit beat 50% on this holdout only'
      : 'Experimental model (did not beat 50% baseline out-of-sample — treat as heuristic)',
    sampleSize: validTotal,
    totalInputSize: totalInputCount,
    droppedSamples: Math.max(0, totalInputCount - validTotal),
    trainSize: cleanTrain.length,
    valSize: cleanVal.length,
    coverage,
    brier: mBrier,
    logLoss: mLog,
    baselineBrier: bBrier,
    baselineLogLoss: bLog,
    deltaBrier,
    deltaLogLoss,
    brierSkillScore,
    curve: calibrationCurve(preds, labels, 5),
    model,
    leakageAudit
  };
}

/**
 * Chronological out-of-sample evaluation.
 * Automatically performs leak-free grouped split when samples contain `seriesId` or dates;
 * falls back cleanly to original chronological 70/30 index split when neither is present.
 */
export function evaluateDraftCalibration(samples, { minSamples = 25, trainRatio = 0.7, groupBy = 'series-and-day' } = {}) {
  const input = Array.isArray(samples) ? samples : [];
  if (!input.length) {
    return scoreHoldout([], [], {
      totalInputCount: 0,
      splitMode: 'empty',
      leakageAudit: computeLeakageAudit([], [], 'none', 0, 0),
      minSamples
    });
  }

  const { blocks, ordering, hasGrouping } = buildAtomicChronologicalBlocks(input, groupBy);
  if (hasGrouping) {
    const cut = chooseBlockSplit(blocks, trainRatio);
    if (cut === null) {
      const onlyItems = blocks[0].map((m) => m.item);
      return scoreHoldout(onlyItems, [], {
        totalInputCount: input.length,
        splitMode: `grouped-${groupBy}`,
        leakageAudit: computeLeakageAudit(onlyItems, [], ordering, 1, 0),
        minSamples,
        reasonPrefix: 'Need at least 2 distinct series/day groups for a leak-free holdout.'
      });
    }
    const trainItems = blocks.slice(0, cut).flatMap((b) => b.map((m) => m.item));
    const valItems = blocks.slice(cut).flatMap((b) => b.map((m) => m.item));
    return scoreHoldout(trainItems, valItems, {
      totalInputCount: input.length,
      splitMode: `grouped-${groupBy}`,
      leakageAudit: computeLeakageAudit(trainItems, valItems, ordering, cut, blocks.length - cut),
      minSamples
    });
  }

  // Fallback for original tests without seriesId or dates: preserve exact chronological 70/30 split
  const validOnly = input.map(normalizeSample).filter(Boolean);
  if (validOnly.length < minSamples) {
    return scoreHoldout([], [], {
      totalInputCount: input.length,
      splitMode: 'index-fallback',
      leakageAudit: computeLeakageAudit([], [], ordering, 0, 0),
      minSamples,
      reasonPrefix: `Need >= ${minSamples} chronological games for out-of-sample calibration (found ${validOnly.length}).`
    });
  }
  const split = Math.floor(validOnly.length * Math.max(0.1, Math.min(0.9, trainRatio)));
  const train = validOnly.slice(0, split);
  const val = validOnly.slice(split);
  return scoreHoldout(train, val, {
    totalInputCount: input.length,
    splitMode: 'index-fallback',
    leakageAudit: computeLeakageAudit(train, val, ordering, train.length, val.length),
    minSamples
  });
}

/**
 * Additive leak-free grouped holdout API for raw game arrays.
 * Groups games atomically by seriesId and/or calendar day (`groupBy`: 'series-and-day' | 'series' | 'day'),
 * sorts groups chronologically, splits train/val without overlap, then invokes `buildSamples`:
 *   - Preferred leak-free form: `buildSamples(trainGames, valGames)` returning `{ train: Sample[], val: Sample[] }`
 *     (features on `valGames` must use ONLY state observed prior to each game / inside `trainGames`).
 *   - Simple form: `buildSamples(orderedGames)` returning `Sample[]` aligned 1:1 with `orderedGames`.
 */
export function evaluateSeriesHoldout(games, buildSamples, {
  minSamples = 25,
  trainRatio = 0.7,
  groupBy = 'series-and-day',
  buildMode = 'auto'
} = {}) {
  const inputGames = Array.isArray(games) ? games.filter((g) => g && g.valid !== false) : [];
  if (typeof buildSamples !== 'function') {
    throw new TypeError('evaluateSeriesHoldout requires a buildSamples function.');
  }

  const { blocks, ordering } = buildAtomicChronologicalBlocks(inputGames, groupBy);
  const cut = chooseBlockSplit(blocks, trainRatio);
  if (cut === null) {
    const singleGroup = blocks.length ? blocks[0].map((m) => m.item) : [];
    return scoreHoldout([], [], {
      totalInputCount: inputGames.length,
      splitMode: `series-holdout-${groupBy}`,
      leakageAudit: computeLeakageAudit(singleGroup, [], ordering, blocks.length, 0),
      minSamples,
      reasonPrefix: 'Need at least 2 distinct series/day groups for leak-free holdout evaluation.'
    });
  }

  const trainGames = blocks.slice(0, cut).flatMap((b) => b.map((m) => m.item));
  const valGames = blocks.slice(cut).flatMap((b) => b.map((m) => m.item));
  const leakageAudit = computeLeakageAudit(trainGames, valGames, ordering, cut, blocks.length - cut);

  let trainSamples = [];
  let valSamples = [];
  let totalInputCount = inputGames.length;
  const useSplitMode = buildMode === 'split' || (buildMode === 'auto' && buildSamples.length >= 2);

  if (useSplitMode) {
    const built = buildSamples(trainGames, valGames);
    trainSamples = Array.isArray(built?.train) ? built.train : [];
    valSamples = Array.isArray(built?.val) ? built.val : [];
    totalInputCount = Math.max(inputGames.length, trainSamples.length + valSamples.length);
  } else {
    const ordered = [...trainGames, ...valGames];
    const allBuilt = buildSamples(ordered);
    if (!Array.isArray(allBuilt) || allBuilt.length !== ordered.length) {
      throw new Error('Single-argument buildSamples(games) must return a sample array aligned 1:1 with games.');
    }
    trainSamples = allBuilt.slice(0, trainGames.length);
    valSamples = allBuilt.slice(trainGames.length);
  }

  const result = scoreHoldout(trainSamples, valSamples, {
    totalInputCount,
    splitMode: `series-holdout-${groupBy}`,
    leakageAudit,
    minSamples
  });
  return {
    ...result,
    trainGamesCount: trainGames.length,
    valGamesCount: valGames.length
  };
}
