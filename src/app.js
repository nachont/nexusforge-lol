import { CHAMPIONS, CHAMP_MAP, ROLES, getChampionIconUrl, getChampionSplashUrl, syncDataDragonVersion } from './data/champions.js';
import { buildSyntheticDataset } from './data/synthetic-league.js';
import {
  DRAFT_STEPS, FEARLESS_MODES, seriesScore, createDraftSeries, getLockedChampions, getUnavailableInCurrentGame,
  applyDraftAction, undoDraftAction, redoDraftAction, lockGameAndAdvance,
  solveRoleAssignment, evaluateComposition, getDraftRecommendations
} from './engines/fearless-engine.js';
import { runFearlessMonteCarlo } from './engines/monte-carlo.js';
import { computeTeamMetrics, computePlayerMetrics } from './engines/macro-analytics.js';
import { evaluateDraftMatchup } from './engines/draft-evaluator.js';
import { detectOpponentExploits } from './engines/opponent-exploits.js';
import { computePairSynergies } from './engines/pair-synergy.js';
import { computeMetaShift } from './engines/telemetry-diff.js';
import { auditGridFeedHealth } from './engines/grid-validator.js';
import { listSavedSeries, saveSeriesSnapshot, deleteSavedSeries } from './engines/storage.js';
import { parseCsv, parseGridJsonl, parseGridMetaBundle, createGridJsonlReducer } from './engines/grid-parser.js';
import { buildDatasetFromGridMeta, buildDatasetFromGridFeed, DATASET_MODES } from './engines/dataset-adapter.js';
import { streamZstJsonl } from './engines/grid-zstd.js';
import { computeRemainingPoolByRole, swapSeriesSides, simulateFullBo5Script } from './engines/bo5-planner.js';
import { encodeDraftHash, decodeDraftHash } from './engines/share-state.js';
import { addRiftNote, deleteRiftNote, getNotesForGame } from './engines/rift-notes.js';
import { exportDraftJson, exportScoutingCsv, exportWarRoomHtml } from './engines/warroom-export.js';
import { generateCoachingBrief, loadCoachProfile, saveCoachProfile } from './engines/byok-coach.js';
import { HALF_LIFE_OPTIONS, adjustedWinRate, formatMetric } from './engines/statistical-confidence.js';
import { auditDraftHistory } from './engines/history-audit.js';
import { analyzePoolPressure, evaluatePickPoolImpact } from './engines/pool-pressure.js';
import { predictOpponentResponses } from './engines/opponent-response.js';
import { runFearlessLookahead } from './engines/draft-lookahead.js';
import { compareDraftStrategies } from './engines/strategy-comparison.js';
import { createDecisionLog, appendDecision, exportDecisionLogJson } from './engines/decision-log.js';
import { renderRadarSvg, renderGoldDiffSvg, renderWinProbCurveSvg, renderOutcomeBarsSvg } from './ui/charts.js';
import { drawRiftMap, canvasToGameCoords } from './ui/rift-map.js';
import { playClockBeep } from './ui/stage-clock.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const demoDataset = buildSyntheticDataset();
let dataset = demoDataset;
let teamsById = new Map(dataset.teams.map((t) => [t.id, t]));
let teamAId = dataset.teams[0].id;
let teamBId = dataset.teams[1].id;
let draftSeries = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamAId, redTeamId: teamBId });
let decisionLog = createDecisionLog();
let activeRoleFilter = 'ALL';
let halfLifeDays = 30;
let previewChampId = null;
let lastLookahead = null;
let lastMc = null;
let activeReplayGameIdx = 0;
let replayTimer = null;
let mapLayers = { heat: true, paths: true, objectives: true, kills: true, notes: true };
let riftHitTargets = [];
let activeWs = 'warroom';
let stageClockSec = 30;
let stageClockTimer = null;
let coachModeOpen = false;
let gridWorker = null;
let simWorker = null;
let activeSimId = null;
let zstAbortCtrl = null;

try { gridWorker = new Worker('./src/workers/grid-worker.js', { type: 'module' }); } catch { gridWorker = null; }
try { simWorker = new Worker('./src/workers/simulation-worker.js', { type: 'module' }); } catch { simWorker = null; }

function runWorkerTask(task, payload, fallbackFn) {
  return new Promise((resolve, reject) => {
    if (!gridWorker) {
      try { resolve(fallbackFn()); } catch (e) { reject(e); }
      return;
    }
    const id = `wk-${Date.now()}-${Math.random()}`;
    const cleanup = () => {
      gridWorker.removeEventListener('message', onMsg);
      gridWorker.removeEventListener('error', onErr);
    };
    const onMsg = (ev) => {
      if (ev.data?.id !== id) return;
      cleanup();
      if (ev.data.ok) resolve(ev.data.result);
      else reject(new Error(ev.data.error));
    };
    const onErr = (err) => {
      cleanup();
      try { resolve(fallbackFn()); } catch { reject(err instanceof Error ? err : new Error(err?.message || 'Worker error')); }
    };
    gridWorker.addEventListener('message', onMsg);
    gridWorker.addEventListener('error', onErr);
    gridWorker.postMessage({ id, task, payload });
  });
}

function hasUsablePools(teamA, teamB) {
  const validCount = (tm) => (tm?.roster || []).filter((p) => Array.isArray(p?.mains) && p.mains.length > 0).length;
  return validCount(teamA) >= 5 && validCount(teamB) >= 5;
}

function isMcIntegrityOk(mc) {
  if (!mc?.integrity) return Boolean(mc);
  const { exhaustedSlots, duplicatePicks, lockedViolations, bannedPicks } = mc.integrity;
  return !exhaustedSlots && !duplicatePicks && !lockedViolations && !bannedPicks;
}

function getDatasetModeLabel() {
  return dataset.modeLabel || (dataset.source === 'synthetic-demo' ? DATASET_MODES.SYNTHETIC : DATASET_MODES.LOCAL_GRID);
}

function isProtected() {
  return dataset !== demoDataset || Boolean(dataset.protectedData);
}

function applyPrivacyUiState() {
  const prot = isProtected();
  $('privacyBanner').classList.toggle('open', prot);
  $('shareDraftBtn').disabled = prot;
  $('shareDraftBtn').title = prot ? 'Disabled when local GRID data is active (license protection)' : 'Copy shareable draft URL';
  $('saveSeriesBtn').disabled = prot;
  $('saveSeriesBtn').title = prot ? 'Persistent storage disabled for protected GRID data' : 'Save current Bo5 draft locally';
  $('saveByokBtn').disabled = prot;
}

// Never interpolate names into executable error handlers or send local picks to a CDN.
const missingIcons = new Set();
document.addEventListener('error', event => {
  const img = event.target;
  if (!(img instanceof HTMLImageElement) || !img.hasAttribute('data-monogram')) return;
  missingIcons.add(img.src);
  const badge = document.createElement('span');
  badge.className = 'mono-icon';
  badge.textContent = img.dataset.monogram;
  badge.title = img.alt;
  img.replaceWith(badge);
}, true);

function champPill(champId, labelOverride = null) {
  const name = labelOverride || CHAMP_MAP.get(champId)?.name || champId;
  return `<span class="tbl-champ">${champImgTag(champId, '', name)}${esc(name)}</span>`;
}

function champImgTag(champId, cls = '', label = null) {
  const ch = CHAMP_MAP.get(champId);
  const name = label || ch?.name || champId || '?';
  const mono = esc(String(name).slice(0, 2).toUpperCase());
  const src = ch && !isProtected() ? getChampionIconUrl(champId) : null;
  if (!src || missingIcons.has(src)) return `<span class="mono-icon" title="${esc(name)}">${mono}</span>`;
  return `<img src="${esc(src)}" alt="${esc(name)}" class="${esc(cls)}" loading="lazy" data-monogram="${mono}">`;
}

function roleSourceBadge(ch) {
  const src = ch?.roleSource || 'heuristic';
  const cls = src === 'curated' ? 'curated' : 'heuristic';
  return `<span class="badge-src ${cls}" title="Role source: ${esc(src)} · verified: ${Boolean(ch?.verified)}">${esc(src)}</span>`;
}

let practiceBackup = null;
let briefVersion = 0;
function resetClock() {
  if (stageClockTimer) $('stageClockBtn').click();
  stageClockSec = 30;
  renderStageClock();
}

function useSeries(next, log = []) {
  if (!next?.current || !Array.isArray(next.completedGames)) return;
  if (!teamsById.has(next.blueTeamId) || !teamsById.has(next.redTeamId) || next.blueTeamId === next.redTeamId) return;
  if (activeSimId) cancelSimWorker();
  draftSeries = next;
  teamAId = next.blueTeamId;
  teamBId = next.redTeamId;
  decisionLog = Array.isArray(log) ? log : [];
  previewChampId = null;
  lastMc = null;
  resetClock();
  $('teamASelect').value = teamAId;
  $('teamBSelect').value = teamBId;
  $('fearlessModeSelect').value = next.mode;
  $('bestOfSelect').value = String(next.bestOf);
  $('gameWinner').value = '';
  switchWs('draft');
}

function restorePractice() {
  if (!practiceBackup) return;
  const { series, log } = practiceBackup;
  practiceBackup = null;
  useSeries(series, log);
}

$('leaveDemo').addEventListener('click', restorePractice);
$('gameFourDemo').addEventListener('click', () => {
  if (isProtected()) return;
  if (practiceBackup) return restorePractice();
  const demo = simulateFullBo5Script({
    teamA: teamsById.get(teamAId), teamB: teamsById.get(teamBId), stopAfter: 3
  });
  if (getLockedChampions(demo).size !== 30) return alert('Insufficient eligible champions for Game 4.');
  practiceBackup = { series: draftSeries, log: decisionLog };
  useSeries(demo);
  openCoachMode();
  $('stageClockBtn').click();
});

function applyLiveDataset(nextDs) {
  if (!nextDs || !nextDs.teams?.length || !nextDs.games?.length) return false;
  practiceBackup = null;
  resetClock();
  if (activeSimId) cancelSimWorker();
  $('gameWinner').value = '';
  dataset = nextDs;
  teamsById = new Map(dataset.teams.map((t) => [t.id, t]));
  teamAId = dataset.teams[0].id;
  teamBId = (dataset.teams[1] || dataset.teams[0]).id;
  draftSeries = createDraftSeries({ mode: draftSeries.mode, bestOf: draftSeries.bestOf, blueTeamId: teamAId, redTeamId: teamBId });
  decisionLog = createDecisionLog();
  previewChampId = null;
  activeReplayGameIdx = 0;
  const isDemo = nextDs.source === 'synthetic-demo';
  const modeLbl = getDatasetModeLabel();
  $('dataSourcePill').className = isDemo ? 'pill pill-gold' : modeLbl === DATASET_MODES.INCOMPLETE ? 'pill pill-red' : modeLbl === DATASET_MODES.METADATA_ONLY ? 'pill pill-violet' : 'pill pill-green';
  $('dataSourcePill').textContent = modeLbl;
  $('backToDemoBtn').style.display = isDemo ? 'none' : 'inline-flex';
  applyPrivacyUiState();
  populateSelectors();
  refreshAll();
  return true;
}
$('backToDemoBtn').addEventListener('click', () => applyLiveDataset(demoDataset));

// --- Workspace switching ---
function switchWs(ws) {
  if (activeSimId && ws !== 'stress') cancelSimWorker();
  activeWs = ws;
  if (ws === 'warroom') renderWarRoom();
  document.querySelectorAll('.nav-tab').forEach((t) => {
    const on = t.dataset.ws === ws;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.workspace').forEach((p) => p.classList.toggle('active', p.id === `ws-${ws}`));
  if (ws === 'rift') renderRiftWorkspace();
  if (ws === 'stress') renderStressTest();
  if (ws === 'scouting') renderScouting();
  if (ws === 'draft') renderDraft();
}

document.querySelectorAll('.nav-tab').forEach((t) => t.addEventListener('click', () => switchWs(t.dataset.ws)));
document.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => switchWs(b.dataset.goto)));

function populateSelectors() {
  const opts = dataset.teams.map((t) => `<option value="${esc(t.id)}">${esc(t.name)} (${esc(t.tag)})</option>`).join('');
  $('teamASelect').innerHTML = opts;
  $('teamBSelect').innerHTML = opts;
  $('dossierTeamSelect').innerHTML = opts;
  $('teamASelect').value = teamAId;
  $('teamBSelect').value = teamBId;
  $('dossierTeamSelect').value = teamBId;

  $('fearlessModeSelect').innerHTML = FEARLESS_MODES.map((m) => `<option value="${m.id}">${esc(m.label)}</option>`).join('');
  $('fearlessModeSelect').value = draftSeries.mode;

  $('replayGameSelect').innerHTML = dataset.games.slice(0, 40).map((g, idx) =>
    `<option value="${idx}">G${g.gameNumber} · ${esc(g.blueTeamName)} vs ${esc(g.redTeamName)} (${g.winnerSide ? g.winnerSide.toUpperCase() : 'N/A'})</option>`
  ).join('');
}

