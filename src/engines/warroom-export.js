/**
 * Coaching War-Room Export Suite (v5 — strict null-safe provenance semantics).
 */
import { CHAMP_MAP } from '../data/champions.js';
import { formatMetric } from './statistical-confidence.js';

export function exportDraftJson(series, teamA, teamB, decisionLog = []) {
  return JSON.stringify({
    schema: 'nexusforge-draft/v2',
    exported_at: new Date().toISOString(),
    mode: series.mode,
    best_of: series.bestOf,
    blue_team: teamA?.name || series.blueTeamId,
    red_team: teamB?.name || series.redTeamId,
    completed_games: series.completedGames,
    active_game: {
      game_number: series.gameNumber,
      ...series.current
    },
    decisions: decisionLog
  }, null, 2);
}

export function exportScoutingCsv(teamName, metrics, datasetMode = 'SYNTHETIC DEMO') {
  const esc = (v) => {
    const raw = String(v ?? 'N/A');
    const safe = (typeof v !== 'number' && /^[=+\-@\t\r]/.test(raw)) ? `'${raw}` : raw;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const lines = [['DatasetMode', 'Team', 'Champion', 'Role', 'Games', 'ObservedWR%', 'BayesianAdjWR%', 'EffectiveN', 'Confidence', 'KDA', 'CS/m', 'BansAgainst', 'TargetBanPriority'].join(',')];
  for (const p of metrics.topPicks || []) {
    lines.push([
      datasetMode, teamName, p.name, p.role, p.games,
      p.winRate == null ? 'N/A' : p.winRate,
      p.adjWinRate == null ? 'N/A' : p.adjWinRate,
      p.effectiveN ?? 'N/A',
      p.confidence ?? 'N/A',
      p.kda == null ? 'N/A' : p.kda,
      p.cspm == null ? 'N/A' : p.cspm,
      p.bansAgainst == null ? 'N/A' : p.bansAgainst,
      Math.round(p.games * 5.5 + (p.adjWinRate ?? 50) * 0.45 + (p.bansAgainst ?? 0) * 7.5 + (p.flexScore ?? 0) * 2.5)
    ].map(esc).join(','));
  }
  return lines.join('\n');
}

export function exportWarRoomHtml({ teamA, teamB, metricsA, metricsB, mc, draftSeries, notes = [], datasetMode = 'SYNTHETIC DEMO', decisions = [] }) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const banRows = (metricsB.targetBans || []).map((b) => `
    <tr>
      <td><strong>${esc(b.name)}</strong></td>
      <td>${esc(b.role)}</td>
      <td>${b.games}</td>
      <td>${b.winRate == null ? 'N/A' : `${b.winRate}%`}</td>
      <td>${b.adjWinRate == null ? 'N/A' : `${b.adjWinRate}% (${esc(b.confidence)})`}</td>
      <td>${b.bansAgainst == null ? 'N/A' : b.bansAgainst}</td>
      <td><strong>${b.priority}</strong></td>
    </tr>
  `).join('');

  const gameRows = (draftSeries.completedGames || []).map((g) => `
    <tr>
      <td>G${g.gameNumber}</td>
      <td>${g.bluePicks.map((c) => esc(CHAMP_MAP.get(c)?.name || c)).join(', ')}</td>
      <td>${g.redPicks.map((c) => esc(CHAMP_MAP.get(c)?.name || c)).join(', ')}</td>
      <td><strong>${esc((g.winnerSide || 'unknown').toUpperCase())}</strong></td>
    </tr>
  `).join('');

  const decRows = (decisions || []).slice(-20).map((d) => `
    <tr>
      <td>G${d.gameNumber} ${esc(d.stepLabel)}</td>
      <td>${esc(d.side?.toUpperCase())} ${esc(d.action?.toUpperCase())}</td>
      <td><strong>${esc(d.champName || d.champId)}</strong>${d.override ? ' (Override)' : ''}</td>
      <td>${esc(d.coachNote || '')}</td>
    </tr>
  `).join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>NexusForge War-Room Brief — ${esc(teamA.tag)} vs ${esc(teamB.tag)}</title>
  <style>
    body { font-family: ui-sans-serif, system-ui, sans-serif; color: #0f172a; max-width: 1020px; margin: 28px auto; padding: 0 20px; line-height: 1.5; }
    .hdr { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #00aeef; padding-bottom: 14px; margin-bottom: 22px; }
    .vs { font-size: 28px; font-weight: 800; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 22px; }
    .box { border: 1px solid #cbd5e1; border-radius: 10px; padding: 14px; }
    .badge { display: inline-block; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: #e0f2fe; color: #0369a1; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 20px; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: 8px; text-align: left; }
    th { background: #f8fafc; font-size: 11px; text-transform: uppercase; color: #475569; }
    .foot { font-size: 11.5px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 12px; margin-top: 24px; }
    @media print {
      @page { margin: 14mm; }
      body { margin: 0; font-size: 10pt; }
      tr, h2, h3 { break-inside: avoid; }
      h2, h3 { break-after: avoid; }
      thead { display: table-header-group; }
    }
  </style>
</head>
<body>
  <div class="hdr">
    <div>
      <div style="font-size:12px; text-transform:uppercase; letter-spacing:0.08em; color:#0284c7; font-weight:700;">NexusForge v5 Coaching War-Room Brief · <span class="badge">${esc(datasetMode)}</span></div>
      <div class="vs">${esc(teamA.name)} vs ${esc(teamB.name)}</div>
    </div>
    <div style="text-align:right; font-size:12px; color:#475569;">
      Mode: <strong>${esc(draftSeries.mode.toUpperCase())}</strong> · Bo${draftSeries.bestOf}<br/>
      Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC
    </div>
  </div>
  <div class="grid">
    <div class="box">
      <h3 style="margin:0 0 8px; color:#0284c7;">${esc(teamA.name)} (${formatMetric(metricsA.provenance?.winRate, '%')} obs · ${metricsA.adjWinRate === null ? 'N/A' : `${metricsA.adjWinRate}% adj`})</h3>
      <div>Games: ${metricsA.games} · Blue: ${formatMetric(metricsA.blueWr, '%')} · Red: ${formatMetric(metricsA.redWr, '%')}</div>
      <div>Avg GD@15: <strong>${formatMetric(metricsA.provenance?.gd15, '', true)}</strong> · First Drake: ${formatMetric(metricsA.provenance?.firstDrake, '%')} · Baron Conv: ${formatMetric(metricsA.provenance?.baronConv, '%')}</div>
      <div>Estimated Draft Advantage (Bo5): <strong>${mc?.teamA.seriesWinPct == null ? 'N/A' : mc?.teamA.seriesWinPct + '%'}</strong> ${mc ? `(SE ±${mc.samplingSePct}%)` : ''}</div>
    </div>
    <div class="box">
      <h3 style="margin:0 0 8px; color:#e11d48;">${esc(teamB.name)} (${formatMetric(metricsB.provenance?.winRate, '%')} obs · ${metricsB.adjWinRate === null ? 'N/A' : `${metricsB.adjWinRate}% adj`})</h3>
      <div>Games: ${metricsB.games} · Blue: ${formatMetric(metricsB.blueWr, '%')} · Red: ${formatMetric(metricsB.redWr, '%')}</div>
      <div>Avg GD@15: <strong>${formatMetric(metricsB.provenance?.gd15, '', true)}</strong> · First Drake: ${formatMetric(metricsB.provenance?.firstDrake, '%')} · Baron Conv: ${formatMetric(metricsB.provenance?.baronConv, '%')}</div>
      <div>Estimated Draft Advantage (Bo5): <strong>${mc?.teamB.seriesWinPct == null ? 'N/A' : mc?.teamB.seriesWinPct + '%'}</strong></div>
    </div>
  </div>
  <h2>Priority Target Bans vs ${esc(teamB.tag)} (Bayesian Adjusted)</h2>
  <table>
    <thead><tr><th>Champion</th><th>Role</th><th>Games</th><th>Obs WR%</th><th>Adj WR% (Conf)</th><th>Bans Ag.</th><th>Priority</th></tr></thead>
    <tbody>${banRows || '<tr><td colspan="7">No pick data available.</td></tr>'}</tbody>
  </table>
  <h2>Completed Fearless Draft Log</h2>
  <table>
    <thead><tr><th>Game</th><th>Blue Picks</th><th>Red Picks</th><th>Winner</th></tr></thead>
    <tbody>${gameRows || '<tr><td colspan="4">No completed games locked yet.</td></tr>'}</tbody>
  </table>
  ${decRows ? `<h2>Auditable Decision Timeline (${decisions.length})</h2><table><thead><tr><th>Step</th><th>Action</th><th>Selection</th><th>Coach Note</th></tr></thead><tbody>${decRows}</tbody></table>` : ''}
  ${notes.length ? `<h2>VOD-Review Tactical Notes (${notes.length})</h2><table><thead><tr><th>Clock</th><th>Tag</th><th>Note</th></tr></thead><tbody>${notes.map((n) => `<tr><td>${esc(n.clock)}</td><td>${esc(n.tag)}</td><td>${esc(n.text)}</td></tr>`).join('')}</tbody></table>` : ''}
  <div class="foot">${esc(mc?.disclaimer || 'Estimated Draft Advantage — Experimental simulation (not a validated match prediction).')} Missing telemetry metrics are reported explicitly as N/A (never defaulted to 0). NexusForge isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games.</div>
</body>
</html>`;
}
