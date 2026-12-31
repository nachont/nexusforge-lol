import assert from 'node:assert/strict';
import { createDraftSeries, applyDraftAction, lockGameAndAdvance, getDraftRecommendations, validateSeriesIntegrity } from '../src/engines/fearless-engine.js';
import { computeLaneMatchup } from '../src/engines/matchup-engine.js';
import { parseGridJsonl, parseGridMetaBundle } from '../src/engines/grid-parser.js';
import { auditGridFeedHealth } from '../src/engines/grid-validator.js';
import { buildDatasetFromGridFeed, buildDatasetFromGridMeta, resolveChampId } from '../src/engines/dataset-adapter.js';
import { buildCalibrationSamples } from '../src/engines/history-audit.js';
import { exportScoutingCsv } from '../src/engines/warroom-export.js';
import { estimateWeightedWinRate, adjustedWinRate, betaCredibleInterval, buildContextualPrior, formatMetric } from '../src/engines/statistical-confidence.js';
import { computeTeamMetrics } from '../src/engines/macro-analytics.js';
import { encodeDraftHash, decodeDraftHash } from '../src/engines/share-state.js';
import { renderRadarSvg, renderWinProbCurveSvg } from '../src/ui/charts.js';
import { saveCoachProfile } from '../src/engines/byok-coach.js';
import { MAX_VAULT_ENTRIES, inspectSavedVault, saveSeriesSnapshot, listSavedSeries, deleteSavedSeries, deleteSavedSeriesDetailed } from '../src/engines/storage.js';
import { addRiftNote, deleteRiftNote, getNotesForGame, inspectRiftNotes } from '../src/engines/rift-notes.js';
import { drawRiftMap } from '../src/ui/rift-map.js';
import { evaluateDraftMatchup } from '../src/engines/draft-evaluator.js';
import { runFearlessLookahead } from '../src/engines/draft-lookahead.js';
import { runFearlessMonteCarlo } from '../src/engines/monte-carlo.js';
import { buildEvidencePack } from '../src/engines/evidence-engine.js';
import { CHAMPIONS, CURATED_CHAMPION_COUNT, getChampionCoverageCounts } from '../src/data/champions.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

const TEAM_A = { id: 'T1', tag: 'T1', name: 'Team One', roster: [{ mains: ['Azir', 'Orianna'] }] };
const TEAM_B = { id: 'T2', tag: 'T2', name: 'Team Two', roster: [{ mains: ['Ahri', 'Syndra'] }] };
const TEAMS_MAP = new Map([['T1', TEAM_A], ['T2', TEAM_B]]);

test('getDraftRecommendations returns empty on closed series and uses Bayesian adjWinRate', () => {
  const closed = createDraftSeries({ mode: 'hard', bestOf: 1, blueTeamId: 'T1', redTeamId: 'T2' });
  const picks = ['KSante','Rumble','Renekton','Gnar','Jax','Camille','Sejuani','Maokai','Vi','XinZhao','Viego','Poppy','Azir','Orianna','Ahri','Syndra','Jinx','Varus','Rell','Nautilus'];
  picks.forEach((c) => assert.equal(applyDraftAction(closed, c).ok, true));
  assert.equal(lockGameAndAdvance(closed, 'blue').over, true);
  const closedRecs = getDraftRecommendations(closed, TEAMS_MAP);
  assert.equal(closedRecs.step, null);
  assert.deepEqual(closedRecs.recs, []);

  const open = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'T1', redTeamId: 'T2' });
  // Step 0 is BB1 (Blue ban) targeting Team B's Ahri (raw 100%, adj 64.3%, 4g)
  const liveCtx = {
    allyMetrics: { topPicks: [] },
    oppMetrics: { topPicks: [{ champId: 'Ahri', games: 4, winRate: 100, adjWinRate: 64.3, confidence: 'Low' }] }
  };
  const banRecs = getDraftRecommendations(open, TEAMS_MAP, 15, liveCtx).recs;
  const ahri = banRecs.find((r) => r.champ.id === 'Ahri');
  assert.ok(ahri, 'Ahri should appear in ban candidates');
  assert.ok(ahri.reasons.some((s) => s.includes('64.3%')), `Expected Bayesian 64.3% in reasons, got ${JSON.stringify(ahri.reasons)}`);
  assert.ok(!ahri.reasons.some((s) => s.includes('100%')), 'Must not cite raw 100% small-sample win rate');
});

test('computeLaneMatchup skips unknown/contradictory winnerSide and disables decay when undated', () => {
  const games = [
    { valid: true, winnerSide: null, winnerTeamId: null, blueTeamId: 'A', redTeamId: 'B', bluePicks: [{ role: 'MID', champId: 'Azir' }], redPicks: [{ role: 'MID', champId: 'Orianna' }] },
    { valid: true, winnerSide: 'blue', winnerTeamId: 'B', blueTeamId: 'A', redTeamId: 'B', bluePicks: [{ role: 'MID', champId: 'Azir' }], redPicks: [{ role: 'MID', champId: 'Orianna' }] },
    { valid: true, winnerSide: 'blue', winnerTeamId: 'A', blueTeamId: 'A', redTeamId: 'B', bluePicks: [{ role: 'MID', champId: 'Azir' }], redPicks: [{ role: 'MID', champId: 'Orianna' }] },
    { valid: false, winnerSide: 'red', winnerTeamId: 'B', blueTeamId: 'A', redTeamId: 'B', bluePicks: [{ role: 'MID', champId: 'Azir' }], redPicks: [{ role: 'MID', champId: 'Orianna' }] }
  ];
  const res = computeLaneMatchup({ games }, { role: 'MID', allyChamp: 'Azir', enemyChamp: 'Orianna', halfLifeDays: 7 });
  assert.equal(res.directGames, 1);
  assert.equal(res.observedWr, 100);
  assert.equal(res.effectiveN, 1);
});

test('buildDatasetFromGridFeed computes real elapsed sec (null when missing) and falls back to teamName for bans', () => {
  const lines = [
    JSON.stringify({
      seriesId: '9001',
      occurredAt: '2026-06-01T12:00:00Z',
      sequenceNumber: 1,
      events: [{
        id: 'e1',
        type: 'grid-started-feed',
        includesFullState: true,
        seriesState: {
          title: 'lol',
          valid: true,
          games: [{ id: 'g1', started: true, finished: true, teams: [{ id: 't1', name: 'Alpha', side: 'blue', won: true, players: [] }, { id: 't2', name: 'Beta', side: 'red', won: false, players: [] }] }]
        }
      }]
    }),
    JSON.stringify({
      seriesId: '9001',
      occurredAt: '2026-06-01T12:05:30Z',
      sequenceNumber: 2,
      events: [{
        id: 'e2',
        type: 'player-killed-player',
        actor: { id: 'p1', state: { name: 'TopA', side: 'blue', position: { x: 5000, y: 6000 } } },
        target: { state: { name: 'TopB', side: 'red' } }
      }, {
        id: 'e3',
        type: 'team-banned-character',
        actor: { state: { name: 'Beta' } },
        target: { state: { name: 'Azir' } }
      }]
    }),
    JSON.stringify({
      seriesId: '9001',
      sequenceNumber: 3,
      events: [{
        id: 'e4',
        type: 'player-completed-slayDragon',
        actor: { id: 'p2', state: { name: 'JglA', side: 'blue', position: { x: 'bad', y: 4000 } } }
      }]
    }),
    JSON.stringify({
      seriesId: '9001',
      occurredAt: '2026-06-01T12:07:30Z',
      sequenceNumber: 4,
      events: [{
        id: 'e5',
        type: 'player-destroyed-tower',
        actor: { id: 'p1', state: { name: 'TopA', side: 'blue', position: { x: 8000, y: 8000 } } }
      }]
    })
  ];
  const parsed = parseGridJsonl(lines.join('\n'));
  const killEvt = parsed.validGames[0].timelineEvents.find((e) => e.type === 'player-killed-player');
  const drakeEvt = parsed.validGames[0].timelineEvents.find((e) => e.type === 'player-completed-slayDragon');
  assert.equal(killEvt.x, 5000);
  assert.equal(killEvt.y, 6000);
  assert.equal(drakeEvt.x, null, 'Non-finite pos.x must be nulled');
  assert.equal(drakeEvt.y, 4000);

  const ds = buildDatasetFromGridFeed(parsed);
  assert.equal(ds.games[0].events[0].sec, 0, 'First timestamped timeline event anchors relative elapsed sec = 0');
  assert.equal(ds.games[0].events[1].sec, null, 'Missing occurredAt must produce sec: null');
  assert.equal(ds.games[0].events[2].sec, 120, 'Elapsed sec should be real delta (12:07:30 - 12:05:30 = 120)');
  assert.deepEqual(ds.games[0].redBans, ['Azir'], 'teamName fallback should match red team ban');
});