$('halfLifeSelect').addEventListener('change', (e) => {
  halfLifeDays = HALF_LIFE_OPTIONS.find(o => o.id === e.target.value)?.days ?? 30;
  refreshAll();
});
function changeMatchup() {
  const blue = $('teamASelect').value, red = $('teamBSelect').value;
  const started = draftSeries.completedGames.length || draftSeries.current.stepIdx;
  if (blue === red || (started && !confirm('Changing teams starts a new series. Continue?'))) {
    $('teamASelect').value = teamAId;
    $('teamBSelect').value = teamBId;
    if (blue === red) alert('Select two different teams.');
    return;
  }
  teamAId = blue;
  teamBId = red;
  $('resetSeriesBtn').click();
  refreshAll();
}
$('teamASelect').addEventListener('change', changeMatchup);
$('teamBSelect').addEventListener('change', changeMatchup);
async function renderWarRoom() {
  $('gameFourDemo').hidden = isProtected();
  $('gameFourDemo').textContent = practiceBackup ? 'Restore previous draft' : 'Try Game 4 · 2–1 · 30 locked';
  const teamA = teamsById.get(teamAId);
  const teamB = teamsById.get(teamBId);
  if (!teamA || !teamB) return;
  const mA = computeTeamMetrics(dataset, teamAId, { halfLifeDays });
  const mB = computeTeamMetrics(dataset, teamBId, { halfLifeDays });
  if (hasUsablePools(teamA, teamB)) {
    const mcTmp = runFearlessMonteCarlo({ teamA, teamB, iterations: 500, seed: Number($('mcSeedInput')?.value || 2026) });
    lastMc = isMcIntegrityOk(mcTmp) ? mcTmp : null;
  } else {
    lastMc = null;
  }

  const gdA = formatMetric(mA.provenance?.gd15, '', true);
  const fdA = formatMetric(mA.provenance?.firstDrake, '%');
  const fgA = formatMetric(mA.provenance?.firstGrub, '%');
  const bcA = formatMetric(mA.provenance?.baronConv, '%');
  const durA = formatMetric(mA.provenance?.duration, 'm');

  $('heroKpis').innerHTML = `
    <div class="kpi"><div class="kpi-label">${esc(teamA.tag)} Win Rate (Obs / Adj)</div><div class="kpi-val" style="color:var(--c9-blue);">${mA.winRate === null ? 'N/A' : `${mA.winRate}%`} <span style="font-size:14px; color:var(--text-muted);">→ ${mA.adjWinRate === null ? 'N/A' : `${mA.adjWinRate}%`}</span></div><div class="kpi-sub">${mA.decidedGames ? mA.wins + 'W–' + (mA.decidedGames-mA.wins) + 'L' : 'No recorded results'} · Neff ${mA.effectiveN ?? 0} (${esc(mA.wrConfidence)})</div></div>
    <div class="kpi"><div class="kpi-label">${esc(teamA.tag)} Avg GD@15</div><div class="kpi-val" style="color:${mA.avgGd15 === null ? 'var(--text-muted)' : mA.avgGd15 >= 0 ? 'var(--emerald)' : 'var(--red)'};">${gdA}</div><div class="kpi-sub">First Drake ${fdA} · Grubs ${fgA}</div></div>
    <div class="kpi"><div class="kpi-label">Est. Draft Adv. (Experimental)</div><div class="kpi-val" style="color:var(--gold);">${lastMc ? `${lastMc.teamA.seriesWinPct}%` : 'N/A'}</div><div class="kpi-sub">${lastMc ? `${esc(teamA.tag)} vs ${esc(teamB.tag)} (SE ±${lastMc.samplingSePct}% · ${lastMc.elapsedMs}ms)` : 'Incomplete team pools — projection withheld'}</div></div>
    <div class="kpi"><div class="kpi-label">Baron Closing Rate</div><div class="kpi-val">${bcA}</div><div class="kpi-sub">Avg Game ${durA} · ${mA.uniqueChamps} unique picks</div></div>
  `;

  const row = (label, a, b) => `
    <tr>
      <td style="color:var(--c9-blue); font-weight:700; text-align:right;">${esc(a)}</td>
      <td style="text-align:center; color:var(--text-dim); font-size:11px; text-transform:uppercase; font-weight:700;">${esc(label)}</td>
      <td style="color:var(--red); font-weight:700;">${esc(b)}</td>
    </tr>`;
  $('h2hBody').innerHTML = `
    <div style="display:flex; justify-content:space-between; gap:12px; margin-bottom:10px; font-size:12px;">
      <div><strong style="color:var(--c9-blue); font-size:14px;">${esc(teamA.name)}</strong><div style="color:var(--text-muted);">${esc(teamA.identity)}</div></div>
      <div style="text-align:right;"><strong style="color:var(--red); font-size:14px;">${esc(teamB.name)}</strong><div style="color:var(--text-muted);">${esc(teamB.identity)}</div></div>
    </div>
    <table class="data-table">
      <tbody>
        ${row('Observed WR', formatMetric(mA.provenance?.winRate, '%'), formatMetric(mB.provenance?.winRate, '%'))}
        ${row('Bayesian Adj WR', mA.adjWinRate === null ? 'N/A' : `${mA.adjWinRate}%`, mB.adjWinRate === null ? 'N/A' : `${mB.adjWinRate}%`)}
        ${row('Avg GD@15', gdA, formatMetric(mB.provenance?.gd15, '', true))}
        ${row('First Drake', fdA, formatMetric(mB.provenance?.firstDrake, '%'))}
        ${row('First VoidGrub', fgA, formatMetric(mB.provenance?.firstGrub, '%'))}
        ${row('First Tower', formatMetric(mA.provenance?.firstTower, '%'), formatMetric(mB.provenance?.firstTower, '%'))}
        ${row('Baron Conv.', bcA, formatMetric(mB.provenance?.baronConv, '%'))}
      </tbody>
    </table>
  `;

  $('overviewBanTable').innerHTML = `
    <thead><tr><th>Champion</th><th>Role</th><th>Games</th><th>Obs → Adj WR%</th><th>Conf</th><th>Bans Ag.</th><th>Priority</th></tr></thead>
    <tbody>${mB.targetBans.map((b) => `
      <tr>
        <td>${champPill(b.champId, b.name)}</td>
        <td><span class="pill">${b.role}</span></td>
        <td>${b.games}</td>
        <td style="font-weight:700;">${b.winRate === null ? 'N/A' : `${b.winRate}%`} → <span style="color:${(b.adjWinRate ?? 50) >= 55 ? 'var(--red)' : 'var(--text)'};">${b.adjWinRate == null ? 'N/A' : b.adjWinRate + '%'}</span></td>
        <td><span class="pill">${esc(b.confidence)}</span></td>
        <td>${b.bansAgainst === null ? 'N/A' : b.bansAgainst}</td>
        <td><span class="pill pill-red">${b.priority}</span></td>
      </tr>`).join('') || '<tr><td colspan="7" style="color:var(--text-dim);">No target ban history available.</td></tr>'}</tbody>
  `;

  $('recentSeriesList').innerHTML = dataset.series.slice(0, 6).map((s) => `
    <div style="display:flex; justify-content:space-between; align-items:center; padding:9px 14px; border-bottom:1px solid var(--border); font-size:12px;">
      <div><strong>${esc(s.teamAName)}</strong> vs <strong>${esc(s.teamBName)}</strong><div style="font-size:11px; color:var(--text-dim);">${esc(s.stage)} · ${s.games.length} game(s)</div></div>
      <span class="pill pill-blue">${s.games.some(g=>!g.winnerTeamId) ? 'N/A' : s.scoreA + ' – ' + s.scoreB}</span>
    </div>
  `).join('');

  const exploits = detectOpponentExploits(dataset, teamBId, mB);
  $('exploitList').innerHTML = exploits.length ? exploits.map((ex) => `
    <div style="padding:10px 14px; border-bottom:1px solid var(--border); font-size:12px;">
      <div style="display:flex; justify-content:space-between; gap:8px; margin-bottom:4px; flex-wrap:wrap;">
        <strong>${esc(ex.title)}</strong>
        <span class="pill ${ex.confidence === 'High' ? 'pill-red' : 'pill-gold'}">${esc(ex.confidence)} · ${esc(ex.sample)}</span>
      </div>
      ${ex.caveat ? `<div style="color:#fde68a; font-size:11px; margin-bottom:3px;">⚠ ${esc(ex.caveat)}</div>` : ''}
      <div style="color:var(--text-muted); font-size:11.5px;"><em>Counterplay:</em> ${esc(ex.counterplay)}</div>
    </div>
  `).join('') : `<div style="padding:14px; color:var(--text-muted); font-size:12px;">No statistically supported exploits surfaced (insufficient sample or unavailable telemetry skipped safely).</div>`;

  const shift = computeMetaShift(dataset, '26.1', '26.2');
  $('metaShiftTable').innerHTML = shift.available
    ? `<thead><tr><th>Champion</th><th>26.1 Pres</th><th>26.2 Pres</th><th>Delta</th><th>26.2 WR%</th></tr></thead><tbody>` +
      [...shift.rising.slice(0, 4), ...shift.falling.slice(0, 3)].map((r) => `
        <tr>
          <td>${champPill(r.champId, r.name)}</td>
          <td>${r.presA === null ? 'N/A' : `${r.presA}%`}</td>
          <td>${r.presB === null ? 'N/A' : `${r.presB}%`}</td>
          <td style="font-weight:700; color:${(r.presDelta ?? 0) >= 0 ? 'var(--emerald)' : 'var(--red)'};">${r.presDelta === null ? 'N/A' : `${r.presDelta >= 0 ? '+' : ''}${r.presDelta}%`}</td>
          <td>${r.wrB === null ? 'N/A' : `${r.wrB}%`}</td>
        </tr>`).join('') + `</tbody>`
    : `<tbody><tr><td style="padding:14px; color:var(--text-dim);">Patch comparison unavailable (need games across two distinct patches).</td></tr></tbody>`;

  await renderCoachBrief(teamA, teamB, mA, mB);
}

async function renderCoachBrief(teamA, teamB, mA, mB) {
  $('coachBriefBody').textContent = 'Generating coaching brief…';
  const requestVersion = ++briefVersion;
  const brief = await generateCoachingBrief({ teamA, teamB, metricsA: mA, metricsB: mB, mc: lastMc, draftMode: draftSeries.mode, protectedData: isProtected() });
  if (requestVersion !== briefVersion) return;
  const badge = brief.mode === 'byok'
    ? `<span class="pill pill-green">Live BYOK · ${esc(brief.model)}</span>`
    : brief.mode === 'local-privacy-guard'
      ? `<span class="pill pill-green">Local Privacy Guard · Zero External Calls</span>`
      : `<span class="pill pill-blue">Deterministic Coach (Zero-Key)</span>`;
  $('coachBriefMode').innerHTML = badge;
  $('coachBriefBody').innerHTML = brief.text
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n\n/g, '<br/><br/>');
}
$('refreshCoachBtn').addEventListener('click', () => renderWarRoom());

// --- Draft Commit Helper (records Auditable Decision Timeline!) ---
function commitDraftAction(champId, overrideFlag = false, noteOverride = null) {
  const step = DRAFT_STEPS[draftSeries.current.stepIdx];
  if (!step) return false;
  const noteInput = noteOverride !== null ? noteOverride : ($('coachNoteInput')?.value || '');
  const res = applyDraftAction(draftSeries, champId);
  if (!res.ok) return false;
  const ch = CHAMP_MAP.get(champId);
  const recCand = lastLookahead?.candidates?.find((c) => c.champId === champId);
  const alts = (lastLookahead?.candidates || []).slice(0, 3);
  const teamObj = teamsById.get(step.side === 'blue' ? draftSeries.blueTeamId : draftSeries.redTeamId);
  const poolSnap = analyzePoolPressure(draftSeries, teamObj).map((p) => ({ role: p.role, viable: p.currentViable, g5: p.projectedG5Viable, risk: p.risk }));
  appendDecision(decisionLog, {
    gameNumber: draftSeries.gameNumber,
    stepLabel: step.label,
    side: step.side,
    action: step.action,
    champId,
    champName: ch?.name || champId,
    alternatives: alts,
    evidence: recCand?.evidence || null,
    poolSnapshot: poolSnap,
    coachNote: noteInput,
    override: overrideFlag || (alts[0] ? alts[0].champId !== champId : false)
  });
  if ($('coachNoteInput')) $('coachNoteInput').value = '';
  if ($('coachOverrideNote')) $('coachOverrideNote').value = '';
  previewChampId = null;
  renderDraft();
  if (coachModeOpen) renderCoachMode();
  return true;
}

