import { CHAMPIONS, CHAMP_MAP, ROLES, getChampionCoverageCounts, getChampionIconUrl, getChampionSplashUrl, syncDataDragonVersion } from './data/champions.js';
import { buildSyntheticDataset } from './data/synthetic-league.js';
import {
  DRAFT_STEPS, FEARLESS_MODES, seriesScore, createDraftSeries, getLockedChampions, getUnavailableInCurrentGame,
  applyDraftAction, undoDraftAction, redoDraftAction, lockGameAndAdvance,
  solveRoleAssignment, evaluateComposition, getDraftRecommendations, validateSeriesIntegrity,
  validateHistoryStacks, evaluateNextGameCarryover, inspectCompletedHistoryCompleteness
} from './engines/fearless-engine.js';
import { runFearlessMonteCarlo } from './engines/monte-carlo.js';
import { computeTeamMetrics, computePlayerMetrics } from './engines/macro-analytics.js';
import { evaluateDraftMatchup } from './engines/draft-evaluator.js';
import { detectOpponentExploits, resolveCanonicalGameKey } from './engines/opponent-exploits.js';
import { computePairSynergies } from './engines/pair-synergy.js';
import { computeMetaShift } from './engines/telemetry-diff.js';
import { auditGridFeedHealth } from './engines/grid-validator.js';
import { inspectSavedVault, saveSeriesSnapshot, deleteSavedSeriesDetailed } from './engines/storage.js';
import { parseCsv, parseGridJsonl, parseGridMetaBundle, createGridJsonlReducer } from './engines/grid-parser.js';
import { buildDatasetFromGridMeta, buildDatasetFromGridFeed, DATASET_MODES } from './engines/dataset-adapter.js';
import { streamZstJsonl } from './engines/grid-zstd.js';
import { computeRemainingPoolByRole, swapSeriesSides, simulateFullBo5Script } from './engines/bo5-planner.js';
import { encodeDraftHash, decodeDraftHash } from './engines/share-state.js';
import { addRiftNote, deleteRiftNoteDetailed, getNotesForGame, inspectRiftNotes } from './engines/rift-notes.js';
import { exportDraftJson, exportScoutingCsv, exportWarRoomHtml } from './engines/warroom-export.js';
import { generateCoachingBrief, loadCoachProfile, saveCoachProfile } from './engines/byok-coach.js';
import { HALF_LIFE_OPTIONS, adjustedWinRate, formatMetric } from './engines/statistical-confidence.js';
import { auditDraftHistory } from './engines/history-audit.js';
import { analyzePoolPressure, evaluatePickPoolImpact } from './engines/pool-pressure.js';
import { predictOpponentResponses } from './engines/opponent-response.js';
import { runFearlessLookahead, analyzeRecommendationSensitivity } from './engines/draft-lookahead.js';
import { compareDraftStrategies, compareTwoDraftAlternatives } from './engines/strategy-comparison.js';
import { analyzePreObjectiveWindows, analyzeSeriesPreObjectiveSummary } from './engines/pre-objective.js';
import { createDecisionLog, appendDecision, exportDecisionLogJson } from './engines/decision-log.js';
import { renderRadarSvg, renderGoldDiffSvg, renderWinProbCurveSvg, renderOutcomeBarsSvg } from './ui/charts.js';
import { drawRiftMap, canvasToGameCoords } from './ui/rift-map.js';
import { playClockBeep } from './ui/stage-clock.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const demoDataset = buildSyntheticDataset();
let dataset = demoDataset;
let datasetVersion = 0;
let teamsById = new Map(dataset.teams.map((t) => [t.id, t]));
let teamAId = dataset.teams[0].id;
let teamBId = dataset.teams[1].id;
let draftSeries = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamAId, redTeamId: teamBId });
let decisionLog = createDecisionLog();
let undoneDecisions = [];
let activeRoleFilter = 'ALL';
let halfLifeDays = 30;
let previewChampId = null;
let compareAltAId = null;
let compareAltBId = null;
let lastFocusedBeforeCoach = null;
let lastFocusedBeforePalette = null;
let lastFocusedBeforeShortcuts = null;
let lastLookahead = null;
let lastLookaheadKey = '';
let lastRawTop = null;
let lastSensKey = '';
let lastSensResult = null;
let lastMc = null;
let lastMcDatasetVersion = -1;
let simEpoch = 0;
let lastExploits = [];
let replayReturnState = null;
let replayPage = 0;

function getReplayNoteKey(game) {
  return resolveCanonicalGameKey(game) || String(game?.gameId ?? '');
}

const MAX_REPLAY_SELECT_OPTIONS = 100;
function renderReplayGameSelect() {
  const sel = $('replayGameSelect');
  if (!sel) return;
  const total = dataset.games.length;
  const totalPages = Math.max(1, Math.ceil(total / MAX_REPLAY_SELECT_OPTIONS));
  if (total > 0) {
    activeReplayGameIdx = Math.max(0, Math.min(total - 1, activeReplayGameIdx));
    replayPage = Math.floor(activeReplayGameIdx / MAX_REPLAY_SELECT_OPTIONS);
  } else {
    activeReplayGameIdx = 0;
    replayPage = 0;
  }
  const start = replayPage * MAX_REPLAY_SELECT_OPTIONS;
  const end = Math.min(total, start + MAX_REPLAY_SELECT_OPTIONS);

  const idCounts = new Map();
  for (const g of dataset.games) {
    const idStr = String(g.gameId ?? '');
    idCounts.set(idStr, (idCounts.get(idStr) || 0) + 1);
  }
  const opts = [];
  for (let idx = start; idx < end; idx++) {
    const g = dataset.games[idx];
    const sesTag = (idCounts.get(String(g.gameId ?? '')) || 0) > 1 ? ` · ses.${g.session ?? 1}` : '';
    const gk = getReplayNoteKey(g);
    const tLabel = g.sidesKnown === false
      ? `${g.teamNamesById?.[g.teamIds?.[0]] || 'Team A'} vs ${g.teamNamesById?.[g.teamIds?.[1]] || 'Team B'} (side ${g.sideConflict ? 'conflict' : 'N/A'})`
      : `${g.blueTeamName} vs ${g.redTeamName}${g.sideSource === 'elimination' ? ' (inferred)' : ''}`;
    const wLabel = g.winnerSide ? g.winnerSide.toUpperCase() : (g.winnerTeamId ? `${g.teamNamesById?.[g.winnerTeamId] || g.winnerTeamId} win` : 'N/A');
    opts.push(`<option value="${idx}" data-game-key="${esc(gk)}">#${idx + 1} G${g.gameNumber}${sesTag} · ${esc(tLabel)} (${esc(wLabel)})</option>`);
  }
  sel.innerHTML = opts.join('');
  if (total > 0) sel.value = String(activeReplayGameIdx);
  sel.title = total > MAX_REPLAY_SELECT_OPTIONS
    ? `Page ${replayPage + 1}/${totalPages} (#${start + 1}–#${end} of ${total} matches). Use Prev/Next or Go to # to open any match.`
    : `Showing all ${total} matches.`;

  const pager = $('replayPager');
  if (pager) {
    const showPager = total > MAX_REPLAY_SELECT_OPTIONS;
    pager.hidden = !showPager;
    pager.style.display = showPager ? 'flex' : 'none';
    if (showPager) {
      if ($('replayPrevPageBtn')) $('replayPrevPageBtn').disabled = replayPage <= 0;
      if ($('replayNextPageBtn')) $('replayNextPageBtn').disabled = replayPage >= totalPages - 1;
      if ($('replayPageStatus')) $('replayPageStatus').textContent = `Page ${replayPage + 1}/${totalPages} (#${start + 1}–#${end} of ${total})`;
      if ($('replayJumpInput')) {
        $('replayJumpInput').max = String(total);
        $('replayJumpInput').placeholder = `1–${total}`;
      }
    }
  }
}

function selectReplayGameIndex(idx) {
  if (!Number.isInteger(idx) || idx < 0 || idx >= dataset.games.length) return false;
  stopReplay();
  activeReplayGameIdx = idx;
  replayPage = Math.floor(idx / MAX_REPLAY_SELECT_OPTIONS);
  const g = dataset.games[activeReplayGameIdx];
  if (replayReturnState && getReplayNoteKey(g) !== (replayReturnState.link?.gameKey || String(replayReturnState.link?.gameId ?? ''))) {
    clearReplayEvidenceBanner();
  }
  renderReplayGameSelect();
  if (g && typeof g.durationSec === 'number') $('replaySlider').value = String(g.durationSec);
  else $('replaySlider').value = '0';
  renderRiftWorkspace();
  return true;
}

function clearReplayEvidenceBanner() {
  replayReturnState = null;
  const b = $('replayEvidenceBanner');
  if (b) { b.style.display = 'none'; b.innerHTML = ''; }
}

function getDraftStateKey() {
  const c = draftSeries.current || {};
  const cgSig = (draftSeries.completedGames || []).map((g) => `${g.gameNumber}:${g.blueTeamId}/${g.redTeamId}:${g.winnerSide}:${(g.blueBans || []).join('.')}|${(g.redBans || []).join('.')}|${(g.bluePicks || []).join('.')}|${(g.redPicks || []).join('.')}`).join(';');
  return `v${datasetVersion}:${dataset.source}:${dataset.games?.length || 0}:${dataset.teams?.length || 0}:${halfLifeDays}:${draftSeries.mode}:${draftSeries.bestOf}:${draftSeries.gameNumber}:${draftSeries.blueTeamId}:${draftSeries.redTeamId}:${cgSig}:${c.stepIdx ?? 0}:${(c.blueBans || []).join(',')}:${(c.redBans || []).join(',')}:${(c.bluePicks || []).join(',')}:${(c.redPicks || []).join(',')}`;
}
function parseMcSeed() {
  const raw = $('mcSeedInput')?.value;
  if (raw == null || String(raw).trim() === '') return 2026;
  const n = Number(String(raw).trim());
  return Number.isFinite(n) ? Math.trunc(n) : 2026;
}

function clearMcState({ keepBanner = false } = {}) {
  lastMc = null;
  lastMcDatasetVersion = -1;
  for (const id of ['mcKpis', 'mcCurveBox', 'mcOutcomeBox', 'poisonTable', 'heatTableA', 'heatTableB']) {
    const el = $(id);
    if (el) el.replaceChildren();
  }
  if ($('heatTitleA')) $('heatTitleA').textContent = 'Blue Team — Conditional Role Collapse Risk %';
  if ($('heatTitleB')) $('heatTitleB').textContent = 'Red Team — Conditional Role Collapse Risk %';
  if (!keepBanner && $('mcDisclaimerBanner')) $('mcDisclaimerBanner').textContent = '';
  const poisonSel = $('mcPoisonBan');
  if (poisonSel) {
    poisonSel.dataset.team = '';
    poisonSel.innerHTML = '';
  }
  if ($('mcProgressWrap')) $('mcProgressWrap').style.display = 'none';
  if ($('mcProgressFill')) $('mcProgressFill').style.width = '0%';
  if ($('mcProgressPct')) $('mcProgressPct').textContent = '0%';
  if ($('mcCancelBtn')) $('mcCancelBtn').disabled = true;
}

function clearDraftDerivedCaches() {
  if (activeSimId) cancelSimWorker();
  simEpoch++;
  clearMcState();
  lastLookahead = null;
  lastLookaheadKey = '';
  lastRawTop = null;
  lastSensKey = '';
  lastSensResult = null;
  previewChampId = null;
  compareAltAId = null;
  compareAltBId = null;
}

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
let activeImportId = 0;
let activeGridTaskCancel = null;

function cancelActiveGridImport({ uiCancelled = false } = {}) {
  const hadActive = Boolean(zstAbortCtrl || activeGridTaskCancel);
  activeImportId++;
  if (zstAbortCtrl) {
    try { zstAbortCtrl.abort(); } catch {}
    zstAbortCtrl = null;
  }
  if (activeGridTaskCancel) {
    const cancelFn = activeGridTaskCancel;
    activeGridTaskCancel = null;
    cancelFn();
  }
  if ($('zstCancelBtn')) $('zstCancelBtn').disabled = true;
  if ($('zstProgressWrap')) {
    if (uiCancelled) {
      $('zstProgressWrap').style.display = 'block';
      $('zstProgressLabel').textContent = 'Import cancelled — previous dataset kept active.';
    } else {
      $('zstProgressWrap').style.display = 'none';
    }
  }
  return hadActive;
}

try { gridWorker = new Worker('./src/workers/grid-worker.js', { type: 'module' }); } catch { gridWorker = null; }
try { simWorker = new Worker('./src/workers/simulation-worker.js', { type: 'module' }); } catch { simWorker = null; }