test('auditGridFeedHealth returns INCOMPLETE FEED and deducts score on unknownSessionsFiltered and invalidEnvelopes', () => {
  const health = auditGridFeedHealth({ ok: true, unknownSessionsFiltered: 1, validGames: [{ gameId: '1' }], rolledBackGameIds: [] });
  assert.equal(health.mode, 'INCOMPLETE FEED');
  assert.equal(health.score, 86);
  assert.equal(health.grade, 'B');
  assert.ok(health.issues.some((i) => i.level === 'HIGH' && /1 unverified session/.test(i.msg)));

  const inv = auditGridFeedHealth({ ok: true, invalidEnvelopes: 2, invalidEnvelopeReasons: { series_id_mismatch: 1, invalid_events: 1 }, validGames: [{ gameId: '1' }], rolledBackGameIds: [] });
  assert.equal(inv.mode, 'INCOMPLETE FEED');
  assert.equal(inv.score, 88);
  assert.ok(inv.issues.some((i) => i.level === 'HIGH' && /Rejected 2 invalid\/cross-series envelope/.test(i.msg) && /series_id_mismatch=1/.test(i.msg)));
});

test('parseGridMetaBundle skips self-match win counts', () => {
  const csv = 'title,series_id,session,game_id,session_valid,team1_id,team2_id,team1_name,team2_name,team1_side,team2_side,winner_team_id\nlol,1,1,1,true,T1,T1,Self,Self,blue,red,T1\n';
  const res = parseGridMetaBundle({ gamesCsv: csv });
  assert.equal(res.teams.length, 1);
  assert.equal(res.teams[0].wins, 0);
  assert.equal(res.teams[0].winRate, null);
});

test('exportScoutingCsv neutralizes spreadsheet formula injection', () => {
  const csv = exportScoutingCsv('=CMD("calc")', {
    topPicks: [{ name: '+SUM(1,1)', role: 'MID', games: 3, winRate: 67, adjWinRate: 54.2, effectiveN: 2.8, confidence: 'Very Low', kda: 4.5, cspm: 8.1, bansAgainst: 1, flexScore: 5 }]
  });
  assert.ok(csv.includes('"\'=CMD(""calc"")"'), `Expected neutralized team name, got: ${csv}`);
  assert.ok(csv.includes('"\'+SUM(1,1)"'), `Expected neutralized champ name, got: ${csv}`);
});

test('estimateWeightedWinRate and computeTeamMetrics disable decay for undated games and ignore invalid outcomes', () => {
  const undated = estimateWeightedWinRate([{ won: true, ageDays: null }, { won: false, ageDays: null }], { halfLifeDays: 7 });
  assert.equal(undated.recencyApplied, false);
  assert.equal(undated.effectiveN, 2);
  const dated = estimateWeightedWinRate([{ won: true, ageDays: 0 }, { won: false, ageDays: 21 }], { halfLifeDays: 7 });
  assert.equal(dated.recencyApplied, true);
  assert.ok(dated.effectiveN < 2);

  const m = computeTeamMetrics({
    source: 'local-grid-meta',
    games: [
      { gameId: '1', valid: false, blueTeamId: 'A', redTeamId: 'B', winnerTeamId: 'A', bluePicks: [], redPicks: [] },
      { gameId: '2', valid: true, blueTeamId: 'A', redTeamId: 'B', winnerTeamId: 'CORRUPT', bluePicks: [], redPicks: [] },
      { gameId: '3', valid: true, ageDays: null, blueTeamId: 'A', redTeamId: 'B', winnerTeamId: 'A', bluePicks: [], redPicks: [] }
    ]
  }, 'A', { halfLifeDays: 7 });
  assert.equal(m.games, 2);
  assert.equal(m.decidedGames, 1);
  assert.equal(m.wins, 1);
  assert.equal(m.effectiveN, 1);
});

test('decodeDraftHash rejects malformed or oversized share hashes', () => {
  const validSeries = createDraftSeries({ mode: 'soft', bestOf: 3, blueTeamId: 'A', redTeamId: 'B' });
  applyDraftAction(validSeries, 'Azir');
  const decoded = decodeDraftHash(encodeDraftHash(validSeries));
  assert.equal(decoded.mode, 'soft');
  assert.equal(decoded.bestOf, 3);
  assert.equal(decoded.current.stepIdx, 1);

  const badObj = (o) => '#draft=' + Buffer.from(JSON.stringify(o)).toString('base64url');
  assert.equal(decodeDraftHash(badObj({ v: 1, m: 'hard', bo: 5, g: 1, cg: [], c: { stepIdx: 0, blueBans: 'oops', redBans: [], bluePicks: [], redPicks: [] } })), null);
  assert.equal(decodeDraftHash(badObj({ v: 1, m: 'hard', bo: 5, g: 1, cg: [], c: { stepIdx: 99, blueBans: [], redBans: [], bluePicks: [], redPicks: [] } })), null);
  assert.equal(decodeDraftHash(badObj({ v: 1, m: 'hard', bo: 7, g: 1, cg: [], c: { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] } })), null);
  assert.equal(decodeDraftHash('#draft=' + 'A'.repeat(20500)), null);
});

test('SVG charts escape XML special chars and drawRiftMap skips null-coord events', () => {
  const radar = renderRadarSvg({}, {}, '<script>', 'A&B');
  assert.ok(!radar.includes('<script>'));
  assert.ok(radar.includes('&lt;script&gt;') && radar.includes('A&amp;B'));
  const curve = renderWinProbCurveSvg([{ game: 1, pct: 55, reachPct: 100 }], 'X<Y', 'Z"W');
  assert.ok(curve.includes('X&lt;Y') && curve.includes('Z&quot;W'));

  const calls = [];
  const ctx = new Proxy({}, {
    get: (_, prop) => prop === 'createRadialGradient'
      ? () => ({ addColorStop() {} })
      : (...args) => { calls.push([prop, args]); }
  });
  const canvas = { width: 500, height: 500, getContext: () => ctx };
  const hits = drawRiftMap(canvas, {
    game: {
      events: [{ type: 'player-killed-player', x: null, y: null, sec: null, side: null }],
      blueJunglePath: []
    }
  });
  assert.equal(hits.length, 0, 'Null-coordinate event must not create a hit target at (0,0)');
  assert.ok(calls.some(([fn, a]) => fn === 'fillText' && String(a[0]).includes('Unavailable')), 'Should render unavailable overlay when no coords exist');
});

test('storage helpers survive localStorage quota/security exceptions and draft-evaluator guards empty arrays', () => {
  const orig = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: () => '[]',
      setItem: () => { throw new Error('QuotaExceededError'); },
      removeItem: () => { throw new Error('SecurityError'); }
    }
  });
  try {
    assert.equal(saveCoachProfile({ baseUrl: 'https://x', model: 'm', apiKey: 'k' }), false);
    assert.equal(saveCoachProfile(null), false);
    assert.doesNotThrow(() => saveSeriesSnapshot('Test', createDraftSeries(), 'A', 'B'));
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: orig });
  }
  const ev = evaluateDraftMatchup(['Azir'], ['Orianna']);
  assert.ok(Number.isFinite(ev.blueWinProb) && Number.isFinite(ev.redWinProb));
});