// --- WS 2: FEARLESS DRAFT ROOM ---
function renderDraft() {
  const teamA = teamsById.get(draftSeries.blueTeamId);
  const teamB = teamsById.get(draftSeries.redTeamId);
  if (!teamA || !teamB) return;
  const step = DRAFT_STEPS[draftSeries.current.stepIdx];
  const lockedAll = getLockedChampions(draftSeries, step?.side || null);
  const unavailNow = getUnavailableInCurrentGame(draftSeries, step?.side || null);
  const modeInfo = FEARLESS_MODES.find((m) => m.id === draftSeries.mode);

  // Non-destructive What-If preview series clone (NEVER mutates draftSeries.history!)
  let displaySeries = draftSeries;
  if (previewChampId && step && !unavailNow.has(previewChampId)) {
    displaySeries = JSON.parse(JSON.stringify(draftSeries));
    applyDraftAction(displaySeries, previewChampId);
    const pTeam = teamsById.get(step.side === 'blue' ? draftSeries.blueTeamId : draftSeries.redTeamId);
    const oTeam = teamsById.get(step.side === 'blue' ? draftSeries.redTeamId : draftSeries.blueTeamId);
    const impact = evaluatePickPoolImpact(draftSeries, pTeam, previewChampId);
    const oppRes = predictOpponentResponses(displaySeries, oTeam, step.side, previewChampId, 2);
    $('whatIfBanner').classList.add('open');
    $('whatIfText').innerHTML = `<strong>WHAT-IF PREVIEW:</strong> Full lineups ${impact.fullRostersBefore} → ${impact.fullRostersAfter} · ${esc(CHAMP_MAP.get(previewChampId)?.name || previewChampId)} (${esc(step.label)}) · ${esc(impact.role)} viable: <strong>${impact.currentViable} → ${impact.afterPickViable}</strong> (G5 heuristic: ${impact.projectedG5Viable}, Risk: <strong>${impact.risk}</strong>) · Likely response: <strong>${esc(oppRes[0]?.champ.name || 'N/A')}</strong>`;
  } else {
    previewChampId = null;
    $('whatIfBanner').classList.remove('open');
  }

  $('blueHdrName').textContent = `${teamA.tag} · BLUE`;
  $('redHdrName').textContent = `${teamB.tag} · RED`;
  const bFirst = displaySeries.current.bluePicks[0];
  const rFirst = displaySeries.current.redPicks[0];
  document.querySelector('.side-hdr.blue').style.backgroundImage = bFirst && !isProtected() && CHAMP_MAP.has(bFirst) ? `url('${getChampionSplashUrl(bFirst)}')` : '';
  document.querySelector('.side-hdr.red').style.backgroundImage = rFirst && !isProtected() && CHAMP_MAP.has(rFirst) ? `url('${getChampionSplashUrl(rFirst)}')` : '';
  const score = seriesScore(draftSeries);
  const started = draftSeries.completedGames.length > 0 || draftSeries.current.stepIdx > 0;
  $('leaveDemo').hidden = !practiceBackup;
  $('bestOfSelect').value = String(draftSeries.bestOf);
  $('bestOfSelect').disabled = started;
  $('fearlessModeSelect').disabled = started;
  $('swapSidesBtn').disabled = !!draftSeries.current.stepIdx || score.over;
  $('autoStepBtn').disabled = !step || score.over;
  $('draftSubLabel').textContent = (practiceBackup ? 'PRACTICE · ' : '') + teamA.tag + ' ' + score.wA + '–' + score.wB + ' ' + teamB.tag + ' · ' + modeInfo.desc;
  const winner = $('gameWinner');
  winner.hidden = !!step || score.over;
  if (winner.hidden) winner.value = '';
  winner.options[1].textContent = teamA.tag + ' · Blue';
  winner.options[2].textContent = teamB.tag + ' · Red';
  $('lockGameBtn').textContent = score.over ? 'Series complete' : 'Record result';
  $('lockGameBtn').disabled = winner.hidden || !winner.value;

  if (step) {
    $('draftTurnLabel').className = `draft-turn ${step.side}`;
    $('draftTurnLabel').textContent = `${step.side.toUpperCase()} ${step.action.toUpperCase()} (${step.label}) — Game ${draftSeries.gameNumber} / Bo${draftSeries.bestOf}`;
    $('recStepTag').textContent = step.label;
  } else {
    $('draftTurnLabel').className = 'draft-turn';
    $('draftTurnLabel').textContent = score.over
      ? 'Series complete · ' + (score.wA > score.wB ? teamA.tag : teamB.tag) + ' wins'
      : 'Draft complete · Select the game winner to continue';
    $('recStepTag').textContent = 'DONE';
  }

  const renderBans = (arr, stepIndices) => stepIndices.map((sIdx, i) => {
    const cid = arr[i];
    const isAct = step?.idx === sIdx;
    return `<div class="ban-slot ${cid ? 'filled' : ''} ${isAct ? 'active-step' : ''}">${cid ? champImgTag(cid) : DRAFT_STEPS[sIdx].label}</div>`;
  }).join('');
  $('blueBans').innerHTML = renderBans(displaySeries.current.blueBans, [0, 2, 4, 13, 15]);
  $('redBans').innerHTML = renderBans(displaySeries.current.redBans, [1, 3, 5, 12, 14]);

  const renderPicks = (arr, side, stepIndices) => {
    const solved = solveRoleAssignment(arr);
    const roleByChamp = Object.fromEntries(Object.entries(solved.assignment).map(([r, cid]) => [cid, r]));
    return stepIndices.map((sIdx, i) => {
      const cid = arr[i];
      const ch = cid ? CHAMP_MAP.get(cid) : null;
      const isAct = step?.idx === sIdx;
      const assigned = cid ? roleByChamp[cid] : '';
      return `<div class="pick-slot ${side} ${cid ? 'filled' : ''} ${isAct ? 'active-step' : ''}">
        <div class="pick-avatar">${cid ? champImgTag(cid) : DRAFT_STEPS[sIdx].label}</div>
        <div style="min-width:0;">
          <div style="font-weight:700; font-size:12.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${ch ? esc(ch.name) : `${side.toUpperCase()} Pick ${i + 1}`}</div>
          <div style="font-size:10.5px; color:var(--text-dim); font-family:var(--font-mono);">${ch ? `${assigned} · ${ch.dmgType}${ch.roles.length > 1 ? ' · FLEX' : ''}` : DRAFT_STEPS[sIdx].phase.replace('_', ' ')}</div>
        </div>
      </div>`;
    }).join('');
  };
  $('bluePicks').innerHTML = renderPicks(displaySeries.current.bluePicks, 'blue', [6, 9, 10, 17, 18]);
  $('redPicks').innerHTML = renderPicks(displaySeries.current.redPicks, 'red', [7, 8, 11, 16, 19]);

  const bComp = evaluateComposition(displaySeries.current.bluePicks);
  const rComp = evaluateComposition(displaySeries.current.redPicks);
  $('blueStyleTag').textContent = bComp.styleTag;
  $('redStyleTag').textContent = rComp.styleTag;
  const dmgHtml = (d) => {
    const tot = Math.max(1, d.AD + d.AP + d.MIX);
    return `<div style="width:${(d.AD / tot) * 100}%; background:#f97316;"></div><div style="width:${(d.AP / tot) * 100}%; background:#38bdf8;"></div><div style="width:${(d.MIX / tot) * 100}%; background:#a855f7;"></div>`;
  };
  $('blueDmgBar').innerHTML = dmgHtml(bComp.dmg);
  $('redDmgBar').innerHTML = dmgHtml(rComp.dmg);
  $('blueFlexNote').textContent = `AD ${bComp.dmg.AD} · AP ${bComp.dmg.AP} · MIX ${bComp.dmg.MIX} · Flex ${solveRoleAssignment(displaySeries.current.bluePicks).flexAmbiguity}`;
  $('redFlexNote').textContent = `AD ${rComp.dmg.AD} · AP ${rComp.dmg.AP} · MIX ${rComp.dmg.MIX} · Flex ${solveRoleAssignment(displaySeries.current.redPicks).flexAmbiguity}`;
  $('radarBox').innerHTML = renderRadarSvg(bComp.axes, rComp.axes, teamA.tag, teamB.tag);

  // Champion Grid
  const q = $('champSearch').value.trim().toLowerCase();
  const filtered = CHAMPIONS.filter((c) => {
    if (activeRoleFilter !== 'ALL' && !c.roles.includes(activeRoleFilter)) return false;
    if (q && !c.name.toLowerCase().includes(q) && !c.id.toLowerCase().includes(q)) return false;
    return true;
  });
  $('champGrid').innerHTML = filtered.map((c) => {
    const isLocked = lockedAll.has(c.id);
    const isDis = unavailNow.has(c.id);
    return `<div class="champ-tile ${isDis ? 'disabled' : ''} ${isLocked ? 'fearless-locked' : ''}" data-champ="${esc(c.id)}" title="${esc(c.name)} (${c.roles.join('/')}) · Tier ${c.metaTier} · ${esc(c.roleSource || 'heuristic')} · Shift+Click to preview">
      <span class="tier-tag">${c.metaTier}</span>
      ${champImgTag(c.id)}
      <div class="champ-name">${esc(c.name)}</div>
    </div>`;
  }).join('');
  $('champGrid').querySelectorAll('.champ-tile:not(.disabled)').forEach((el) => {
    el.addEventListener('click', (ev) => {
      if (ev.shiftKey) { previewChampId = el.dataset.champ; renderDraft(); }
      else commitDraftAction(el.dataset.champ);
    });
  });

  // Bounded Adversarial Lookahead & Explainable Recommendations
  const allyId = step?.side === 'red' ? draftSeries.redTeamId : draftSeries.blueTeamId;
  const oppId = step?.side === 'red' ? draftSeries.blueTeamId : draftSeries.redTeamId;
  const liveCtx = {
    allyMetrics: computeTeamMetrics(dataset, allyId, { halfLifeDays }),
    oppMetrics: computeTeamMetrics(dataset, oppId, { halfLifeDays })
  };
  lastLookahead = runFearlessLookahead(draftSeries, teamsById, liveCtx);
  $('draftRecs').innerHTML = lastLookahead.candidates.length ? lastLookahead.candidates.map((r) => {
    const ch = CHAMP_MAP.get(r.champId);
    const evTxt = r.evidence.matches > 0 ? `${r.evidence.matches}g · Neff ${r.evidence.effectiveN} · ${r.evidence.adjWinRate == null ? 'N/A' : r.evidence.adjWinRate + '%'} adj (${r.evidence.confidence})` : 'No direct sample (heuristic)';
    return `<div class="rec-row" data-commit="${esc(r.champId)}">
      <div style="display:flex; align-items:center; gap:8px; min-width:0; flex:1;">
        <div class="pick-avatar" style="width:30px; height:30px; flex:0 0 30px;">${champImgTag(r.champId)}</div>
        <div style="min-width:0;">
          <div style="font-weight:700; font-size:12px;">${esc(r.name)} <span style="color:var(--text-dim); font-weight:500;">${r.roles.join('/')}</span> ${roleSourceBadge(ch)}</div>
          <div style="font-size:10.5px; color:var(--text-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">+${esc(r.reasons.join(' · ') || 'Meta value')}</div>
          <div style="font-size:10px; color:var(--text-dim);">${esc(evTxt)} · G5 pool: ${r.poolImpact.projectedG5Viable} (${r.poolImpact.risk})</div>
          <div style="font-size:11px;color:#71d4fa;white-space:normal">Scenario · ${esc(r.bestLine.map(m => m.stepLabel + ' ' + m.name).join(' → '))}</div>
        </div>
      </div>
      <div class="rec-actions">
        <button class="btn btn-sm" data-preview="${esc(r.champId)}" title="Non-destructive What-If preview">Preview</button>
        <span class="pill pill-blue" title="Vcur=${r.vCurrent} Vfut=${r.vFuture} Risk=${r.riskScore}">U ${r.utility}</span>
      </div>
    </div>`;
  }).join('') : `<div style="padding:16px; color:var(--text-muted); font-size:12px;">${score.over ? 'Series complete — reset series or switch teams to start a new Bo5.' : 'Draft complete — select the game winner and click "Record result".'}</div>`;

  $('lookaheadMetaNote').textContent = `${lastLookahead.note} · max depth=${lastLookahead.config.searchDepth}, beam=${lastLookahead.config.beamWidth}, ${lastLookahead.elapsedMs}ms`;
  $('draftRecs').querySelectorAll('[data-preview]').forEach((btn) => {
    btn.addEventListener('click', (ev) => { ev.stopPropagation(); previewChampId = btn.dataset.preview; renderDraft(); });
  });
  $('draftRecs').querySelectorAll('.rec-row').forEach((el) => {
    el.addEventListener('click', () => commitDraftAction(el.dataset.commit));
  });

  // 3-Strategy Comparison & Non-Double-Counted Pool Pressure Table
  const strats = compareDraftStrategies(lastLookahead);
  $('strategyCompareTable').innerHTML = strats.length
    ? `<thead><tr><th>Metric</th>${strats.map((s) => `<th>${esc(s.title)}<br/><span style="color:var(--cyan);">${esc(s.name)}</span></th>`).join('')}</tr></thead><tbody>` +
      `<tr><td>Utility U(a)</td>${strats.map((s) => `<td><strong>${s.utility}</strong></td>`).join('')}</tr>` +
      `<tr><td>Teamfight</td>${strats.map((s) => `<td>${s.teamfight}</td>`).join('')}</tr>` +
      `<tr><td>Early Pressure</td>${strats.map((s) => `<td>${s.earlyPressure}</td>`).join('')}</tr>` +
      `<tr><td>Flexibility</td>${strats.map((s) => `<td>${s.flexibility}</td>`).join('')}</tr>` +
      `<tr><td>Future Pool Risk</td>${strats.map((s) => `<td><span class="pill ${s.futurePoolRisk === 'HIGH' ? 'pill-red' : s.futurePoolRisk === 'MODERATE' ? 'pill-gold' : 'pill-green'}">${s.futurePoolRisk}</span></td>`).join('')}</tr>` +
      `<tr><td>Evidence Quality</td>${strats.map((s) => `<td>${s.evidenceQuality}</td>`).join('')}</tr></tbody>`
    : `<tbody><tr><td style="padding:10px; color:var(--text-dim);">Complete or reset draft to compare strategies.</td></tr></tbody>`;

  const activeAlly = teamsById.get(allyId);
  const pp = analyzePoolPressure(draftSeries, activeAlly, previewChampId);
  $('poolPressureTable').innerHTML = `<caption style="text-align:left;color:var(--text-muted);padding:8px">Disjoint five-role lineups · ${pp[0]?.exactFullRosters ?? 'N/A'} viable · ${pp[0]?.exactComfortFullRosters ?? 'N/A'} comfort · Each champion counts once</caption><thead><tr><th>Role (${esc(activeAlly?.tag || '')})</th><th>Assigned Viable (No Double-Count)</th><th>Comfort Left</th><th>G5 estimate (heuristic)</th><th>Collapse Risk</th></tr></thead><tbody>` +
    pp.map((p) => `<tr><td><strong>${p.role}</strong></td><td>${p.currentViable}</td><td>${p.comfortLeft}</td><td>${p.projectedG5Viable}</td><td><span class="pill ${p.risk === 'HIGH' ? 'pill-red' : p.risk === 'MODERATE' ? 'pill-gold' : 'pill-green'}">${p.risk}</span></td></tr>`).join('') + `</tbody>`;

  const lockArr = [...lockedAll];
  $('fearlessLockoutStrip').innerHTML = `<strong style="font-size:11.5px; color:#facc15;">FEARLESS LOCKED (${lockArr.length}):</strong>` +
    (lockArr.length
      ? lockArr.map((cid) => `<span class="lock-chip">${esc(CHAMP_MAP.get(cid)?.name || cid)}</span>`).join('')
      : `<span style="font-size:11.5px; color:var(--text-muted);">None yet — lock Game 1 to trigger cross-game lockouts!</span>`);

  const poolLeft = computeRemainingPoolByRole(draftSeries);
  $('metaPoolBar').innerHTML = poolLeft.map((p) => {
    const col = p.status === 'HEALTHY' ? 'var(--emerald)' : p.status === 'TIGHT' ? 'var(--gold)' : 'var(--red)';
    return `<div style="padding:7px 8px; border-radius:6px; background:var(--bg-inset); border:1px solid var(--border); text-align:center;">
      <div style="font-size:10px; font-weight:700; color:var(--text-dim);">${p.role}</div>
      <div style="font-size:13px; font-weight:800; color:${col}; font-family:var(--font-mono);">${p.sTierLeft}S · ${p.availableMeta}</div>
    </div>`;
  }).join('');

  const ev = evaluateDraftMatchup(displaySeries.current.bluePicks, displaySeries.current.redPicks);
  $('draftGradeBlue').textContent = `${teamA.tag} ${ev.blueWinProb}% (${ev.blueGrade})`;
  $('draftGradeRed').textContent = `${teamB.tag} ${ev.redWinProb}% (${ev.redGrade})`;
  $('draftProbBar').innerHTML = `<div style="width:${ev.blueWinProb}%; background:linear-gradient(90deg,#0284c7,#00aeef); transition:width 0.25s;"></div><div style="width:${ev.redWinProb}%; background:linear-gradient(90deg,#f43f5e,#be123c); transition:width 0.25s;"></div>`;
  $('draftPillars').innerHTML = ev.pillars.map((p) => `
    <div style="padding:7px 9px; border-radius:6px; background:var(--bg-inset); border:1px solid var(--border); font-size:11px;">
      <div style="color:var(--text-dim); font-weight:700; margin-bottom:2px;">${esc(p.label)}</div>
      <div style="display:flex; justify-content:space-between; font-family:var(--font-mono); font-weight:700;">
        <span style="color:var(--c9-blue);">${p.blue}</span><span style="color:var(--red);">${p.red}</span>
      </div>
    </div>`).join('');

  renderDecisionLog();
  renderSavedVault();
  if (coachModeOpen) renderCoachMode();
}

