/**
 * Statistical Confidence, Bayesian Smoothing & Recency Weighting Engine (v5).
 * Pure, deterministic math with explicit provenance & effective sample sizes.
 */

export const DEFAULT_PRIOR = { alpha: 5, beta: 5 };
export const HALF_LIFE_OPTIONS = [
  { id: '7', label: '7 days', days: 7 },
  { id: '14', label: '14 days', days: 14 },
  { id: '30', label: '30 days', days: 30 },
  { id: '60', label: '60 days', days: 60 },
  { id: 'all', label: 'All history', days: Infinity }
];

/**
 * Beta-Binomial Bayesian smoothed win rate.
 * Example: 4 wins / 4 games with alpha=5, beta=5 -> (4+5)/(4+10) = 64.3% (Low confidence).
 */
export function adjustedWinRate(wins, games, alpha = DEFAULT_PRIOR.alpha, beta = DEFAULT_PRIOR.beta) {
  const g = Number.isFinite(games) && games > 0 ? games : 0;
  const w = Math.min(g, Number.isFinite(wins) && wins > 0 ? wins : 0);
  const a = Number.isFinite(alpha) && alpha > 0 ? alpha : DEFAULT_PRIOR.alpha;
  const b = Number.isFinite(beta) && beta > 0 ? beta : DEFAULT_PRIOR.beta;
  return (w + a) / (g + a + b);
}

/**
 * Approximate 95% credible interval around a Beta(alpha+wins, beta+losses) posterior
 * using Wilson/normal-on-posterior variance (safe for small samples & 0 observations).
 */
export function betaCredibleInterval(wins, games, alpha = DEFAULT_PRIOR.alpha, beta = DEFAULT_PRIOR.beta, z = 1.96) {
  const g = Number.isFinite(games) && games > 0 ? games : 0;
  const w = Math.min(g, Number.isFinite(wins) && wins > 0 ? wins : 0);
  const aPost = Math.max(0.01, alpha + w);
  const bPost = Math.max(0.01, beta + (g - w));
  const total = aPost + bPost;
  const mean = aPost / total;
  const variance = (aPost * bPost) / (total * total * (total + 1));
  const sd = Math.sqrt(variance);
  return {
    mean,
    low: Math.max(0, mean - z * sd),
    high: Math.min(1, mean + z * sd),
    width: Math.min(1, 2 * z * sd)
  };
}

/**
 * Exponential recency decay weight: w_i = 2^(-ageDays / halfLifeDays).
 */
export function recencyWeight(ageDays, halfLifeDays = 30) {
  if (!Number.isFinite(halfLifeDays) || halfLifeDays === Infinity) return 1;
  const age = Math.max(0, Number.isFinite(ageDays) ? ageDays : 0);
  const hl = Math.max(1, halfLifeDays);
  return Math.pow(2, -age / hl);
}

/**
 * Kish effective sample size: N_eff = (sum w_i)^2 / (sum w_i^2).
 */
export function effectiveSampleSize(weights) {
  if (!Array.isArray(weights) || !weights.length) return 0;
  let sumW = 0;
  let sumW2 = 0;
  for (const w of weights) {
    if (!Number.isFinite(w) || w <= 0) continue;
    sumW += w;
    sumW2 += w * w;
  }
  return sumW2 > 0 ? (sumW * sumW) / sumW2 : 0;
}

/**
 * Compute recency-weighted wins, games, effective N, and Bayesian posterior estimate.
 * Each observation: { won: boolean, ageDays?: number }.
 */