test('grid-parser handles real GRID game.position, elemental drakes, Atakhan, and per-game ban scoping', () => {
  const lines = [
    JSON.stringify({
      seriesId: '777', occurredAt: '2026-06-01T10:00:00Z', sequenceNumber: 1,
      events: [{
        id: 's1', type: 'grid-started-feed', includesFullState: true,
        seriesState: {
          title: 'lol', valid: true,
          games: [
            { id: 'gA', started: true, finished: true, teams: [{ id: 't1', name: 'A', side: 'blue', won: true, players: [] }, { id: 't2', name: 'B', side: 'red', won: false, players: [] }] },
            { id: 'gB', started: true, finished: true, teams: [{ id: 't1', name: 'A', side: 'blue', won: true, players: [] }, { id: 't2', name: 'B', side: 'red', won: false, players: [] }] }
          ]
        }
      }]
    }),
    JSON.stringify({
      seriesId: '777', occurredAt: '2026-06-01T10:01:00Z', sequenceNumber: 2,
      events: [
        { id: 'b1', type: 'team-banned-character', actor: { id: 't1', state: { name: 'A' } }, target: { state: { name: 'Azir' } }, seriesStateDelta: { games: [{ id: 'gA' }] } },
        { id: 'b2', type: 'team-banned-character', actor: { id: 't2', state: { name: 'B' } }, target: { state: { name: 'Ahri' } }, seriesStateDelta: { games: [{ id: 'gB' }] } },
        { id: 'k1', type: 'player-killed-player', actor: { id: 'p1', state: { name: 'J', side: 'blue', game: { position: { x: 4200, y: 9800 } } } }, target: { state: { name: 'E', side: 'red' } }, seriesStateDelta: { games: [{ id: 'gA' }] } },
        { id: 'd1', type: 'player-completed-slayMountainDrake', actor: { id: 'p1', state: { name: 'J', side: 'blue', game: { position: { x: 9800, y: 4400 } } } }, seriesStateDelta: { games: [{ id: 'gA' }] } },
        { id: 'a1', type: 'player-completed-slayVoraciousAtakhan', actor: { id: 'p1', state: { name: 'J', side: 'blue', game: { position: { x: 5000, y: 10000 } } } }, seriesStateDelta: { games: [{ id: 'gB' }] } }
      ]
    })
  ];
  const parsed = parseGridJsonl(lines.join('\n'));
  const ds = buildDatasetFromGridFeed(parsed);
  assert.deepEqual(ds.games[0].blueBans, ['Azir']);
  assert.deepEqual(ds.games[0].redBans, []);
  assert.deepEqual(ds.games[1].redBans, ['Ahri']);
  assert.equal(ds.games[0].events.length, 2);
  assert.equal(ds.games[0].events[0].x, 4200);
  assert.equal(ds.games[0].events[0].y, 9800);
  assert.equal(ds.games[1].events.length, 1);
  // Per-objective denominator: gA has 1 blue Mountain Drake, gB has Atakhan only (no drake event) -> 1/1 = 100%, never 50%.
  assert.equal(computeTeamMetrics(ds, 't1').firstDrakePct, 100);
  assert.equal(computeTeamMetrics(ds, 't1').provenance.firstDrake.sampleSize, 1);
  assert.equal(computeTeamMetrics(ds, 't1').firstGrubPct, null);
});

test('draft-lookahead ban evidence reads oppMetrics and never inflates zero-sample confidence', () => {
  const open = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'T1', redTeamId: 'T2' });
  const la = runFearlessLookahead(open, TEAMS_MAP, {
    allyMetrics: { topPicks: [{ champId: 'Ahri', games: 9, effectiveN: 8.5, adjWinRate: 70, confidence: 'Moderate' }] },
    oppMetrics: { topPicks: [{ champId: 'Ahri', games: 2, effectiveN: 1.9, adjWinRate: 56, confidence: 'Very Low' }] }
  }, { maxCandidates: 20 });
  const ahri = la.candidates.find((c) => c.champId === 'Ahri');
  assert.ok(ahri, 'Ahri should appear in BB1 candidates');
  assert.equal(ahri.evidence.matches, 2, 'Ban step must use oppMetrics, not allyMetrics');
  assert.equal(ahri.evidence.adjWinRate, 56);
  assert.equal(ahri.evidence.confidence, 'Very Low');
  const zeroCand = la.candidates.find((c) => c.evidence.matches === 0);
  if (zeroCand) assert.equal(zeroCand.evidence.confidence, 'None', '0g must never get Moderate confidence');
  assert.equal(buildEvidencePack({ title: 'ZeroCurated', sampleSize: 0, source: 'curated' }).confidence, 'None');
  assert.equal(buildEvidencePack({ title: 'ZeroHeuristic', sampleSize: 0, source: 'heuristic' }).confidence, 'Low');
});

test('storage generates unique IDs on same-ms saves and reports persisted status honestly', () => {
  const orig = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const map = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(k, String(v)); },
      removeItem: (k) => { map.delete(k); }
    }
  });
  try {
    const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'T1', redTeamId: 'T2' });
    const e1 = saveSeriesSnapshot('Snap 1', s, 'A', 'B', []);
    const e2 = saveSeriesSnapshot('Snap 2', s, 'A', 'B', []);
    assert.equal(e1.persisted, true);
    assert.equal(e2.persisted, true);
    assert.notEqual(e1.id, e2.id, 'Back-to-back saves must never share the same ID');
    deleteSavedSeries(e1.id);
    const remaining = listSavedSeries();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].id, e2.id);
  } finally {
    if (orig) Object.defineProperty(globalThis, 'localStorage', orig);
    else delete globalThis.localStorage;
  }

  const orig2 = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: () => '[]',
      setItem: () => { throw new Error('QuotaExceededError'); },
      removeItem: () => {}
    }
  });
  try {
    const failedSave = saveSeriesSnapshot('Fail', createDraftSeries(), 'A', 'B', []);
    assert.equal(failedSave.persisted, false, 'Failed localStorage write must report persisted: false');
  } finally {
    if (orig2) Object.defineProperty(globalThis, 'localStorage', orig2);
    else delete globalThis.localStorage;
  }
});

test('statistical-confidence clamps wins <= games, drops non-boolean won, and macro-analytics nulls 0g CI', () => {
  assert.ok(adjustedWinRate(10, 4, 5, 5) < 1 && adjustedWinRate(10, 4, 5, 5) === adjustedWinRate(4, 4, 5, 5));
  const ci = betaCredibleInterval(10, 4, 5, 5);
  assert.ok(ci.low >= 0 && ci.low <= ci.mean && ci.mean <= ci.high && ci.high <= 1);

  const w = estimateWeightedWinRate([{ won: true, ageDays: 1 }, { won: null, ageDays: 1 }, { won: undefined, ageDays: 1 }, { won: false, ageDays: 1 }]);
  assert.equal(w.games, 2, 'Non-boolean won entries must be dropped, not counted as losses');
  assert.equal(w.observedWr, 0.5);
  assert.equal(w.droppedInvalid, 2);

  const m = computeTeamMetrics({
    source: 'local-grid-meta',
    games: [{ gameId: 'u1', valid: true, blueTeamId: 'A', redTeamId: 'B', winnerTeamId: null, bluePicks: [{ champId: 'Ahri', role: 'MID' }], redPicks: [] }]
  }, 'A');
  assert.equal(m.topPicks[0].adjWinRate, null);
  assert.equal(m.topPicks[0].ciLow, null);
  assert.equal(m.topPicks[0].ciHigh, null);
});

test('draft recommendations and lookahead work symmetrically on Blue and Red sides', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'T1', redTeamId: 'T2' });
  const bb1 = getDraftRecommendations(s, TEAMS_MAP, 8);
  assert.equal(bb1.step.side, 'blue');
  assert.ok(bb1.recs.some((r) => r.reasons.includes('Target comfort ban') && (r.champ.id === 'Ahri' || r.champ.id === 'Syndra')));
  applyDraftAction(s, 'Ahri');
  const rb1 = getDraftRecommendations(s, TEAMS_MAP, 8);
  assert.equal(rb1.step.side, 'red');
  assert.ok(rb1.recs.some((r) => r.reasons.includes('Target comfort ban') && (r.champ.id === 'Azir' || r.champ.id === 'Orianna')), 'Red ban RB1 must target Blue comfort picks');
  const laRed = runFearlessLookahead(s, TEAMS_MAP, {
    allyMetrics: { topPicks: [{ champId: 'Azir', games: 1, effectiveN: 1, adjWinRate: 50, confidence: 'Very Low' }] },
    oppMetrics: { topPicks: [{ champId: 'Azir', games: 5, effectiveN: 4.5, adjWinRate: 62, confidence: 'Low' }] }
  }, { maxCandidates: 20 });
  const azirRed = laRed.candidates.find((c) => c.champId === 'Azir');
  assert.ok(azirRed && azirRed.evidence.matches === 5 && azirRed.evidence.adjWinRate === 62, 'Red ban lookahead must read Blue (oppMetrics) evidence');
});