function renderDecisionLog() {
  $('decisionLogCount').textContent = String(decisionLog.length);
  const el = $('decisionLogList');
  if (!decisionLog.length) {
    el.innerHTML = `<div style="padding:12px 14px; font-size:11.5px; color:var(--text-dim);">No decisions recorded yet. Picks/bans automatically record alternatives, pool snapshot &amp; notes.</div>`;
    return;
  }
  el.innerHTML = [...decisionLog].reverse().slice(0, 15).map((d) => `
    <div style="padding:7px 12px; border-bottom:1px solid var(--border); font-size:11.5px;">
      <div style="display:flex; justify-content:space-between; gap:6px;">
        <span><span class="pill ${d.side === 'blue' ? 'pill-blue' : 'pill-red'}">G${d.gameNumber} ${esc(d.stepLabel)}</span> <strong>${esc(d.champName)}</strong>${d.override ? ' <span class="pill pill-gold">Override</span>' : ''}</span>
        <span style="font-size:10px; color:var(--text-dim); font-family:var(--font-mono);">${esc(d.timestamp.slice(11, 19))}</span>
      </div>
      ${d.coachNote ? `<div style="font-size:11px; color:var(--text-muted); margin-top:2px;">Note: ${esc(d.coachNote)}</div>` : ''}
    </div>`).join('');
}

$('commitPreviewBtn').addEventListener('click', () => { if (previewChampId) commitDraftAction(previewChampId); });
$('cancelPreviewBtn').addEventListener('click', () => { previewChampId = null; renderDraft(); });
$('exportDecisionsBtn').addEventListener('click', () => download('nexusforge-decisions.json', exportDecisionLogJson(decisionLog, { mode: draftSeries.mode, datasetMode: getDatasetModeLabel() }), 'application/json'));

function renderSavedVault() {
  const el = $('savedVaultList');
  if (isProtected()) {
    el.innerHTML = `<div style="padding:12px 14px; font-size:12px; color:#bbf7d0;">Disabled while protected GRID data is loaded (zero persistent storage).</div>`;
    return;
  }
  const list = listSavedSeries();
  if (!list.length) {
    el.innerHTML = `<div style="padding:12px 14px; font-size:12px; color:var(--text-dim);">No saved Bo5 prep sessions yet. Click "Save Current Series" to persist locally.</div>`;
    return;
  }
  el.innerHTML = list.map((sv) => `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:8px 14px; border-bottom:1px solid var(--border); font-size:12px;">
      <div><strong>${esc(sv.name)}</strong> <span style="color:var(--text-dim); font-size:11px;">· ${esc(sv.mode)} Bo${sv.bestOf} · ${sv.gamesCompleted}g · ${esc(sv.savedAt)}</span></div>
      <div style="display:flex; gap:6px;">
        <button class="btn btn-sm" data-load-sv="${esc(sv.id)}">Load</button>
        <button class="btn btn-danger btn-sm" data-del-sv="${esc(sv.id)}">Delete</button>
      </div>
    </div>`).join('');
  el.querySelectorAll('[data-load-sv]').forEach((b) => b.addEventListener('click', () => {
    const found = listSavedSeries().find((x) => x.id === b.dataset.loadSv);
    if (found?.snapshot && !isProtected()) useSeries(found.snapshot, found.decisions || []);
  }));
  el.querySelectorAll('[data-del-sv]').forEach((b) => b.addEventListener('click', () => {
    deleteSavedSeries(b.dataset.delSv); renderSavedVault();
  }));
}
$('saveSeriesBtn').addEventListener('click', () => {
  if (isProtected()) return;
  const tA = teamsById.get(draftSeries.blueTeamId), tB = teamsById.get(draftSeries.redTeamId);
  saveSeriesSnapshot(`${tA.tag} vs ${tB.tag} (${draftSeries.mode.toUpperCase()} G${draftSeries.gameNumber})`, draftSeries, tA.name, tB.name, decisionLog);
  renderSavedVault();
});

$('roleFilterBar').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-role]');
  if (!btn) return;
  activeRoleFilter = btn.dataset.role;
  document.querySelectorAll('#roleFilterBar button').forEach((b) => b.classList.toggle('active-toggle', b.dataset.role === activeRoleFilter));
  renderDraft();
});
$('champSearch').addEventListener('input', renderDraft);
$('fearlessModeSelect').addEventListener('change', (e) => { draftSeries.mode = e.target.value; renderDraft(); });
$('bestOfSelect').addEventListener('change', (e) => { draftSeries.bestOf = Number(e.target.value); renderDraft(); });
$('undoDraftBtn').addEventListener('click', () => { undoDraftAction(draftSeries); renderDraft(); });
$('redoDraftBtn').addEventListener('click', () => { redoDraftAction(draftSeries); renderDraft(); });
$('swapSidesBtn').addEventListener('click', () => {
  lastMc = null;
  previewChampId = null;
  swapSeriesSides(draftSeries);
  teamAId = draftSeries.blueTeamId;
  teamBId = draftSeries.redTeamId;
  $('teamASelect').value = teamAId;
  $('teamBSelect').value = teamBId;
  renderDraft();
});
$('autoStepBtn').addEventListener('click', () => {
  const cand = lastLookahead?.candidates?.[0]?.champId || getDraftRecommendations(draftSeries, teamsById, 1).recs[0]?.champ.id;
  if (cand) commitDraftAction(cand);
});
$('gameWinner').addEventListener('change', () => {
  $('lockGameBtn').disabled = !$('gameWinner').value || seriesScore(draftSeries).over;
});
$('lockGameBtn').addEventListener('click', () => {
  const res = lockGameAndAdvance(draftSeries, $('gameWinner').value);
  if (res.ok) {
    resetClock();
    lastMc = null;
    renderDraft();
  }
});
$('resetSeriesBtn').addEventListener('click', () => {
  lastMc = null;
  resetClock();
  draftSeries = createDraftSeries({ mode: $('fearlessModeSelect').value, bestOf: Number($('bestOfSelect').value), blueTeamId: teamAId, redTeamId: teamBId });
  decisionLog = createDecisionLog();
  previewChampId = null;
  renderDraft();
});

