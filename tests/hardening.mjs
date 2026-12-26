import assert from 'node:assert/strict';
import { createDraftSeries, applyDraftAction, lockGameAndAdvance, getDraftRecommendations } from '../src/engines/fearless-engine.js';
import { computeLaneMatchup } from '../src/engines/matchup-engine.js';
import { parseGridJsonl, parseGridMetaBundle } from '../src/engines/grid-parser.js';
import { auditGridFeedHealth } from '../src/engines/grid-validator.js';
import { buildDatasetFromGridFeed } from '../src/engines/dataset-adapter.js';
import { exportScoutingCsv } from '../src/engines/warroom-export.js';
import { estimateWeightedWinRate } from '../src/engines/statistical-confidence.js';
import { computeTeamMetrics } from '../src/engines/macro-analytics.js';
import { encodeDraftHash, decodeDraftHash } from '../src/engines/share-state.js';
import { renderRadarSvg, renderWinProbCurveSvg } from '../src/ui/charts.js';
import { saveCoachProfile } from '../src/engines/byok-coach.js';
import { saveSeriesSnapshot } from '../src/engines/storage.js';
import { drawRiftMap } from '../src/ui/rift-map.js';
import { evaluateDraftMatchup } from '../src/engines/draft-evaluator.js';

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

test('auditGridFeedHealth returns INCOMPLETE FEED on unknownSessionsFiltered', () => {
  const health = auditGridFeedHealth({ ok: true, unknownSessionsFiltered: 1, validGames: [{ gameId: '1' }], rolledBackGameIds: [] });
  assert.equal(health.mode, 'INCOMPLETE FEED');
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
  assert.equal(computeTeamMetrics(ds, 't1').firstDrakePct, 50);
});

console.log(`\nALL ${passed} HARDENING REGRESSION TESTS PASSED`);
