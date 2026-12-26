/**
 * Unified Evidence Packaging Engine (v5).
 * Ensures every displayed recommendation, exploit, or KPI carries explicit provenance,
 * sample size, effective N, confidence label, and supporting reasons/risks.
 */
import { classifyConfidence } from './statistical-confidence.js';

export function buildEvidencePack({
  title,
  estimate = null,
  observed = null,
  sampleSize = 0,
  effectiveN = sampleSize,
  patchSample = 0,
  source = 'heuristic',
  reasons = [],
  risks = []
}) {
  const confidence = sampleSize > 0 ? classifyConfidence(effectiveN) : (source === 'curated' ? 'Moderate' : 'Low');
  return {
    title,
    estimate,
    observed,
    sampleSize,
    effectiveN: Number(Number(effectiveN || 0).toFixed(1)),
    patchSample,
    confidence,
    source,
    reasons: reasons.filter(Boolean).slice(0, 5),
    risks: risks.filter(Boolean).slice(0, 4)
  };
}