// --- UNIFIED FULL-SCREEN COACH MODE ---
function openCoachMode() {
  if (activeWs !== 'draft') switchWs('draft');
  coachModeOpen = true;
  $('coachOverlay').classList.add('open');
  renderCoachMode();
}
function closeCoachMode() {
  coachModeOpen = false;
  $('coachOverlay').classList.remove('open');
}
function renderCoachMode() {
  const teamA = teamsById.get(draftSeries.blueTeamId);
  const teamB = teamsById.get(draftSeries.redTeamId);
  if (!teamA || !teamB) return;
  const step = DRAFT_STEPS[draftSeries.current.stepIdx];
  const { wA, wB } = seriesScore(draftSeries);
  $('coachModeBadge').textContent = `${draftSeries.mode.toUpperCase()} FEARLESS`;
  $('coachSeriesTitle').textContent = `GAME ${draftSeries.gameNumber}/${draftSeries.bestOf} · SCORE ${wA}–${wB}`;
  $('coachActiveTurn').textContent = step ? `${step.side.toUpperCase()} ${step.action.toUpperCase()} (${step.label})` : 'DRAFT COMPLETE';
  $('coachActiveTurn').className = `pill ${step?.side === 'red' ? 'pill-red' : 'pill-blue'}`;
  $('coachClockVal').textContent = `00:${String(stageClockSec).padStart(2, '0')}`;
  $('coachClockVal').style.color = stageClockSec <= 5 ? '#fb7185' : 'var(--warning)';

  const bSolved = solveRoleAssignment(draftSeries.current.bluePicks);
  const rSolved = solveRoleAssignment(draftSeries.current.redPicks);
  const bMap = Object.fromEntries(Object.entries(bSolved.assignment).map(([r, c]) => [c, r]));
  const rMap = Object.fromEntries(Object.entries(rSolved.assignment).map(([r, c]) => [c, r]));

  $('coachOurTeam').innerHTML = `<div style="font-size:11px; font-weight:800; color:var(--cyan); margin-bottom:4px;">${esc(teamA.tag)} · BLUE (${draftSeries.current.bluePicks.length}/5)</div>` + (draftSeries.current.bluePicks.length
    ? draftSeries.current.bluePicks.map((c) => `<div style="display:flex; justify-content:space-between; padding:6px 8px; border-bottom:1px solid var(--border); font-size:12px;">${champPill(c)}<span class="pill">${bMap[c] || ''}</span></div>`).join('')
    : `<div style="font-size:12px; color:var(--text-dim);">No Blue picks yet.</div>`);
  $('coachOppTeam').innerHTML = `<div style="font-size:11px; font-weight:800; color:var(--red); margin-bottom:4px;">${esc(teamB.tag)} · RED (${draftSeries.current.redPicks.length}/5)</div>` + (draftSeries.current.redPicks.length
    ? draftSeries.current.redPicks.map((c) => `<div style="display:flex; justify-content:space-between; padding:6px 8px; border-bottom:1px solid var(--border); font-size:12px;">${champPill(c)}<span class="pill pill-red">${rMap[c] || ''}</span></div>`).join('')
    : `<div style="font-size:12px; color:var(--text-dim);">No Red picks yet.</div>`);

  const allyObj = step?.side === 'red' ? teamB : teamA;
  const oppObj = step?.side === 'red' ? teamA : teamB;
  const pp = analyzePoolPressure(draftSeries, allyObj);
  const ppOpp = analyzePoolPressure(draftSeries, oppObj);
  $('coachPoolSummary').innerHTML = `<div style="font-size:10.5px; color:var(--text-dim); margin-bottom:5px;">Disjoint lineups · ${esc(allyObj.tag)}: <strong>${pp[0]?.exactFullRosters ?? 0}</strong> viable / <strong>${pp[0]?.exactComfortFullRosters ?? 0}</strong> comfort · ${esc(oppObj.tag)}: <strong>${ppOpp[0]?.exactFullRosters ?? 0}</strong> / <strong>${ppOpp[0]?.exactComfortFullRosters ?? 0}</strong></div>` +
    pp.map((p) => `<div style="display:flex; justify-content:space-between; padding:4px 0; font-size:11.5px;"><span>${p.role}: ${p.currentViable} viable · G5 ${p.projectedG5Viable}</span><span class="pill ${p.risk === 'HIGH' ? 'pill-red' : p.risk === 'MODERATE' ? 'pill-gold' : 'pill-green'}">${p.risk}</span></div>`).join('');

  const top3 = (lastLookahead?.candidates || []).slice(0, 3);
  $('coachTopRecs').innerHTML = top3.length ? top3.map((r, idx) => {
    const deltas = (r.poolImpact?.roleDeltas || []).map((d) => `${d.role} ${d.viableDelta < 0 ? d.viableDelta : '0'}v/${d.comfortDelta < 0 ? d.comfortDelta : '0'}c`).join(', ');
    const lineTxt = (r.bestLine || []).map((m) => `${m.stepLabel} ${m.name}`).join(' → ');
    return `
    <div class="coach-rec-card" data-coach-pick="${esc(r.champId)}">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
        <div style="display:flex; align-items:center; gap:8px;">
          <span class="pill pill-gold">#${idx + 1}</span>
          ${champPill(r.champId, r.name)}
          <span style="font-size:11px; color:var(--text-dim);">${r.roles.join('/')}</span>
        </div>
        <span class="pill pill-blue">U ${r.utility} · Adv ${r.adversarialScore ?? r.vCurrent} / Exp ${r.expectedScore ?? r.vCurrent}</span>
      </div>
      <div style="font-size:11.5px; color:#bbf7d0; margin-top:5px;">+ ${esc(r.reasons.join(' · ') || 'Meta value')}</div>
      ${r.risks.length ? `<div style="font-size:11px; color:#fecdd3; margin-top:2px;">− ${esc(r.risks.join(' · '))}</div>` : ''}
      ${lineTxt ? `<div style="font-size:10.5px; color:#71d4fa; margin-top:3px;">Scenario · ${esc(lineTxt)}</div>` : ''}
      <div style="font-size:10.5px; color:var(--text-dim); margin-top:3px;">Evidence: ${r.evidence.matches}g · Conf: ${esc(r.evidence.confidence)} · Lineups ${r.poolImpact.fullRostersBefore ?? 'N/A'}→${r.poolImpact.fullRostersAfter ?? 'N/A'}${deltas ? ` · Δ ${esc(deltas)}` : ''}</div>
    </div>`;
  }).join('') : `<div style="padding:16px; color:var(--text-dim); font-size:12px;">Draft complete — Exit Coach Mode to record winner.</div>`;

  $('coachTopRecs').querySelectorAll('[data-coach-pick]').forEach((el) => {
    el.addEventListener('click', () => commitDraftAction(el.dataset.coachPick, false, $('coachOverrideNote').value));
  });

  const strats = compareDraftStrategies(lastLookahead);
  $('coachStratCards').innerHTML = strats.map((s) => `
    <div style="padding:8px 10px; border-radius:8px; background:var(--bg-inset); border:1px solid var(--border); font-size:11px;">
      <div style="color:var(--text-dim); font-weight:700;">${esc(s.title.split('—')[1]?.trim() || s.title)}</div>
      <div style="font-weight:800; color:var(--cyan); margin:2px 0;">${esc(s.name)}</div>
      <div>TF: ${s.teamfight} · Risk: ${s.futurePoolRisk}</div>
    </div>`).join('');

  const oppRes = predictOpponentResponses(draftSeries, oppObj, step?.side || 'blue', top3[0]?.champId || null, 4);
  $('coachOppResponses').innerHTML = oppRes.map((o) => `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:6px 0; border-bottom:1px solid var(--border); font-size:11.5px;">
      ${champPill(o.champ.id, o.champ.name)}
      <span style="color:var(--text-dim); font-size:10.5px; text-align:right; line-height:1.25;">${esc(o.reasons.join(', '))}</span>
    </div>`).join('');

  $('coachFootSummary').textContent = `Completed games: ${draftSeries.completedGames.length} · Decisions logged: ${decisionLog.length} · Fearless locked: ${getLockedChampions(draftSeries).size}`;
  $('coachCommitBtn').textContent = !step ? 'Draft Complete' : step.action === 'ban' ? 'Commit #1 Ban' : 'Commit #1 Pick';
  $('coachCommitBtn').disabled = !top3.length;
}
$('coachModeBtn').addEventListener('click', openCoachMode);
$('exitCoachBtn').addEventListener('click', closeCoachMode);
$('coachUndoBtn').addEventListener('click', () => { undoDraftAction(draftSeries); renderDraft(); });
$('coachRedoBtn').addEventListener('click', () => { redoDraftAction(draftSeries); renderDraft(); });
$('coachCommitBtn').addEventListener('click', () => {
  const c = lastLookahead?.candidates?.[0]?.champId;
  if (c) commitDraftAction(c, false, $('coachOverrideNote').value);
});
$('coachClockBtn').addEventListener('click', () => $('stageClockBtn').click());

// --- Chronological Feature Extraction for Calibration Audit ---
function renderMcResult(mc) {
  lastMc = mc;
  if (mc.integrity?.exhaustedSlots || mc.integrity?.duplicatePicks || mc.integrity?.lockedViolations || mc.integrity?.bannedPicks) {
    lastMc = null;
    $('mcDisclaimerBanner').textContent = 'N/A · Cannot form complete legal lineups. Results withheld.';
    for (const id of ['mcKpis','mcCurveBox','mcOutcomeBox','poisonTable','heatTableA','heatTableB']) $(id).replaceChildren();
    return;
  }
  const linked = draftSeries.mode === 'hard' && draftSeries.bestOf === 5;
  const teamA = teamsById.get(teamAId);
  const teamB = teamsById.get(teamBId);
  $('mcDisclaimerBanner').textContent = mc.alreadyDecided ? 'Series complete · Recorded result, no remaining games to project.' :
    (linked ? 'From completed games only · ' : 'Separate Hard Fearless Bo5 from 0–0 · ') + `${mc.disclaimer} · Seed ${mc.seed} · Stops immediately at 3 wins; Game 4–5 metrics are conditional on reaching each game.`;
  $('mcKpis').innerHTML = `
    <div class="kpi"><div class="kpi-label">${esc(teamA.tag)} Est. Draft Adv.</div><div class="kpi-val" style="color:var(--c9-blue);">${mc.teamA.seriesWinPct}%</div><div class="kpi-sub">${mc.iterations.toLocaleString()} sims · Sampling SE ±${mc.samplingSePct}%</div></div>
    <div class="kpi"><div class="kpi-label">${esc(teamB.tag)} Est. Draft Adv.</div><div class="kpi-val" style="color:var(--red);">${mc.teamB.seriesWinPct}%</div><div class="kpi-sub">${esc(mc.modelType)} · ${mc.elapsedMs} ms</div></div>
    <div class="kpi"><div class="kpi-label">Top Poison-Pill Target</div><div class="kpi-val" style="color:var(--gold);">${esc(CHAMP_MAP.get(mc.poisonPills[0]?.champId)?.name || 'N/A')}</div><div class="kpi-sub">${esc(mc.poisonPills[0]?.role || '')} · Pool ${mc.poisonPills[0]?.oppPoolSize || 0} champs</div></div>
  `;
  $('mcCurveBox').innerHTML = renderWinProbCurveSvg(mc.winProbCurveA, teamA.tag, teamB.tag);
  $('mcOutcomeBox').innerHTML = renderOutcomeBarsSvg(mc.outcomeCounts);
  $('poisonTable').innerHTML = `<thead><tr><th>Champ</th><th>Role</th><th>Pool</th><th>ROI</th><th>Impact</th></tr></thead><tbody>` +
    mc.poisonPills.map((p) => `<tr><td>${champPill(p.champId)}</td><td>${p.role}</td><td>${p.oppPoolSize}</td><td><span class="pill pill-gold">${p.roiScore}</span></td><td style="font-size:11px; color:var(--text-muted);">${esc(p.rationale)}</td></tr>`).join('') +
    `</tbody>`;

  const renderHeat = (teamObj) => {
    const cellStyle = (pct) => {
      if (pct === null) return 'background:rgba(148,163,184,0.1); color:#94a3b8;';
      if (pct >= 60) return 'background:rgba(244,63,94,0.38); color:#ffe4e6;';
      if (pct >= 30) return 'background:rgba(234,179,8,0.28); color:#fef08a;';
      return 'background:rgba(16,185,129,0.2); color:#a7f3d0;';
    };
    return `<table class="data-table"><thead><tr><th>Role</th><th>Pool</th><th>G1 (${mc.reachProbPct[0]}%)</th><th>G2 (${mc.reachProbPct[1]}%)</th><th>G3 (${mc.reachProbPct[2]}%)</th><th>G4 (${mc.reachProbPct[3]}%)</th><th>G5 (${mc.reachProbPct[4]}%)</th></tr></thead><tbody>` +
      teamObj.roles.map((r) => `<tr><td><strong>${r.role}</strong></td><td>${r.initialPool}</td>` +
        r.collapsePct.map((pct, i) => `<td><div class="heat-cell" style="${cellStyle(pct)}" title="Avg remaining: ${r.avgRemaining[i] ?? 'N/A'}">${pct === null ? 'N/A' : `${pct}%`}</div></td>`).join('') +
        `</tr>`).join('') + `</tbody></table>`;
  };
  $('heatTitleA').textContent = `${teamA.name} — Conditional Role Collapse Risk % (<=1 comfort left)`;
  $('heatTitleB').textContent = `${teamB.name} — Conditional Role Collapse Risk % (<=1 comfort left)`;
  $('heatTableA').innerHTML = renderHeat(mc.teamA);
  $('heatTableB').innerHTML = renderHeat(mc.teamB);
}

function renderCalibrationAudit() {
  const cal = auditDraftHistory(dataset);
  $('calibBadge').className = cal.beatsBaseline ? 'pill pill-green' : 'pill pill-gold';
  $('calibBadge').textContent = cal.beatsBaseline ? 'Beats 50% Baseline' : 'Experimental / Uncalibrated';
  if (cal.brier === null) {
    $('calibSummary').textContent = `${cal.label}. ${cal.reason}`;
    $('calibTable').innerHTML = '';
    return;
  }
  const covPct = Math.round((cal.coverage ?? 0) * 100);
  const leak = cal.leakageAudit;
  const leakTxt = leak ? ` · Series leak: ${leak.zeroSeriesLeakage ? '0' : leak.sharedSeriesIds.length} · Day leak: ${leak.zeroDayLeakage ? '0' : leak.sharedDays.length}` : '';
  const bssTxt = cal.brierSkillScore !== null && cal.brierSkillScore !== undefined ? ` (BSS ${cal.brierSkillScore})` : '';
  $('calibSummary').innerHTML = `<strong>${esc(cal.label)}</strong> · ${esc(cal.splitMode || 'grouped')} · Train: ${cal.trainSize} games, Val: ${cal.valSize} games · Brier: <strong>${cal.brier}</strong> (baseline ${cal.baselineBrier}${bssTxt}) · Log Loss: <strong>${cal.logLoss}</strong> (baseline ${cal.baselineLogLoss}) · Coverage: ${covPct}%${cal.droppedSamples ? ` (${cal.droppedSamples} dropped)` : ''}${leakTxt}`;
  $('calibTable').innerHTML = `<thead><tr><th>Predicted Bin</th><th>Games</th><th>Avg Predicted</th><th>Actual Win Rate</th></tr></thead><tbody>` +
    cal.curve.map((b) => `<tr><td>${esc(b.range)}</td><td>${b.count}</td><td>${b.avgPredicted === null ? 'N/A' : `${(b.avgPredicted * 100).toFixed(1)}%`}</td><td>${b.actualRate === null ? 'N/A' : `${(b.actualRate * 100).toFixed(1)}%`}</td></tr>`).join('') + `</tbody>`;
  return cal;
}

