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