test('decodeDraftHash rejects self-match, duplicate champs, and stepIdx mismatch; addRiftNote fixes 59.6s rollover', () => {
  const selfS = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'T1', redTeamId: 'T1' });
  assert.equal(decodeDraftHash(encodeDraftHash(selfS)), null, 'Same blue/red team must be rejected');

  const dupS = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'T1', redTeamId: 'T2' });
  dupS.current = { stepIdx: 2, blueBans: ['Azir'], redBans: ['Azir'], bluePicks: [], redPicks: [] };
  assert.equal(decodeDraftHash(encodeDraftHash(dupS)), null, 'Duplicate champ in hash must be rejected');

  const badStep = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'T1', redTeamId: 'T2' });
  badStep.current = { stepIdx: 0, blueBans: ['Azir'], redBans: [], bluePicks: [], redPicks: [] };
  assert.equal(decodeDraftHash(encodeDraftHash(badStep)), null, 'stepIdx mismatch must be rejected');

  const orig = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const map = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(k, String(v)); }
    }
  });
  try {
    const n = addRiftNote({ gameId: 'g1', sec: 59.6, x: 100, y: 200, text: 'Drake setup' });
    assert.equal(n.clock, '01:00', '59.6s must round cleanly to 01:00, not 00:00');
    assert.equal(n.persisted, true);
  } finally {
    if (orig) Object.defineProperty(globalThis, 'localStorage', orig);
    else delete globalThis.localStorage;
  }
});

test('matchup-engine rejects corrupt winnerTeamId & unrelated undated games; history-audit rejects invalid/unknown; resolveChampId never fabricates Gnar', () => {
  assert.equal(resolveChampId(''), null);
  assert.equal(resolveChampId(null), null);

  const mu = computeLaneMatchup({
    games: [
      { gameId: 'bad', valid: true, ageDays: 1, winnerSide: 'blue', winnerTeamId: 'CORRUPT', blueTeamId: 'A', redTeamId: 'B', bluePicks: [{ role: 'MID', champId: 'Azir' }], redPicks: [{ role: 'MID', champId: 'Ahri' }] },
      { gameId: 'other-undated', valid: true, ageDays: null, winnerSide: 'blue', winnerTeamId: 'C', blueTeamId: 'C', redTeamId: 'D', bluePicks: [{ role: 'MID', champId: 'Corki' }], redPicks: [{ role: 'MID', champId: 'Sylas' }] },
      { gameId: 'm1', valid: true, ageDays: 0, patch: '26.2', winnerSide: 'blue', winnerTeamId: 'A', blueTeamId: 'A', redTeamId: 'B', bluePicks: [{ role: 'MID', champId: 'Azir' }], redPicks: [{ role: 'MID', champId: 'Ahri' }] },
      { gameId: 'm2', valid: true, ageDays: 21, patch: '26.2', winnerSide: 'red', winnerTeamId: 'B', blueTeamId: 'A', redTeamId: 'B', bluePicks: [{ role: 'MID', champId: 'Azir' }], redPicks: [{ role: 'MID', champId: 'Ahri' }] }
    ]
  }, { role: 'MID', allyChamp: 'Azir', enemyChamp: 'Ahri', patch: '26.2', halfLifeDays: 7 });
  assert.equal(mu.directGames, 2, 'Corrupt winnerTeamId must be excluded');
  assert.equal(mu.recencyApplied, true, 'Unrelated undated games must not disable recency decay for matched games');
  assert.ok(mu.ciLow != null && mu.ciHigh != null && mu.ciLow < mu.ciHigh);

  const emptyMu = computeLaneMatchup({ games: [] }, { role: 'MID', allyChamp: 'Azir', enemyChamp: 'Ahri' });
  assert.equal(emptyMu.ciLow, null);
  assert.equal(emptyMu.ciHigh, null);

  const samples = buildCalibrationSamples({
    games: [
      { valid: false, ageDays: 10, blueTeamId: 'A', redTeamId: 'B', winnerSide: 'blue', bluePicks: [{ champId: 'Azir' }], redPicks: [{ champId: 'Ahri' }] },
      { valid: true, ageDays: 9, blueTeamId: 'A', redTeamId: 'B', winnerSide: 'unknown', bluePicks: [{ champId: 'Azir' }], redPicks: [{ champId: 'Ahri' }] },
      { valid: true, ageDays: 8, blueTeamId: 'A', redTeamId: 'B', winnerSide: 'red', bluePicks: [{ champId: 'Azir' }], redPicks: [{ champId: 'Ahri' }] }
    ]
  });
  assert.equal(samples.length, 1, 'Invalid and unknown-winner games must be excluded from calibration samples');
});

test('monte-carlo seed null/empty uses default 424242, 2-2 runs G5 only, and decodeDraftHash validates completedGames pairs', () => {
  const mkTeam = (id, mains) => ({ id, tag: id, name: id, roster: ['TOP', 'JGL', 'MID', 'ADC', 'SUP'].map((role) => ({ role, mains })) });
  const tA = mkTeam('A', ['KSante', 'Rumble', 'Renekton', 'Gnar', 'Jax', 'Camille']);
  const tB = mkTeam('B', ['Maokai', 'Sejuani', 'Vi', 'Viego', 'Poppy', 'Skarner']);
  const rDef = runFearlessMonteCarlo({ teamA: tA, teamB: tB, iterations: 100 });
  const rNull = runFearlessMonteCarlo({ teamA: tA, teamB: tB, iterations: 100, seed: null });
  const rEmpty = runFearlessMonteCarlo({ teamA: tA, teamB: tB, iterations: 100, seed: '' });
  const rZero = runFearlessMonteCarlo({ teamA: tA, teamB: tB, iterations: 100, seed: 0 });
  assert.deepEqual(rNull.outcomeCounts, rDef.outcomeCounts, 'seed=null must match default seed 424242');
  assert.deepEqual(rEmpty.outcomeCounts, rDef.outcomeCounts, 'seed="" must match default seed 424242');
  assert.notEqual(rZero.seed, rDef.seed);

  const r22 = runFearlessMonteCarlo({ teamA: tA, teamB: tB, iterations: 120, startWinsA: 2, startWinsB: 2, poisonBan: 'KSante', initialLocked: ['KSante', 'Maokai'], seed: 99 });
  assert.deepEqual(r22.reachedCounts, [0, 0, 0, 0, 120], '2-2 start must reach ONLY Game 5');
  assert.equal(r22.integrity.lockedViolations, 0);
  assert.equal(r22.integrity.bannedPicks, 0);
  assert.equal(r22.integrity.duplicatePicks, 0);
  assert.equal(r22.outcomeCounts['3-0'] + r22.outcomeCounts['3-1'] + r22.outcomeCounts['1-3'] + r22.outcomeCounts['0-3'], 0);

  // Legal swapped Game 2 hash accepted; A/A and A/X completedGames rejected!
  const swappedG2 = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'T2', redTeamId: 'T1' });
  swappedG2.gameNumber = 2;
  swappedG2.completedGames = [{ gameNumber: 1, blueTeamId: 'T1', redTeamId: 'T2', blueBans: [], redBans: [], bluePicks: ['Azir'], redPicks: ['Ahri'], winnerSide: 'blue' }];
  assert.ok(decodeDraftHash(encodeDraftHash(swappedG2)), 'Legal swapped G2 hash must decode');

  const badAA = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'T1', redTeamId: 'T2' });
  badAA.gameNumber = 2;
  badAA.completedGames = [{ gameNumber: 1, blueTeamId: 'T1', redTeamId: 'T1', blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'blue' }];
  assert.equal(decodeDraftHash(encodeDraftHash(badAA)), null, 'A/A completedGames hash must be rejected');

  const badAX = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'T1', redTeamId: 'T2' });
  badAX.gameNumber = 2;
  badAX.completedGames = [{ gameNumber: 1, blueTeamId: 'T1', redTeamId: 'EXT', blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'blue' }];
  assert.equal(decodeDraftHash(encodeDraftHash(badAX)), null, 'A/X completedGames hash must be rejected');
});

