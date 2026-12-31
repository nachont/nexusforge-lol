/**
 * GRID Schema & Caveat Health Auditor (v5 — full `AGENTS.md` compliance).
 */
export function auditGridFeedHealth(parsedReport) {
  const issues = [];
  if (!parsedReport || !parsedReport.ok) {
    return { score: 0, grade: 'F', status: 'INVALID', mode: 'INCOMPLETE FEED', issues: [{ level: 'CRITICAL', msg: 'Feed could not be parsed as valid GRID JSONL.' }] };
  }

  let score = 100;
  if (parsedReport.invalidSessionsFiltered > 0) {
    score -= 18;
    issues.push({ level: 'HIGH', msg: `Excluded ${parsedReport.invalidSessionsFiltered} invalid session(s) (valid: false).` });
  }
  const unknownCount = Math.max(parsedReport.unknownValidityFiltered || 0, parsedReport.unknownSessionsFiltered || 0);
  if (unknownCount > 0) {
    score -= 14;
    issues.push({ level: 'HIGH', msg: `Excluded ${unknownCount} unverified session(s) (unknown valid flag).` });
  }
  if (parsedReport.multiSessionDetected) {
    score -= 8;
    issues.push({ level: 'MEDIUM', msg: `Split ${parsedReport.sessionsCount} feed sessions (sequenceNumber reset at grid-started-feed).` });
  }
  if (parsedReport.rollbacksDetected > 0) {
    score -= 8;
    issues.push({ level: 'MEDIUM', msg: `Applied ${parsedReport.rollbacksDetected} explicit rollback (!) event(s); dropped ${parsedReport.rolledBackGameIds.length} rolled-back game(s).` });
  }
  if (parsedReport.duplicateEnvelopes > 0) {
    score -= 6;
    issues.push({ level: 'MEDIUM', msg: `Deduplicated ${parsedReport.duplicateEnvelopes} duplicate envelope(s).` });
  }
  if (parsedReport.invalidEnvelopes > 0) {
    score -= 12;
    const rDetail = parsedReport.invalidEnvelopeReasons && typeof parsedReport.invalidEnvelopeReasons === 'object'
      ? Object.entries(parsedReport.invalidEnvelopeReasons).map(([k, v]) => `${k}=${v}`).join(', ')
      : '';
    issues.push({ level: 'HIGH', msg: `Rejected ${parsedReport.invalidEnvelopes} invalid/cross-series envelope(s)${rDetail ? ` (${rDetail})` : ''} without mutating active state.` });
  }
  if (parsedReport.ambiguousEvents > 0) {
    score -= 10;
    const aDetail = parsedReport.ambiguousEventReasons && typeof parsedReport.ambiguousEventReasons === 'object'
      ? Object.entries(parsedReport.ambiguousEventReasons).map(([k, v]) => `${k}=${v}`).join(', ')
      : '';
    const orphanNote = parsedReport.orphanedEvents > 0
      ? `; includes ${parsedReport.orphanedEvents} orphaned event(s) after game rollback or final-state replacement`
      : '';
    issues.push({ level: 'HIGH', msg: `Excluded ${parsedReport.ambiguousEvents} event(s) with missing or ambiguous game attribution${aDetail ? ` (${aDetail})` : ''}${orphanNote} (never duplicated or reassigned).` });
  }
  if (parsedReport.truncatedLines > 0) {
    score -= 15;
    issues.push({ level: 'HIGH', msg: `Skipped ${parsedReport.truncatedLines} truncated/malformed JSONL record(s).` });
  }
  if (parsedReport.sequenceGaps > 0) {
    score -= 10;
    issues.push({ level: 'MEDIUM', msg: `Detected ${parsedReport.sequenceGaps} missing sequenceNumber gap(s).` });
  }
  if (parsedReport.outOfOrderCount > 0) {
    score -= 8;
    issues.push({ level: 'MEDIUM', msg: `Detected ${parsedReport.outOfOrderCount} out-of-order envelope(s).` });
  }
  if (parsedReport.missingTimestamps > 0) {
    score -= 4;
    issues.push({ level: 'LOW', msg: `${parsedReport.missingTimestamps} envelope(s) missing occurredAt timestamp.` });
  }
  if (parsedReport.validGames.length === 0) {
    score -= 40;
    issues.push({ level: 'CRITICAL', msg: 'Zero valid games extracted after filtering caveats.' });
  }

  score = Math.max(0, score);
  const grade = score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 55 ? 'C' : 'D';
  const mode = (parsedReport.ambiguousEvents > 0 || parsedReport.invalidEnvelopes > 0 || parsedReport.truncatedLines > 0 || parsedReport.sequenceGaps > 0 || parsedReport.unknownValidityFiltered > 0 || parsedReport.unknownSessionsFiltered > 0 || parsedFeedEmpty(parsedReport))
    ? 'INCOMPLETE FEED'
    : 'LOCAL GRID DATA';
  return { score, grade, status: score >= 75 ? 'HEALTHY' : score >= 50 ? 'CAUTION' : 'DEGRADED', mode, issues };
}

function parsedFeedEmpty(r) {
  return !r.validGames || r.validGames.length === 0;
}