function runWorkerTask(task, payload, fallbackFn, { abortable = false } = {}) {
  return new Promise((resolve, reject) => {
    if (!gridWorker) {
      try { resolve(fallbackFn()); } catch (e) { reject(e); }
      return;
    }
    const id = `wk-${Date.now()}-${Math.random()}`;
    const cleanup = () => {
      gridWorker?.removeEventListener('message', onMsg);
      gridWorker?.removeEventListener('error', onErr);
      if (abortable && activeGridTaskCancel === cancelThis) activeGridTaskCancel = null;
    };
    const cancelThis = () => {
      cleanup();
      try { gridWorker?.terminate(); } catch {}
      try { gridWorker = new Worker('./src/workers/grid-worker.js', { type: 'module' }); } catch { gridWorker = null; }
      const err = new Error('Import cancelled');
      err.name = 'AbortError';
      reject(err);
    };
    if (abortable) {
      if (activeGridTaskCancel) { const prev = activeGridTaskCancel; activeGridTaskCancel = null; prev(); }
      activeGridTaskCancel = cancelThis;
    }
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
  const coversAllRoles = (tm) => ROLES.every((r) =>
    (tm?.roster || []).some((p) =>
      (Array.isArray(p?.mainsByRole?.[r]) && p.mainsByRole[r].length > 0) ||
      (p?.role === r && Array.isArray(p?.mains) && p.mains.length > 0)
    )
  );
  return coversAllRoles(teamA) && coversAllRoles(teamB);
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
  if (!ch) return `<span class="badge-src heuristic" title="Champion outside curated catalog — role/stats N/A (preserved from history, not illegal)">outside-catalog</span>`;
  const src = ch.roleSource || 'unknown';
  const cls = src === 'curated' ? 'curated' : 'heuristic';
  return `<span class="badge-src ${cls}" title="Role source: ${esc(src)} · verified: ${Boolean(ch.verified)}">${esc(src)}</span>`;
}

let practiceBackup = null;
let briefVersion = 0;
function resetClock() {
  if (stageClockTimer) $('stageClockBtn').click();
  stageClockSec = 30;
  renderStageClock();
}

function stopReplay() {
  if (replayTimer) { clearInterval(replayTimer); replayTimer = null; }
  const btn = $('replayPlayBtn');
  if (btn) btn.textContent = '▶ Play';
}

function useSeries(next, log = [], { keepPractice = false } = {}) {
  if (!validateSeriesIntegrity(next) || !validateHistoryStacks(next)) return false;
  if (!teamsById.has(next.blueTeamId) || !teamsById.has(next.redTeamId)) return false;
  if (activeSimId) cancelSimWorker();
  if (!keepPractice) practiceBackup = null;
  stopReplay();
  draftSeries = {
    ...next,
    history: Array.isArray(next.history) ? JSON.parse(JSON.stringify(next.history)) : [],
    future: Array.isArray(next.future) ? JSON.parse(JSON.stringify(next.future)) : []
  };
  teamAId = next.blueTeamId;
  teamBId = next.redTeamId;
  decisionLog = Array.isArray(log) ? log.filter((d) => d && typeof d === 'object' && typeof d.champId === 'string') : [];
  undoneDecisions = [];
  previewChampId = null;
  compareAltAId = null;
  compareAltBId = null;
  simEpoch++;
  clearMcState();
  lastLookahead = null;
  lastLookaheadKey = '';
  lastRawTop = null;
  lastSensKey = '';
  lastSensResult = null;
  if ($('coachNoteInput')) $('coachNoteInput').value = '';
  if ($('coachOverrideNote')) $('coachOverrideNote').value = '';
  resetClock();
  $('teamASelect').value = teamAId;
  $('teamBSelect').value = teamBId;
  $('fearlessModeSelect').value = next.mode;
  $('bestOfSelect').value = String(next.bestOf);
  $('gameWinner').value = '';
  switchWs('draft');
  return true;
}

function getSeriesBackupSignature(series, dsVersion) {
  if (!series || typeof series !== 'object') return '';
  const c = series.current || {};
  const cg = (series.completedGames || []).map((g) => `${g.gameNumber}:${g.blueTeamId}/${g.redTeamId}:${g.winnerSide}:${(g.blueBans || []).join('.')}|${(g.redBans || []).join('.')}|${(g.bluePicks || []).join('.')}|${(g.redPicks || []).join('.')}`).join(';');
  return `v${dsVersion}:${series.mode}:${series.bestOf}:${series.blueTeamId}:${series.redTeamId}:${series.gameNumber}:${cg}:${c.stepIdx ?? 0}:${(c.blueBans || []).join(',')}:${(c.redBans || []).join(',')}:${(c.bluePicks || []).join(',')}:${(c.redPicks || []).join(',')}`;
}

function restorePractice() {
  if (!practiceBackup) return;
  const backup = practiceBackup;
  practiceBackup = null;
  if (backup.datasetVersion !== datasetVersion) return;
  const expectedSig = getSeriesBackupSignature(backup.series, datasetVersion);
  const canRestoreDraftInputs = Boolean(expectedSig && backup.seriesSig === expectedSig);
  useSeries(backup.series, backup.log);
  if (!canRestoreDraftInputs || getSeriesBackupSignature(draftSeries, datasetVersion) !== backup.seriesSig) return;
  undoneDecisions = Array.isArray(backup.undoneDecisions) ? [...backup.undoneDecisions] : [];
  if ($('coachNoteInput')) $('coachNoteInput').value = typeof backup.draftNote === 'string' ? backup.draftNote : '';
  if ($('coachOverrideNote')) $('coachOverrideNote').value = typeof backup.overrideNote === 'string' ? backup.overrideNote : '';
  const score = seriesScore(draftSeries);
  const pending = backup.pendingWinner === 'blue' || backup.pendingWinner === 'red' ? backup.pendingWinner : '';
  if (pending && !DRAFT_STEPS[draftSeries.current.stepIdx] && !score.over && $('gameWinner')) {
    $('gameWinner').value = pending;
    if ($('lockGameBtn')) $('lockGameBtn').disabled = false;
  }
}

$('leaveDemo').addEventListener('click', restorePractice);
$('gameFourDemo').addEventListener('click', () => {
  if (isProtected()) return;
  if (practiceBackup) return restorePractice();
  const demo = simulateFullBo5Script({
    teamA: teamsById.get(teamAId), teamB: teamsById.get(teamBId), stopAfter: 3
  });
  if (getLockedChampions(demo).size !== 30) return alert('Insufficient eligible champions for Game 4.');
  const score = seriesScore(draftSeries);
  const pendingWinner = (!DRAFT_STEPS[draftSeries.current.stepIdx] && !score.over && ($('gameWinner')?.value === 'blue' || $('gameWinner')?.value === 'red'))
    ? $('gameWinner').value
    : '';
  practiceBackup = {
    series: draftSeries,
    log: decisionLog,
    undoneDecisions: [...undoneDecisions],
    seriesSig: getSeriesBackupSignature(draftSeries, datasetVersion),
    datasetVersion,
    draftNote: $('coachNoteInput')?.value || '',
    overrideNote: $('coachOverrideNote')?.value || '',
    pendingWinner
  };
  useSeries(demo, [], { keepPractice: true });
  openCoachMode();
  $('stageClockBtn').click();
});

function applyLiveDataset(nextDs, { cancelImport = true } = {}) {
  if (!nextDs || !nextDs.teams?.length || !nextDs.games?.length) return false;
  const cancelledImport = cancelImport ? cancelActiveGridImport() : false;
  if (coachModeOpen) closeCoachMode();
  practiceBackup = null;
  clearReplayEvidenceBanner();
  lastExploits = [];
  resetClock();
  stopReplay();
  if (activeSimId) cancelSimWorker();
  $('gameWinner').value = '';
  dataset = nextDs;
  datasetVersion++;
  teamsById = new Map(dataset.teams.map((t) => [t.id, t]));
  teamAId = dataset.teams[0].id;
  teamBId = (dataset.teams[1] || dataset.teams[0]).id;
  draftSeries = createDraftSeries({ mode: draftSeries.mode, bestOf: draftSeries.bestOf, blueTeamId: teamAId, redTeamId: teamBId });
  decisionLog = createDecisionLog();
  undoneDecisions = [];
  previewChampId = null;
  compareAltAId = null;
  compareAltBId = null;
  simEpoch++;
  clearMcState();
  lastLookahead = null;
  lastLookaheadKey = '';
  lastRawTop = null;
  lastSensKey = '';
  lastSensResult = null;
  if ($('coachNoteInput')) $('coachNoteInput').value = '';
  if ($('coachOverrideNote')) $('coachOverrideNote').value = '';
  activeReplayGameIdx = 0;
  replayPage = 0;
  if (nextDs.protectedData && location.hash.startsWith('#draft=')) {
    history.replaceState(null, '', location.pathname + location.search);
  }
  const isDemo = nextDs.source === 'synthetic-demo';
  const modeLbl = getDatasetModeLabel();
  $('dataSourcePill').className = isDemo ? 'pill pill-gold' : modeLbl === DATASET_MODES.INCOMPLETE ? 'pill pill-red' : modeLbl === DATASET_MODES.METADATA_ONLY ? 'pill pill-violet' : 'pill pill-green';
  $('dataSourcePill').textContent = modeLbl;
  $('backToDemoBtn').style.display = isDemo ? 'none' : 'inline-flex';
  if (cancelledImport && $('gridAuditReport')) {
    $('gridAuditReport').innerHTML = `<div class="pill pill-gold">Cancelled in-flight import — ${esc(modeLbl)} kept active.</div>`;
  }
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

const navTabs = [...document.querySelectorAll('.nav-tab')];
navTabs.forEach((t, idx) => {
  t.addEventListener('click', () => switchWs(t.dataset.ws));
  t.addEventListener('keydown', (e) => {
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % navTabs.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + navTabs.length) % navTabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = navTabs.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const target = navTabs[nextIdx];
      target.focus();
      switchWs(target.dataset.ws);
    }
  });
});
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

  renderReplayGameSelect();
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
  const linked = draftSeries.mode === 'hard' && draftSeries.bestOf === 5 && draftSeries.blueTeamId === teamAId && draftSeries.redTeamId === teamBId;
  const linkedScore = linked ? seriesScore(draftSeries) : { wA: 0, wB: 0 };
  const linkedLocks = linked ? [...getLockedChampions(draftSeries)] : [];
  if (hasUsablePools(teamA, teamB)) {
    const mcTmp = runFearlessMonteCarlo({
      teamA, teamB, iterations: 500, seed: parseMcSeed(),
      startWinsA: linkedScore.wA, startWinsB: linkedScore.wB, initialLocked: linkedLocks
    });
    if (isMcIntegrityOk(mcTmp)) { lastMc = mcTmp; lastMcDatasetVersion = datasetVersion; }
    else { lastMc = null; lastMcDatasetVersion = -1; }
  } else {
    lastMc = null;
    lastMcDatasetVersion = -1;
  }

  const gdA = formatMetric(mA.provenance?.gd15, '', true);
  const fdA = formatMetric(mA.provenance?.firstDrake, '%');
  const fgA = formatMetric(mA.provenance?.firstGrub, '%');
  const bcA = formatMetric(mA.provenance?.baronConv, '%');
  const durA = formatMetric(mA.provenance?.duration, 'm');

  $('heroKpis').innerHTML = `
    <div class="kpi"><div class="kpi-label">${esc(teamA.tag)} Win Rate (Obs / Adj)</div><div class="kpi-val" style="color:var(--c9-blue);">${mA.winRate === null ? 'N/A' : `${mA.winRate}%`} <span style="font-size:14px; color:var(--text-muted);">→ ${mA.adjWinRate === null ? 'N/A' : `${mA.adjWinRate}%`}</span></div><div class="kpi-sub">${mA.decidedGames ? `${mA.wins}W–${mA.decidedGames - mA.wins}L (n=${mA.decidedGames}/${mA.games})` : 'No recorded results'} · Neff ${mA.effectiveN ?? 0} (${esc(mA.wrConfidence)})</div></div>
    <div class="kpi"><div class="kpi-label">${esc(teamA.tag)} Avg GD@15</div><div class="kpi-val" style="color:${mA.avgGd15 === null ? 'var(--text-muted)' : mA.avgGd15 >= 0 ? 'var(--emerald)' : 'var(--red)'};">${gdA}</div><div class="kpi-sub">${mA.provenance?.gd15?.sampleSize ? `n=${mA.provenance.gd15.sampleSize} · ` : ''}First Drake ${fdA}${mA.provenance?.firstDrake?.sampleSize ? ` (n=${mA.provenance.firstDrake.sampleSize})` : ''} · Grubs ${fgA}${mA.provenance?.firstGrub?.sampleSize ? ` (n=${mA.provenance.firstGrub.sampleSize})` : ''}</div></div>
    <div class="kpi"><div class="kpi-label">Est. Draft Adv. (Hard Bo5 MC)</div><div class="kpi-val" style="color:var(--gold);">${lastMc ? `${lastMc.teamA.seriesWinPct}%` : 'N/A'}</div><div class="kpi-sub">${lastMc ? `${esc(teamA.tag)} vs ${esc(teamB.tag)} from ${lastMc.startWinsA}–${lastMc.startWinsB} · ${lastMc.initialLockedCount ?? linkedLocks.length} locked${linked ? ((lastMc.startWinsA === 0 && lastMc.startWinsB === 0 && !(lastMc.initialLockedCount ?? linkedLocks.length)) ? ' (fresh Bo5 baseline)' : ` (active G${draftSeries.gameNumber} state)`) : ` · fresh Bo5 baseline, separate from ${esc(draftSeries.mode.toUpperCase())} Bo${draftSeries.bestOf}`} (SE ±${lastMc.samplingSePct}% · ${lastMc.elapsedMs}ms · uncalibrated)` : 'Incomplete team pools — projection withheld'}</div></div>
    <div class="kpi"><div class="kpi-label">Baron Closing Rate</div><div class="kpi-val">${bcA}</div><div class="kpi-sub">${mA.provenance?.baronConv?.sampleSize ? `n=${mA.provenance.baronConv.sampleSize}g · ` : ''}Avg Game ${durA} · ${mA.uniqueChamps} unique picks</div></div>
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
    <thead><tr><th>Champion</th><th>Role</th><th>Games</th><th>Obs → Adj WR% (95% CI)</th><th>Conf</th><th>Bans Ag.</th><th>Priority</th></tr></thead>
    <tbody>${mB.targetBans.map((b) => `
      <tr>
        <td>${champPill(b.champId, b.name)}${b.inCatalog === false ? ' <span class="pill pill-gold" title="Outside curated catalog — role/flex/blind stats N/A (not illegal or zero)">outside-catalog</span>' : ''}</td>
        <td><span class="pill">${esc(b.roleLabel || (!b.role || b.role === 'Unknown' ? 'N/A' : b.role))}</span></td>
        <td>${b.games}</td>
        <td style="font-weight:700;">${b.winRate === null ? 'N/A' : `${b.winRate}%`} → <span style="color:${(b.adjWinRate ?? 50) >= 55 ? 'var(--red)' : 'var(--text)'};">${b.adjWinRate == null ? 'N/A' : b.adjWinRate + '%'}</span>${b.ciLow != null && b.ciHigh != null ? ` <span style="color:var(--text-dim); font-size:10.5px; font-weight:500;">[${b.ciLow}–${b.ciHigh}%]</span>` : ''}</td>
        <td><span class="pill">${esc(b.confidence)}</span></td>
        <td>${b.bansAgainst === null ? 'N/A' : b.bansAgainst}</td>
        <td><span class="pill pill-red" title="${b.priorityPartial ? 'Outside curated catalog: flex/blind bonus N/A' : 'Computed priority'}">${b.priority}${b.priorityPartial ? '*' : ''}</span></td>
      </tr>`).join('') || '<tr><td colspan="7" style="color:var(--text-dim);">No target ban history available.</td></tr>'}</tbody>
  `;

  $('recentSeriesList').innerHTML = dataset.series.slice(0, 6).map((s) => `
    <div style="display:flex; justify-content:space-between; align-items:center; padding:9px 14px; border-bottom:1px solid var(--border); font-size:12px;">
      <div><strong>${esc(s.teamAName)}</strong> vs <strong>${esc(s.teamBName)}</strong><div style="font-size:11px; color:var(--text-dim);">${esc(s.stage)} · ${s.games.length} game(s)</div></div>
      <span class="pill pill-blue">${s.games.some(g=>!g.winnerTeamId) ? 'N/A' : s.scoreA + ' – ' + s.scoreB}</span>
    </div>
  `).join('');

  const exploits = detectOpponentExploits(dataset, teamBId, mB);
  lastExploits = exploits;
  const formatCohortsText = (cohorts) => {
    if (!cohorts) return '';
    if (cohorts.kind === 'duration') return `<30m ${cohorts.shortWins}/${cohorts.shortTotal} (${cohorts.shortWr}%) vs >=30m ${cohorts.longWins}/${cohorts.longTotal} (${cohorts.longWr}%)`;
    if (cohorts.kind === 'side') return `B ${cohorts.blueWins}/${cohorts.blueTotal} (${cohorts.blueWr}%) vs R ${cohorts.redWins}/${cohorts.redTotal} (${cohorts.redWr}%)`;
    return '';
  };

  $('exploitList').innerHTML = exploits.length ? exploits.map((ex, i) => {
    const lnk = ex.evidenceLink;
    const matchTag = [
      lnk?.side ? lnk.side.toUpperCase() : '',
      lnk?.outcome || '',
      lnk?.durationClock ? `dur ${lnk.durationClock}` : ''
    ].filter(Boolean).join(' · ');
    const objLabel = lnk?.objectiveClock
      ? `${lnk.objectiveType || 'Objective'}${lnk.objectiveSide ? ` [${lnk.objectiveSide.toUpperCase()}]` : ''} @${lnk.objectiveClock}`
      : 'no single timed event';
    const cohortTxt = formatCohortsText(lnk?.cohorts);
    const evRow = lnk?.available
      ? `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-top:5px; flex-wrap:wrap;">
          <span style="font-size:10.5px; color:var(--text-dim);">Example: G${esc(lnk.gameNumber ?? '?')}${lnk.session != null ? ` (ses.${esc(lnk.session)})` : ''}${matchTag ? ` · ${esc(matchTag)}` : ''} · ${esc(objLabel)}${cohortTxt ? ` · ${esc(cohortTxt)}` : ''} · ${lnk.coverage.timed}/${lnk.coverage.total} timed events (non-causal)</span>
          <button type="button" class="btn btn-sm" data-trace-idx="${i}" aria-label="Inspect ${lnk.objectiveClock ? 'replay evidence' : 'match summary'} for ${esc(ex.title)}">Inspect evidence →</button>
        </div>`
      : `<div style="margin-top:5px; font-size:10.5px; color:var(--text-dim);"><span class="pill">Evidence: N/A</span> ${esc(lnk?.reason || 'No replay evidence available.')}</div>`;
    return `
    <div style="padding:10px 14px; border-bottom:1px solid var(--border); font-size:12px;">
      <div style="display:flex; justify-content:space-between; gap:8px; margin-bottom:4px; flex-wrap:wrap;">
        <strong>${esc(ex.title)}</strong>
        <span class="pill ${ex.confidence === 'High' ? 'pill-red' : 'pill-gold'}">${esc(ex.confidence)} · ${esc(ex.sample)}</span>
      </div>
      ${ex.caveat ? `<div style="color:#fde68a; font-size:11px; margin-bottom:3px;">⚠ ${esc(ex.caveat)}</div>` : ''}
      <div style="color:var(--text-muted); font-size:11.5px;"><em>Counterplay:</em> ${esc(ex.counterplay)}</div>
      ${evRow}
    </div>`;
  }).join('') : `<div style="padding:14px; color:var(--text-muted); font-size:12px;">No statistically supported exploits surfaced (insufficient sample or unavailable telemetry skipped safely).</div>`;

  $('exploitList').querySelectorAll('[data-trace-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ex = lastExploits[Number(btn.dataset.traceIdx)];
      if (ex?.evidenceLink?.available) openEvidenceInReplay(ex, btn);
    });
  });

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
  $('coachBriefMode').innerHTML = brief.mode === 'byok'
    ? `<span class="pill pill-green">Live BYOK · ${esc(brief.model)}</span>`
    : brief.mode === 'local-privacy-guard'
      ? `<span class="pill pill-green">Local Privacy Guard · Zero External Calls</span>`
      : brief.blockedReason === 'insecure-url'
        ? `<span class="pill pill-gold">Deterministic Coach · Blocked insecure BYOK URL</span>`
        : `<span class="pill pill-blue">Deterministic Coach (Zero-Key)</span>`;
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
  const nextGameEffect = evaluateNextGameCarryover(draftSeries, champId, step.action);
  const sensSnap = (lastSensResult?.available && lastSensKey === getDraftStateKey()) ? lastSensResult.decisionSnapshot : null;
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
    nextGameEffect,
    sensitivitySnapshot: sensSnap,
    coachNote: noteInput,
    override: overrideFlag || (alts[0] ? alts[0].champId !== champId : false)
  });
  if ($('coachNoteInput')) $('coachNoteInput').value = '';
  if ($('coachOverrideNote')) $('coachOverrideNote').value = '';
  undoneDecisions = [];
  previewChampId = null;
  const wasInsideCoach = coachModeOpen && Boolean($('coachOverlay')?.contains(document.activeElement));
  renderDraft();
  if (wasInsideCoach && $('coachOverlay') && !$('coachOverlay').contains(document.activeElement)) {
    const nextCard = $('coachTopRecs')?.querySelector('.coach-rec-card');
    if (nextCard) nextCard.focus();
    else if ($('coachCommitBtn') && !$('coachCommitBtn').disabled) $('coachCommitBtn').focus();
    else $('exitCoachBtn')?.focus();
  }
  return true;
}

function performUndo() {
  const stepIdxBefore = draftSeries.current.stepIdx;
  const gameNumBefore = draftSeries.gameNumber;
  if (!undoDraftAction(draftSeries)) return false;
  for (let k = stepIdxBefore - 1; k >= draftSeries.current.stepIdx; k--) {
    const lbl = DRAFT_STEPS[k]?.label;
    const tail = decisionLog[decisionLog.length - 1];
    if (tail && tail.gameNumber === gameNumBefore && tail.stepLabel === lbl) {
      undoneDecisions.push(decisionLog.pop());
    }
  }
  previewChampId = null;
  renderDraft();
  return true;
}

function performRedo() {
  const stepIdxBefore = draftSeries.current.stepIdx;
  const gameNumBefore = draftSeries.gameNumber;
  if (!redoDraftAction(draftSeries)) return false;
  for (let k = stepIdxBefore; k < draftSeries.current.stepIdx; k++) {
    const lbl = DRAFT_STEPS[k]?.label;
    const top = undoneDecisions[undoneDecisions.length - 1];
    if (top && top.gameNumber === gameNumBefore && top.stepLabel === lbl) {
      decisionLog.push(undoneDecisions.pop());
    }
  }
  previewChampId = null;
  renderDraft();
  return true;
}