test('validateSeriesIntegrity rejects slot mismatch, duplicate completed picks/gameNumbers, and Hard Fearless lock violations; tie-break is deterministic', () => {
  // Slot mismatch: stepIdx=2 expects 1 blue ban + 1 red ban, NOT 2 blue picks
  const slotMismatch = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'T1', redTeamId: 'T2' });
  slotMismatch.current = { stepIdx: 2, blueBans: [], redBans: [], bluePicks: ['Azir', 'Ahri'], redPicks: [] };
  assert.equal(validateSeriesIntegrity(slotMismatch), false);
  assert.equal(decodeDraftHash(encodeDraftHash(slotMismatch)), null);

  // Duplicate champion inside completed game
  const dupComp = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'T1', redTeamId: 'T2' });
  dupComp.gameNumber = 2;
  dupComp.completedGames = [{ gameNumber: 1, blueTeamId: 'T1', redTeamId: 'T2', blueBans: [], redBans: [], bluePicks: ['Azir', 'Azir'], redPicks: [], winnerSide: 'blue' }];
  assert.equal(validateSeriesIntegrity(dupComp), false);

  // Duplicate gameNumber
  const dupGn = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'T1', redTeamId: 'T2' });
  dupGn.gameNumber = 3;
  dupGn.completedGames = [
    { gameNumber: 1, blueTeamId: 'T1', redTeamId: 'T2', blueBans: [], redBans: [], bluePicks: ['Azir'], redPicks: ['Ahri'], winnerSide: 'blue' },
    { gameNumber: 1, blueTeamId: 'T2', redTeamId: 'T1', blueBans: [], redBans: [], bluePicks: ['Corki'], redPicks: ['Orianna'], winnerSide: 'blue' }
  ];
  assert.equal(validateSeriesIntegrity(dupGn), false);

  // Hard Fearless violation in current game (banning/picking G1 pick)
  const hardViol = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'T2', redTeamId: 'T1' });
  hardViol.gameNumber = 2;
  hardViol.completedGames = [{ gameNumber: 1, blueTeamId: 'T1', redTeamId: 'T2', blueBans: [], redBans: [], bluePicks: ['Azir'], redPicks: ['Ahri'], winnerSide: 'blue' }];
  hardViol.current = { stepIdx: 1, blueBans: ['Azir'], redBans: [], bluePicks: [], redPicks: [] };
  assert.equal(validateSeriesIntegrity(hardViol), false);

  // Deterministic tie-break on getDraftRecommendations
  const open = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'T1', redTeamId: 'T2' });
  const r1 = getDraftRecommendations(open, TEAMS_MAP, 10).recs.map((r) => `${r.champ.id}:${r.score}`);
  const r2 = getDraftRecommendations(open, TEAMS_MAP, 10).recs.map((r) => `${r.champ.id}:${r.score}`);
  assert.deepEqual(r1, r2);
  // Also confirm equal-score items appear in lexicographical champ.id order
  const recs = getDraftRecommendations(open, TEAMS_MAP, 30).recs;
  for (let i = 1; i < recs.length; i++) {
    if (recs[i - 1].score === recs[i].score) {
      assert.ok(recs[i - 1].champ.id.localeCompare(recs[i].champ.id) <= 0, 'Equal scores must tie-break deterministically by champ.id');
    }
  }
});

test('champions registry separates 64 curated analytics champions from heuristic Data Dragon additions', () => {
  assert.equal(CURATED_CHAMPION_COUNT, 64);
  const cov = getChampionCoverageCounts();
  assert.equal(cov.curated, 64);
  assert.equal(cov.total, CHAMPIONS.length);
  assert.equal(cov.curated + cov.heuristic, cov.total);
  for (const ch of CHAMPIONS.filter((c) => c.roleSource === 'curated')) {
    assert.equal(ch.verified, true);
    assert.equal(ch.confidence, 'high');
    assert.ok(Array.isArray(ch.roles) && ch.roles.length >= 1);
  }
});

test('storage listSavedSeries survives non-array JSON and malformed entries without crashing', () => {
  const orig = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  for (const raw of ['"oops"', '{}', 'null', '42', '[null, "bad", {"id":123}]']) {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: () => raw, setItem: () => {}, removeItem: () => {} }
    });
    assert.deepEqual(listSavedSeries(), [], `Malformed Vault raw=${raw} must return []`);
    assert.doesNotThrow(() => deleteSavedSeries('any'));
    assert.doesNotThrow(() => saveSeriesSnapshot('Safe', createDraftSeries(), 'A', 'B', []));
  }
  if (orig) Object.defineProperty(globalThis, 'localStorage', orig);
  else delete globalThis.localStorage;
});

test('CODEX_REVIEW_39: Vault preserves truncated, mixed-legacy, and read-error storage across save/delete + quota recovery + rift-notes', () => {
  const orig = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'A', redTeamId: 'B' });

  const makeMock = (initial, { readThrows = false, writeThrows = false } = {}) => {
    const store = new Map(initial === undefined ? [] : [['nexusforge_saved_series_v1', initial]]);
    const notesStore = new Map(initial === undefined ? [] : [['nexusforge_rift_notes_v1', initial]]);
    const stats = { writes: 0, noteWrites: 0, raw: () => store.get('nexusforge_saved_series_v1'), noteRaw: () => notesStore.get('nexusforge_rift_notes_v1') };
    return {
      stats,
      ls: {
        getItem: (k) => {
          if (readThrows) throw new Error('SecurityError');
          return (k === 'nexusforge_rift_notes_v1' ? notesStore : store).get(k) ?? null;
        },
        setItem: (k, v) => {
          if (writeThrows) {
            const e = new Error('QuotaExceededError');
            e.name = 'QuotaExceededError';
            throw e;
          }
          if (k === 'nexusforge_rift_notes_v1') { stats.noteWrites++; notesStore.set(k, String(v)); }
          else { stats.writes++; store.set(k, String(v)); }
        },
        removeItem: (k) => { store.delete(k); notesStore.delete(k); }
      }
    };
  };

  try {
    // 1 & 2: Truncated JSON — save and delete('missing') MUST NOT write or wipe original bytes
    const truncated = '[{"id":"keep"},';
    for (const op of ['save', 'del']) {
      const { ls, stats } = makeMock(truncated);
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: ls });
      assert.equal(inspectSavedVault().ok, false);
      assert.equal(inspectSavedVault().reason, 'corrupt-json');
      if (op === 'save') {
        const res = saveSeriesSnapshot('New', s, 'A', 'B', []);
        assert.equal(res.persisted, false);
        assert.equal(res.error, 'corrupt-json');
      } else {
        const res = deleteSavedSeriesDetailed('missing');
        assert.equal(res.ok, false);
        assert.equal(res.persisted, false);
        assert.equal(res.error, 'corrupt-json');
      }
      assert.equal(stats.writes, 0, `Truncated ${op} must never call setItem`);
      assert.equal(stats.raw(), truncated, `Truncated ${op} must preserve original bytes`);
      // Same guarantee for rift-notes.js
      assert.equal(inspectRiftNotes().ok, false);
      assert.equal(addRiftNote({ gameId: 'g1', sec: 10, x: 1, y: 2, text: 'hi' }).persisted, false);
      deleteRiftNote('missing');
      assert.equal(stats.noteWrites, 0);
      assert.equal(stats.noteRaw(), truncated);
    }

    // 3 & 4: Mixed list [{"id":"keep"},{"legacy":true}] — preserve legacy record; no-op delete does NOT write
    const mixed = JSON.stringify([{ id: 'keep' }, { legacy: true }]);
    {
      const { ls, stats } = makeMock(mixed);
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: ls });
      assert.equal(inspectSavedVault().legacyCount, 1);
      deleteSavedSeries('missing');
      assert.equal(stats.writes, 0, 'deleteSavedSeries("missing") must be a no-op with 0 writes');
      assert.equal(stats.raw(), mixed, 'Mixed bytes must remain identical after missing delete');

      const saved = saveSeriesSnapshot('Added', s, 'A', 'B', []);
      assert.equal(saved.persisted, true);
      assert.equal(stats.writes, 1);
      const afterSave = JSON.parse(stats.raw());
      assert.equal(afterSave.length, 3);
      assert.ok(afterSave.some((e) => e.id === 'keep'), 'Existing valid record preserved');
      assert.ok(afterSave.some((e) => e.legacy === true), 'Unknown legacy record preserved on save');

      const delKeep = deleteSavedSeriesDetailed('keep');
      assert.equal(delKeep.deleted, true);
      assert.equal(delKeep.persisted, true);
      const afterDel = JSON.parse(stats.raw());
      assert.ok(afterDel.some((e) => e.legacy === true), 'Unknown legacy record preserved on delete');
      assert.ok(!afterDel.some((e) => e.id === 'keep'));
    }

    // 5 & 6: getItem throws while setItem is writable — MUST NOT write
    for (const op of ['save', 'del']) {
      const { ls, stats } = makeMock(undefined, { readThrows: true, writeThrows: false });
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: ls });
      assert.equal(inspectSavedVault().reason, 'read-error');
      if (op === 'save') {
        const res = saveSeriesSnapshot('New', s, 'A', 'B', []);
        assert.equal(res.persisted, false);
        assert.equal(res.error, 'read-error');
      } else {
        const res = deleteSavedSeriesDetailed('missing');
        assert.equal(res.ok, false);
        assert.equal(res.error, 'read-error');
      }
      assert.equal(stats.writes, 0, `getItem-throws ${op} must never call setItem`);
    }

    // 7: QuotaExceededError -> existing data untouched -> recovery once space is freed
    let quotaFull = true;
    const baseData = JSON.stringify([{ id: 'orig-1', name: 'Orig', mode: 'hard', bestOf: 5, gamesCompleted: 0, savedAt: 'now', snapshot: s }]);
    const recoveryStore = new Map([['nexusforge_saved_series_v1', baseData]]);
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k) => recoveryStore.get(k) ?? null,
        setItem: (k, v) => {
          if (quotaFull) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; }
          recoveryStore.set(k, String(v));
        },
        removeItem: (k) => recoveryStore.delete(k)
      }
    });
    const qFail = saveSeriesSnapshot('Blocked', s, 'A', 'B', []);
    assert.equal(qFail.persisted, false);
    assert.equal(qFail.error, 'quota-exceeded');
    assert.equal(recoveryStore.get('nexusforge_saved_series_v1'), baseData);
    const qDelFail = deleteSavedSeriesDetailed('orig-1');
    assert.equal(qDelFail.persisted, false);
    assert.equal(qDelFail.error, 'quota-exceeded');
    assert.equal(recoveryStore.get('nexusforge_saved_series_v1'), baseData);
    // Recover once quota is freed
    quotaFull = false;
    const qOk = saveSeriesSnapshot('Recovered', s, 'A', 'B', []);
    assert.equal(qOk.persisted, true);
    assert.equal(listSavedSeries().length, 2);

    // 8: Vault 15-entry capacity warning & opt-in eviction (preserving legacy records untouched)
    const capEntries = [];
    for (let i = 1; i <= MAX_VAULT_ENTRIES; i++) {
      capEntries.push({ id: `cap-${i}`, name: `Entry ${i}`, mode: 'hard', bestOf: 5, gamesCompleted: 0, savedAt: `2026-12-${String(i).padStart(2, '0')}`, snapshot: s });
    }
    capEntries.push({ legacy: true }); // Must NOT count toward 15 or be evicted!
    const capRaw = JSON.stringify(capEntries);
    let capWrites = 0;
    const capStore = new Map([['nexusforge_saved_series_v1', capRaw]]);
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k) => capStore.get(k) ?? null,
        setItem: (k, v) => { capWrites++; capStore.set(k, String(v)); },
        removeItem: (k) => capStore.delete(k)
      }
    });
    const stFull = inspectSavedVault();
    assert.equal(stFull.atLimit, true);
    assert.equal(stFull.evictCount, 1);
    assert.equal(stFull.willEvict.id, 'cap-15');
    assert.equal(stFull.legacyCount, 1);
    const blocked = saveSeriesSnapshot('Entry 16', s, 'A', 'B', [], { allowEvict: false });
    assert.equal(blocked.persisted, false);
    assert.equal(blocked.error, 'vault-full');
    assert.equal(blocked.wouldEvict.id, 'cap-15');
    assert.equal(capWrites, 0, 'allowEvict:false must perform zero writes');
    assert.equal(capStore.get('nexusforge_saved_series_v1'), capRaw);

    const evictedRes = saveSeriesSnapshot('Entry 16', s, 'A', 'B', [], { allowEvict: true });
    assert.equal(evictedRes.persisted, true);
    assert.equal(evictedRes.evicted.id, 'cap-15');
    assert.equal(evictedRes.evictedCount, 1);
    const capAfter = JSON.parse(capStore.get('nexusforge_saved_series_v1'));
    assert.ok(capAfter.some((e) => e.legacy === true), 'Legacy entry preserved at 15-entry eviction');
    assert.ok(!capAfter.some((e) => e.id === 'cap-15'), 'Oldest entry discarded only after allowEvict:true');
    assert.equal(listSavedSeries().length, MAX_VAULT_ENTRIES);
  } finally {
    if (orig) Object.defineProperty(globalThis, 'localStorage', orig);
    else delete globalThis.localStorage;
  }
});