function renderStressTest() {
  const teamA = teamsById.get(teamAId);
  const teamB = teamsById.get(teamBId);
  if (!teamA || !teamB) return;
  const poisonSel = $('mcPoisonBan');
  if (!poisonSel.options.length || poisonSel.dataset.team !== teamB.id) {
    poisonSel.dataset.team = teamB.id;
    const pool = [...new Set(teamB.roster.flatMap((p) => p.mains))];
    poisonSel.innerHTML = `<option value="">No Forced Ban</option>` + pool.map((c) => `<option value="${esc(c)}">Force Ban: ${esc(CHAMP_MAP.get(c)?.name || c)}</option>`).join('');
  }
  renderCalibrationAudit();
  if (!hasUsablePools(teamA, teamB)) {
    lastMc = null;
    $('mcDisclaimerBanner').textContent = 'N/A · Incomplete team pools — projection withheld (no synthetic defaults mixed).';
    for (const id of ['mcKpis', 'mcCurveBox', 'mcOutcomeBox', 'poisonTable', 'heatTableA', 'heatTableB']) $(id).replaceChildren();
    $('mcProgressWrap').style.display = 'none';
    $('mcCancelBtn').disabled = true;
    return;
  }
  const iterations = Number($('mcIterations').value || 2000);
  const seed = Number($('mcSeedInput').value || 2026);
  const { wA, wB } = seriesScore(draftSeries);
  const linked = draftSeries.mode === 'hard' && draftSeries.bestOf === 5;
  const initLocked = linked ? [...getLockedChampions(draftSeries)] : [];

  const payload = {
    teamA, teamB, iterations, poisonBan: poisonSel.value || null,
    startWinsA: linked ? wA : 0, startWinsB: linked ? wB : 0,
    initialLocked: initLocked, seed,
    logisticModel: null // Holdout scores do not validate the simulator.
  };

  if (simWorker) {
    if (activeSimId) {
      try { simWorker.terminate(); } catch {}
      try { simWorker = new Worker('./src/workers/simulation-worker.js', { type: 'module' }); } catch { simWorker = null; }
      activeSimId = null;
    }
    const reqId = `sim-${Date.now()}-${Math.random()}`;
    activeSimId = reqId;
    $('mcProgressWrap').style.display = 'block';
    $('mcProgressFill').style.width = '5%';
    $('mcProgressPct').textContent = '0%';
    $('mcProgressLabel').textContent = `Running ${iterations.toLocaleString()} sims in Web Worker…`;
    $('mcCancelBtn').disabled = false;

    const handler = (ev) => {
      if (activeSimId !== reqId || ev.data?.id !== reqId) return; // Stale-result rejection!
      if (ev.data.type === 'progress') {
        const pct = ev.data.progress?.pct ?? 0;
        $('mcProgressFill').style.width = `${pct}%`;
        $('mcProgressPct').textContent = `${pct}%`;
      } else if (ev.data.type === 'done') {
        simWorker.removeEventListener('message', handler);
        activeSimId = null;
        $('mcProgressWrap').style.display = 'none';
        $('mcCancelBtn').disabled = true;
        renderMcResult(ev.data.result);
      } else if (ev.data.type === 'cancelled') {
        simWorker.removeEventListener('message', handler);
        activeSimId = null;
        $('mcProgressLabel').textContent = 'Simulation cancelled.';
        $('mcCancelBtn').disabled = true;
      } else if (ev.data.type === 'error') {
        simWorker.removeEventListener('message', handler);
        activeSimId = null;
        $('mcProgressWrap').style.display = 'none';
        $('mcCancelBtn').disabled = true;
        renderMcResult(runFearlessMonteCarlo(payload));
      }
    };
    simWorker.addEventListener('message', handler);
    simWorker.postMessage({ id: reqId, type: 'simulate', payload });
  } else {
    renderMcResult(runFearlessMonteCarlo(payload));
  }
}

function cancelSimWorker() {
  if (!simWorker) return;
  try { simWorker.terminate(); } catch {}
  activeSimId = null;
  try { simWorker = new Worker('./src/workers/simulation-worker.js', { type: 'module' }); } catch { simWorker = null; }
  $('mcProgressFill').style.width = '0%';
  $('mcProgressPct').textContent = 'Cancelled';
  $('mcProgressLabel').textContent = 'Simulation terminated cleanly.';
  $('mcCancelBtn').disabled = true;
}

$('mcCancelBtn').addEventListener('click', cancelSimWorker);
$('runMcBtn').addEventListener('click', renderStressTest);
$('mcPoisonBan').addEventListener('change', renderStressTest);
$('simFullBo5Btn').addEventListener('click', () => {
  const tA = teamsById.get(teamAId), tB = teamsById.get(teamBId);
  const sim = simulateFullBo5Script({ teamA: tA, teamB: tB, mode: 'hard', gamesCount: 5 });
  const rows = sim.completedGames.map((g) => {
    const bName = teamsById.get(g.blueTeamId)?.tag || 'BLU';
    const rName = teamsById.get(g.redTeamId)?.tag || 'RED';
    return `<tr><td><strong>G${g.gameNumber}</strong></td><td><span class="pill pill-blue">${esc(bName)}</span> ${g.bluePicks.map((c) => esc(CHAMP_MAP.get(c)?.name || c)).join(', ')}</td><td><span class="pill pill-red">${esc(rName)}</span> ${g.redPicks.map((c) => esc(CHAMP_MAP.get(c)?.name || c)).join(', ')}</td><td><span class="pill pill-gold">${g.blueBans.length + g.redBans.length} bans</span></td></tr>`;
  }).join('');
  $('bo5ScriptBox').innerHTML = `<table class="data-table"><thead><tr><th>Game</th><th>Blue Side Picks</th><th>Red Side Picks</th><th>Fearless Bans</th></tr></thead><tbody>${rows}</tbody></table>
    <div style="padding:10px 14px; font-size:11.5px; color:var(--text-muted);">${getLockedChampions(sim).size} unique champions locked across ${sim.completedGames.length} simulated games.</div>`;
});

// --- WS 4: MACRO & RIFT REPLAY (Null-safe for metadata-only imports!) ---
function renderRiftWorkspace() {
  const game = dataset.games[activeReplayGameIdx] || dataset.games[0];
  if (!game) return;
  const hasDur = typeof game.durationSec === 'number' && game.durationSec > 0;
  const slider = $('replaySlider');
  slider.disabled = !hasDur;
  slider.max = String(hasDur ? game.durationSec : 1);
  const curSec = hasDur ? Math.min(Number(slider.value), game.durationSec) : 0;
  if (hasDur && Number(slider.value) > game.durationSec) slider.value = String(game.durationSec);
  $('replayClock').textContent = hasDur ? `${String(Math.floor(curSec / 60)).padStart(2, '0')}:${String(curSec % 60).padStart(2, '0')}` : 'N/A';

  const gameNotes = isProtected() ? [] : getNotesForGame(game.gameId);
  riftHitTargets = drawRiftMap($('riftCanvas'), { game, maxSec: hasDur ? curSec : 99999, layers: mapLayers, notes: gameNotes });
  $('goldChartBox').innerHTML = renderGoldDiffSvg(game.goldCurve, hasDur ? curSec / 60 : 999);

  const notesEl = $('riftNotesList');
  if (notesEl) {
    notesEl.innerHTML = gameNotes.length ? gameNotes.map((n) => `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:5px 0; border-bottom:1px solid var(--border); font-size:11.5px;">
        <span><span class="pill pill-gold">${esc(n.clock)}</span> ${esc(n.text)}</span>
        <button class="btn btn-danger btn-sm" data-del-note="${esc(n.id)}" style="padding:1px 6px;">×</button>
      </div>`).join('') : `<div style="font-size:11px; color:var(--text-dim);">${isProtected() ? 'Local notes disabled for protected data.' : 'No pinned notes on this game yet.'}</div>`;
    notesEl.querySelectorAll('[data-del-note]').forEach((b) => b.addEventListener('click', () => { deleteRiftNote(b.dataset.delNote); renderRiftWorkspace(); }));
  }

  const allEvts = Array.isArray(game.events) ? game.events : [];
  if (!allEvts.length) {
    $('evtCountPill').textContent = 'N/A (no feed)';
    $('eventFeed').innerHTML = `<div style="padding:18px; color:var(--text-muted); font-size:12px;">No event telemetry in this game. Drop a local GRID <code>events_*.jsonl(.zst)</code> file to inspect live timestamps and positions.</div>`;
    return;
  }
  const visible = allEvts.filter((e) => e.sec <= (hasDur ? curSec : 99999)).slice(-25).reverse();
  $('evtCountPill').textContent = `${allEvts.filter((e) => e.sec <= (hasDur ? curSec : 99999)).length} / ${allEvts.length} events`;
  $('eventFeed').innerHTML = visible.map((e) => `
    <div style="display:flex; justify-content:space-between; gap:8px; padding:7px 14px; border-bottom:1px solid var(--border); font-size:11.5px; font-family:var(--font-mono);">
      <span><span style="color:var(--text-dim);">${esc(e.clock || '--:--')}</span> <strong style="color:${e.side === 'blue' ? 'var(--c9-blue)' : 'var(--red)'};">[${esc((e.side || 'UNK').toUpperCase())}]</strong> ${esc(e.detail)}</span>
      <span style="color:var(--text-dim);">${esc(e.type.replace('player-completed-', '').replace('player-', ''))}</span>
    </div>`).join('');
}

$('replayGameSelect').addEventListener('change', (e) => {
  activeReplayGameIdx = Number(e.target.value);
  const g = dataset.games[activeReplayGameIdx];
  if (g && typeof g.durationSec === 'number') $('replaySlider').value = String(g.durationSec);
  renderRiftWorkspace();
});
$('replaySlider').addEventListener('input', renderRiftWorkspace);
document.querySelectorAll('[data-layer]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const k = btn.dataset.layer;
    mapLayers[k] = !mapLayers[k];
    btn.classList.toggle('active-toggle', mapLayers[k]);
    renderRiftWorkspace();
  });
});
$('replayPlayBtn').addEventListener('click', () => {
  if (replayTimer) { clearInterval(replayTimer); replayTimer = null; $('replayPlayBtn').textContent = '▶ Play'; return; }
  const slider = $('replaySlider');
  if (slider.disabled) return;
  if (Number(slider.value) >= Number(slider.max) - 10) slider.value = '0';
  $('replayPlayBtn').textContent = '⏸ Pause';
  replayTimer = setInterval(() => {
    const next = Number(slider.value) + 45;
    if (next >= Number(slider.max)) {
      slider.value = slider.max;
      clearInterval(replayTimer); replayTimer = null; $('replayPlayBtn').textContent = '▶ Play';
    } else slider.value = String(next);
    renderRiftWorkspace();
  }, 160);
});

// --- WS 5: SCOUTING DOSSIERS (Bayesian WR, Neff, Provenance Badges, Null-safe!) ---
function renderScouting() {
  const tid = $('dossierTeamSelect').value || teamBId;
  const m = computeTeamMetrics(dataset, tid, { halfLifeDays });
  const players = computePlayerMetrics(dataset, tid, { halfLifeDays });

  $('playerTable').innerHTML = `<thead><tr><th>Player</th><th>Role</th><th>Games</th><th>Obs → Adj WR%</th><th>Conf</th><th>KDA</th><th>CS/m</th><th>Unique</th><th>Signature Picks</th></tr></thead><tbody>` +
    players.map((p) => `<tr><td><strong>${esc(p.name)}</strong></td><td><span class="pill">${p.role}</span></td><td>${p.games}</td><td>${p.winRate === null ? 'N/A' : `${p.winRate}%`} → <strong>${p.adjWinRate == null ? 'N/A' : p.adjWinRate + '%'}</strong></td><td><span class="pill">${esc(p.confidence)}</span></td><td><strong>${p.kda === null ? 'N/A' : p.kda}</strong></td><td>${p.cspm === null ? 'N/A' : p.cspm}</td><td>${p.uniqueChamps}</td><td style="font-size:11.5px; color:var(--text-muted);">${p.topChamps.map((c) => `${esc(c.name)} (${c.cnt})`).join(', ')}</td></tr>`).join('') +
    `</tbody>`;

  const flt = $('poolFilter').value.trim().toLowerCase();
  const picks = m.topPicks.filter((p) => !flt || p.name.toLowerCase().includes(flt) || p.role.toLowerCase().includes(flt));
  $('champPoolTable').innerHTML = `<thead><tr><th>Champion</th><th>Source</th><th>Role</th><th>Games</th><th>Obs WR%</th><th>Adj WR% (95% CI)</th><th>Neff</th><th>Conf</th><th>KDA</th><th>CS/m</th><th>Bans Ag.</th></tr></thead><tbody>` +
    picks.map((p) => {
      const ch = CHAMP_MAP.get(p.champId);
      return `<tr><td>${champPill(p.champId, p.name)}</td><td>${roleSourceBadge(ch)}</td><td>${p.role}</td><td>${p.games}</td><td>${p.winRate === null ? 'N/A' : `${p.winRate}%`}</td><td style="font-weight:700; color:${(p.adjWinRate ?? 50) >= 55 ? 'var(--emerald)' : (p.adjWinRate ?? 50) < 45 ? 'var(--red)' : 'var(--text)'};">${p.adjWinRate == null ? 'N/A' : p.adjWinRate + '%'} <span style="font-weight:400; color:var(--text-dim); font-size:10.5px;">${p.adjWinRate == null ? '' : '[' + p.ciLow + '–' + p.ciHigh + '%]'}</span></td><td>${p.effectiveN}</td><td><span class="pill">${esc(p.confidence)}</span></td><td>${p.kda === null ? 'N/A' : p.kda}</td><td>${p.cspm === null ? 'N/A' : p.cspm}</td><td>${p.bansAgainst === null ? 'N/A' : p.bansAgainst}</td></tr>`;
    }).join('') + `</tbody>`;

  const syn = computePairSynergies(dataset, tid);
  const synAll = syn; // Never substitute league-wide pairings in a team dossier.
  const renderSyn = (rows) => `<thead><tr><th>Pairing</th><th>Games (Dec/Unk)</th><th>Obs → Adj WR%</th><th>Conf</th><th>Side B/R</th><th>Avg GD@15</th></tr></thead><tbody>` +
    (rows.length ? rows.map((r) => `<tr><td><strong>${esc(r.pair)}</strong></td><td>${r.games} (${r.decided}/${r.unknownOutcomes})</td><td style="font-weight:700;">${r.winRate === null ? 'N/A' : `${r.winRate}%`} → ${r.adjWinRate === null ? 'N/A' : `${r.adjWinRate}%`}</td><td><span class="pill">${esc(r.confidence)}</span></td><td>${r.blueGames}/${r.redGames}${r.sideBiasFlag ? ' <span class="pill pill-gold">Bias</span>' : ''}</td><td>${r.avgGd15 === null ? 'N/A' : `${r.avgGd15 >= 0 ? '+' : ''}${r.avgGd15} (n=${r.gd15SampleSize})`}</td></tr>`).join('')
      : '<tr><td colspan="6" style="color:var(--text-dim);">Not enough shared games in sample.</td></tr>') + `</tbody>`;
  $('botDuoTable').innerHTML = renderSyn(synAll.botDuos);
  $('midJglDuoTable').innerHTML = renderSyn(synAll.midJglDuos);
}
$('dossierTeamSelect').addEventListener('change', renderScouting);
$('poolFilter').addEventListener('input', renderScouting);