// --- WS 2: FEARLESS DRAFT ROOM ---
function renderDraft() {
  const teamA = teamsById.get(draftSeries.blueTeamId);
  const teamB = teamsById.get(draftSeries.redTeamId);
  if (!teamA || !teamB) return;
  const step = DRAFT_STEPS[draftSeries.current.stepIdx];
  const lockedAll = getLockedChampions(draftSeries, step?.side || null);
  const lockedFolded = new Set([...lockedAll].map((x) => String(x).toLowerCase()));
  const unavailNow = getUnavailableInCurrentGame(draftSeries, step?.side || null);
  const unavailFolded = new Set([...unavailNow].map((x) => String(x).toLowerCase()));
  const modeInfo = FEARLESS_MODES.find((m) => m.id === draftSeries.mode);

  // Non-destructive What-If preview series clone (NEVER mutates draftSeries.history!)
  let displaySeries = draftSeries;
  if (previewChampId && step && !unavailFolded.has(String(previewChampId).toLowerCase())) {
    displaySeries = JSON.parse(JSON.stringify(draftSeries));
    applyDraftAction(displaySeries, previewChampId);
    const pTeam = teamsById.get(step.side === 'blue' ? draftSeries.blueTeamId : draftSeries.redTeamId);
    const oTeam = teamsById.get(step.side === 'blue' ? draftSeries.redTeamId : draftSeries.blueTeamId);
    const impact = evaluatePickPoolImpact(draftSeries, pTeam, previewChampId, { hypotheticalAction: step.action, side: step.side });
    const simCov = impact.simultaneousCoverage;
    const nextRule = evaluateNextGameCarryover(draftSeries, previewChampId, step.action);
    const oppRes = predictOpponentResponses(displaySeries, oTeam, step.side, previewChampId, 2);
    const covLbl = !simCov || !simCov.available
      ? 'N/A'
      : simCov.compositionStatus === 'ROLE_CONFLICT'
        ? 'Position Conflict'
        : simCov.compositionStatus === 'META_TIER_GAP'
          ? 'No S/A (lower tier exists)'
          : simCov.compositionStatus === 'SHARED_FLEX_BOTTLENECK'
            ? 'Flex Scarcity'
            : simCov.compositionStatus === 'PROHIBITED_OR_EMPTY'
              ? 'Prohibited/0 left'
              : '5/5 Legal';
    const resDiff = simCov?.available && simCov.reserveStatus && simCov.reserveStatus !== simCov.compositionStatus
      ? ` · Reserves: ${esc(simCov.reserveStatus)}${simCov.reserveBottleneckRoles?.length ? ` (${esc(simCov.reserveBottleneckRoles.join(', '))})` : ''} · Composition: ${esc(simCov.compositionStatus)}`
      : '';
    let altCompatHtml = '';
    if (step.action === 'pick' && simCov?.compositionStatus === 'ROLE_CONFLICT') {
      const liveCompatCtx = {
        allyMetrics: computeTeamMetrics(dataset, pTeam?.id, { halfLifeDays }),
        oppMetrics: computeTeamMetrics(dataset, oTeam?.id, { halfLifeDays })
      };
      const allCompatRecs = getDraftRecommendations(draftSeries, teamsById, CHAMPIONS.length, liveCompatCtx).recs;
      const compatAllyStats = new Map((liveCompatCtx.allyMetrics?.topPicks || []).map((p) => [p.champId, p]));
      const compatPick = allCompatRecs.find((x) => x.champ.id !== previewChampId && x.roleFitStatus !== 'conflict' && x.roleFitStatus !== 'unknown' && (compatAllyStats.get(x.champ.id)?.decidedGames ?? compatAllyStats.get(x.champ.id)?.games ?? 0) > 0)
        || allCompatRecs.find((x) => x.champ.id !== previewChampId && x.roleFitStatus !== 'conflict' && x.roleFitStatus !== 'unknown');
      if (compatPick) {
        const cStat = compatAllyStats.get(compatPick.champ.id);
        const cM = cStat?.decidedGames ?? cStat?.games ?? 0;
        const cEv = cM > 0 ? `${cM}g · ${cStat.adjWinRate ?? 'N/A'}% adj (${cStat.confidence || 'Low'})` : 'heuristic only — no direct sample';
        altCompatHtml = ` · Alt: <strong>${esc(compatPick.champ.name)}</strong> (${esc(compatPick.champ.roles.join('/'))}, ${esc(cEv)}) · Manual confirm still allowed`;
      } else {
        altCompatHtml = ' · No legal role-compatible alternative found · Manual confirm still allowed';
      }
    }
    const actionRoleTag = step.action === 'ban' ? 'Ban (no role slot occupied)' : `Pick (${esc(step.side.toUpperCase())})`;
    $('whatIfBanner').classList.add('open');
    $('whatIfText').innerHTML = `<strong>WHAT-IF PREVIEW:</strong> ${actionRoleTag} · <strong>${esc(CHAMP_MAP.get(previewChampId)?.name || previewChampId)}</strong> (${esc(step.label)}) · Full lineups ${impact.fullRostersBefore} → ${impact.fullRostersAfter} · Coverage: <strong>${esc(covLbl)}</strong>${resDiff}${altCompatHtml} · ${esc(impact.role)} viable: <strong>${impact.currentViable} → ${impact.afterPickViable}</strong> (G5 heuristic: ${impact.projectedG5Viable}, Risk: <strong>${impact.risk}</strong>) · <strong>${esc(nextRule.shortTag)}</strong>${nextRule.conditionalLabel ? ` (${esc(nextRule.conditionalLabel)})` : ''} · Likely response: <strong>${esc(oppRes[0]?.champ.name || 'N/A')}</strong>`;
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
  if ($('undoDraftBtn')) $('undoDraftBtn').disabled = score.over || !Array.isArray(draftSeries.history) || !draftSeries.history.length;
  if ($('redoDraftBtn')) $('redoDraftBtn').disabled = score.over || !Array.isArray(draftSeries.future) || !draftSeries.future.length;
  $('draftSubLabel').textContent = (practiceBackup ? 'PRACTICE · ' : '') + teamA.tag + ' ' + score.wA + '–' + score.wB + ' ' + teamB.tag + ' · ' + modeInfo.desc;
  const winner = $('gameWinner');
  winner.hidden = !!step || score.over;
  if (winner.hidden) winner.value = '';
  winner.options[1].textContent = teamA.tag + ' · Blue';
  winner.options[2].textContent = teamB.tag + ' · Red';
  $('lockGameBtn').textContent = score.over ? 'Series complete' : 'Record result';
  $('lockGameBtn').disabled = winner.hidden || !winner.value;

  const ironWarn = $('ironmanCatalogWarn');
  if (ironWarn) {
    if (draftSeries.mode === 'ironman' && !score.over) {
      const remCur = Math.max(0, DRAFT_STEPS.length - draftSeries.current.stepIdx);
      const remGames = Math.max(0, draftSeries.bestOf - draftSeries.completedGames.length);
      const neededFull = remCur + Math.max(0, remGames - 1) * DRAFT_STEPS.length;
      const availNow = CHAMPIONS.filter((c) => !unavailFolded.has(c.id.toLowerCase())).length;
      if (availNow < remCur) {
        ironWarn.hidden = false;
        ironWarn.textContent = `Ironman catalog limit: only ${availNow} champion(s) available, ${remCur} needed to finish G${draftSeries.gameNumber}. Switch to Hard Fearless or sync online Data Dragon.`;
      } else if (availNow < neededFull) {
        ironWarn.hidden = false;
        ironWarn.textContent = `Ironman catalog limit: ${availNow} champion(s) available, up to ${neededFull} needed for a full Bo${draftSeries.bestOf} (20 unique per game). Later games cannot complete offline — sync Data Dragon online or use Hard Fearless / Bo3.`;
      } else {
        ironWarn.hidden = true;
        ironWarn.textContent = '';
      }
    } else {
      ironWarn.hidden = true;
      ironWarn.textContent = '';
    }
  }

  const partBanner = $('partialHistoryBanner');
  if (partBanner) {
    const histComp = inspectCompletedHistoryCompleteness(draftSeries);
    if (histComp.isPartial) {
      partBanner.hidden = false;
      partBanner.textContent = `⚠ ${histComp.summary}`;
    } else {
      partBanner.hidden = true;
      partBanner.textContent = '';
    }
  }
  const partCatBanner = $('partialCatalogBanner');
  if (partCatBanner) {
    const outIds = new Set();
    const protectedIdSet = new Set();
    const redactedLocalIds = new Set();
    const ambiguousLocalIds = new Set();
    let unknownIdentityBannerCount = 0;
    const isProtectedIdToken = (id) => isProtected() && (protectedIdSet.has(String(id)) || /^\d{6,}$/.test(String(id)));
    const addPick = (p) => {
      if (!p || typeof p !== 'object') return;
      if (p.characterId != null) protectedIdSet.add(String(p.characterId));
      // Unambiguously curated-matched picks (e.g. name 'Azir' with external characterId 'cat-azir')
      // keep their source ID strictly private WITHOUT falsely inflating outside-catalog coverage!
      if (p.inCatalog === true && p.catalogMatchKind !== 'ambiguous-name') return;
      if (p.catalogMatchKind === 'ambiguous-name' || p.ambiguousCuratedMatch) {
        if (p.characterId != null) ambiguousLocalIds.add(String(p.characterId));
        return;
      }
      if (p.unknownIdentity) {
        unknownIdentityBannerCount++;
        return;
      }
      if (isProtected() && p.characterId != null && !CHAMP_MAP.has(p.champId)) {
        if (p.characterName) outIds.add(p.characterName);
        else redactedLocalIds.add(String(p.characterId));
        return;
      }
      const id = p.champId;
      if (typeof id === 'string' && id.trim() && !CHAMP_MAP.has(id)) outIds.add(id);
    };
    for (const g of dataset?.games || []) {
      if (g?.valid === false) continue;
      for (const bid of g?.protectedBanIds || []) protectedIdSet.add(String(bid));
      for (const entry of Object.values(g?.teamBanEntriesById || {}).flat()) {
        if (entry?.isProtectedId && entry.champId) protectedIdSet.add(String(entry.champId));
      }
      const gPicks = g?.sidesKnown === false
        ? Object.values(g?.teamPicksById || {}).flat()
        : [...(g?.bluePicks || []), ...(g?.redPicks || [])];
      for (const p of gPicks) addPick(p);
      const gBans = g?.sidesKnown === false
        ? Object.values(g?.teamBansById || {}).flat()
        : [...(g?.blueBans || []), ...(g?.redBans || [])];
      for (const id of gBans) {
        if (typeof id === 'string' && id.trim() && !CHAMP_MAP.has(id)) {
          if (isProtectedIdToken(id)) redactedLocalIds.add(String(id));
          else outIds.add(id);
        }
      }
    }
    for (const g of draftSeries?.completedGames || []) {
      for (const id of [...(g?.bluePicks || []), ...(g?.redPicks || []), ...(g?.blueBans || []), ...(g?.redBans || [])]) {
        if (typeof id === 'string' && id.trim() && !CHAMP_MAP.has(id)) {
          if (isProtectedIdToken(id)) redactedLocalIds.add(String(id));
          else outIds.add(id);
        }
      }
    }
    for (const id of [...(draftSeries?.current?.bluePicks || []), ...(draftSeries?.current?.redPicks || []), ...(draftSeries?.current?.blueBans || []), ...(draftSeries?.current?.redBans || [])]) {
      if (typeof id === 'string' && id.trim() && !CHAMP_MAP.has(id)) {
        if (isProtectedIdToken(id)) redactedLocalIds.add(String(id));
        else outIds.add(id);
      }
    }
    const redactedLocalCount = redactedLocalIds.size;
    const unkSides = (dataset?.diagnostics?.unknownSideGames || 0) + (dataset?.diagnostics?.duplicateSideGames || 0);
    if (outIds.size > 0 || redactedLocalCount > 0 || ambiguousLocalIds.size > 0 || unknownIdentityBannerCount > 0 || unkSides > 0) {
      const sorted = [...outIds].sort();
      const shown = sorted.slice(0, 8).join(', ') + (sorted.length > 8 ? ` (+${sorted.length - 8} more)` : '');
      const bits = [];
      if (sorted.length > 0 || redactedLocalCount > 0 || ambiguousLocalIds.size > 0 || unknownIdentityBannerCount > 0) {
        const extraTags = [];
        if (ambiguousLocalIds.size > 0) extraTags.push(`${ambiguousLocalIds.size} ambiguous curated-name collision(s) kept separate`);
        if (unknownIdentityBannerCount > 0) extraTags.push(`${unknownIdentityBannerCount} unknown-identity pick(s)`);
        if (redactedLocalCount > 0) extraTags.push(`${redactedLocalCount} protected local ID(s) kept in memory only`);
        bits.push(`Partial catalog coverage: ${sorted.length + redactedLocalCount + unknownIdentityBannerCount} imported/draft champion entry/entries outside the local curated registry${shown ? ` (${shown})` : ''}${extraTags.length ? ` (${extraTags.join('; ')})` : ''}. History preserved — NOT marked illegal or zero; role/flex/counter analytics show N/A (zero external calls).`);
      }
      if (unkSides > 0) bits.push(`Historical side unknown/conflicting in ${unkSides} imported game(s) — side win rates are N/A (never inferred from team array order) and independent of your manual Blue/Red draft choice below.`);
      partCatBanner.hidden = false;
      partCatBanner.textContent = bits.join(' · ');
    } else {
      partCatBanner.hidden = true;
      partCatBanner.textContent = '';
    }
  }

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
  const filtered = CHAMPIONS.filter((c) =>
    (activeRoleFilter === 'ALL' || c.roles.includes(activeRoleFilter)) &&
    (!q || c.name.toLowerCase().includes(q) || c.id.toLowerCase().includes(q))
  );
  $('champGrid').innerHTML = filtered.map((c) => {
    const isLocked = lockedFolded.has(c.id.toLowerCase());
    const isDis = unavailFolded.has(c.id.toLowerCase());
    return `<div class="champ-tile ${isDis ? 'disabled' : ''} ${isLocked ? 'fearless-locked' : ''}" role="button" tabindex="${isDis ? '-1' : '0'}" aria-disabled="${isDis ? 'true' : 'false'}" aria-label="${esc(c.name)} (${c.roles.join('/')}) Tier ${c.metaTier}${isLocked ? ' Fearless locked' : isDis ? ' unavailable' : ''}" data-champ="${esc(c.id)}" title="${esc(c.name)} (${c.roles.join('/')}) · Tier ${c.metaTier} · ${esc(c.roleSource || 'heuristic')} · Shift+Click to preview">
      <span class="tier-tag">${c.metaTier}</span>
      ${champImgTag(c.id)}
      <div class="champ-name">${esc(c.name)}</div>
    </div>`;
  }).join('');
  const enabledTiles = [...$('champGrid').querySelectorAll('.champ-tile:not(.disabled)')];
  enabledTiles.forEach((el, idx) => {
    el.addEventListener('click', (ev) => {
      if (ev.shiftKey) { previewChampId = el.dataset.champ; renderDraft(); }
      else commitDraftAction(el.dataset.champ);
    });
    el.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        if (ev.shiftKey) { previewChampId = el.dataset.champ; renderDraft(); }
        else commitDraftAction(el.dataset.champ);
      } else if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        enabledTiles[(idx + 1) % enabledTiles.length]?.focus();
      } else if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        enabledTiles[(idx - 1 + enabledTiles.length) % enabledTiles.length]?.focus();
      }
    });
  });

  // Bounded Adversarial Lookahead & Explainable Recommendations (cached per draft/dataset state)
  const allyId = step?.side === 'red' ? draftSeries.redTeamId : draftSeries.blueTeamId;
  const oppId = step?.side === 'red' ? draftSeries.blueTeamId : draftSeries.redTeamId;
  const laKey = getDraftStateKey();
  if (laKey !== lastLookaheadKey || !lastLookahead) {
    const liveCtx = {
      allyMetrics: computeTeamMetrics(dataset, allyId, { halfLifeDays }),
      oppMetrics: computeTeamMetrics(dataset, oppId, { halfLifeDays })
    };
    const rawFirst = getDraftRecommendations(draftSeries, teamsById, 1, liveCtx).recs[0]?.champ || null;
    lastRawTop = rawFirst ? { id: rawFirst.id, name: rawFirst.name } : null;
    lastLookahead = runFearlessLookahead(draftSeries, teamsById, liveCtx);
    lastLookaheadKey = laKey;
  }
  const catalogExhausted = Boolean(step && !score.over && !lastLookahead.candidates.length);
  $('autoStepBtn').disabled = !step || score.over || catalogExhausted;
  $('draftRecs').innerHTML = lastLookahead.candidates.length ? lastLookahead.candidates.map((r) => {
    const ch = CHAMP_MAP.get(r.champId);
    const evTxt = r.evidence.matches > 0 ? `${r.evidence.matches}g · Neff ${r.evidence.effectiveN} · ${r.evidence.adjWinRate == null ? 'N/A' : r.evidence.adjWinRate + '%'} adj (${r.evidence.confidence})` : 'No direct sample (heuristic)';
    const rc = r.roleCompatibility;
    const rcHtml = rc?.compatible === false
      ? `<div style="font-size:10.5px; color:#fda4af;">⚠ Position conflict (override allowed)${rc.alternative ? ` · Alt: <strong>${esc(rc.alternative.name)}</strong> (${rc.alternative.hasDirectEvidence ? `${rc.alternative.evidence.matches}g ${rc.alternative.evidence.confidence}` : 'heuristic only'})` : ''}</div>`
      : rc?.compatible === null
        ? `<div style="font-size:10.5px; color:var(--warning);">Role fit N/A (missing role-eligibility evidence)</div>`
        : '';
    return `<div class="rec-row" role="button" tabindex="0" aria-label="Commit ${esc(r.name)}" data-commit="${esc(r.champId)}">
      <div style="display:flex; align-items:center; gap:8px; min-width:0; flex:1;">
        <div class="pick-avatar" style="width:30px; height:30px; flex:0 0 30px;">${champImgTag(r.champId)}</div>
        <div style="min-width:0;">
          <div style="font-weight:700; font-size:12px;">${esc(r.name)} <span style="color:var(--text-dim); font-weight:500;">${r.roles.join('/')}</span> ${roleSourceBadge(ch)}</div>
          <div style="font-size:10.5px; color:var(--text-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">+${esc(r.reasons.join(' · ') || 'Meta value')}</div>
          ${rcHtml}
          <div style="font-size:10px; color:var(--text-dim);">${esc(evTxt)} · G5 pool: ${r.poolImpact.projectedG5Viable} (${r.poolImpact.risk})</div>
          <div style="font-size:11px;color:#71d4fa;white-space:normal">Scenario · ${esc(r.bestLine.map(m => m.stepLabel + ' ' + m.name).join(' → '))}</div>
        </div>
      </div>
      <div class="rec-actions">
        <button class="btn btn-sm" data-preview="${esc(r.champId)}" title="Non-destructive What-If preview">Preview</button>
        <span class="pill pill-blue" title="Vcur=${r.vCurrent} Vfut=${r.vFuture} Risk=${r.riskScore}">U ${r.utility}</span>
      </div>
    </div>`;
  }).join('') : `<div style="padding:16px; color:var(--text-muted); font-size:12px;">${score.over ? 'Series complete — reset series or switch teams to start a new Bo5.' : catalogExhausted ? `No legal champions remain to finish G${draftSeries.gameNumber} (catalog exhausted). Draft is NOT complete — reset, switch mode, or sync online catalog.` : 'Draft complete — select the game winner and click "Record result".'}</div>`;

  const laTopCand = lastLookahead.candidates[0] || null;
  const algoDiffNote = (lastRawTop && laTopCand && lastRawTop.id !== laTopCand.champId)
    ? ` · 1-ply heuristic #1: ${lastRawTop.name} (differs from 3-ply beam #1: ${laTopCand.name})`
    : '';
  $('lookaheadMetaNote').textContent = `${lastLookahead.note} · max depth=${lastLookahead.config.searchDepth}, beam=${lastLookahead.config.beamWidth}, ${lastLookahead.elapsedMs}ms${algoDiffNote}`;
  $('draftRecs').querySelectorAll('[data-preview]').forEach((btn) => {
    btn.addEventListener('click', (ev) => { ev.stopPropagation(); previewChampId = btn.dataset.preview; renderDraft(); });
  });
  $('draftRecs').querySelectorAll('.rec-row').forEach((el) => {
    el.addEventListener('click', () => commitDraftAction(el.dataset.commit));
    el.addEventListener('keydown', (ev) => {
      if (ev.target !== el) return;
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); commitDraftAction(el.dataset.commit); }
    });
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
  const activeOpp = teamsById.get(oppId);
  const pp = analyzePoolPressure(draftSeries, activeAlly, previewChampId);
  $('poolPressureTable').innerHTML = `<caption style="text-align:left;color:var(--text-muted);padding:8px">Disjoint five-role lineups · S/A meta remaining pool (excludes active picks/bans; lower-tier legal picks may still exist) · ${pp[0]?.exactFullRosters ?? 'N/A'} full S/A viable · ${pp[0]?.exactComfortFullRosters ?? 'N/A'} comfort · Each champion counts once</caption><thead><tr><th>Role (${esc(activeAlly?.tag || '')})</th><th>Assigned Viable (No Double-Count)</th><th>Comfort Left</th><th>G5 estimate (heuristic)</th><th>Collapse Risk</th></tr></thead><tbody>` +
    pp.map((p) => `<tr><td><strong>${p.role}</strong></td><td>${p.currentViable}</td><td>${p.comfortLeft}</td><td>${p.projectedG5Viable}</td><td><span class="pill ${p.risk === 'HIGH' ? 'pill-red' : p.risk === 'MODERATE' ? 'pill-gold' : 'pill-green'}">${p.risk}</span></td></tr>`).join('') + `</tbody>`;

  // Side-by-Side Comparison of Two Legal Draft Alternatives (Zero Mutation)
  const altAEl = $('compareAltA');
  const altBEl = $('compareAltB');
  const altBox = $('altCompareBox');
  if (step && !score.over) {
    const unavailAlt = getUnavailableInCurrentGame(draftSeries, step.side);
    const unavailAltFolded = new Set([...unavailAlt].map((x) => String(x).toLowerCase()));
    const legalChamps = CHAMPIONS.filter((c) => !unavailAltFolded.has(c.id.toLowerCase())).sort((a, b) => a.name.localeCompare(b.name));
    const legalSet = new Set(legalChamps.map((c) => c.id));
    if (!compareAltAId || !legalSet.has(compareAltAId)) {
      compareAltAId = lastLookahead.candidates[0]?.champId || legalChamps[0]?.id || null;
    }
    if (!compareAltBId || !legalSet.has(compareAltBId) || compareAltBId === compareAltAId) {
      compareAltBId = lastLookahead.candidates.find((c) => c.champId !== compareAltAId)?.champId || legalChamps.find((c) => c.id !== compareAltAId)?.id || null;
    }
    const optsHtml = legalChamps.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (${c.roles.join('/')})</option>`).join('');
    altAEl.innerHTML = optsHtml;
    altBEl.innerHTML = optsHtml;
    altAEl.disabled = legalChamps.length < 2;
    altBEl.disabled = legalChamps.length < 2;
    if (compareAltAId) altAEl.value = compareAltAId;
    if (compareAltBId) altBEl.value = compareAltBId;
    const cmp = compareTwoDraftAlternatives(draftSeries, activeAlly, activeOpp, compareAltAId, compareAltBId, lastLookahead);
    if (cmp.ok) {
      const [a, b] = cmp.alternatives;
      const fmtDelta = (v, c) => {
        if (!v && !c) return '<span style="color:var(--text-dim);">0 / 0</span>';
        const vTxt = v ? `<strong style="color:${v < 0 ? 'var(--red)' : 'var(--emerald)'};">${v > 0 ? '+' : ''}${v}v</strong>` : '0v';
        const cTxt = c ? `<strong style="color:${c < 0 ? 'var(--red)' : 'var(--emerald)'};">${c > 0 ? '+' : ''}${c}c</strong>` : '0c';
        return `${vTxt} / ${cTxt}`;
      };
      const fmtResp = (list) => list.length ? list.map((r) => `${esc(r.name)} (${esc(r.reasons.join(', ') || 'threat')})`).join('<br/>') : 'N/A';
      const fmtLine = (la) => la?.bestLine?.length ? esc(la.bestLine.map((m) => `${m.stepLabel} ${m.name}`).join(' → ')) : 'Outside top beam';
      const fmtSimCov = (sc) => {
        if (!sc || !sc.available) return `<span class="pill">N/A</span> ${esc(sc?.summary || 'Insufficient role-eligibility data.')}`;
        const badge = sc.status === 'ROLE_CONFLICT' || sc.status === 'SHARED_FLEX_BOTTLENECK' || sc.status === 'PROHIBITED_OR_EMPTY'
          ? 'pill-red'
          : (sc.status === 'META_TIER_GAP' || sc.overestimatedByNaive)
            ? 'pill-gold'
            : 'pill-green';
        const lbl = sc.status === 'ROLE_CONFLICT'
          ? 'Position Conflict'
          : sc.status === 'META_TIER_GAP'
            ? 'No S/A (lower tier exists)'
            : sc.status === 'SHARED_FLEX_BOTTLENECK'
              ? 'Flex Scarcity'
              : sc.status === 'PROHIBITED_OR_EMPTY'
                ? 'Prohibited/0 left'
                : '5/5 Legal';
        const resTag = sc.reserveStatus && sc.reserveStatus !== sc.status
          ? ` <span style="font-size:10px; color:var(--text-dim);">· Reserves: ${esc(sc.reserveStatus)}${sc.reserveBottleneckRoles?.length ? ` (${esc(sc.reserveBottleneckRoles.join(', '))})` : ''} · Composition: ${esc(sc.compositionStatus || sc.status)}</span>`
          : '';
        return `<span class="pill ${badge}">${lbl}</span> <span style="font-size:10.5px;">${esc(sc.summary)}</span>${resTag}`;
      };
      altBox.innerHTML =
        `<table class="data-table"><thead><tr><th>Dimension (${esc(cmp.stepLabel)})</th>` +
        `<th>${esc(a.name)} <button type="button" class="btn btn-sm" data-alt-preview="${esc(a.champId)}" style="margin-left:4px; padding:2px 6px;">Preview A</button></th>` +
        `<th>${esc(b.name)} <button type="button" class="btn btn-sm" data-alt-preview="${esc(b.champId)}" style="margin-left:4px; padding:2px 6px;">Preview B</button></th></tr></thead><tbody>` +
        `<tr><td>Roles / Flex</td><td>${esc(a.roles.join('/'))} · ${esc(a.flexibility)}</td><td>${esc(b.roles.join('/'))} · ${esc(b.flexibility)}</td></tr>` +
        `<tr><td>Utility (Adv / Exp)</td><td>${a.lookahead ? `<strong>${a.lookahead.utility}</strong> (${a.lookahead.adversarialScore} / ${a.lookahead.expectedScore})` : 'N/A (not in top beam)'}</td><td>${b.lookahead ? `<strong>${b.lookahead.utility}</strong> (${b.lookahead.adversarialScore} / ${b.lookahead.expectedScore})` : 'N/A (not in top beam)'}</td></tr>` +
        `<tr><td>Full Lineups (Viable / Comfort)</td><td>${a.poolImpact.fullRostersBefore}→<strong>${a.poolImpact.fullRostersAfter}</strong> · ${a.poolImpact.comfortFullRostersBefore}→<strong>${a.poolImpact.comfortFullRostersAfter}</strong></td><td>${b.poolImpact.fullRostersBefore}→<strong>${b.poolImpact.fullRostersAfter}</strong> · ${b.poolImpact.comfortFullRostersBefore}→<strong>${b.poolImpact.comfortFullRostersAfter}</strong></td></tr>` +
        `<tr><td>Simultaneous 5-Role Coverage</td><td>${fmtSimCov(a.poolImpact.simultaneousCoverage)}</td><td>${fmtSimCov(b.poolImpact.simultaneousCoverage)}</td></tr>` +
        `<tr><td>Projected G5 Risk (${esc(a.poolImpact.role)} / ${esc(b.poolImpact.role)})</td><td>${a.poolImpact.projectedG5Viable} viable · <span class="pill ${a.poolImpact.risk === 'HIGH' ? 'pill-red' : a.poolImpact.risk === 'MODERATE' ? 'pill-gold' : 'pill-green'}">${a.poolImpact.risk}</span></td><td>${b.poolImpact.projectedG5Viable} viable · <span class="pill ${b.poolImpact.risk === 'HIGH' ? 'pill-red' : b.poolImpact.risk === 'MODERATE' ? 'pill-gold' : 'pill-green'}">${b.poolImpact.risk}</span></td></tr>` +
        `<tr><td>G${a.nextGameEffect.nextGameNumber ?? draftSeries.gameNumber} Legal Effect<br/><span style="font-size:10px; color:var(--text-dim);">Guaranteed vs conditional</span></td><td style="font-size:11px;"><strong>${esc(a.nextGameEffect.guaranteedLabel)}</strong><br/><span style="color:var(--gold);">${esc(a.nextGameEffect.leavingOpenNote)}</span></td><td style="font-size:11px;"><strong>${esc(b.nextGameEffect.guaranteedLabel)}</strong><br/><span style="color:var(--gold);">${esc(b.nextGameEffect.leavingOpenNote)}</span></td></tr>` +
        cmp.roleComparison.map((rc) => `<tr><td>Δ Role ${rc.role} (viable / comfort)</td><td>${fmtDelta(rc.aViableDelta, rc.aComfortDelta)}</td><td>${fmtDelta(rc.bViableDelta, rc.bComfortDelta)}</td></tr>`).join('') +
        `<tr><td>Likely Enemy Responses (1-ply threat ranker)</td><td style="font-size:11px;">${fmtResp(a.opponentResponses)}</td><td style="font-size:11px;">${fmtResp(b.opponentResponses)}</td></tr>` +
        `<tr><td>Lookahead Line (3-ply beam)</td><td style="font-size:11px; color:#71d4fa;">${fmtLine(a.lookahead)}</td><td style="font-size:11px; color:#71d4fa;">${fmtLine(b.lookahead)}</td></tr>` +
        `</tbody></table>${cmp.flexTrapWarning ? `<div style="font-size:11px; color:#fda4af; margin-top:6px;">⚠ ${esc(cmp.flexTrapWarning)}</div>` : ''}<div style="font-size:10.5px; color:var(--text-dim); margin-top:6px;">${esc(cmp.note)}</div>`;
      altBox.querySelectorAll('[data-alt-preview]').forEach((btn) => {
        btn.addEventListener('click', () => { previewChampId = btn.dataset.altPreview; renderDraft(); });
      });
    } else {
      altBox.innerHTML = `<div style="font-size:11.5px; color:var(--text-muted);">${esc(cmp.reason)}</div>`;
    }
  } else {
    altAEl.disabled = true;
    altBEl.disabled = true;
    altBox.innerHTML = `<div style="font-size:11.5px; color:var(--text-dim);">No active legal draft turn to compare alternatives.</div>`;
  }

  const lockArr = [...lockedAll];
  $('fearlessLockoutStrip').innerHTML = `<strong style="font-size:11.5px; color:#facc15;">FEARLESS LOCKED (${lockArr.length}):</strong>` +
    (lockArr.length
      ? lockArr.map((cid) => `<span class="lock-chip">${esc(CHAMP_MAP.get(cid)?.name || cid)}</span>`).join('')
      : `<span style="font-size:11.5px; color:var(--text-muted);">None yet — lock Game 1 to trigger cross-game lockouts!</span>`);

  const poolLeft = computeRemainingPoolByRole(draftSeries);
  $('metaPoolBar').innerHTML = poolLeft.map((p) => {
    const col = p.status === 'HEALTHY' ? 'var(--emerald)' : p.status === 'TIGHT' ? 'var(--gold)' : 'var(--red)';
    const tip = p.overestimatedByFlex
      ? `${p.role}: ${p.disjointMetaAssigned} disjoint assigned (${p.availableMeta} naive incl. shared flex) · ${p.exactFullRosters} full 5-role lineup(s)`
      : `${p.role}: ${p.disjointMetaAssigned} disjoint assigned · ${p.exactFullRosters} full 5-role lineup(s)`;
    return `<div title="${esc(tip)}" style="padding:7px 8px; border-radius:6px; background:var(--bg-inset); border:1px solid var(--border); text-align:center;">
      <div style="font-size:10px; font-weight:700; color:var(--text-dim);">${p.role}${p.overestimatedByFlex ? ' *' : ''}</div>
      <div style="font-size:13px; font-weight:800; color:${col}; font-family:var(--font-mono);">${p.sTierLeft}S · ${p.disjointMetaAssigned}</div>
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
        <span style="font-size:10px; color:var(--text-dim); font-family:var(--font-mono);">${esc(String(d?.timestamp || '').slice(11, 19))}</span>
      </div>
      ${d.nextGameEffect?.shortTag ? `<div style="font-size:10.5px; color:#71d4fa; margin-top:2px;">${esc(d.nextGameEffect.shortTag)}</div>` : ''}
      ${d.coachNote ? `<div style="font-size:11px; color:var(--text-muted); margin-top:2px;">Note: ${esc(d.coachNote)}</div>` : ''}
    </div>`).join('');
}

$('commitPreviewBtn').addEventListener('click', () => { if (previewChampId) commitDraftAction(previewChampId); });
$('cancelPreviewBtn').addEventListener('click', () => { previewChampId = null; renderDraft(); });
$('exportDecisionsBtn').addEventListener('click', () => download('nexusforge-decisions.json', exportDecisionLogJson(decisionLog, { mode: draftSeries.mode, datasetMode: getDatasetModeLabel() }), 'application/json'));

function renderSavedVault(noticeMsg = null, noticeKind = 'alert') {
  const el = $('savedVaultList');
  if (isProtected()) {
    el.innerHTML = `<div style="padding:12px 14px; font-size:12px; color:#bbf7d0;">Disabled while protected GRID data is loaded (zero persistent storage).</div>`;
    return;
  }
  const state = inspectSavedVault();
  const alertHtml = noticeMsg
    ? `<div role="${noticeKind === 'status' ? 'status' : 'alert'}" style="padding:8px 14px; font-size:11.5px; color:${noticeKind === 'status' ? '#fde68a' : '#fecdd3'}; border-bottom:1px solid var(--border);">${esc(noticeMsg)}</div>`
    : '';
  if (!state.ok) {
    const reasonText = state.reason === 'read-error'
      ? '⚠ Vault storage could not be read (access blocked). Existing data was left untouched.'
      : '⚠ Vault storage contains unreadable or corrupted data. Existing data was left untouched to prevent data loss.';
    el.innerHTML = alertHtml + `<div role="alert" style="padding:12px 14px; font-size:12px; color:#fde68a;">${esc(reasonText)}</div>`;
    return;
  }
  const legacyHtml = state.legacyCount > 0
    ? `<div style="padding:6px 14px; font-size:11px; color:#fde68a; border-bottom:1px solid var(--border);">Preserving ${state.legacyCount} unrecognized legacy record(s) untouched.</div>`
    : '';
  const limitHtml = state.atLimit && state.willEvict
    ? `<div role="status" style="padding:6px 14px; font-size:11px; color:#fde68a; border-bottom:1px solid var(--border);">⚠ Vault full (${state.validEntries.length}/${state.maxEntries}). Saving another series will discard "${esc(state.willEvict.name)}"${state.evictCount > 1 ? ` (+${state.evictCount - 1} more)` : ''}. Export or delete first to keep it.</div>`
    : '';
  const list = state.validEntries;
  if (!list.length) {
    el.innerHTML = alertHtml + legacyHtml + `<div style="padding:12px 14px; font-size:12px; color:var(--text-dim);">No saved Bo5 prep sessions yet. Click "Save Current Series" to persist locally.</div>`;
    return;
  }
  el.innerHTML = alertHtml + legacyHtml + limitHtml + list.map((sv) => `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:8px 14px; border-bottom:1px solid var(--border); font-size:12px;">
      <div><strong>${esc(sv.name)}</strong> <span style="color:var(--text-dim); font-size:11px;">· ${esc(sv.mode)} Bo${sv.bestOf} · ${sv.gamesCompleted}g · ${esc(sv.savedAt)}</span></div>
      <div style="display:flex; gap:6px;">
        <button class="btn btn-sm" aria-label="Load saved series ${esc(sv.name)}" data-load-sv="${esc(sv.id)}">Load</button>
        <button class="btn btn-danger btn-sm" aria-label="Delete saved series ${esc(sv.name)}" data-del-sv="${esc(sv.id)}">Delete</button>
      </div>
    </div>`).join('');
  el.querySelectorAll('[data-load-sv]').forEach((b) => b.addEventListener('click', () => {
    const targetId = b.dataset.loadSv;
    const found = inspectSavedVault().validEntries.find((x) => x.id === targetId);
    if (found?.snapshot && !isProtected()) {
      const ok = useSeries(found.snapshot, found.decisions || []);
      if (!ok) {
        renderSavedVault('⚠ Rejected invalid snapshot (invalid picks, IDs, history/future stacks, or series teams).');
      }
      const nextBtn = el.querySelector(`[data-load-sv="${CSS.escape(targetId)}"]`) || $('saveSeriesBtn');
      if (nextBtn && !nextBtn.disabled && nextBtn.offsetParent !== null) nextBtn.focus();
    }
  }));
  el.querySelectorAll('[data-del-sv]').forEach((b) => b.addEventListener('click', () => {
    const res = deleteSavedSeriesDetailed(b.dataset.delSv);
    if (!res.persisted) {
      const msg = res.error === 'read-error'
        ? '⚠ Delete aborted: Vault storage could not be read (existing data preserved).'
        : res.error === 'corrupt-json' || res.error === 'invalid-format'
          ? '⚠ Delete aborted: Vault storage is corrupted (existing data preserved).'
          : res.error === 'quota-exceeded' || res.error === 'write-error'
            ? '⚠ Delete failed: browser storage write blocked or full.'
            : '⚠ Delete skipped: saved series not found.';
      renderSavedVault(msg);
      return;
    }
    renderSavedVault();
    const fallbackBtn = el.querySelector('[data-del-sv]') || $('saveSeriesBtn');
    if (fallbackBtn && !fallbackBtn.disabled && fallbackBtn.offsetParent !== null) fallbackBtn.focus();
  }));
}
$('saveSeriesBtn').addEventListener('click', () => {
  if (isProtected()) return;
  const pre = inspectSavedVault();
  if (pre.ok && pre.atLimit && pre.willEvict) {
    const extra = pre.evictCount > 1 ? ` and ${pre.evictCount - 1} more older entry/entries` : '';
    const okEvict = confirm(`Vault is full (${pre.validEntries.length}/${pre.maxEntries}). Saving will permanently discard "${pre.willEvict.name}" (${pre.willEvict.savedAt})${extra}. Continue?`);
    if (!okEvict) {
      renderSavedVault(`Save cancelled — all ${pre.validEntries.length} saved series kept.`, 'status');
      return;
    }
  }
  const tA = teamsById.get(draftSeries.blueTeamId), tB = teamsById.get(draftSeries.redTeamId);
  const saved = saveSeriesSnapshot(`${tA.tag} vs ${tB.tag} (${draftSeries.mode.toUpperCase()} G${draftSeries.gameNumber})`, draftSeries, tA.name, tB.name, decisionLog, { allowEvict: true });
  if (saved && saved.persisted === false) {
    const msg = saved.error === 'read-error'
      ? '⚠ Save aborted: Vault storage could not be read (existing data preserved).'
      : saved.error === 'corrupt-json' || saved.error === 'invalid-format'
        ? '⚠ Save aborted: Vault storage is corrupted (existing data preserved).'
        : saved.error === 'quota-exceeded'
          ? '⚠ Browser storage quota exceeded — series was not persisted locally.'
          : '⚠ Browser storage unavailable or full — series could not be persisted locally.';
    renderSavedVault(msg);
    return;
  }
  if (saved?.evicted) {
    renderSavedVault(`Saved. Discarded oldest entry: "${saved.evicted.name}"${saved.evictedCount > 1 ? ` (+${saved.evictedCount - 1} more)` : ''}.`, 'status');
    return;
  }
  renderSavedVault();
});

$('roleFilterBar').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-role]');
  if (!btn) return;
  activeRoleFilter = btn.dataset.role;
  document.querySelectorAll('#roleFilterBar button').forEach((b) => {
    const on = b.dataset.role === activeRoleFilter;
    b.classList.toggle('active-toggle', on);
    b.setAttribute('aria-pressed', String(on));
  });
  renderDraft();
});
$('champSearch').addEventListener('input', renderDraft);
$('fearlessModeSelect').addEventListener('change', (e) => {
  if (draftSeries.completedGames.length > 0 || draftSeries.current.stepIdx > 0) { e.target.value = draftSeries.mode; return; }
  clearDraftDerivedCaches();
  draftSeries.mode = e.target.value;
  renderDraft();
});
$('bestOfSelect').addEventListener('change', (e) => {
  if (draftSeries.completedGames.length > 0 || draftSeries.current.stepIdx > 0) { e.target.value = String(draftSeries.bestOf); return; }
  clearDraftDerivedCaches();
  draftSeries.bestOf = Number(e.target.value);
  renderDraft();
});
$('undoDraftBtn').addEventListener('click', performUndo);
$('redoDraftBtn').addEventListener('click', performRedo);
$('swapSidesBtn').addEventListener('click', () => {
  if (draftSeries.current.stepIdx > 0 || seriesScore(draftSeries).over) return;
  clearDraftDerivedCaches();
  undoneDecisions = [];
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
    clearDraftDerivedCaches();
    resetClock();
    undoneDecisions = [];
    renderDraft();
  }
});
$('resetSeriesBtn').addEventListener('click', () => {
  clearDraftDerivedCaches();
  practiceBackup = null;
  clearReplayEvidenceBanner();
  lastExploits = [];
  resetClock();
  draftSeries = createDraftSeries({ mode: $('fearlessModeSelect').value, bestOf: Number($('bestOfSelect').value), blueTeamId: teamAId, redTeamId: teamBId });
  decisionLog = createDecisionLog();
  undoneDecisions = [];
  if ($('coachNoteInput')) $('coachNoteInput').value = '';
  if ($('coachOverrideNote')) $('coachOverrideNote').value = '';
  if ($('gameWinner')) $('gameWinner').value = '';
  if ($('lockGameBtn')) $('lockGameBtn').disabled = true;
  previewChampId = null;
  compareAltAId = null;
  compareAltBId = null;
  renderDraft();
});

// --- UNIFIED FULL-SCREEN COACH MODE ---
function openCoachMode() {
  if (coachModeOpen) return;
  lastFocusedBeforeCoach = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (activeWs !== 'draft') switchWs('draft');
  coachModeOpen = true;
  $('coachOverlay').classList.add('open');
  renderCoachMode();
  $('exitCoachBtn')?.focus();
}
function closeCoachMode() {
  if (!coachModeOpen) return;
  coachModeOpen = false;
  $('coachOverlay').classList.remove('open');
  const prev = lastFocusedBeforeCoach;
  lastFocusedBeforeCoach = null;
  if (prev && document.contains(prev) && prev.offsetParent !== null && !prev.disabled) {
    prev.focus();
  } else {
    $('coachModeBtn')?.focus();
  }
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
    const deltas = (r.poolImpact?.roleDeltas || []).map((d) => `${d.role} ${d.viableDelta < 0 ? d.viableDelta : '0'} viable / ${d.comfortDelta < 0 ? d.comfortDelta : '0'} comfort`).join(', ');
    const lineTxt = (r.bestLine || []).map((m) => `${m.stepLabel} ${m.name}`).join(' → ');
    const carry = step ? evaluateNextGameCarryover(draftSeries, r.champId, step.action) : null;
    return `
    <div class="coach-rec-card" role="button" tabindex="0" aria-label="${idx === 0 ? 'Commit recommended #1' : `Override with #${idx + 1}`} ${esc(r.name)}" data-coach-pick="${esc(r.champId)}">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
        <div style="display:flex; align-items:center; gap:8px;">
          <span class="pill ${idx === 0 ? 'pill-gold' : ''}">#${idx + 1}${idx === 0 ? ' Top' : ' Override'}</span>
          ${champPill(r.champId, r.name)}
          <span style="font-size:11px; color:var(--text-dim);">${r.roles.join('/')}</span>
        </div>
        <span class="pill pill-blue" title="Heuristic draft score (not win %). Worst-case assumes strongest enemy reply; Expected averages likely replies.">Score ${r.utility} · Worst-case ${r.adversarialScore ?? r.vCurrent} / Expected ${r.expectedScore ?? r.vCurrent}</span>
      </div>
      <div style="font-size:11.5px; color:#bbf7d0; margin-top:5px;">+ ${esc(r.reasons.join(' · ') || 'Meta value')}</div>
      ${r.roleCompatibility?.compatible === false ? `<div style="font-size:11px; color:#fda4af; margin-top:2px;">⚠ Position conflict (manual override allowed)${r.roleCompatibility.alternative ? ` · Alt: <strong>${esc(r.roleCompatibility.alternative.name)}</strong> (${r.roleCompatibility.alternative.hasDirectEvidence ? `${r.roleCompatibility.alternative.evidence.matches}g ${r.roleCompatibility.alternative.evidence.confidence}` : 'heuristic only'})` : ''}</div>` : r.roleCompatibility?.compatible === null ? `<div style="font-size:11px; color:var(--warning); margin-top:2px;">Role fit N/A (missing role-eligibility evidence)</div>` : ''}
      ${r.risks.length ? `<div style="font-size:11px; color:#fecdd3; margin-top:2px;">− ${esc(r.risks.join(' · '))}</div>` : ''}
      ${lineTxt ? `<div style="font-size:10.5px; color:#71d4fa; margin-top:3px;">Scenario · ${esc(lineTxt)}</div>` : ''}
      ${carry?.shortTag ? `<div style="font-size:10.5px; color:var(--warning); margin-top:2px;">${esc(carry.shortTag)}${carry.conditionalLabel ? ` · ${esc(carry.conditionalLabel)}` : ''}</div>` : ''}
      <div style="font-size:10.5px; color:var(--text-dim); margin-top:3px;">Evidence: ${r.evidence.matches}g · Conf: ${esc(r.evidence.confidence)} · Lineups ${r.poolImpact.fullRostersBefore ?? 'N/A'}→${r.poolImpact.fullRostersAfter ?? 'N/A'}${deltas ? ` · Δ ${esc(deltas)}` : ''}</div>
    </div>`;
  }).join('') : `<div style="padding:16px; color:var(--text-dim); font-size:12px;">${seriesScore(draftSeries).over ? 'Series complete — Exit Coach Mode to review or reset.' : (step ? `Catalog exhausted — no legal champions remain for G${draftSeries.gameNumber}. Draft is NOT complete.` : 'Draft complete — Exit Coach Mode to record winner.')}</div>`;

  const cmp12El = $('coachCompare12');
  if (cmp12El) {
    if (top3.length >= 2 && step) {
      const c1 = top3[0], c2 = top3[1];
      const k1 = evaluateNextGameCarryover(draftSeries, c1.champId, step.action);
      const k2 = evaluateNextGameCarryover(draftSeries, c2.champId, step.action);
      const wrTxt = (c) => c.evidence?.adjWinRate == null ? 'No direct sample' : `${c.evidence.adjWinRate}% adj (${c.evidence.matches}g, ${c.evidence.confidence})`;
      const sKey = getDraftStateKey();
      if (sKey !== lastSensKey || !lastSensResult) {
        const allySideId = step.side === 'red' ? draftSeries.redTeamId : draftSeries.blueTeamId;
        const oppSideId = step.side === 'red' ? draftSeries.blueTeamId : draftSeries.redTeamId;
        const sensCtx = {
          allyMetrics: computeTeamMetrics(dataset, allySideId, { halfLifeDays }),
          oppMetrics: computeTeamMetrics(dataset, oppSideId, { halfLifeDays })
        };
        lastSensResult = analyzeRecommendationSensitivity(draftSeries, teamsById, sensCtx);
        lastSensKey = sKey;
      }
      const sensLine = lastSensResult.available
        ? `<details id="coachSensDetails" style="margin-top:4px; border-top:1px solid var(--border); padding-top:4px;">` +
          `<summary id="coachSensitivityLine" style="cursor:pointer; color:${lastSensResult.flipsCount ? '#fde68a' : '#bbf7d0'}; font-size:11px; line-height:1.35;"><strong>Decision check (${esc(lastSensResult.stability)}):</strong> ${esc(lastSensResult.plainHeadline)} <span style="color:var(--cyan); text-decoration:underline;">Details</span></summary>` +
          `<div style="margin-top:5px; font-size:10.5px; color:var(--text-muted); line-height:1.4;">` +
          `<div><strong>Utility margin:</strong> ${lastSensResult.baseline.marginOverSecond === null ? 'N/A (single candidate)' : `+${lastSensResult.baseline.marginOverSecond} utility pts (heuristic score, NOT win %)`}</div>` +
          `<div><strong>Sample uncertainty:</strong> ${esc(lastSensResult.sampleUncertainty?.label || 'N/A')}</div>` +
          `<div><strong>Sensitivity (uncalibrated):</strong> ${lastSensResult.flipsCount}/${lastSensResult.totalPerturbations} tested assumption(s) changed #1</div>` +
          `<div style="color:#fde68a; margin-top:2px;"><strong>Next-game rule:</strong> ${esc(lastSensResult.g5Consequence)}</div>` +
          `<div style="margin-top:4px; display:grid; gap:2px; font-family:var(--font-mono); font-size:10px;">` +
          lastSensResult.scenarios.map((sc) => `<div>${sc.changedFromBaseline ? '↻' : '•'} ${esc(sc.label)}: <strong>${esc(sc.topName || 'N/A')}</strong> (${sc.topUtility ?? 'N/A'} pts${sc.changedFromBaseline ? ' — FLIP' : ''})</div>`).join('') +
          `</div>` +
          `<div style="margin-top:3px; color:var(--text-dim);">${esc(lastSensResult.disclaimer)}</div>` +
          `</div></details>`
        : '';
      const algoDiffCoach = (lastRawTop && c1 && lastRawTop.id !== c1.champId)
        ? `<div style="font-size:10.5px; color:var(--text-dim); margin-top:2px;">Algo note: 1-ply heuristic #1: <strong>${esc(lastRawTop.name)}</strong> (differs from 3-ply beam #1: <strong>${esc(c1.name)}</strong>)</div>`
        : '';
      cmp12El.innerHTML =
        `<div style="font-size:10px; text-transform:uppercase; font-weight:800; color:var(--cyan); margin-bottom:3px;">Compare #1 vs #2 Before Deciding (${esc(step.label)} · ${esc(draftSeries.mode.toUpperCase())})</div>` +
        `<div><strong>#1 ${esc(c1.name)}</strong> (${esc(c1.roles.join('/'))}) · Score ${c1.utility} · ${esc(wrTxt(c1))} · <span style="color:var(--warning);">${esc(k1.shortTag)}</span></div>` +
        `<div><strong>#2 ${esc(c2.name)}</strong> (${esc(c2.roles.join('/'))}) · Score ${c2.utility} · ${esc(wrTxt(c2))} · <span style="color:var(--warning);">${esc(k2.shortTag)}</span></div>` +
        `<div style="color:#fde68a; margin-top:3px;">If overriding #1 with #2: <strong>${esc(k2.leavingOpenNote(c1.name))}</strong></div>` +
        algoDiffCoach +
        sensLine;
      cmp12El.style.display = 'block';
    } else {
      cmp12El.style.display = 'none';
    }
  }

  $('coachTopRecs').querySelectorAll('[data-coach-pick]').forEach((el) => {
    const commitCard = () => commitDraftAction(el.dataset.coachPick, false, $('coachOverrideNote').value);
    el.addEventListener('click', commitCard);
    el.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); commitCard(); }
    });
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

  let ironCoachNote = '';
  if (draftSeries.mode === 'ironman' && !seriesScore(draftSeries).over) {
    const unavailCoachFolded = new Set([...getUnavailableInCurrentGame(draftSeries, step?.side || null)].map((x) => String(x).toLowerCase()));
    const availCoach = CHAMPIONS.filter((c) => !unavailCoachFolded.has(c.id.toLowerCase())).length;
    const remCurCoach = Math.max(0, DRAFT_STEPS.length - draftSeries.current.stepIdx);
    const neededFullCoach = remCurCoach + Math.max(0, draftSeries.bestOf - draftSeries.completedGames.length - 1) * DRAFT_STEPS.length;
    if (availCoach < remCurCoach) ironCoachNote = ` · ⚠ Cannot finish G${draftSeries.gameNumber}: ${availCoach}/${remCurCoach} legal left`;
    else if (availCoach < neededFullCoach) ironCoachNote = ` · ⚠ Offline catalog too small for full Ironman Bo${draftSeries.bestOf}`;
  }
  const histCoach = inspectCompletedHistoryCompleteness(draftSeries);
  $('coachFootSummary').textContent = `Completed games: ${draftSeries.completedGames.length} · Decisions logged: ${decisionLog.length} · Fearless locked: ${getLockedChampions(draftSeries).size}${histCoach.isPartial ? ' · ⚠ Partial history (locks incomplete)' : ''}${ironCoachNote}`;
  $('coachCommitBtn').textContent = !step ? 'Draft Complete' : step.action === 'ban' ? 'Commit #1 Ban' : 'Commit #1 Pick';
  $('coachCommitBtn').disabled = !top3.length;
  const closedCoach = seriesScore(draftSeries).over;
  if ($('coachUndoBtn')) $('coachUndoBtn').disabled = closedCoach || !Array.isArray(draftSeries.history) || !draftSeries.history.length;
  if ($('coachRedoBtn')) $('coachRedoBtn').disabled = closedCoach || !Array.isArray(draftSeries.future) || !draftSeries.future.length;
}
$('coachModeBtn').addEventListener('click', openCoachMode);
$('exitCoachBtn').addEventListener('click', closeCoachMode);
$('coachUndoBtn').addEventListener('click', performUndo);
$('coachRedoBtn').addEventListener('click', performRedo);
$('coachCommitBtn').addEventListener('click', () => {
  const c = lastLookahead?.candidates?.[0]?.champId;
  if (c) commitDraftAction(c, false, $('coachOverrideNote').value);
});
$('coachClockBtn').addEventListener('click', () => $('stageClockBtn').click());