test('P0 event attribution: integer 0 IDs, substitutions/rollbacks, multi-game delta, missing/conflicting gameId, survivor guard & downstream metrics', () => {
  // 1) Integer 0 IDs on games [{id:0},{id:1}], actor.id=0, target.id=0, delta=[{id:0}]
  const numZeroFeed = parseGridJsonl([
    JSON.stringify({ id: 'e1', seriesId: 's0', sequenceNumber: 1, occurredAt: '2026-01-01T00:00:00Z', events: [
      { type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [
        { id: 0, sequenceNumber: 1, teams: [{ id: 0, name: 'T0', side: 'blue', won: true, players: [] }, { id: 1, name: 'T1', side: 'red', won: false, players: [] }] },
        { id: 1, sequenceNumber: 2, teams: [{ id: 0, name: 'T0', side: 'blue', won: false, players: [] }, { id: 1, name: 'T1', side: 'red', won: true, players: [] }] }
      ]}}
    ]}),
    JSON.stringify({ id: 'e2', seriesId: 's0', sequenceNumber: 2, occurredAt: '2026-01-01T00:05:00Z', events: [
      { type: 'team-picked-character', actor: { id: 0 }, target: { id: 0 }, seriesStateDelta: { games: [{ id: 0 }] } },
      { type: 'team-banned-character', actor: { id: 0 }, target: { state: { name: 'Azir' } }, seriesStateDelta: { games: [{ id: 0 }] } },
      { type: 'player-completed-slayDragon', actor: { id: 0, state: { side: 'blue' } }, target: { id: 0 }, seriesStateDelta: { games: [{ id: 0 }] } },
      { type: 'player-joined-game', actor: { id: 0 } }
    ]})
  ].join('\n'));
  assert.equal(numZeroFeed.ambiguousEvents, 0);
  assert.equal(numZeroFeed.substitutions[0].playerId, '0');
  const g0 = numZeroFeed.validGames.find((g) => g.gameId === '0');
  const g1 = numZeroFeed.validGames.find((g) => g.gameId === '1');
  assert.equal(g0.draftActions.length, 2);
  assert.equal(g0.draftActions[0].gameId, '0');
  assert.equal(g0.draftActions[0].teamId, '0');
  assert.equal(g0.draftActions[0].characterName, '0');
  assert.equal(g0.timelineEvents.length, 1);
  assert.equal(g1.draftActions.length, 0, 'G1 must NOT receive G0 integer-0 draft actions');
  assert.equal(g1.timelineEvents.length, 0, 'G1 must NOT receive G0 integer-0 timeline events');

  // Downstream draft & timeline checks via buildDatasetFromGridFeed + computeTeamMetrics
  const ds = buildDatasetFromGridFeed(numZeroFeed);
  assert.equal(ds.games[0].hasDraftBans, true);
  assert.deepEqual(ds.games[0].blueBans, ['Azir']);
  assert.equal(ds.games[1].hasDraftBans, false);
  assert.equal(ds.games[1].blueBans, null);
  assert.equal(ds.games[1].events.length, 0);
  assert.equal(computeTeamMetrics(ds, '0').firstDrakePct, 100); // 1 event-bearing game (G0) with blue dragon

  // 2) String "0" variant produces identical attribution
  const strZeroFeed = parseGridJsonl([
    JSON.stringify({ id: 'e1', seriesId: 's0', sequenceNumber: 1, occurredAt: '2026-01-01T00:00:00Z', events: [
      { type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{ id: '0', sequenceNumber: 1, teams: [] }, { id: '1', sequenceNumber: 2, teams: [] }] } }
    ]}),
    JSON.stringify({ id: 'e2', seriesId: 's0', sequenceNumber: 2, occurredAt: '2026-01-01T00:05:00Z', events: [
      { type: 'team-picked-character', actor: { id: '0' }, target: { id: '0' }, seriesStateDelta: { games: [{ id: '0' }] } },
      { type: 'player-completed-slayDragon', actor: { id: '0' }, target: { id: '0' }, seriesStateDelta: { games: [{ id: '0' }] } }
    ]})
  ].join('\n'));
  assert.equal(strZeroFeed.validGames[0].draftActions.length, 1);
  assert.equal(strZeroFeed.validGames[1].draftActions.length, 0);

  // 3) Ambiguous cases: missing gameId in 2-game session, multi-game delta, conflicting IDs, and rollback survivor guard
  const ambigFeed = parseGridJsonl([
    JSON.stringify({ id: 'e1', seriesId: 'sA', sequenceNumber: 1, occurredAt: '2026-01-01T00:00:00Z', events: [
      { type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{ id: 0, sequenceNumber: 1, teams: [] }, { id: 1, sequenceNumber: 2, teams: [] }] } }
    ]}),
    JSON.stringify({ id: 'e2', seriesId: 'sA', sequenceNumber: 2, occurredAt: '2026-01-01T00:01:00Z', events: [
      { type: 'series-!started-game', target: { id: 0 } },
      { type: 'team-picked-character', actor: { id: 0 }, target: { id: 0 } }, // missing gameId -> MUST NOT reassign to surviving G1!
      { type: 'player-completed-slayDragon', actor: { id: 0 }, seriesStateDelta: { games: [{ id: 0 }, { id: 1 }] } }, // multi-game delta
      { type: 'player-killed-player', actor: { id: 0, state: { game: { id: 1 } } }, seriesStateDelta: { games: [{ id: 0 }] } } // conflicting
    ]})
  ].join('\n'));
  assert.equal(ambigFeed.rollbackSamples[0].targetId, '0', 'Rollback sample must preserve integer 0 targetId');
  assert.equal(ambigFeed.validGames.length, 1);
  assert.equal(ambigFeed.validGames[0].gameId, '1');
  assert.equal(ambigFeed.validGames[0].draftActions.length, 0, 'Missing-gameId action must NOT be reassigned to surviving G1');
  assert.equal(ambigFeed.validGames[0].timelineEvents.length, 0, 'Ambiguous timeline events must NOT be attached to surviving G1');
  assert.equal(ambigFeed.ambiguousEvents, 3);
  assert.deepEqual(ambigFeed.ambiguousEventReasons, { 'multi-game-delta': 1, 'conflicting-game-ids': 1, 'missing-game-id': 1 });
  const ambigHealth = auditGridFeedHealth(ambigFeed);
  assert.equal(ambigHealth.mode, 'INCOMPLETE FEED');
  assert.ok(ambigHealth.issues.some((i) => i.level === 'HIGH' && /3 event\(s\) with missing or ambiguous game attribution/.test(i.msg)));

  // 4) Single-game session keeps unambiguous backward compatibility for missing gameId (incl. non-game item rollback)
  const soleFeed = parseGridJsonl([
    JSON.stringify({ id: 'e1', seriesId: 's1', sequenceNumber: 1, events: [
      { type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{ id: 0, sequenceNumber: 1, teams: [] }] } }
    ]}),
    JSON.stringify({ id: 'e2', seriesId: 's1', sequenceNumber: 2, events: [
      { type: 'team-picked-character', actor: { id: 0 }, target: { state: { name: 'Azir' } } },
      { type: 'player-!purchased-item', target: { id: 1001 } }
    ]})
  ].join('\n'));
  assert.equal(soleFeed.ambiguousEvents, 0);
  assert.equal(soleFeed.orphanedEvents, 0);
  assert.equal(soleFeed.validGames[0].draftActions.length, 1);
});