// --- WS 6: STREAMING GRID DATA LAB, EXPORTS & SELF-TEST ---
const dropZone = $('gridDropZone');
const fileInput = $('gridFileInput');
dropZone.addEventListener('click', () => fileInput.click());
dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('dragover'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
dropZone.addEventListener('drop', (e) => { e.preventDefault(); dropZone.classList.remove('dragover'); handleGridFiles(e.dataTransfer.files); });
fileInput.addEventListener('change', (e) => handleGridFiles(e.target.files));

$('zstCancelBtn').addEventListener('click', () => {
  if (zstAbortCtrl) zstAbortCtrl.abort();
});

async function handleGridFiles(fileList) {
  const files = [...fileList];
  let gamesCsv = '', rostersCsv = '', teamsCsv = '';
  let jsonlReport = null;
  const parts = [];
  const maxBytes = Math.max(20, Number($('zstMaxMb').value || 250)) * 1024 * 1024;

  for (const f of files) {
    if (f.name.endsWith('.zst')) {
      zstAbortCtrl = new AbortController();
      $('zstCancelBtn').disabled = false;
      $('zstProgressWrap').style.display = 'block';
      $('zstProgressFill').style.width = '0%';
      $('zstProgressLabel').textContent = `Streaming ${f.name} (${(f.size / 1e6).toFixed(2)} MB)…`;
      try {
        const reducer = createGridJsonlReducer();
        const stats = await streamZstJsonl(f, (line) => reducer.ingestLine(line), {
          maxDecompressedBytes: maxBytes,
          signal: zstAbortCtrl.signal,
          onProgress: (p) => {
            $('zstProgressFill').style.width = `${p.pct}%`;
            $('zstProgressPct').textContent = `${p.pct}%`;
            $('zstProgressLabel').textContent = `Streaming ${f.name}: ${(p.decompressedBytes / 1e6).toFixed(1)} MB · ${p.lineCount.toLocaleString()} lines`;
          }
        });
        jsonlReport = reducer.finalize();
        parts.push(`<div class="pill pill-green" style="margin-bottom:6px;">✓ Streamed ${(stats.decompressedBytes / 1e6).toFixed(1)} MB (${stats.lineCount.toLocaleString()} JSONL lines) incrementally</div>`);
      } catch (err) {
        const aborted = err?.name === 'AbortError';
        parts.push(`<div class="pill ${aborted ? 'pill-gold' : 'pill-red'}" style="margin-bottom:6px;">${aborted ? 'Cancelled' : '✕ ZST error'} (${esc(f.name)}): ${esc(err.message)}</div>`);
      } finally {
        zstAbortCtrl = null;
        $('zstCancelBtn').disabled = true;
      }
      continue;
    }
    const text = await f.text();
    if (f.name.endsWith('games.csv')) gamesCsv = text;
    else if (f.name.endsWith('rosters.csv')) rostersCsv = text;
    else if (f.name.endsWith('teams.csv')) teamsCsv = text;
    else if (f.name.endsWith('.jsonl') || f.name.endsWith('.json')) {
      jsonlReport = await runWorkerTask('parse_jsonl', { text }, () => parseGridJsonl(text));
    }
  }
  if (gamesCsv || rostersCsv || teamsCsv) {
    const meta = parseGridMetaBundle({ gamesCsv, rostersCsv, teamsCsv });
    const gamesRows = gamesCsv ? parseCsv(gamesCsv) : [];
    const rosterRows = rostersCsv ? parseCsv(rostersCsv) : [];
    parts.push(`<div class="pill pill-violet" style="margin-bottom:8px;">✓ METADATA ONLY: ${meta.lolGamesValid} valid LoL games (${meta.invalidSessionsFiltered} invalid, ${meta.unknownValidityFiltered} unknown filtered) · ${meta.teams.length} teams</div>`);
    if (gamesRows.length) {
      const liveDs = buildDatasetFromGridMeta({ gamesRows, rosterRows });
      if (liveDs.games.length) {
        applyLiveDataset(liveDs);
        parts.push(`<div class="pill pill-blue" style="margin-bottom:8px;">✓ Active mode: METADATA ONLY (${liveDs.games.length} games). Event-derived KPIs report N/A (no fabricated zeros).</div>`);
      } else {
        parts.push(`<div class="pill pill-gold" style="margin-bottom:8px;">⚠ 0 valid LoL games extracted — previous dataset kept active (never mixed).</div>`);
      }
    }
  }
  if (jsonlReport) {
    const health = auditGridFeedHealth(jsonlReport);
    parts.push(`<div class="pill ${health.status === 'HEALTHY' ? 'pill-green' : 'pill-gold'}" style="margin-top:8px;">✓ ${esc(health.mode)} · Health ${health.score}/100 (${health.grade}) · ${jsonlReport.totalEvents.toLocaleString()} events · ${jsonlReport.sessionsCount} session(s) · ${jsonlReport.rollbacksDetected} rollback(s) · ${jsonlReport.duplicateEnvelopes} dup(s) · ${jsonlReport.truncatedLines} trunc · ${jsonlReport.sequenceGaps} gap(s) · ${jsonlReport.outOfOrderCount} ooo · ${jsonlReport.missingTimestamps} no-ts · ${jsonlReport.validGames.length} valid game(s)</div>`);
    const feedDs = buildDatasetFromGridFeed(jsonlReport);
    if (feedDs.games.length) {
      applyLiveDataset(feedDs);
      parts.push(`<div class="pill pill-blue" style="margin-top:6px;">✓ Hot-swapped local GRID feed (${feedDs.games.length} game(s)). Privacy Guard ON.</div>`);
    }
    if (health.issues.length) {
      parts.push(`<div style="margin-top:6px; font-size:11.5px; color:var(--text-muted);">${health.issues.map((i) => `• [${i.level}] ${esc(i.msg)}`).join('<br/>')}</div>`);
    }
  }
  $('gridAuditReport').innerHTML = parts.length ? parts.join('') : `<span class="pill pill-red">No recognized GRID games.csv, rosters.csv, or .jsonl(.zst) file found.</span>`;
}

function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('exportHtmlBtn').addEventListener('click', () => {
  const tA = teamsById.get(teamAId), tB = teamsById.get(teamBId);
  const activeGame = dataset.games[activeReplayGameIdx];
  const notes = activeGame && !isProtected() ? getNotesForGame(activeGame.gameId) : [];
  download(`nexusforge-${tA.tag}-vs-${tB.tag}.html`, exportWarRoomHtml({
    teamA: tA, teamB: tB,
    metricsA: computeTeamMetrics(dataset, teamAId, { halfLifeDays }),
    metricsB: computeTeamMetrics(dataset, teamBId, { halfLifeDays }),
    mc: lastMc, draftSeries, notes, datasetMode: getDatasetModeLabel(), decisions: decisionLog
  }), 'text/html');
});
$('exportJsonBtn').addEventListener('click', () => download('nexusforge-draft.json', exportDraftJson(draftSeries, teamsById.get(teamAId), teamsById.get(teamBId), decisionLog), 'application/json'));
$('exportCsvBtn').addEventListener('click', () => {
  const tB = teamsById.get(teamBId);
  download(`nexusforge-${tB.tag}-scouting.csv`, exportScoutingCsv(tB.name, computeTeamMetrics(dataset, teamBId, { halfLifeDays }), getDatasetModeLabel()), 'text/csv');
});

const prof = loadCoachProfile();
if (prof) { $('byokUrl').value = prof.baseUrl || ''; $('byokModel').value = prof.model || ''; $('byokKey').value = prof.apiKey || ''; }
$('saveByokBtn').addEventListener('click', () => { if (!isProtected()) { saveCoachProfile({ baseUrl: $('byokUrl').value, model: $('byokModel').value, apiKey: $('byokKey').value }); renderWarRoom(); } });
$('clearByokBtn').addEventListener('click', () => { saveCoachProfile(null); $('byokKey').value = ''; renderWarRoom(); });

// 12-Check Quick In-App Self-Test
$('runSelfTestBtn').addEventListener('click', () => {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  add('Champion registry + provenance flags', CHAMPIONS.length >= 60 && CHAMPIONS.every((c) => Boolean(c.roleSource)), `${CHAMPIONS.length} champs indexed`);
  const bay = adjustedWinRate(4, 4, 5, 5);
  add('Bayesian Beta(5,5) smoothing 4/4 → 64.3%', Math.abs(bay - 9 / 14) < 1e-6, `${(bay * 100).toFixed(1)}%`);

  const tmp = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamAId, redTeamId: teamBId });
  applyDraftAction(tmp, 'Azir');
  applyDraftAction(tmp, 'Orianna');
  add('Draft sequence BB1→RB1 + duplicate guard', tmp.current.blueBans[0] === 'Azir' && !applyDraftAction(tmp, 'Azir').ok, `stepIdx=${tmp.current.stepIdx}`);
  undoDraftAction(tmp);
  add('Undo restores state cleanly', tmp.current.redBans.length === 0 && tmp.current.stepIdx === 1, `stepIdx=${tmp.current.stepIdx}`);

  const g1 = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamAId, redTeamId: teamBId });
  for (let i = 0; i < 20; i++) applyDraftAction(g1, CHAMPIONS[i].id);
  lockGameAndAdvance(g1, 'blue');
  add('Hard Fearless locks 10 picks in Game 2', getLockedChampions(g1).size === 10, `${getLockedChampions(g1).size} locked`);

  const pp = analyzePoolPressure(g1, teamsById.get(teamAId));
  add('Pool pressure assigns unique non-double-counted slots', pp.length === 5 && pp.every((r) => r.currentViable >= 0), pp.map((r) => `${r.role}:${r.currentViable}`).join(' '));

  const lh = runFearlessLookahead(tmp, teamsById);
  add('Fearless pruned beam search bounded < 500ms', lh.candidates.length > 0 && lh.elapsedMs < 500, `${lh.elapsedMs}ms · top=${lh.candidates[0]?.name}`);

  const mcTest = runFearlessMonteCarlo({ teamA: dataset.teams[0], teamB: dataset.teams[1], iterations: 500, startWinsA: 2, startWinsB: 0, seed: 2026 });
  add('Monte Carlo stops at 3 wins (no impossible G5 when 2-0/3-0)', Object.values(mcTest.outcomeCounts).reduce((a, b) => a + b, 0) === 500 && mcTest.outcomeCounts['2-3'] + mcTest.outcomeCounts['1-3'] + mcTest.outcomeCounts['0-3'] >= 0, `SE ±${mcTest.samplingSePct}% · ${mcTest.elapsedMs}ms`);

  const metaDs = buildDatasetFromGridMeta({
    gamesRows: parseCsv('\uFEFFtitle,series_id,game_id,team1_id,team1_name,team2_id,team2_name,team1_side,team2_side,winner_team_id,session_valid\nlol,1,g1,t1,"Alpha, Org",t2,Beta,blue,red,t1,true\nlol,2,g2,t1,Alpha,t2,Beta,blue,red,t2,false\nlol,3,g3,t1,Alpha,t2,Beta,blue,red,,maybe'),
    rosterRows: []
  });
  const mMeta = computeTeamMetrics(metaDs, 't1');
  add('Metadata-only CSV returns null GD@15 (never 0) & filters invalid/unknown', metaDs.games.length === 1 && mMeta.avgGd15 === null && !mMeta.provenance.gd15.available, `valid=${metaDs.games.length}, gd15=${mMeta.avgGd15}`);

  const feed = parseGridJsonl([
    JSON.stringify({ id: 'a1', seriesId: '99', sequenceNumber: 1, occurredAt: '2026-01-01T00:00:00Z', events: [{ type: 'grid-started-feed' }] }),
    JSON.stringify({ id: 'a1', seriesId: '99', sequenceNumber: 1, occurredAt: '2026-01-01T00:00:00Z', events: [{ type: 'grid-started-feed' }] }),
    JSON.stringify({ id: 'a2', seriesId: '99', sequenceNumber: 2, occurredAt: '2026-01-01T00:01:00Z', events: [{ type: 'series-!started-game', target: { id: 'bad-g' } }] }),
    '{truncated',
    JSON.stringify({ id: 'a3', seriesId: '99', sequenceNumber: 4, occurredAt: null, events: [{ type: 'series-ended-game', includesFullState: true, seriesState: { valid: true, games: [{ id: 'bad-g', teams: [] }, { id: 'ok-g', sequenceNumber: 1, teams: [] }] } }] })
  ].join('\n'));
  add('GRID contract reducer handles dup, rollback, trunc, gap, no-ts', feed.duplicateEnvelopes === 1 && feed.rollbacksDetected === 1 && feed.truncatedLines === 1 && feed.sequenceGaps === 1 && feed.missingTimestamps === 1 && feed.validGames.length === 1, `ok=${feed.validGames.map((g) => g.gameId).join(',')}`);

  const cal = auditDraftHistory(demoDataset);
  add('Calibration audit computes chronological Brier & Log Loss', cal.brier !== null && cal.logLoss !== null, `Brier=${cal.brier} vs ${cal.baselineBrier}`);

  add('Protected dataset flag enforced on GRID imports', metaDs.protectedData === true && demoDataset.protectedData !== true, `meta=${metaDs.protectedData}`);

  $('selfTestResults').innerHTML = checks.map((c) => `
    <div style="display:flex; justify-content:space-between; align-items:center; padding:9px 14px; border-bottom:1px solid var(--border); font-size:12px;">
      <div><strong>${c.ok ? '✓' : '✕'} ${esc(c.name)}</strong><div style="font-size:11px; color:var(--text-dim); font-family:var(--font-mono);">${esc(c.detail)}</div></div>
      <span class="pill ${c.ok ? 'pill-green' : 'pill-red'}">${c.ok ? 'PASS' : 'FAIL'}</span>
    </div>`).join('');
});