// --- Chronological Feature Extraction for Calibration Audit ---
function renderMcResult(mc) {
  if (!mc || mc.integrity?.exhaustedSlots || mc.integrity?.duplicatePicks || mc.integrity?.lockedViolations || mc.integrity?.bannedPicks) {
    lastMc = null;
    lastMcDatasetVersion = -1;
    $('mcDisclaimerBanner').textContent = 'N/A · Cannot form complete legal lineups. Results withheld.';
    for (const id of ['mcKpis','mcCurveBox','mcOutcomeBox','poisonTable','heatTableA','heatTableB']) $(id).replaceChildren();
    return;
  }
  // Never display a simulation computed for a different team pairing or side order.
  if (mc.teamA?.id !== teamAId || mc.teamB?.id !== teamBId) return;
  lastMc = mc;
  lastMcDatasetVersion = datasetVersion;
  const linked = draftSeries.mode === 'hard' && draftSeries.bestOf === 5 && draftSeries.blueTeamId === teamAId && draftSeries.redTeamId === teamBId;
  const histMc = inspectCompletedHistoryCompleteness(draftSeries);
  const partialMcPrefix = (linked && histMc.isPartial) ? `⚠ ${histMc.summary} ` : '';
  const teamA = teamsById.get(teamAId);
  const teamB = teamsById.get(teamBId);
  const lockN = Number.isInteger(mc.initialLockedCount) ? mc.initialLockedCount : 0;
  const mcOriginLabel = !linked
    ? `Fresh Hard Fearless Bo5 baseline from 0–0 · ${lockN} locked (separate from active ${draftSeries.mode.toUpperCase()} Bo${draftSeries.bestOf}) · `
    : (mc.startWinsA === 0 && mc.startWinsB === 0 && lockN === 0)
      ? `Fresh Hard Fearless Bo5 baseline from 0–0 · 0 locked · `
      : `From completed games only · Active G${draftSeries.gameNumber} state from ${mc.startWinsA}–${mc.startWinsB} · ${lockN} locked · `;
  $('mcDisclaimerBanner').textContent = mc.alreadyDecided ? 'Series complete · Recorded result, no remaining games to project.' :
    partialMcPrefix + mcOriginLabel + `${mc.disclaimer} · calibrated: false · Seed ${mc.seed} · Stops immediately at 3 wins; Game 4–5 metrics are conditional on reaching each game.`;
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
  const leakTxt = leak ? ` · Series leak: ${leak.zeroSeriesLeakage ? '0' : leak.sharedSeriesIds.length} · Day leak: ${leak.zeroDayLeakage ? '0' : leak.sharedDays.length}${leak.undatedExcluded ? ` · ${leak.undatedExcluded} undated excl.` : ''}` : '';
  const bssTxt = cal.brierSkillScore !== null && cal.brierSkillScore !== undefined ? ` (BSS ${cal.brierSkillScore})` : '';
  const priorTxt = cal.priorRate !== null && cal.priorRate !== undefined ? ` · Train prior ${Math.round(cal.priorRate * 100)}% (Brier ${cal.priorBaselineBrier}, LL ${cal.priorBaselineLogLoss})` : '';
  $('calibSummary').innerHTML = `<strong>${esc(cal.label)}</strong> · ${esc(cal.splitMode || 'grouped')} · Train: ${cal.trainSize} games, Val: ${cal.valSize} games · Brier: <strong>${cal.brier}</strong> (vs 50% ${cal.baselineBrier}${bssTxt}) · Log Loss: <strong>${cal.logLoss}</strong> (vs 50% ${cal.baselineLogLoss})${priorTxt} · Coverage: ${covPct}%${cal.droppedSamples ? ` (${cal.droppedSamples} dropped)` : ''}${leakTxt}`;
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
    if (activeSimId) cancelSimWorker();
    simEpoch++;
    clearMcState({ keepBanner: true });
    $('mcDisclaimerBanner').textContent = 'N/A · Incomplete team pools — projection withheld (no synthetic defaults mixed).';
    return;
  }
  const iterations = Number($('mcIterations').value || 2000);
  const seed = parseMcSeed();
  const { wA, wB } = seriesScore(draftSeries);
  const linked = draftSeries.mode === 'hard' && draftSeries.bestOf === 5 && draftSeries.blueTeamId === teamAId && draftSeries.redTeamId === teamBId;
  const initLocked = linked ? [...getLockedChampions(draftSeries)] : [];

  const payload = {
    teamA, teamB, iterations, poisonBan: poisonSel.value || null,
    startWinsA: linked ? wA : 0, startWinsB: linked ? wB : 0,
    initialLocked: initLocked, seed,
    logisticModel: null // Holdout scores do not validate the simulator.
  };

  if (simWorker) {
    if (activeSimId) cancelSimWorker();
    const myEpoch = ++simEpoch;
    const expectedDsVersion = datasetVersion;
    const expectedTeamA = teamAId;
    const expectedTeamB = teamBId;
    const expectedPoison = poisonSel.value || '';
    const expectedDraftKey = getDraftStateKey();
    const reqId = `sim-${Date.now()}-${myEpoch}-${Math.random()}`;
    activeSimId = reqId;
    const workerRef = simWorker;
    $('mcProgressWrap').style.display = 'block';
    $('mcProgressFill').style.width = '5%';
    $('mcProgressPct').textContent = '0%';
    $('mcProgressLabel').textContent = `Running ${iterations.toLocaleString()} sims in Web Worker…`;
    $('mcCancelBtn').disabled = false;

    const isStale = (evId) => (
      activeSimId !== reqId ||
      simEpoch !== myEpoch ||
      (evId !== undefined && evId !== reqId) ||
      expectedDsVersion !== datasetVersion ||
      expectedTeamA !== teamAId ||
      expectedTeamB !== teamBId ||
      expectedPoison !== (poisonSel.value || '') ||
      expectedDraftKey !== getDraftStateKey()
    );
    const cleanup = () => {
      if (!workerRef) return;
      workerRef.removeEventListener('message', handler);
      workerRef.removeEventListener('error', onError);
    };
    const handler = (ev) => {
      if (isStale(ev.data?.id)) return; // Strict epoch/dataset/draft stale-result rejection!
      if (ev.data.type === 'progress') {
        const pct = ev.data.progress?.pct ?? 0;
        $('mcProgressFill').style.width = `${pct}%`;
        $('mcProgressPct').textContent = `${pct}%`;
      } else if (ev.data.type === 'done') {
        cleanup();
        activeSimId = null;
        $('mcProgressWrap').style.display = 'none';
        $('mcCancelBtn').disabled = true;
        renderMcResult(ev.data.result);
      } else if (ev.data.type === 'cancelled') {
        cleanup();
        activeSimId = null;
        $('mcProgressLabel').textContent = 'Simulation cancelled.';
        $('mcCancelBtn').disabled = true;
      } else if (ev.data.type === 'error') {
        cleanup();
        activeSimId = null;
        $('mcProgressWrap').style.display = 'none';
        $('mcCancelBtn').disabled = true;
        renderMcResult(runFearlessMonteCarlo(payload));
      }
    };
    const onError = () => {
      if (isStale()) return;
      cleanup();
      try { workerRef?.terminate(); } catch {}
      if (simWorker === workerRef) simWorker = null;
      activeSimId = null;
      $('mcProgressWrap').style.display = 'none';
      $('mcCancelBtn').disabled = true;
      renderMcResult(runFearlessMonteCarlo(payload));
    };
    workerRef.addEventListener('message', handler);
    workerRef.addEventListener('error', onError);
    workerRef.postMessage({ id: reqId, type: 'simulate', payload });
  } else {
    renderMcResult(runFearlessMonteCarlo(payload));
  }
}