export function estimateWeightedWinRate(observations, { halfLifeDays = 30, alpha = 5, beta = 5 } = {}) {
  const validObs = Array.isArray(observations) ? observations.filter((o) => o && typeof o.won === 'boolean') : [];
  const droppedInvalid = Array.isArray(observations) ? observations.length - validObs.length : 0;
  if (!validObs.length) {
    const ci = betaCredibleInterval(0, 0, alpha, beta);
    return {
      observedWr: null,
      adjustedWr: ci.mean,
      games: 0,
      weightedGames: 0,
      effectiveN: 0,
      ciLow: ci.low,
      ciHigh: ci.high,
      confidence: 'None',
      prior: { alpha, beta },
      halfLifeDays,
      ...(droppedInvalid > 0 ? { droppedInvalid } : {})
    };
  }
  const allDated = validObs.every((o) => Number.isFinite(o.ageDays));
  const useDecay = Number.isFinite(halfLifeDays) && halfLifeDays !== Infinity && allDated;
  let wWins = 0;
  let wTotal = 0;
  let rawWins = 0;
  const weights = [];
  for (const o of validObs) {
    const w = useDecay ? recencyWeight(o.ageDays, halfLifeDays) : 1;
    weights.push(w);
    wTotal += w;
    if (o.won) { wWins += w; rawWins++; }
  }
  const nEff = effectiveSampleSize(weights);
  const ci = betaCredibleInterval(wWins, wTotal, alpha, beta);
  return {
    observedWr: rawWins / validObs.length,
    adjustedWr: ci.mean,
    games: validObs.length,
    weightedGames: Number(wTotal.toFixed(2)),
    effectiveN: Number(nEff.toFixed(2)),
    ciLow: ci.low,
    ciHigh: ci.high,
    confidence: classifyConfidence(nEff),
    prior: { alpha, beta },
    halfLifeDays,
    recencyApplied: useDecay,
    ...(droppedInvalid > 0 ? { droppedInvalid } : {})
  };
}

/**
 * Estimate contextual Beta prior from population observations while strictly excluding
 * `excludeGameIds` so the same game is never double-counted!
 */
export function buildContextualPrior(allObs, excludeGameIds = new Set(), strength = 10) {
  const safeStrength = Number.isFinite(strength) && strength > 0 ? strength : 10;
  const excl = excludeGameIds instanceof Set ? excludeGameIds : new Set();
  let wins = 0;
  let total = 0;
  let droppedInvalid = 0;
  for (const o of Array.isArray(allObs) ? allObs : []) {
    if (!o || typeof o !== 'object' || typeof o.won !== 'boolean') { droppedInvalid++; continue; }
    if (o.gameId && excl.has(o.gameId)) continue;
    total++;
    if (o.won) wins++;
  }
  if (total < 3) {
    return {
      alpha: safeStrength / 2,
      beta: safeStrength / 2,
      source: 'uninformative-default',
      sampleSize: total,
      ...(droppedInvalid > 0 ? { droppedInvalid } : {})
    };
  }
  const p = Math.max(0.15, Math.min(0.85, wins / total));
  return {
    alpha: Number((p * safeStrength).toFixed(2)),
    beta: Number(((1 - p) * safeStrength).toFixed(2)),
    source: 'empirical-contextual',
    sampleSize: total,
    ...(droppedInvalid > 0 ? { droppedInvalid } : {})
  };
}

export function classifyConfidence(nEff) {
  if (!Number.isFinite(nEff) || nEff <= 0) return 'None';
  if (nEff >= 18) return 'High';
  if (nEff >= 8) return 'Moderate';
  if (nEff >= 3) return 'Low';
  return 'Very Low';
}

/**
 * Build explicit provenance-tagged metric object so missing data NEVER becomes fabricated 0.
 */
export function metricValue(value, { available = value !== null && value !== undefined && !Number.isNaN(value), source = 'unknown', sampleSize = 0, reason = '' } = {}) {
  return {
    value: available ? value : null,
    available: Boolean(available),
    source,
    sampleSize,
    reason: available ? '' : (reason || 'Insufficient data')
  };
}

export function formatMetric(metric, suffix = '', prefixPlus = false) {
  if (metric && typeof metric === 'object' && 'available' in metric) {
    if (!metric.available || metric.value === null || (typeof metric.value === 'number' && !Number.isFinite(metric.value))) return 'N/A';
    const v = metric.value;
    return `${prefixPlus && v > 0 ? '+' : ''}${v}${suffix}`;
  }
  if (metric === null || metric === undefined || (typeof metric === 'number' && !Number.isFinite(metric))) return 'N/A';
  return `${prefixPlus && metric > 0 ? '+' : ''}${metric}${suffix}`;
}