test('P0 residual attribution: replaced finalState after rollback/game-switch never adopts orphaned unattributed events', () => {
  // 1) Exact Codex repro: seq1 full valid [{id:0}] -> seq2 unattributed Azir pick + slayDragon -> seq3 rollback 0 -> seq4 full valid [{id:2}]
  for (const [oldId, newId] of [[0, 2], ['1', '2']]) {
    const rep = parseGridJsonl([
      JSON.stringify({ id: `r1-${oldId}`, seriesId: 's', sequenceNumber: 1, occurredAt: '2026-01-01T00:00:00Z', events: [
        { type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{ id: oldId, sequenceNumber: 1, teams: [] }] } }
      ]}),
      JSON.stringify({ id: `r2-${oldId}`, seriesId: 's', sequenceNumber: 2, occurredAt: '2026-01-01T00:05:00Z', events: [
        { type: 'team-picked-character', actor: { id: 'blue' }, target: { state: { name: 'Azir' } } },
        { type: 'player-completed-slayDragon', actor: { id: 'p1', state: { side: 'blue' } } }
      ]}),
      JSON.stringify({ id: `r3-${oldId}`, seriesId: 's', sequenceNumber: 3, occurredAt: '2026-01-01T00:06:00Z', events: [
        { type: 'series-!started-game', target: { id: oldId } }
      ]}),
      JSON.stringify({ id: `r4-${oldId}`, seriesId: 's', sequenceNumber: 4, occurredAt: '2026-01-01T00:25:00Z', events: [
        { type: 'series-ended-game', includesFullState: true, seriesState: { valid: true, games: [{ id: newId, sequenceNumber: 2, teams: [
          { id: 't1', name: 'T1', side: 'blue', won: true, players: [] },
          { id: 't2', name: 'T2', side: 'red', won: false, players: [] }
        ] }] } }
      ]})
    ].join('\n'));
    assert.deepEqual(rep.rolledBackGameIds, [`lol:s:1:${oldId}`]);
    assert.equal(rep.validGames.length, 1);
    assert.equal(rep.validGames[0].gameId, String(newId));
    assert.equal(rep.validGames[0].draftActions.length, 0, `Replaced game ${newId} must NOT receive orphaned Azir pick from ${oldId}`);
    assert.equal(rep.validGames[0].timelineEvents.length, 0, `Replaced game ${newId} must NOT receive orphaned slayDragon from ${oldId}`);
    assert.equal(rep.ambiguousEvents, 2);
    assert.equal(rep.ambiguousDraftActions, 1);
    assert.equal(rep.ambiguousTimelineEvents, 1);
    assert.deepEqual(rep.ambiguousEventReasons, { 'missing-game-id': 2 });
    assert.equal(rep.orphanedEvents, 2);
    assert.equal(rep.orphanedDraftActions, 1);
    assert.equal(rep.orphanedTimelineEvents, 1);
    const h = auditGridFeedHealth(rep);
    assert.equal(h.mode, 'INCOMPLETE FEED');
    assert.ok(h.issues.some((i) => i.level === 'HIGH' && /2 orphaned event\(s\) after game rollback or final-state replacement/.test(i.msg)));
    const ds = buildDatasetFromGridFeed(rep);
    assert.equal(ds.games[0].hasDraftBans, false);
    assert.equal(ds.games[0].events.length, 0);
    assert.equal(ds.modeLabel, 'INCOMPLETE FEED');
  }

  // 2) Replaced finalState WITHOUT explicit rollback still rejects unattributed events
  const replacedNoRb = parseGridJsonl([
    JSON.stringify({ id: 'nr1', seriesId: 's', sequenceNumber: 1, events: [
      { type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{ id: 0, sequenceNumber: 1, teams: [] }] } }
    ]}),
    JSON.stringify({ id: 'nr2', seriesId: 's', sequenceNumber: 2, events: [
      { type: 'team-picked-character', actor: { id: 'blue' }, target: { state: { name: 'Azir' } } }
    ]}),
    JSON.stringify({ id: 'nr3', seriesId: 's', sequenceNumber: 3, events: [
      { type: 'series-ended-game', includesFullState: true, seriesState: { valid: true, games: [{ id: 2, sequenceNumber: 2, teams: [] }] } }
    ]})
  ].join('\n'));
  assert.equal(replacedNoRb.validGames[0].draftActions.length, 0);
  assert.equal(replacedNoRb.ambiguousEvents, 1);
  assert.equal(replacedNoRb.orphanedEvents, 1);

  // 3) Explicit gameId=2 attribution preserved while unattributed event is orphaned
  const mixed = parseGridJsonl([
    JSON.stringify({ id: 'm1', seriesId: 's', sequenceNumber: 1, events: [
      { type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{ id: 0, sequenceNumber: 1, teams: [] }] } }
    ]}),
    JSON.stringify({ id: 'm2', seriesId: 's', sequenceNumber: 2, events: [
      { type: 'team-picked-character', actor: { id: 'blue' }, target: { state: { name: 'Azir' } } },
      { type: 'team-picked-character', actor: { id: 'red' }, target: { state: { name: 'Ahri' } }, seriesStateDelta: { games: [{ id: 2 }] } }
    ]}),
    JSON.stringify({ id: 'm3', seriesId: 's', sequenceNumber: 3, events: [
      { type: 'series-!started-game', target: { id: 0 } }
    ]}),
    JSON.stringify({ id: 'm4', seriesId: 's', sequenceNumber: 4, events: [
      { type: 'series-ended-game', includesFullState: true, seriesState: { valid: true, games: [{ id: 2, sequenceNumber: 2, teams: [] }] } }
    ]})
  ].join('\n'));
  assert.deepEqual(mixed.validGames[0].draftActions.map((d) => d.characterName), ['Ahri']);
  assert.equal(mixed.ambiguousEvents, 1);
  assert.equal(mixed.orphanedEvents, 1);

  // 4) Session isolation: rollback/replacement in Session 1 MUST NOT contaminate Session 2 sole game
  const twoSess = parseGridJsonl([
    JSON.stringify({ id: 'x1', seriesId: 's', sequenceNumber: 1, events: [
      { type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{ id: 0, sequenceNumber: 1, teams: [] }] } }
    ]}),
    JSON.stringify({ id: 'x2', seriesId: 's', sequenceNumber: 2, events: [
      { type: 'team-picked-character', actor: { id: 'blue' }, target: { state: { name: 'Azir' } } }
    ]}),
    JSON.stringify({ id: 'x3', seriesId: 's', sequenceNumber: 3, events: [
      { type: 'series-!started-game', target: { id: 0 } }
    ]}),
    JSON.stringify({ id: 'x4', seriesId: 's', sequenceNumber: 4, events: [
      { type: 'series-ended-game', includesFullState: true, seriesState: { valid: true, games: [{ id: 2, sequenceNumber: 2, teams: [] }] } }
    ]}),
    JSON.stringify({ id: 'y1', seriesId: 's', sequenceNumber: 1, events: [
      { type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{ id: 0, sequenceNumber: 1, teams: [] }] } }
    ]}),
    JSON.stringify({ id: 'y2', seriesId: 's', sequenceNumber: 2, events: [
      { type: 'team-picked-character', actor: { id: 'blue' }, target: { state: { name: 'Orianna' } } }
    ]})
  ].join('\n'));
  assert.equal(twoSess.sessionsCount, 2);
  assert.deepEqual(twoSess.rolledBackGameIds, ['lol:s:1:0']);
  assert.equal(twoSess.validGames.length, 2);
  assert.deepEqual(twoSess.validGames[0].draftActions, [], 'Session 1 game 2 must reject orphaned Azir');
  assert.deepEqual(twoSess.validGames[1].draftActions.map((d) => d.characterName), ['Orianna'], 'Session 2 sole game 0 must keep Orianna');
  assert.equal(twoSess.ambiguousEvents, 1);
  assert.equal(twoSess.orphanedEvents, 1);
});