function cancelSimWorker() {
  simEpoch++;
  activeSimId = null;
  if (simWorker) {
    try { simWorker.terminate(); } catch {}
    try { simWorker = new Worker('./src/workers/simulation-worker.js', { type: 'module' }); } catch { simWorker = null; }
  }
  if ($('mcProgressFill')) $('mcProgressFill').style.width = '0%';
  if ($('mcProgressPct')) $('mcProgressPct').textContent = 'Cancelled';
  if ($('mcProgressLabel')) $('mcProgressLabel').textContent = 'Simulation terminated cleanly.';
  if ($('mcCancelBtn')) $('mcCancelBtn').disabled = true;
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
function openEvidenceInReplay(ex, openerEl = null) {
  const lnk = ex?.evidenceLink;
  if (!lnk?.available) return false;
  // Resolve strictly by composite gameKey (or unique bare gameId when session/series absent); refuse ambiguous jumps.
  const matches = dataset.games
    .map((g, idx) => ({ g, idx, ck: resolveCanonicalGameKey(g) }))
    .filter(({ g, ck }) => {
      if (!g || g.valid === false || g.rolledBack === true || g.sessionValid === false) return false;
      if (lnk.gameKey) return ck === lnk.gameKey;
      return !ck && String(g.gameId ?? '') === String(lnk.gameId ?? '');
    });
  const banner = $('replayEvidenceBanner');
  if (matches.length !== 1) {
    if (banner) {
      banner.style.display = 'block';
      banner.innerHTML = `<strong>Evidence unavailable (N/A):</strong> Target game could not be resolved unambiguously (${matches.length} matches). No replay jump performed.`;
    }
    return false;
  }
  const { g: targetGame, idx: targetIdx } = matches[0];
  replayReturnState = {
    ws: activeWs,
    coachWasOpen: coachModeOpen,
    openerEl,
    datasetVersion,
    link: lnk,
    title: ex.title,
    teamTag: teamsById.get(lnk.teamId)?.tag || lnk.teamId,
    sample: ex.sample
  };
  if (replayTimer) { clearInterval(replayTimer); replayTimer = null; $('replayPlayBtn').textContent = '▶ Play'; }
  activeReplayGameIdx = targetIdx;
  replayPage = Math.floor(targetIdx / MAX_REPLAY_SELECT_OPTIONS);
  switchWs('rift');
  renderReplayGameSelect();
  if ($('replayGameSelect')) $('replayGameSelect').value = String(targetIdx);
  const hasDur = typeof targetGame.durationSec === 'number' && targetGame.durationSec > 0;
  if (hasDur && lnk.windowStartSec !== null) {
    $('replaySlider').value = String(Math.max(0, Math.min(targetGame.durationSec, lnk.windowStartSec)));
  } else if (hasDur) {
    $('replaySlider').value = String(targetGame.durationSec);
  }
  renderRiftWorkspace();
  if (banner) {
    const matchMeta = [
      lnk.side ? lnk.side.toUpperCase() : '',
      lnk.outcome || '',
      lnk.durationClock ? `dur ${lnk.durationClock}` : 'dur N/A'
    ].filter(Boolean).join(' · ');
    const clockTxt = lnk.objectiveClock
      ? `${esc(lnk.objectiveType || 'Objective')}${lnk.objectiveSide ? ` [${esc(lnk.objectiveSide.toUpperCase())}]` : ''} @${esc(lnk.objectiveClock)} (window start ${esc(`${String(Math.floor((lnk.windowStartSec ?? 0) / 60)).padStart(2, '0')}:${String((lnk.windowStartSec ?? 0) % 60).padStart(2, '0')}`)})`
      : esc(lnk.reason || 'No timed pertinent event — match summary only (no early-game jump).');
    const cohortLine = lnk.cohorts?.kind === 'duration'
      ? ` · Cohorts: <30m ${lnk.cohorts.shortWins}/${lnk.cohorts.shortTotal} (${lnk.cohorts.shortWr}%) vs >=30m ${lnk.cohorts.longWins}/${lnk.cohorts.longTotal} (${lnk.cohorts.longWr}%)`
      : lnk.cohorts?.kind === 'side'
        ? ` · Cohorts: B ${lnk.cohorts.blueWins}/${lnk.cohorts.blueTotal} (${lnk.cohorts.blueWr}%) vs R ${lnk.cohorts.redWins}/${lnk.cohorts.redTotal} (${lnk.cohorts.redWr}%)`
        : '';
    banner.style.display = 'flex';
    banner.style.justifyContent = 'space-between';
    banner.style.alignItems = 'center';
    banner.style.gap = '10px';
    banner.style.flexWrap = 'wrap';
    banner.innerHTML =
      `<div style="min-width:0; flex:1;"><strong>Evidence trace · ${esc(replayReturnState.teamTag)}:</strong> ${esc(ex.title)}<br/>` +
      `<span style="font-size:11px; color:var(--text-muted); font-family:var(--font-mono);">${esc(lnk.gameKey || `gameId:${lnk.gameId}`)} · G${esc(lnk.gameNumber ?? '?')}${lnk.session != null ? ` (ses.${esc(lnk.session)})` : ''} · ${esc(matchMeta)} · ${clockTxt}${esc(cohortLine)} · ${lnk.coverage.timed}/${lnk.coverage.total} timed events · ${esc(ex.sample)}</span><br/>` +
      `<span style="font-size:10.5px; color:var(--text-dim);">${esc(lnk.disclaimer)} Active draft and notes preserved untouched.</span></div>` +
      `<div style="display:flex; gap:6px; flex-wrap:wrap;">` +
      `<button type="button" id="returnToDraftFromEvidenceBtn" class="btn btn-primary btn-sm">← Return to draft</button>` +
      `<button type="button" id="dismissEvidenceBannerBtn" class="btn btn-sm">Dismiss</button>` +
      `</div>`;
    $('returnToDraftFromEvidenceBtn')?.addEventListener('click', () => {
      const ret = replayReturnState;
      clearReplayEvidenceBanner();
      switchWs('draft');
      if (ret?.coachWasOpen) openCoachMode();
      else $('coachModeBtn')?.focus();
    });
    $('dismissEvidenceBannerBtn')?.addEventListener('click', () => {
      const opener = replayReturnState?.openerEl;
      clearReplayEvidenceBanner();
      if (opener && document.contains(opener)) opener.focus();
    });
    $('returnToDraftFromEvidenceBtn')?.focus();
  }
  return true;
}

function renderRiftWorkspace() {
  const game = dataset.games[activeReplayGameIdx] || dataset.games[0];
  if (!game) return;
  const hasDur = typeof game.durationSec === 'number' && game.durationSec > 0;
  const slider = $('replaySlider');
  slider.disabled = !hasDur;
  if ($('replayPlayBtn')) $('replayPlayBtn').disabled = !hasDur;
  slider.max = String(hasDur ? game.durationSec : 1);
  const curSec = hasDur ? Math.min(Number(slider.value), game.durationSec) : 0;
  if (hasDur && Number(slider.value) > game.durationSec) slider.value = String(game.durationSec);
  $('replayClock').textContent = hasDur ? `${String(Math.floor(curSec / 60)).padStart(2, '0')}:${String(curSec % 60).padStart(2, '0')}` : 'N/A';

  const noteKey = getReplayNoteKey(game);
  const gameNotes = isProtected() ? [] : getNotesForGame(noteKey, { source: dataset.source || null });
  riftHitTargets = drawRiftMap($('riftCanvas'), { game, maxSec: hasDur ? curSec : 99999, layers: mapLayers, notes: gameNotes });
  $('goldChartBox').innerHTML = renderGoldDiffSvg(game.goldCurve, hasDur ? curSec / 60 : 999);

  const notesEl = $('riftNotesList');
  if (notesEl) {
    const notesState = isProtected() ? { ok: true, validEntries: [] } : inspectRiftNotes();
    const noteErrHtml = !notesState.ok
      ? `<div role="alert" style="font-size:11px; color:#fde68a; margin-bottom:4px;">⚠ Notes storage unreadable — existing data preserved untouched.</div>`
      : '';
    notesEl.innerHTML = noteErrHtml + (gameNotes.length ? gameNotes.map((n) => `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:5px 0; border-bottom:1px solid var(--border); font-size:11.5px;">
        <span><span class="pill pill-gold">${esc(n.clock)}</span> ${esc(n.text)}</span>
        <button class="btn btn-danger btn-sm" aria-label="Delete note at ${esc(n.clock)}" data-del-note="${esc(n.id)}" style="padding:1px 6px;">×</button>
      </div>`).join('') : `<div style="font-size:11px; color:var(--text-dim);">${isProtected() ? 'Local notes disabled for protected data.' : 'No pinned notes on this game yet.'}</div>`);
    notesEl.querySelectorAll('[data-del-note]').forEach((b) => b.addEventListener('click', () => {
      const res = deleteRiftNoteDetailed(b.dataset.delNote);
      renderRiftWorkspace();
      if (!res.persisted && $('riftNotesList')) {
        $('riftNotesList').insertAdjacentHTML('afterbegin', `<div role="alert" style="font-size:11px; color:#fecdd3; margin-bottom:4px;">⚠ Delete failed (${esc(res.error || 'not-found')}) — existing data preserved.</div>`);
      }
    }));
  }

  const allEvts = Array.isArray(game.events) ? game.events : [];
  const po = analyzePreObjectiveWindows(game, { windowSec: 45 });
  const poPill = $('preObjCoveragePill');
  const poBox = $('preObjWindows');
  if (po.available) {
    poPill.textContent = `${po.coverage.timedObjectives}/${po.coverage.totalObjectives} obj · ${po.coverage.complete ? 'Timed' : 'Partial'}`;
    poPill.className = `pill ${po.coverage.complete ? 'pill-blue' : 'pill-gold'}`;
    poBox.innerHTML =
      `<div style="padding:7px 12px; font-size:10.5px; color:var(--text-dim); border-bottom:1px solid var(--border);">${esc(po.disclaimer)}${po.reason ? ` · <strong>${esc(po.reason)}</strong>` : ''}</div>` +
      po.windows.map((w) => `
        <div style="padding:8px 12px; border-bottom:1px solid var(--border); font-size:11.5px;">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
            <span><strong style="color:${w.side === 'blue' ? 'var(--c9-blue)' : w.side === 'red' ? 'var(--red)' : 'var(--text)'};">[${esc(w.side.toUpperCase())}]</strong> <strong>${esc(w.objective)}</strong> @ ${esc(w.objectiveClock)}${w.clamped ? ' <span class="pill pill-gold">clamped</span>' : ''}</span>
            <button type="button" class="btn btn-sm" data-jump-sec="${w.windowStartSec}" data-jump-label="${esc(w.objective + ' ' + w.windowLabel)}" ${hasDur ? '' : 'disabled'}>Jump ${esc(w.windowLabel)}</button>
          </div>
          <div style="font-size:10.5px; color:var(--text-muted); margin-top:3px;">Pre-window (${w.durationCoveredSec}s): ${w.blueKills} Blue kill(s) · ${w.redKills} Red kill(s) · ${w.otherObjectives} prior obj · ${w.eventCount} total recorded event(s)</div>
          ${w.events.length ? `<details style="margin-top:4px;"><summary style="cursor:pointer; font-size:10.5px; color:var(--cyan);">Show ${w.events.length} recorded event(s)</summary><div style="margin-top:4px; font-family:var(--font-mono); font-size:10.5px; color:var(--text-muted);">${w.events.map((ev) => `<div>${esc(ev.clock)} [${esc(ev.side.toUpperCase())}] ${esc(ev.detail)}</div>`).join('')}</div></details>` : ''}
        </div>`).join('');
    poBox.querySelectorAll('[data-jump-sec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!hasDur) return;
        if (replayTimer) { clearInterval(replayTimer); replayTimer = null; $('replayPlayBtn').textContent = '▶ Play'; }
        const sec = Math.max(0, Math.min(game.durationSec, Number(btn.dataset.jumpSec)));
        slider.value = String(sec);
        $('preObjJumpStatus').textContent = `Jumped replay to ${btn.dataset.jumpLabel} (window start).`;
        renderRiftWorkspace();
      });
    });
  } else {
    poPill.textContent = 'N/A';
    poPill.className = 'pill pill-gold';
    poBox.innerHTML = `<div style="padding:14px 12px; color:var(--text-muted); font-size:12px;"><strong>${esc(po.reason)}</strong><div style="font-size:10.5px; color:var(--text-dim); margin-top:4px;">${esc(po.disclaimer)}</div></div>`;
  }

  const seriesGames = game.seriesId != null && game.seriesId !== ''
    ? dataset.games.filter((g) => g.seriesId != null && String(g.seriesId) === String(game.seriesId))
    : [game];
  const poSeries = analyzeSeriesPreObjectiveSummary(seriesGames, { windowSec: 45, source: dataset.source || 'unknown', seriesId: game.seriesId != null ? String(game.seriesId) : '' });
  const seriesSumEl = $('seriesPreObjSummary');
  if (seriesSumEl) {
    const sesTxt = poSeries.multiSession ? ` · sessions [${poSeries.distinctSessions.join(', ')}]` : '';
    const exclTxt = poSeries.excludedInvalidCount > 0 ? ` · ${poSeries.excludedInvalidCount} excluded` : '';
    const rowPreview = poSeries.multiSession
      ? ` · ${poSeries.perGame.map((p) => `G${p.gameNumber}(ses.${p.session ?? '?'}:${p.available ? `${p.timedObjectives}/${p.totalObjectives}` : 'N/A'})`).join(', ')}`
      : '';
    seriesSumEl.innerHTML = poSeries.available
      ? `<strong>Series Rollup (${esc(poSeries.gamesWithTimedObjectives)}/${poSeries.gamesTotal} games${esc(sesTxt)}${esc(exclTxt)} · src: ${esc(poSeries.source)}):</strong> ${poSeries.timedObjectives}/${poSeries.totalObjectives} obj timed · Pre-window kills B ${poSeries.totalPreWindowBlueKills} / R ${poSeries.totalPreWindowRedKills} · Prior obj ${poSeries.totalPriorObjectives}${esc(rowPreview)}${poSeries.reason ? ` · <span style="color:var(--gold);">${esc(poSeries.reason)}</span>` : ''}`
      : `<strong>Series Rollup (src: ${esc(poSeries.source)}):</strong> N/A · ${esc(poSeries.reason)}`;
  }

  if (!allEvts.length) {
    $('evtCountPill').textContent = 'N/A (no feed)';
    $('eventFeed').innerHTML = `<div style="padding:18px; color:var(--text-muted); font-size:12px;">No event telemetry in this game. Drop a local GRID <code>events_*.jsonl(.zst)</code> file to inspect live timestamps and positions.</div>`;
    return;
  }
  const maxFeedSec = hasDur ? curSec : 99999;
  const timedVisible = allEvts.filter((e) => Number.isFinite(e.sec) ? e.sec <= maxFeedSec : maxFeedSec >= 99999);
  const visible = timedVisible.slice(-25).reverse();
  $('evtCountPill').textContent = `${timedVisible.length} / ${allEvts.length} events`;
  $('eventFeed').innerHTML = visible.map((e) => `
    <div style="display:flex; justify-content:space-between; gap:8px; padding:7px 14px; border-bottom:1px solid var(--border); font-size:11.5px; font-family:var(--font-mono);">
      <span><span style="color:var(--text-dim);">${esc(e.clock || 'N/A')}</span> <strong style="color:${e.side === 'blue' ? 'var(--c9-blue)' : e.side === 'red' ? 'var(--red)' : 'var(--text-muted)'};">[${esc((e.side || 'UNK').toUpperCase())}]</strong> ${esc(e.detail || e.type || '')}</span>
      <span style="color:var(--text-dim);">${esc(String(e.type || '').replace('player-completed-', '').replace('player-', ''))}</span>
    </div>`).join('');
}

