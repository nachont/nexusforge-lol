/**
 * Opponent Response Estimator (v5).
 * Ranks the most likely enemy responses/counter-picks if our team takes `candidateChampId`.
 */
import { CHAMPIONS, CHAMP_MAP } from '../data/champions.js';
import { getUnavailableInCurrentGame, solveRoleAssignment } from './fearless-engine.js';

export function predictOpponentResponses(series, oppTeam, allySide, candidateChampId = null, limit = 4) {
  const oppSide = allySide === 'blue' ? 'red' : 'blue';
  const unavail = getUnavailableInCurrentGame(series, oppSide);
  const unavailFolded = new Set([...unavail].map((x) => String(x).toLowerCase()));
  if (candidateChampId) unavailFolded.add(String(candidateChampId).toLowerCase());

  const oppPicks = oppSide === 'blue' ? series.current.bluePicks : series.current.redPicks;
  const filledRoles = new Set(Object.keys(solveRoleAssignment(oppPicks).assignment));
  const oppComfort = new Set((oppTeam?.roster || []).flatMap((p) => p.mains || []));
  const candObj = candidateChampId ? CHAMP_MAP.get(candidateChampId) : null;

  const list = [];
  for (const ch of CHAMPIONS) {
    if (unavailFolded.has(ch.id.toLowerCase())) continue;
    let threat = ch.metaTier === 'S' ? 22 : ch.metaTier === 'A' ? 14 : 6;
    const reasons = [];
    if (!filledRoles.has(ch.primaryRole)) { threat += 16; reasons.push(`Open ${ch.primaryRole}`); }
    if (oppComfort.has(ch.id)) { threat += 18; reasons.push('Opponent comfort'); }
    if (candObj && candObj.counters?.includes(ch.id)) { threat += 24; reasons.push(`Counters ${candObj.name}`); }
    if (ch.flexScore >= 7.5) { threat += 8; reasons.push('High flex'); }
    list.push({ champ: ch, threatScore: threat, reasons: reasons.slice(0, 2) });
  }
  return list.sort((a, b) => b.threatScore - a.threatScore).slice(0, limit);
}