test('dataset-adapter: self-match winner nulled, Unknown champion excluded from mains, diagnostics expose orphan/ambig counts', () => {
  const selfMeta = buildDatasetFromGridMeta({
    gamesRows: [{ title: 'lol', series_id: 'sm1', session: '1', game_id: 'g1', game_number: '1', session_valid: 'true', team1_id: 'A', team1_name: 'Alpha', team1_side: 'blue', team2_id: 'A', team2_name: 'Alpha', team2_side: 'red', winner_team_id: 'A' }],
    rosterRows: []
  });
  assert.equal(selfMeta.games[0].winnerSide, null);
  assert.equal(selfMeta.games[0].winnerTeamId, null);
  assert.equal(selfMeta.series[0].scoreA, 0);
  assert.equal(selfMeta.series[0].scoreB, 0);

  const feedRep = parseGridJsonl([
    JSON.stringify({ id: 'u1', seriesId: 's', sequenceNumber: 1, events: [
      { type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{ id: 0, sequenceNumber: 1, teams: [
        { id: 't1', name: 'T1', side: 'blue', won: true, players: [{ id: 'p1', name: 'P1' }] },
        { id: 't2', name: 'T2', side: 'red', won: false, players: [{ id: 'p2', name: 'P2', character: { name: 'Azir' } }] }
      ] }] } }
    ]}),
    JSON.stringify({ id: 'u2', seriesId: 's', sequenceNumber: 2, events: [
      { type: 'team-picked-character', actor: { id: 't1' }, target: { state: { name: 'Ahri' } } }
    ]}),
    JSON.stringify({ id: 'u3', seriesId: 's', sequenceNumber: 3, events: [
      { type: 'series-!started-game', target: { id: 0 } }
    ]}),
    JSON.stringify({ id: 'u4', seriesId: 's', sequenceNumber: 4, events: [
      { type: 'series-ended-game', includesFullState: true, seriesState: { valid: true, games: [{ id: 2, sequenceNumber: 2, teams: [
        { id: 't1', name: 'T1', side: 'blue', won: true, players: [{ id: 'p1', name: 'P1' }] },
        { id: 't2', name: 'T2', side: 'red', won: false, players: [{ id: 'p2', name: 'P2', character: { name: 'Azir' } }] }
      ] }] } }
    ]})
  ].join('\n'));
  const dsFeed = buildDatasetFromGridFeed(feedRep);
  assert.deepEqual(dsFeed.teams[0].roster[0].mains, [], 'Missing champion ("Unknown") must never populate roster mains');
  assert.deepEqual(dsFeed.teams[1].roster[0].mains, ['Azir']);
  assert.equal(dsFeed.diagnostics.ambiguousEvents, 1);
  assert.equal(dsFeed.diagnostics.orphanedEvents, 1);
});

test('statistical-confidence: buildContextualPrior drops invalid/non-boolean outcomes & guards strength; formatMetric nulls Infinity', () => {
  const prior = buildContextualPrior([
    { gameId: 'g1', won: true },
    { gameId: 'g2', won: true },
    { gameId: 'g3', won: true },
    { gameId: 'g4', won: null },
    { gameId: 'g5', won: 'yes' },
    null,
    { gameId: 'excl', won: false }
  ], new Set(['excl']), -5);
  assert.equal(prior.sampleSize, 3);
  assert.equal(prior.droppedInvalid, 3);
  assert.equal(prior.source, 'empirical-contextual');
  assert.equal(prior.alpha, 8.5);
  assert.equal(prior.beta, 1.5);
  assert.equal(buildContextualPrior('not-an-array').source, 'uninformative-default');
  assert.equal(formatMetric(Infinity, '%'), 'N/A');
  assert.equal(formatMetric(-Infinity), 'N/A');
  assert.equal(formatMetric({ available: true, value: Infinity }, '%'), 'N/A');
  assert.equal(formatMetric(0, '%'), '0%');
});

test('rift-notes: source scoping blocks cross-origin/cross-dataset note bleeding while keeping legacy notes readable', () => {
  const orig = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const mem = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k)
    }
  });
  try {
    addRiftNote({ gameId: 'lol:S1:1:1', sec: 120, x: 100, y: 200, text: 'Ses1 synthetic', source: 'synthetic-demo' });
    addRiftNote({ gameId: 'lol:S1:2:1', sec: 150, x: 150, y: 250, text: 'Ses2 synthetic', source: 'synthetic-demo' });
    addRiftNote({ gameId: 'lol:S1:1:1', sec: 200, x: 300, y: 400, text: 'Other source', source: 'other-origin-demo' });
    // Legacy note without `source` stays readable
    const cur = JSON.parse(mem.get('nexusforge_rift_notes_v1'));
    cur.push({ id: 'legacy-1', gameId: 'lol:S1:1:1', sec: 60, clock: '01:00', x: 10, y: 20, tag: 'VOD', text: 'Legacy untagged' });
    mem.set('nexusforge_rift_notes_v1', JSON.stringify(cur));

    const ses1 = getNotesForGame('lol:S1:1:1', { source: 'synthetic-demo' }).map((n) => n.text);
    const ses2 = getNotesForGame('lol:S1:2:1', { source: 'synthetic-demo' }).map((n) => n.text);
    const other = getNotesForGame('lol:S1:1:1', { source: 'other-origin-demo' }).map((n) => n.text);
    assert.deepEqual(ses1.sort(), ['Legacy untagged', 'Ses1 synthetic']);
    assert.deepEqual(ses2, ['Ses2 synthetic']);
    assert.deepEqual(other.sort(), ['Legacy untagged', 'Other source']);
  } finally {
    if (orig) Object.defineProperty(globalThis, 'localStorage', orig);
    else delete globalThis.localStorage;
  }
});

console.log(`\nALL ${passed} HARDENING REGRESSION TESTS PASSED`);