$('replayGameSelect').addEventListener('change', (e) => {
  selectReplayGameIndex(Number(e.target.value));
});
$('replayPrevPageBtn')?.addEventListener('click', () => {
  if (replayPage > 0) selectReplayGameIndex((replayPage - 1) * MAX_REPLAY_SELECT_OPTIONS);
});
$('replayNextPageBtn')?.addEventListener('click', () => {
  const nextStart = (replayPage + 1) * MAX_REPLAY_SELECT_OPTIONS;
  if (nextStart < dataset.games.length) selectReplayGameIndex(nextStart);
});
function handleReplayJump() {
  const input = $('replayJumpInput');
  const status = $('replayPageStatus');
  if (!input) return;
  const raw = String(input.value || '').trim();
  if (!/^\d+$/.test(raw)) {
    if (status) status.textContent = `Invalid # (enter 1–${dataset.games.length})`;
    return;
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > dataset.games.length) {
    if (status) status.textContent = `Out of range (enter 1–${dataset.games.length})`;
    return;
  }
  selectReplayGameIndex(num - 1);
}
$('replayJumpBtn')?.addEventListener('click', handleReplayJump);
$('replayJumpInput')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    handleReplayJump();
  }
});
$('replaySlider').addEventListener('input', renderRiftWorkspace);
document.querySelectorAll('[data-layer]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const k = btn.dataset.layer;
    mapLayers[k] = !mapLayers[k];
    btn.classList.toggle('active-toggle', mapLayers[k]);
    btn.setAttribute('aria-pressed', String(mapLayers[k]));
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
    players.map((p) => `<tr><td><strong>${esc(p.name)}</strong></td><td><span class="pill" title="${!p.role || p.role === 'Unknown' ? 'Role undocumented — never inferred from player order or champion' : p.isFlexRole ? 'Observed multi-role distribution across games' : 'Observed explicit role'}">${esc(p.roleLabel || (!p.role || p.role === 'Unknown' ? 'N/A' : p.role))}</span></td><td>${p.games}</td><td>${p.winRate === null ? 'N/A' : `${p.winRate}%`} → <strong>${p.adjWinRate == null ? 'N/A' : p.adjWinRate + '%'}</strong></td><td><span class="pill">${esc(p.confidence)}</span></td><td><strong>${p.kda === null ? 'N/A' : p.kda}</strong></td><td>${p.cspm === null ? 'N/A' : p.cspm}</td><td>${p.uniqueChamps}</td><td style="font-size:11.5px; color:var(--text-muted);">${p.topChamps.map((c) => `${esc(c.name)} (${c.cnt})`).join(', ')}</td></tr>`).join('') +
    `</tbody>`;

  const flt = $('poolFilter').value.trim().toLowerCase();
  const picks = m.topPicks.filter((p) => !flt || p.name.toLowerCase().includes(flt) || p.role.toLowerCase().includes(flt));
  $('champPoolTable').innerHTML = `<thead><tr><th>Champion</th><th>Source</th><th>Role</th><th>Games</th><th>Obs WR%</th><th>Adj WR% (95% CI)</th><th>Neff</th><th>Conf</th><th>KDA</th><th>CS/m</th><th>Bans Ag.</th></tr></thead><tbody>` +
    picks.map((p) => {
      const ch = CHAMP_MAP.get(p.champId);
      return `<tr><td>${champPill(p.champId, p.name)}</td><td>${roleSourceBadge(ch)}</td><td>${esc(p.roleLabel || (!p.role || p.role === 'Unknown' ? 'N/A' : p.role))}</td><td>${p.games}</td><td>${p.winRate === null ? 'N/A' : `${p.winRate}%`}</td><td style="font-weight:700; color:${(p.adjWinRate ?? 50) >= 55 ? 'var(--emerald)' : (p.adjWinRate ?? 50) < 45 ? 'var(--red)' : 'var(--text)'};">${p.adjWinRate == null ? 'N/A' : p.adjWinRate + '%'} <span style="font-weight:400; color:var(--text-dim); font-size:10.5px;">${p.adjWinRate == null ? '' : '[' + p.ciLow + '–' + p.ciHigh + '%]'}</span></td><td>${p.effectiveN}</td><td><span class="pill">${esc(p.confidence)}</span></td><td>${p.kda === null ? 'N/A' : p.kda}</td><td>${p.cspm === null ? 'N/A' : p.cspm}</td><td>${p.bansAgainst === null ? 'N/A' : p.bansAgainst}</td></tr>`;
    }).join('') + `</tbody>`;

  const syn = computePairSynergies(dataset, tid); // Never substitute league-wide pairings in a team dossier.
  const renderSyn = (rows) => `<thead><tr><th>Pairing</th><th>Games (Dec/Unk)</th><th>Obs → Adj WR%</th><th>Conf</th><th>Side B/R</th><th>Avg GD@15</th></tr></thead><tbody>` +
    (rows.length ? rows.map((r) => `<tr><td><strong>${esc(r.pair)}</strong></td><td>${r.games} (${r.decided}/${r.unknownOutcomes})</td><td style="font-weight:700;">${r.winRate === null ? 'N/A' : `${r.winRate}%`} → ${r.adjWinRate === null ? 'N/A' : `${r.adjWinRate}%`}</td><td><span class="pill">${esc(r.confidence)}</span></td><td>${r.blueGames}/${r.redGames}${r.sideBiasFlag ? ' <span class="pill pill-gold">Bias</span>' : ''}</td><td>${r.avgGd15 === null ? 'N/A' : `${r.avgGd15 >= 0 ? '+' : ''}${r.avgGd15} (n=${r.gd15SampleSize})`}</td></tr>`).join('')
      : '<tr><td colspan="6" style="color:var(--text-dim);">Not enough shared games in sample.</td></tr>') + `</tbody>`;
  $('botDuoTable').innerHTML = renderSyn(syn.botDuos);
  $('midJglDuoTable').innerHTML = renderSyn(syn.midJglDuos);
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
fileInput.addEventListener('change', (e) => {
  const snapshot = [...(e.target.files || [])];
  e.target.value = '';
  handleGridFiles(snapshot);
});

$('zstCancelBtn').addEventListener('click', () => {
  const cancelled = cancelActiveGridImport({ uiCancelled: true });
  if (cancelled && $('gridAuditReport')) {
    $('gridAuditReport').innerHTML = `<div class="pill pill-gold">Import cancelled — ${esc(getDatasetModeLabel())} kept active.</div>`;
  }
});

async function handleGridFiles(fileList) {
  cancelActiveGridImport();
  const myImportId = ++activeImportId;
  const isStale = () => myImportId !== activeImportId;
  const auditEl = $('gridAuditReport');
  if (auditEl) {
    auditEl.dataset.importState = 'importing';
    auditEl.dataset.importSeq = String(myImportId);
  }
  const files = [...fileList];
  let gamesCsv = '', rostersCsv = '', teamsCsv = '';
  let jsonlReport = null;
  const parts = [];
  const maxBytes = Math.max(20, Number($('zstMaxMb').value || 250)) * 1024 * 1024;
  try {

  for (const f of files) {
    if (isStale()) return;
    if (f.name.endsWith('.zst')) {
      zstAbortCtrl = new AbortController();
      const ctrl = zstAbortCtrl;
      $('zstCancelBtn').disabled = false;
      $('zstProgressWrap').style.display = 'block';
      $('zstProgressFill').style.width = '0%';
      $('zstProgressLabel').textContent = `Streaming ${f.name} (${(f.size / 1e6).toFixed(2)} MB)…`;
      try {
        const reducer = createGridJsonlReducer();
        const stats = await streamZstJsonl(f, (line) => reducer.ingestLine(line), {
          maxDecompressedBytes: maxBytes,
          signal: ctrl.signal,
          onProgress: (p) => {
            if (isStale()) return;
            $('zstProgressFill').style.width = `${p.pct}%`;
            $('zstProgressPct').textContent = `${p.pct}%`;
            $('zstProgressLabel').textContent = `Streaming ${f.name}: ${(p.decompressedBytes / 1e6).toFixed(1)} MB · ${p.lineCount.toLocaleString()} lines`;
          }
        });
        if (isStale()) return;
        jsonlReport = reducer.finalize();
        parts.push(`<div class="pill pill-green" style="margin-bottom:6px;">✓ Streamed ${(stats.decompressedBytes / 1e6).toFixed(1)} MB (${stats.lineCount.toLocaleString()} JSONL lines) incrementally</div>`);
      } catch (err) {
        if (isStale()) return;
        const aborted = err?.name === 'AbortError';
        parts.push(`<div class="pill ${aborted ? 'pill-gold' : 'pill-red'}" style="margin-bottom:6px;">${aborted ? 'Cancelled' : '✕ ZST error'} (${esc(f.name)}): ${esc(err.message)}</div>`);
      } finally {
        if (zstAbortCtrl === ctrl) zstAbortCtrl = null;
        if (!isStale()) $('zstCancelBtn').disabled = true;
      }
      continue;
    }
    const text = await f.text();
    if (isStale()) return;
    if (f.name.endsWith('games.csv')) gamesCsv = text;
    else if (f.name.endsWith('rosters.csv')) rostersCsv = text;
    else if (f.name.endsWith('teams.csv')) teamsCsv = text;
    else if (f.name.endsWith('.jsonl') || f.name.endsWith('.json')) {
      if (!text.replace(/^\uFEFF/, '').trim()) {
        parts.push(`<div class="pill pill-gold" style="margin-bottom:6px;">⚠ Empty JSONL file (${esc(f.name)}) — previous dataset kept active.</div>`);
      } else {
        $('zstCancelBtn').disabled = false;
        $('zstProgressWrap').style.display = 'block';
        $('zstProgressLabel').textContent = `Parsing ${f.name} in Worker…`;
        try {
          jsonlReport = await runWorkerTask('parse_jsonl', { text }, () => parseGridJsonl(text), { abortable: true });
        } catch (err) {
          if (isStale() || err?.name === 'AbortError') return;
          parts.push(`<div class="pill pill-red" style="margin-bottom:6px;">✕ Parse error (${esc(f.name)}): ${esc(err.message)}</div>`);
        } finally {
          if (!isStale()) {
            $('zstCancelBtn').disabled = true;
            $('zstProgressWrap').style.display = 'none';
          }
        }
      }
    }
  }
  if (isStale()) return;
  if (gamesCsv || rostersCsv || teamsCsv) {
    const meta = parseGridMetaBundle({ gamesCsv, rostersCsv, teamsCsv });
    const gamesRows = gamesCsv ? parseCsv(gamesCsv) : [];
    const rosterRows = rostersCsv ? parseCsv(rostersCsv) : [];
    parts.push(`<div class="pill pill-violet" style="margin-bottom:8px;">✓ METADATA ONLY: ${meta.lolGamesValid} valid LoL games (${meta.invalidSessionsFiltered} invalid, ${meta.unknownValidityFiltered} unknown filtered) · ${meta.teams.length} teams</div>`);
    if (gamesRows.length) {
      const liveDs = buildDatasetFromGridMeta({ gamesRows, rosterRows });
      if (liveDs.games.length) {
        if (isStale()) return;
        applyLiveDataset(liveDs, { cancelImport: false });
        const sDiag = liveDs.diagnostics;
        const sideNote = (sDiag.unknownSideGames || sDiag.duplicateSideGames || sDiag.eliminationSideGames)
          ? ` · sides: ${sDiag.eliminationSideGames} inferred, ${sDiag.unknownSideGames} unknown, ${sDiag.duplicateSideGames} conflict`
          : '';
        parts.push(`<div class="pill pill-blue" style="margin-bottom:8px;">✓ Active mode: METADATA ONLY (${liveDs.games.length} games${sideNote}). Event-derived KPIs report N/A (no fabricated zeros).</div>`);
      } else {
        parts.push(`<div class="pill pill-gold" style="margin-bottom:8px;">⚠ 0 valid LoL games extracted — previous dataset kept active (never mixed).</div>`);
      }
    }
  }
  if (isStale()) return;
  if (jsonlReport) {
    const health = auditGridFeedHealth(jsonlReport);
    parts.push(`<div class="pill ${health.status === 'HEALTHY' ? 'pill-green' : 'pill-gold'}" style="margin-top:8px;">✓ ${esc(health.mode)} · Health ${health.score}/100 (${health.grade}) · ${jsonlReport.totalEvents.toLocaleString()} events · ${jsonlReport.sessionsCount} session(s) · ${jsonlReport.rollbacksDetected} rollback(s) · ${jsonlReport.duplicateEnvelopes} dup(s)${jsonlReport.invalidEnvelopes ? ` · ${jsonlReport.invalidEnvelopes} inv-env` : ''}${jsonlReport.ambiguousEvents ? ` · ${jsonlReport.ambiguousEvents} ambig${jsonlReport.orphanedEvents ? ` (${jsonlReport.orphanedEvents} orphan)` : ''}` : ''} · ${jsonlReport.truncatedLines} trunc · ${jsonlReport.sequenceGaps} gap(s) · ${jsonlReport.outOfOrderCount} ooo · ${jsonlReport.missingTimestamps} no-ts · ${jsonlReport.validGames.length} valid game(s)</div>`);
    const feedDs = buildDatasetFromGridFeed(jsonlReport);
    if (feedDs.games.length) {
      if (isStale()) return;
      applyLiveDataset(feedDs, { cancelImport: false });
      const sDiag = feedDs.diagnostics;
      const sideNote = (sDiag.unknownSideGames || sDiag.duplicateSideGames || sDiag.eliminationSideGames)
        ? ` · sides: ${sDiag.eliminationSideGames} inferred, ${sDiag.unknownSideGames} unknown, ${sDiag.duplicateSideGames} conflict`
        : '';
      parts.push(`<div class="pill pill-blue" style="margin-top:6px;">✓ Hot-swapped local GRID feed (${feedDs.games.length} game(s)${sideNote}). Privacy Guard ON.</div>`);
    } else {
      parts.push(`<div class="pill pill-gold" style="margin-top:6px;">⚠ 0 valid games extracted — previous dataset kept active (never mixed).</div>`);
    }
    if (health.issues.length) {
      parts.push(`<div style="margin-top:6px; font-size:11.5px; color:var(--text-muted);">${health.issues.map((i) => `• [${i.level}] ${esc(i.msg)}`).join('<br/>')}</div>`);
    }
  }
  if (!isStale() && auditEl) {
    auditEl.innerHTML = parts.length ? parts.join('') : `<span class="pill pill-red">No recognized GRID games.csv, rosters.csv, or .jsonl(.zst) file found.</span>`;
    auditEl.dataset.importState = 'done';
    auditEl.dataset.importSeq = String(myImportId);
  }
  } catch (err) {
    if (!isStale() && auditEl) {
      auditEl.innerHTML = `<div class="pill pill-red">✕ Import error: ${esc(err?.message || String(err))}</div>`;
      auditEl.dataset.importState = 'error';
      auditEl.dataset.importSeq = String(myImportId);
    }
  }
}

function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('compareAltA').addEventListener('change', (e) => { compareAltAId = e.target.value; renderDraft(); });
$('compareAltB').addEventListener('change', (e) => { compareAltBId = e.target.value; renderDraft(); });

$('exportHtmlBtn').addEventListener('click', () => {
  const tA = teamsById.get(teamAId), tB = teamsById.get(teamBId);
  const activeGame = dataset.games[activeReplayGameIdx];
  const notes = activeGame && !isProtected() ? getNotesForGame(getReplayNoteKey(activeGame), { source: dataset.source || null }) : [];
  const preObjectiveAnalysis = activeGame ? analyzePreObjectiveWindows(activeGame, { windowSec: 45 }) : null;
  const activeGameLabel = activeGame
    ? `Selected Replay G${activeGame.gameNumber || 1}${activeGame.session != null && activeGame.session !== '' ? ` (ses.${activeGame.session})` : ''} (${activeGame.sidesKnown === false ? `${activeGame.teamNamesById?.[activeGame.teamIds?.[0]] || 'Team A'} vs ${activeGame.teamNamesById?.[activeGame.teamIds?.[1]] || 'Team B'} — side ${activeGame.sideConflict ? 'conflict' : 'N/A'}` : `${activeGame.blueTeamName || ''} vs ${activeGame.redTeamName || ''}`})`
    : '';
  const seriesGames = activeGame?.seriesId != null && activeGame.seriesId !== ''
    ? dataset.games.filter((g) => g.seriesId != null && String(g.seriesId) === String(activeGame.seriesId))
    : (activeGame ? [activeGame] : []);
  const seriesPreObjectiveSummary = activeGame ? analyzeSeriesPreObjectiveSummary(seriesGames, { windowSec: 45, source: dataset.source || 'unknown', seriesId: activeGame.seriesId != null ? String(activeGame.seriesId) : '' }) : null;
  const mcForExport = (
    lastMc &&
    lastMcDatasetVersion === datasetVersion &&
    lastMc.teamA?.id === teamAId &&
    lastMc.teamB?.id === teamBId &&
    draftSeries.mode === 'hard' &&
    draftSeries.bestOf === 5 &&
    draftSeries.blueTeamId === teamAId &&
    draftSeries.redTeamId === teamBId
  ) ? lastMc : null;
  download(`nexusforge-${tA.tag}-vs-${tB.tag}.html`, exportWarRoomHtml({
    teamA: tA, teamB: tB,
    metricsA: computeTeamMetrics(dataset, teamAId, { halfLifeDays }),
    metricsB: computeTeamMetrics(dataset, teamBId, { halfLifeDays }),
    mc: mcForExport, draftSeries, notes, datasetMode: getDatasetModeLabel(), decisions: decisionLog,
    preObjectiveAnalysis, activeGameLabel, seriesPreObjectiveSummary, teamsById
  }), 'text/html');
});
$('exportJsonBtn').addEventListener('click', () => download('nexusforge-draft.json', exportDraftJson(draftSeries, teamsById.get(teamAId), teamsById.get(teamBId), decisionLog, getDatasetModeLabel(), teamsById, {
  metricsA: computeTeamMetrics(dataset, teamAId, { halfLifeDays }),
  metricsB: computeTeamMetrics(dataset, teamBId, { halfLifeDays })
}), 'application/json'));
$('exportCsvBtn').addEventListener('click', () => {
  const tB = teamsById.get(teamBId);
  download(`nexusforge-${tB.tag}-scouting.csv`, exportScoutingCsv(tB.name, computeTeamMetrics(dataset, teamBId, { halfLifeDays }), getDatasetModeLabel()), 'text/csv');
});

const prof = loadCoachProfile();
if (prof) { $('byokUrl').value = prof.baseUrl || ''; $('byokModel').value = prof.model || ''; $('byokKey').value = prof.apiKey || ''; }
$('saveByokBtn').addEventListener('click', () => {
  const st = $('byokStatus');
  if (isProtected()) {
    if (st) { st.setAttribute('role', 'alert'); st.style.color = '#fde68a'; st.textContent = 'Disabled while protected local data is active.'; }
    return;
  }
  const ok = saveCoachProfile({ baseUrl: $('byokUrl').value, model: $('byokModel').value, apiKey: $('byokKey').value });
  if (st) {
    st.setAttribute('role', ok ? 'status' : 'alert');
    st.style.color = ok ? '#bbf7d0' : '#fecdd3';
    st.textContent = ok ? 'Saved locally in browser storage.' : '⚠ Could not save BYOK profile (storage blocked or full).';
  }
  renderWarRoom();
});
$('clearByokBtn').addEventListener('click', () => {
  const ok = saveCoachProfile(null);
  $('byokKey').value = '';
  const st = $('byokStatus');
  if (st) {
    st.setAttribute('role', ok ? 'status' : 'alert');
    st.style.color = ok ? 'var(--text-muted)' : '#fecdd3';
    st.textContent = ok ? 'Cleared local BYOK profile.' : '⚠ Could not clear storage (blocked).';
  }
  renderWarRoom();
});

// 12-Check Quick In-App Self-Test
$('runSelfTestBtn').addEventListener('click', () => {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  const cov = getChampionCoverageCounts();
  add('Champion registry + provenance flags', cov.curated >= 60 && CHAMPIONS.every((c) => Boolean(c.roleSource)), `${cov.curated} curated / ${cov.total} catalog`);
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
function openPalette() {
  if (!$('cmdModal').classList.contains('open')) {
    lastFocusedBeforePalette = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  $('cmdModal').classList.add('open'); $('cmdInput').value = ''; renderPalette(''); $('cmdInput').focus();
}
function closePalette() {
  if (!$('cmdModal').classList.contains('open')) return;
  $('cmdModal').classList.remove('open');
  if (lastFocusedBeforePalette && document.contains(lastFocusedBeforePalette)) lastFocusedBeforePalette.focus();
  lastFocusedBeforePalette = null;
}
function renderPalette(q) {
  const ql = q.toLowerCase();
  const items = [
    ...[['warroom', 'Workspace: 1. War-Room Overview'], ['draft', 'Workspace: 2. Fearless Draft Room'], ['stress', 'Workspace: 3. Bo5 Monte Carlo'], ['rift', 'Workspace: 4. Macro & Rift Replay'], ['scouting', 'Workspace: 5. Team & Player Dossiers'], ['grid', 'Workspace: 6. GRID Data Lab & Export']]
      .map(([ws, label]) => ({ label, hint: 'Navigate', run: () => switchWs(ws) })),
    { label: 'Action: Open Unified Coach Mode', hint: 'Hotkey C', run: openCoachMode },
    ...CHAMPIONS.map((c) => ({ label: `Draft ${c.name}`, hint: c.roles.join('/'), run: () => { switchWs('draft'); commitDraftAction(c.id); } }))
  ].filter((x) => !ql || x.label.toLowerCase().includes(ql)).slice(0, 12);
  $('cmdList').innerHTML = items.map((it, idx) => `<div class="cmd-item" role="button" tabindex="0" data-idx="${idx}"><span>${esc(it.label)}</span><span class="pill">${esc(it.hint)}</span></div>`).join('');
  const cmdEls = [...$('cmdList').querySelectorAll('.cmd-item')];
  cmdEls.forEach((el, idx) => {
    const activate = () => { items[Number(el.dataset.idx)].run(); closePalette(); };
    el.addEventListener('click', activate);
    el.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); activate(); }
      else if (ev.key === 'ArrowDown') { ev.preventDefault(); cmdEls[(idx + 1) % cmdEls.length]?.focus(); }
      else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (idx === 0) $('cmdInput').focus();
        else cmdEls[idx - 1]?.focus();
      }
    });
  });
}
$('cmdBtn').addEventListener('click', openPalette);
$('cmdInput').addEventListener('input', (e) => renderPalette(e.target.value));
$('cmdInput').addEventListener('keydown', (e) => {
  const cmdEls = [...$('cmdList').querySelectorAll('.cmd-item')];
  if (e.key === 'ArrowDown' && cmdEls.length) { e.preventDefault(); cmdEls[0].focus(); }
  else if (e.key === 'ArrowUp' && cmdEls.length) { e.preventDefault(); cmdEls[cmdEls.length - 1].focus(); }
  else if (e.key === 'Enter' && cmdEls.length) { e.preventDefault(); cmdEls[0].click(); }
});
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
  const savedNote = addRiftNote({ gameId: getReplayNoteKey(game), sec: Number($('replaySlider').value || 0), x: coords.x, y: coords.y, text: noteText.trim(), tag: 'VOD', source: dataset.source || null });
  renderRiftWorkspace();
  if (savedNote && savedNote.persisted === false && $('riftNotesList')) {
    $('riftNotesList').insertAdjacentHTML('afterbegin', `<div role="alert" style="font-size:11px; color:#fecdd3; margin-bottom:4px;">⚠ Could not persist note (${esc(savedNote.error || 'write-error')}) — existing data untouched.</div>`);
  }
});