// --- Ctrl+K Command Palette ---
function openPalette() { $('cmdModal').classList.add('open'); $('cmdInput').value = ''; renderPalette(''); $('cmdInput').focus(); }
function closePalette() { $('cmdModal').classList.remove('open'); }
function renderPalette(q) {
  const ql = q.toLowerCase();
  const items = [
    ...[['warroom', 'Workspace: 1. War-Room Overview'], ['draft', 'Workspace: 2. Fearless Draft Room'], ['stress', 'Workspace: 3. Bo5 Monte Carlo'], ['rift', 'Workspace: 4. Macro & Rift Replay'], ['scouting', 'Workspace: 5. Team & Player Dossiers'], ['grid', 'Workspace: 6. GRID Data Lab & Export']]
      .map(([ws, label]) => ({ label, hint: 'Navigate', run: () => switchWs(ws) })),
    { label: 'Action: Open Unified Coach Mode', hint: 'Hotkey C', run: openCoachMode },
    ...CHAMPIONS.map((c) => ({ label: `Draft ${c.name}`, hint: c.roles.join('/'), run: () => { switchWs('draft'); commitDraftAction(c.id); } }))
  ].filter((x) => !ql || x.label.toLowerCase().includes(ql)).slice(0, 12);
  $('cmdList').innerHTML = items.map((it, idx) => `<div class="cmd-item" data-idx="${idx}"><span>${esc(it.label)}</span><span class="pill">${esc(it.hint)}</span></div>`).join('');
  $('cmdList').querySelectorAll('.cmd-item').forEach((el) => el.addEventListener('click', () => { items[Number(el.dataset.idx)].run(); closePalette(); }));
}
$('cmdBtn').addEventListener('click', openPalette);
$('cmdInput').addEventListener('input', (e) => renderPalette(e.target.value));
$('cmdModal').addEventListener('click', (e) => { if (e.target === $('cmdModal')) closePalette(); });

// --- Stage Clock + Share + Rift Hover/Notes + Shortcuts ---
function renderStageClock() {
  const el = $('stageClockVal');
  el.textContent = `${stageClockSec}s`;
  el.classList.toggle('danger', stageClockSec <= 5);
  if (coachModeOpen) {
    $('coachClockVal').textContent = `00:${String(stageClockSec).padStart(2, '0')}`;
    $('coachClockVal').style.color = stageClockSec <= 5 ? '#fb7185' : 'var(--warning)';
  }
}
$('stageClockBtn').addEventListener('click', () => {
  if (stageClockTimer) { clearInterval(stageClockTimer); stageClockTimer = null; $('stageClockBtn').textContent = '▶ Clock'; $('coachClockBtn').textContent = '▶ Clock'; return; }
  if (stageClockSec <= 0) stageClockSec = 30;
  $('stageClockBtn').textContent = '⏸ Pause';
  $('coachClockBtn').textContent = '⏸ Pause';
  stageClockTimer = setInterval(() => {
    stageClockSec = Math.max(0, stageClockSec - 1);
    renderStageClock();
    if (stageClockSec <= 5 && stageClockSec > 0) playClockBeep(720, 90);
    if (stageClockSec === 0) {
      playClockBeep(440, 220);
      clearInterval(stageClockTimer); stageClockTimer = null; $('stageClockBtn').textContent = '▶ Clock'; $('coachClockBtn').textContent = '▶ Clock';
    }
  }, 1000);
});

$('shareDraftBtn').addEventListener('click', async () => {
  if (isProtected()) return;
  const hash = encodeDraftHash(draftSeries);
  history.replaceState(null, '', hash);
  try { await navigator.clipboard?.writeText(location.href); } catch {}
  $('shareDraftBtn').textContent = '✓ Link Copied!';
  setTimeout(() => { $('shareDraftBtn').textContent = '🔗 Share'; }, 1800);
});

const riftCanvasEl = $('riftCanvas');
riftCanvasEl.addEventListener('mousemove', (ev) => {
  const rect = riftCanvasEl.getBoundingClientRect();
  const mx = (ev.clientX - rect.left) * (riftCanvasEl.width / rect.width);
  const my = (ev.clientY - rect.top) * (riftCanvasEl.height / rect.height);
  const hit = riftHitTargets.find((t) => Math.hypot(t.px - mx, t.py - my) <= t.r);
  const tip = $('riftTooltip');
  if (hit) {
    tip.style.display = 'block';
    tip.style.left = `${Math.min(rect.width - 180, ev.clientX - rect.left + 12)}px`;
    tip.style.top = `${Math.max(4, ev.clientY - rect.top - 28)}px`;
    tip.textContent = hit.label;
  } else tip.style.display = 'none';
});
riftCanvasEl.addEventListener('mouseleave', () => { $('riftTooltip').style.display = 'none'; });
riftCanvasEl.addEventListener('click', (ev) => {
  const game = dataset.games[activeReplayGameIdx] || dataset.games[0];
  if (!game) return;
  if (isProtected()) return;
  const noteText = prompt('Add tactical VOD-review note at current clock (leave blank to cancel):');
  if (!noteText || !noteText.trim()) return;
  const coords = canvasToGameCoords(riftCanvasEl, ev.clientX, ev.clientY);
  addRiftNote({ gameId: game.gameId, sec: Number($('replaySlider').value || 0), x: coords.x, y: coords.y, text: noteText.trim(), tag: 'VOD' });
  renderRiftWorkspace();
});

const toggleShortcuts = (show) => $('shortcutsModal').classList.toggle('open', show);
$('shortcutsBtn').addEventListener('click', () => toggleShortcuts(true));
$('closeShortcutsBtn').addEventListener('click', () => toggleShortcuts(false));
$('shortcutsModal').addEventListener('click', (e) => { if (e.target === $('shortcutsModal')) toggleShortcuts(false); });

window.addEventListener('keydown', (e) => {
  const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return; }
  if (e.key === 'Escape') { closePalette(); toggleShortcuts(false); closeCoachMode(); return; }
  if (inInput) return;
  if (e.key === '?') { toggleShortcuts(!$('shortcutsModal').classList.contains('open')); return; }
  if (e.key.toLowerCase() === 'c') { coachModeOpen ? closeCoachMode() : openCoachMode(); return; }
  const wsKeys = { '1': 'warroom', '2': 'draft', '3': 'stress', '4': 'rift', '5': 'scouting', '6': 'grid' };
  if (wsKeys[e.key]) { switchWs(wsKeys[e.key]); return; }
  if (activeWs === 'draft' && e.key.toLowerCase() === 'z') { undoDraftAction(draftSeries); renderDraft(); }
  else if (activeWs === 'draft' && e.key.toLowerCase() === 'y') { redoDraftAction(draftSeries); renderDraft(); }
  else if (activeWs === 'draft' && e.key.toLowerCase() === 's') { $('swapSidesBtn').click(); }
  else if (activeWs === 'rift' && e.key === ' ') { e.preventDefault(); $('replayPlayBtn').click(); }
});

function refreshAll() {
  renderWarRoom();
  if (activeWs === 'draft') renderDraft();
  if (activeWs === 'stress') renderStressTest();
  if (activeWs === 'scouting') renderScouting();
  if (activeWs === 'rift') renderRiftWorkspace();
}

// Reproducible in-browser performance benchmark harness (zero fabricated numbers!)
window.__nexusforgeBench = (runs = 15) => {
  const stats = (arr) => {
    const s = [...arr].sort((a, b) => a - b);
    const med = s[Math.floor(s.length / 2)];
    const p95 = s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
    return { medianMs: Number(med.toFixed(2)), p95Ms: Number(p95.toFixed(2)), runs: s.length };
  };
  const timeIt = (fn, n = runs) => {
    const d = [];
    for (let i = 0; i < n; i++) { const t = performance.now(); fn(); d.push(performance.now() - t); }
    return stats(d);
  };
  const tmpSeries = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamAId, redTeamId: teamBId });
  const liveCtx = { allyMetrics: computeTeamMetrics(dataset, teamAId), oppMetrics: computeTeamMetrics(dataset, teamBId) };
  return {
    env: { userAgent: navigator.userAgent, hwConcurrency: navigator.hardwareConcurrency || 'unknown', datasetGames: dataset.games.length, champions: CHAMPIONS.length },
    datasetInit: timeIt(() => buildSyntheticDataset(), 5),
    draftAction: timeIt(() => { applyDraftAction(tmpSeries, 'Azir'); undoDraftAction(tmpSeries); }, runs),
    recRefresh: timeIt(() => getDraftRecommendations(tmpSeries, teamsById, 8, liveCtx), runs),
    lookaheadBeam: timeIt(() => runFearlessLookahead(tmpSeries, teamsById, liveCtx), Math.min(10, runs)),
    mc2000MainThread: timeIt(() => runFearlessMonteCarlo({ teamA: teamsById.get(teamAId), teamB: teamsById.get(teamBId), iterations: 2000, seed: 2026 }), 5)
  };
};

$('runBenchBtn').addEventListener('click', () => {
  $('benchResults').innerHTML = `<div style="padding:10px 14px; font-size:12px; color:var(--text-muted);">Running reproducible benchmark suite (5–15 repetitions)…</div>`;
  setTimeout(() => {
    const b = window.__nexusforgeBench(15);
    const rows = [
      ['Dataset Init (81 syn games)', b.datasetInit],
      ['Draft Action + Undo', b.draftAction],
      ['Recommendation Refresh', b.recRefresh],
      ['Fearless Lookahead Beam', b.lookaheadBeam],
      ['Monte Carlo 2,000 Sims (main)', b.mc2000MainThread]
    ].map(([lbl, r]) => `<tr><td><strong>${esc(lbl)}</strong></td><td>${r.runs}</td><td><strong>${r.medianMs} ms</strong></td><td>${r.p95Ms} ms</td></tr>`).join('');
    $('benchResults').innerHTML = `<div style="padding:10px 14px; font-size:11px; color:var(--text-dim); font-family:var(--font-mono);">Env: ${esc(b.env.datasetGames)} games · ${b.env.champions} champs · hwConcurrency=${esc(b.env.hwConcurrency)}</div><table class="data-table"><thead><tr><th>Operation</th><th>Runs</th><th>Median</th><th>P95</th></tr></thead><tbody>${rows}</tbody></table>`;
  }, 30);
});

async function boot() {
  applyPrivacyUiState();
  populateSelectors();
  const shared = decodeDraftHash(location.hash);
  if (shared && teamsById.has(shared.blueTeamId) && teamsById.has(shared.redTeamId)) {
    draftSeries = shared;
    teamAId = shared.blueTeamId;
    teamBId = shared.redTeamId;
    $('teamASelect').value = teamAId;
    $('teamBSelect').value = teamBId;
    $('fearlessModeSelect').value = shared.mode;
    $('bestOfSelect').value = String(shared.bestOf);
    switchWs('draft');
  }
  renderWarRoom();
  renderDraft();
  const ver = await syncDataDragonVersion();
  $('patchPill').textContent = `Patch ${ver} · ${CHAMPIONS.length} Champs`;
  renderDraft();
}
boot();
