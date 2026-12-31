import { evaluateComposition } from './fearless-engine.js';
import { adjustedWinRate } from './statistical-confidence.js';
import { evaluateSeriesHoldout } from './calibration-engine.js';

export function buildCalibrationSamples(ds, frozen = new Set()) {
  // Never infer chronology from upload order. Exclude ties from each other's history.
  const games = [...(ds.games || [])];
  if (games.some(g => !Number.isFinite(g.ageDays))) return [];
  games.sort((a, b) => (b.ageDays - a.ageDays) || String(a.gameId || '').localeCompare(String(b.gameId || '')));
  const teamHist = new Map();
  const samples = [];
  let pending = [], day;
  for (const g of games) {
    if (day !== g.ageDays) {
      for (const update of pending) update();
      pending = [];
      day = g.ageDays;
    }
    if (!g || g.valid === false || (g.winnerSide !== 'blue' && g.winnerSide !== 'red') || !g.bluePicks?.length || !g.redPicks?.length) continue;
    const hB = teamHist.get(g.blueTeamId) || { w: 0, n: 0 };
    const hR = teamHist.get(g.redTeamId) || { w: 0, n: 0 };
    const rDiff = adjustedWinRate(hB.w, hB.n, 5, 5) - adjustedWinRate(hR.w, hR.n, 5, 5);
    const bEv = evaluateComposition(g.bluePicks.map((p) => p.champId));
    const rEv = evaluateComposition(g.redPicks.map((p) => p.champId));
    const bBal = (bEv.dmg.AD > 0 && bEv.dmg.AP > 0) ? 1 : 0;
    const rBal = (rEv.dmg.AD > 0 && rEv.dmg.AP > 0) ? 1 : 0;
    const comfort = (hist, picks) => picks.reduce((sum,p) =>
      sum + (hist.pool?.get(p.champId) || 0) / Math.max(1,hist.n), 0) / picks.length;
    // Alternate perspective without generating mirrored validation records.
    const sign = samples.length % 2 ? -1 : 1;
    samples.push({
      features: [
        rDiff * 4,
        comfort(hB,g.bluePicks) - comfort(hR,g.redPicks),
        (bEv.avgBlind - rEv.avgBlind) / 5,
        (bEv.axes.teamfight - rEv.axes.teamfight) / 5,
        1,
        bBal - rBal
      ].map(x => x * sign),
      label: g.winnerSide === (sign > 0 ? 'blue' : 'red') ? 1 : 0
    });
    if (!frozen.has(g)) pending.push(() => {
      for (const side of ['blue','red']) {
        const id = g[side + 'TeamId'];
        const h = teamHist.get(id) || {n:0,w:0,pool:new Map()};
        h.n++;
        if (g.winnerSide === side) h.w++;
        for (const p of g[side + 'Picks']) h.pool.set(p.champId,(h.pool.get(p.champId)||0)+1);
        teamHist.set(id,h);
      }
    });
  }
  return samples;
}

// --- WS 3: BO5 MONTE CARLO (Web Worker + Progress + Cancel + Calibration) ---

export function auditDraftHistory(ds) {
  const games = ds.games || [];
  const dated = games.length > 0 && games.every(g => Number.isFinite(g.ageDays));
  // A relative epoch is sufficient for grouping. Never infer dates from import order.
  const ordered = dated ? games.map(g => ({...g, timestamp: -g.ageDays * 86400000})) : [];
  const report = evaluateSeriesHoldout(ordered, (train, val) => {
    if (Math.min(...train.map(g=>g.ageDays)) <= Math.max(...val.map(g=>g.ageDays))) {
      return {train:[],val:[]};
    }
    const training = buildCalibrationSamples({games:train});
    const samples = buildCalibrationSamples({games:[...train,...val]},new Set(val));
    return {train:training, val:samples.slice(training.length)};
  }, { minSamples:25 });
  if (!dated) report.reason = 'N/A · No reliable chronology in this dataset.';
  return report;
}
