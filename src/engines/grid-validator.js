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
  if (parsedReport.unknownValidityFiltered > 0) {
    score -= 14;
    issues.push({ level: 'HIGH', msg: `Excluded ${parsedReport.unknownValidityFiltered} unverified session(s) (unknown valid flag).` });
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
  const mode = (parsedReport.truncatedLines > 0 || parsedReport.sequenceGaps > 0 || parsedReport.unknownValidityFiltered > 0 || parsedReport.unknownSessionsFiltered > 0 || parsedFeedEmpty(parsedReport))
    ? 'INCOMPLETE FEED'
    : 'LOCAL GRID DATA';
  return { score, grade, status: score >= 75 ? 'HEALTHY' : score >= 50 ? 'CAUTION' : 'DEGRADED', mode, issues };
}

function parsedFeedEmpty(r) {
  return !r.validGames || r.validGames.length === 0;
}