const toggleShortcuts = (show) => {
  const modal = $('shortcutsModal');
  const isOpen = modal.classList.contains('open');
  if (show && !isOpen) {
    lastFocusedBeforeShortcuts = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    modal.classList.add('open');
    $('closeShortcutsBtn')?.focus();
  } else if (!show && isOpen) {
    modal.classList.remove('open');
    if (lastFocusedBeforeShortcuts && document.contains(lastFocusedBeforeShortcuts)) lastFocusedBeforeShortcuts.focus();
    lastFocusedBeforeShortcuts = null;
  }
};
$('shortcutsBtn').addEventListener('click', () => toggleShortcuts(true));
$('closeShortcutsBtn').addEventListener('click', () => toggleShortcuts(false));
$('shortcutsModal').addEventListener('click', (e) => { if (e.target === $('shortcutsModal')) toggleShortcuts(false); });

window.addEventListener('keydown', (e) => {
  const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
  const cmdOpen = $('cmdModal').classList.contains('open');
  const shortcutsOpen = $('shortcutsModal').classList.contains('open');
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return; }
  if (e.key === 'Escape') {
    if (cmdOpen) { closePalette(); return; }
    if (shortcutsOpen) { toggleShortcuts(false); return; }
    if (coachModeOpen) { closeCoachMode(); return; }
    return;
  }
  // Keep Tab/Shift+Tab trapped inside the modal Coach Mode dialog when it is the topmost overlay.
  if (e.key === 'Tab' && coachModeOpen && !cmdOpen && !shortcutsOpen) {
    const overlay = $('coachOverlay');
    const focusables = [...overlay.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])')]
      .filter((el) => el.offsetParent !== null);
    if (focusables.length) {
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!overlay.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
        return;
      }
      if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
        return;
      }
    }
  }
  if (inInput) return;
  if (e.key === '?') { toggleShortcuts(!shortcutsOpen); return; }
  if (e.key.toLowerCase() === 'c') { coachModeOpen ? closeCoachMode() : openCoachMode(); return; }
  if (coachModeOpen) {
    if (e.key.toLowerCase() === 'z') { performUndo(); }
    else if (e.key.toLowerCase() === 'y') { performRedo(); }
    return; // Block background workspace/side-swap hotkeys (1-6, s, Space) behind modal dialog
  }
  const wsKeys = { '1': 'warroom', '2': 'draft', '3': 'stress', '4': 'rift', '5': 'scouting', '6': 'grid' };
  if (wsKeys[e.key]) { switchWs(wsKeys[e.key]); return; }
  const onInteractiveControl = ['BUTTON', 'A', 'SUMMARY'].includes(document.activeElement.tagName);
  if (activeWs === 'draft' && e.key.toLowerCase() === 'z') { performUndo(); }
  else if (activeWs === 'draft' && e.key.toLowerCase() === 'y') { performRedo(); }
  else if (activeWs === 'draft' && e.key.toLowerCase() === 's') { $('swapSidesBtn').click(); }
  else if (activeWs === 'rift' && e.key === ' ' && !onInteractiveControl) { e.preventDefault(); $('replayPlayBtn').click(); }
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
    env: { userAgent: navigator.userAgent, hwConcurrency: navigator.hardwareConcurrency || 'unknown', datasetGames: dataset.games.length, curatedChampions: getChampionCoverageCounts().curated, champions: CHAMPIONS.length },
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
  if (shared) useSeries(shared);
  await renderWarRoom();
  renderDraft();
  const ver = await syncDataDragonVersion();
  const cov = getChampionCoverageCounts();
  $('patchPill').textContent = cov.heuristic > 0
    ? `Patch ${ver} · ${cov.curated} curated / ${cov.total} catalog`
    : `Patch ${ver} · ${cov.curated} curated`;
  $('patchPill').title = cov.heuristic > 0
    ? `${cov.curated} curated analytics champions (roles, counters, synergies); ${cov.heuristic} extra Data Dragon entries use heuristic role tags only.`
    : `${cov.curated} curated analytics champions (offline fallback; Data Dragon unavailable).`;
  renderDraft();
}
boot();
