/**
 * Auditable Draft Decision History Timeline (v5).
 * Records selection, alternatives considered, evidence, remaining pool, coach notes,
 * timestamp, draft snapshot, and model version. Exportable as JSON for post-draft review!
 */
export const MODEL_VERSION = 'nexusforge-v5.0-beam-beta';

export function createDecisionLog() {
  return [];
}

export function appendDecision(log, {
  gameNumber,
  stepLabel,
  side,
  action,
  champId,
  champName,
  alternatives = [],
  evidence = null,
  poolSnapshot = null,
  nextGameEffect = null,
  sensitivitySnapshot = null,
  coachNote = '',
  override = false
}) {
  const entry = {
    id: `dec-${Date.now()}-${log.length + 1}`,
    timestamp: new Date().toISOString(),
    modelVersion: MODEL_VERSION,
    gameNumber,
    stepLabel,
    side,
    action,
    champId,
    champName,
    override,
    alternatives: alternatives.slice(0, 3).map((a) => ({ champId: a.champId, name: a.name, utility: a.utility })),
    evidence,
    poolSnapshot,
    nextGameEffect: nextGameEffect ? {
      mode: nextGameEffect.mode,
      nextGameNumber: nextGameEffect.nextGameNumber,
      guaranteedStatus: nextGameEffect.guaranteedStatus,
      guaranteedLabel: nextGameEffect.guaranteedLabel,
      conditionalLabel: nextGameEffect.conditionalLabel,
      shortTag: nextGameEffect.shortTag
    } : null,
    sensitivitySnapshot: sensitivitySnapshot && typeof sensitivitySnapshot === 'object' ? {
      available: Boolean(sensitivitySnapshot.available),
      calibrated: false,
      stability: String(sensitivitySnapshot.stability || 'UNKNOWN'),
      flipsCount: Number(sensitivitySnapshot.flipsCount || 0),
      totalPerturbations: Number(sensitivitySnapshot.totalPerturbations || 0),
      marginPts: sensitivitySnapshot.marginPts ?? null,
      sampleLabel: String(sensitivitySnapshot.sampleLabel || ''),
      plainHeadline: String(sensitivitySnapshot.plainHeadline || ''),
      g5Consequence: String(sensitivitySnapshot.g5Consequence || '')
    } : null,
    coachNote: String(coachNote || '').slice(0, 240)
  };
  log.push(entry);
  return entry;
}

export function exportDecisionLogJson(log, meta = {}) {
  return JSON.stringify({
    schema: 'nexusforge-decision-log/v1',
    model_version: MODEL_VERSION,
    exported_at: new Date().toISOString(),
    meta,
    decisions: log
  }, null, 2);
}
