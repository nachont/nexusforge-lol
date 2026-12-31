import assert from 'node:assert/strict';
import { buildSyntheticDataset } from '../src/data/synthetic-league.js';
import { analyzePreObjectiveWindows, analyzeSeriesPreObjectiveSummary, classifyObjectiveEvent, formatClock, PRE_OBJECTIVE_WINDOW_SEC } from '../src/engines/pre-objective.js';
import { exportWarRoomHtml, exportDraftJson, summarizeCompletedGames } from '../src/engines/warroom-export.js';
import { compareTwoDraftAlternatives, compareDraftStrategies } from '../src/engines/strategy-comparison.js';
import { appendDecision, createDecisionLog } from '../src/engines/decision-log.js';
import { createDraftSeries, applyDraftAction, undoDraftAction, redoDraftAction, getLockedChampions, lockGameAndAdvance, seriesScore, evaluateNextGameCarryover, DRAFT_STEPS } from '../src/engines/fearless-engine.js';
import { analyzePoolPressure, evaluatePickPoolImpact } from '../src/engines/pool-pressure.js';
import { computeTeamMetrics } from '../src/engines/macro-analytics.js';
import { runFearlessLookahead, analyzeRecommendationSensitivity } from '../src/engines/draft-lookahead.js';
import { getDraftRecommendations } from '../src/engines/fearless-engine.js';
import { encodeDraftHash } from '../src/engines/share-state.js';
import { computeMetaShift } from '../src/engines/telemetry-diff.js';
import { computeRemainingPoolByRole, swapSeriesSides, simulateFullBo5Script } from '../src/engines/bo5-planner.js';
import { runFearlessMonteCarlo } from '../src/engines/monte-carlo.js';
import { CHAMP_MAP } from '../src/data/champions.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

test('formatClock & classifyObjectiveEvent handle GRID names and missing values', () => {
  assert.equal(formatClock(0), '00:00');
  assert.equal(formatClock(330), '05:30');
  assert.equal(formatClock(null), 'N/A');
  assert.equal(formatClock(-5), 'N/A');
  assert.equal(classifyObjectiveEvent('player-completed-slayMountainDrake'), 'Dragon');
  assert.equal(classifyObjectiveEvent('player-completed-slayElderDragon'), 'Elder Dragon');
  assert.equal(classifyObjectiveEvent('player-completed-slayVoraciousAtakhan'), 'Atakhan');
  assert.equal(classifyObjectiveEvent('player-completed-slayBaron'), 'Baron');
  assert.equal(classifyObjectiveEvent('player-completed-slayVoidGrub'), 'VoidGrub');
  assert.equal(classifyObjectiveEvent('player-completed-slayRiftHerald'), 'Rift Herald');
  assert.equal(classifyObjectiveEvent('player-destroyed-tower'), 'Tower');
  assert.equal(classifyObjectiveEvent('player-killed-player'), null);
});

test('analyzePreObjectiveWindows returns N/A on empty, kill-only, and untimed games', () => {
  const empty = analyzePreObjectiveWindows({ events: null });
  assert.equal(empty.available, false);
  assert.match(empty.reason, /N\/A/);
  assert.match(empty.disclaimer, /vision/i);

  const killOnly = analyzePreObjectiveWindows({
    events: [{ sec: 180, type: 'player-killed-player', side: 'blue', detail: 'First blood' }]
  });
  assert.equal(killOnly.available, false);
  assert.equal(killOnly.coverage.totalObjectives, 0);

  const untimed = analyzePreObjectiveWindows({
    events: [{ sec: null, type: 'player-completed-slayMountainDrake', side: 'red', detail: 'Drake' }]
  });
  assert.equal(untimed.available, false);
  assert.equal(untimed.coverage.totalObjectives, 1);
  assert.equal(untimed.coverage.untimedObjectives, 1);
});

test('analyzePreObjectiveWindows enforces exact [t-45, t] boundaries, clamping, sorting & partial coverage', () => {
  const game = {
    events: [
      { sec: 300, type: 'player-completed-slayMountainDrake', side: 'blue', detail: 'Drake' },
      { sec: 254, type: 'player-killed-player', side: 'red', detail: 'Too early' },
      { sec: 255, type: 'player-killed-player', side: 'blue', detail: 'Exact start' },
      { sec: 280, type: 'player-completed-slayVoidGrub', side: 'red', detail: 'Prior grub' },
      { sec: 301, type: 'player-killed-player', side: 'red', detail: 'Too late' },
      { sec: null, type: 'player-killed-player', side: 'blue', detail: 'No ts' },
      { sec: 20, type: 'player-destroyed-tower', side: 'blue', detail: 'Early tower' },
      { sec: 0, type: 'player-completed-slayVoraciousAtakhan', side: 'red', detail: 'Zero sec edge' }
    ]
  };
  const res = analyzePreObjectiveWindows(game, { windowSec: PRE_OBJECTIVE_WINDOW_SEC });
  assert.equal(res.available, true);
  assert.equal(res.coverage.complete, false);
  assert.equal(res.coverage.untimedEvents, 1);
  assert.equal(res.windows.length, 4);
  assert.equal(res.windows[0].objectiveSec, 0);
  assert.equal(res.windows[0].clamped, true);
  assert.equal(res.windows[0].durationCoveredSec, 0);
  assert.equal(res.windows[1].objectiveSec, 20);
  assert.equal(res.windows[1].clamped, true);
  assert.equal(res.windows[1].durationCoveredSec, 20);
  assert.equal(res.windows[2].objectiveSec, 280);
  const drake = res.windows[3];
  assert.equal(drake.objective, 'Dragon');
  assert.equal(drake.windowLabel, '04:15 → 05:00');
  assert.equal(drake.blueKills, 1);
  assert.equal(drake.redKills, 0);
  assert.equal(drake.otherObjectives, 1);
  assert.equal(drake.eventCount, 2);
});

test('exportWarRoomHtml includes escaped pre-objective windows and explicit N/A fallback', () => {
  const ds = buildSyntheticDataset(202612);
  const tA = ds.teams[0], tB = ds.teams[1];
  const mA = computeTeamMetrics(ds, tA.id), mB = computeTeamMetrics(ds, tB.id);
  const series = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: tA.id, redTeamId: tB.id });

  const po = analyzePreObjectiveWindows(ds.games[0], { windowSec: 45 });
  const htmlWith = exportWarRoomHtml({
    teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: null, draftSeries: series,
    datasetMode: 'METADATA ONLY', notes: [], preObjectiveAnalysis: po, activeGameLabel: 'G1 <script>'
  });
  assert.ok(htmlWith.includes('Pre-Objective 45s Event Windows'));
  assert.ok(!htmlWith.includes('<script>'));
  assert.ok(htmlWith.includes('&lt;script&gt;'));
  assert.ok(htmlWith.includes('does not infer vision'));

  const htmlNa = exportWarRoomHtml({
    teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: null, draftSeries: series,
    datasetMode: 'METADATA ONLY', notes: [], preObjectiveAnalysis: analyzePreObjectiveWindows({ events: null })
  });
  assert.ok(htmlNa.includes('<strong>N/A</strong>'));
});

test('compareTwoDraftAlternatives compares legal alternatives without mutating series across BB1 & Game 4', () => {
  const ds = buildSyntheticDataset(202612);
  const tA = ds.teams[0], tB = ds.teams[1];
  const teamsById = new Map(ds.teams.map((t) => [t.id, t]));
  const series = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: tA.id, redTeamId: tB.id });
  applyDraftAction(series, 'Rumble');
  series.future.push(JSON.parse(JSON.stringify(series.current))); // sentinel to verify future untouched

  const snapBefore = JSON.stringify(series);
  const la = runFearlessLookahead(series, teamsById, { allyMetrics: computeTeamMetrics(ds, tB.id), oppMetrics: computeTeamMetrics(ds, tA.id) });
  const cmp = compareTwoDraftAlternatives(series, tB, tA, 'Azir', 'Orianna', la);
  assert.equal(JSON.stringify(series), snapBefore, 'compareTwoDraftAlternatives must NEVER mutate series/history/future');
  assert.equal(cmp.ok, true);
  assert.equal(cmp.stepLabel, 'RB1');
  assert.equal(cmp.roleComparison.length, 5);
  assert.ok(cmp.alternatives[0].opponentResponses.length <= 3);
  assert.ok(cmp.alternatives[1].opponentResponses.length <= 3);

  assert.equal(compareTwoDraftAlternatives(series, tB, tA, 'Rumble', 'Orianna', la).ok, false, 'Must reject banned champ');
  assert.equal(compareTwoDraftAlternatives(series, tB, tA, 'Azir', 'Azir', la).ok, false, 'Must reject duplicate A===B');
  assert.equal(compareTwoDraftAlternatives(series, tB, tA, 'NoSuchChamp', 'Orianna', la).ok, false, 'Must reject unknown champ');

  // Game 4 Hard Fearless (30 locked champions)
  const g4 = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: tA.id, redTeamId: tB.id });
  const pool = ['KSante','Rumble','Renekton','Gnar','Jax','Camille','Sejuani','Maokai','Vi','XinZhao','Viego','Poppy','Azir','Orianna','Ahri','Syndra','Jinx','Varus','Rell','Nautilus','Gwen','Ornn','Jayce','Aatrox','Ambessa','Gragas','Kennen','LeeSin','Nidalee','Skarner','Wukong','JarvanIV','Nocturne','Trundle','Viktor','Hwei','Taliyah','Corki','LeBlanc','Galio','Yone','Sylas','KaiSa','Ezreal','Ashe','Caitlyn','Aphelios','Xayah','Kalista','Zeri','Jhin','Lucian','MissFortune','Alistar','Braum','Leona','RenataGlasc','Lulu','Rakan','Karma'];
  for (let g = 0; g < 3; g++) {
    for (let i = 0; i < 20; i++) {
      const next = pool.find((id) => applyDraftAction(g4, id).ok);
      assert.ok(next, `Expected legal action at G${g + 1} step ${i}`);
    }
    lockGameAndAdvance(g4, g < 2 ? 'blue' : 'red');
  }
  const g4Before = JSON.stringify(g4);
  const g4Cmp = compareTwoDraftAlternatives(g4, tA, tB, 'Smolder', 'Milio', null);
  if (!g4Cmp.ok) {
    const legal = pool.filter((c) => !g4.completedGames.flatMap((x) => [...x.bluePicks, ...x.redPicks]).includes(c));
    const okCmp = compareTwoDraftAlternatives(g4, tA, tB, legal[0], legal[1], null);
    assert.equal(okCmp.ok, true);
    assert.equal(okCmp.alternatives[0].lookahead, null);
  }
  assert.equal(JSON.stringify(g4), g4Before, 'Game 4 comparison must leave draft untouched');

  // Closed Bo1 series rejects comparison
  const bo1 = createDraftSeries({ mode: 'hard', bestOf: 1, blueTeamId: tA.id, redTeamId: tB.id });
  for (let i = 0; i < 20; i++) applyDraftAction(bo1, pool[i]);
  lockGameAndAdvance(bo1, 'blue');
  assert.equal(compareTwoDraftAlternatives(bo1, tA, tB, 'Smolder', 'Milio', null).ok, false);
});

test('computeMetaShift excludes invalid/contradictory outcomes and computeRemainingPoolByRole supports Soft Fearless side', () => {
  const shift = computeMetaShift({
    games: [
      { patch: '26.1', valid: false, winnerSide: 'blue', winnerTeamId: 'A', blueTeamId: 'A', redTeamId: 'B', bluePicks: [{ champId: 'Azir' }], redPicks: [] },
      { patch: '26.1', valid: true, winnerSide: 'blue', winnerTeamId: 'B', blueTeamId: 'A', redTeamId: 'B', bluePicks: [{ champId: 'Azir' }], redPicks: [] },
      { patch: '26.1', valid: true, winnerSide: 'blue', winnerTeamId: 'A', blueTeamId: 'A', redTeamId: 'B', bluePicks: [{ champId: 'Orianna' }], redPicks: [] },
      { patch: '26.2', valid: true, winnerSide: 'red', winnerTeamId: 'B', blueTeamId: 'A', redTeamId: 'B', bluePicks: [{ champId: 'Azir' }], redPicks: [{ champId: 'Orianna' }] }
    ]
  }, '26.1', '26.2');
  assert.equal(shift.gamesA, 2);
  assert.equal(shift.gamesB, 1);
  const azirRow = [...shift.rising, ...shift.falling].find((r) => r.champId === 'Azir');
  assert.equal(azirRow.wrA, null, 'Contradictory outcome must not produce a decided WR');
  assert.equal(azirRow.wrB, 0);

  const soft = createDraftSeries({ mode: 'soft', bestOf: 5, blueTeamId: 'A', redTeamId: 'B' });
  const g1 = ['KSante','Rumble','Renekton','Gnar','Jax','Camille','Sejuani','Maokai','Vi','XinZhao','Viego','Poppy','Azir','Orianna','Ahri','Syndra','Jinx','Varus','Rell','Nautilus'];
  g1.forEach((c) => applyDraftAction(soft, c));
  lockGameAndAdvance(soft, 'blue');
  const bluePool = computeRemainingPoolByRole(soft, 'blue').find((r) => r.role === 'JGL');
  const sharedPool = computeRemainingPoolByRole(soft).find((r) => r.role === 'JGL');
  assert.ok(bluePool.availableMeta > sharedPool.availableMeta, 'Soft Fearless side-aware pool must not lock opponent picks');
});

test('analyzeSeriesPreObjectiveSummary aggregates per-game provenance, coverage, and N/A gaps without inventing data', () => {
  const games = [
    {
      seriesId: 'S1', gameNumber: 1, gameId: 'g1', blueTeamName: 'Alpha', redTeamName: 'Beta',
      events: [
        { sec: 300, type: 'player-completed-slayMountainDrake', side: 'blue', detail: 'Drake' },
        { sec: 270, type: 'player-killed-player', side: 'blue', detail: 'Kill' }
      ]
    },
    {
      seriesId: 'S1', gameNumber: 2, gameId: 'g2', blueTeamName: 'Beta', redTeamName: 'Alpha',
      events: [
        { sec: null, type: 'player-completed-slayBaron', side: 'red', detail: 'Baron' }
      ]
    },
    {
      seriesId: 'S1', gameNumber: 3, gameId: 'g3', blueTeamName: 'Alpha', redTeamName: 'Beta',
      events: null
    }
  ];
  const sum = analyzeSeriesPreObjectiveSummary(games, { windowSec: 45, source: 'synthetic-demo', seriesId: 'S1' });
  assert.equal(sum.available, true);
  assert.equal(sum.complete, false);
  assert.equal(sum.source, 'synthetic-demo');
  assert.equal(sum.gamesTotal, 3);
  assert.equal(sum.gamesWithEvents, 2);
  assert.equal(sum.gamesWithTimedObjectives, 1);
  assert.equal(sum.gamesUnavailable, 2);
  assert.equal(sum.timedObjectives, 1);
  assert.equal(sum.totalObjectives, 2);
  assert.equal(sum.totalPreWindowBlueKills, 1);
  assert.equal(sum.perGame[0].coveragePct, 100);
  assert.equal(sum.perGame[1].available, false);
  assert.equal(sum.perGame[2].available, false);
  assert.equal(sum.perGame[2].blueKills, null);
  assert.match(sum.disclaimer, /vision/i);

  const empty = analyzeSeriesPreObjectiveSummary([{ seriesId: 'S2', gameNumber: 1, events: null }], { source: 'grid-meta' });
  assert.equal(empty.available, false);
  assert.equal(empty.totalPreWindowBlueKills, null);

  const ds = buildSyntheticDataset(202612);
  const series = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: ds.teams[0].id, redTeamId: ds.teams[1].id });
  const html = exportWarRoomHtml({
    teamA: ds.teams[0], teamB: ds.teams[1],
    metricsA: computeTeamMetrics(ds, ds.teams[0].id),
    metricsB: computeTeamMetrics(ds, ds.teams[1].id),
    mc: null, draftSeries: series, datasetMode: 'SYNTHETIC DEMO', seriesPreObjectiveSummary: sum
  });
  assert.ok(html.includes('Series Pre-Objective 45s Summary — Series S1'));
  assert.ok(html.includes('synthetic-demo') && html.includes('N/A'));
});

test('Soft Fearless enforces side-swapped pick locks per role while keeping bans legal for both teams', () => {
  const soft = createDraftSeries({ mode: 'soft', bestOf: 3, blueTeamId: 'TeamA', redTeamId: 'TeamB' });
  // Step order: BB1,RB1,BB2,RB2,BB3,RB3 | BP1,RP1,RP2,BP2,BP3,RP3 | RB4,BB4,RB5,BB5 | RP4,BP4,BP5,RP5
  const seq = [
    // Ban phase 1 (6 bans — must stay legal in Game 2 under Soft Fearless!)
    'Kennen', 'Trundle', 'Camille', 'Nocturne', 'Nidalee', 'LeeSin',
    // Pick phase 1: TeamA (Blue) picks KSante(TOP), Maokai(JGL), Azir(MID) | TeamB (Red) picks Rumble(TOP), Sejuani(JGL), Orianna(MID)
    'KSante', 'Rumble', 'Sejuani', 'Maokai', 'Azir', 'Orianna',
    // Ban phase 2 (4 bans)
    'Gwen', 'Ornn', 'Jayce', 'Aatrox',
    // Pick phase 2: TeamB (Red) picks Varus(ADC), Nautilus(SUP) | TeamA (Blue) picks Jinx(ADC), Rell(SUP)
    'Varus', 'Jinx', 'Rell', 'Nautilus'
  ];
  seq.forEach((c, idx) => assert.equal(applyDraftAction(soft, c).ok, true, `G1 step ${idx} (${c})`));
  assert.equal(lockGameAndAdvance(soft, 'blue').ok, true);

  // Swap sides for Game 2: TeamB is now BLUE, TeamA is now RED!
  swapSeriesSides(soft);
  assert.equal(soft.blueTeamId, 'TeamB');
  assert.equal(soft.redTeamId, 'TeamA');

  const blueLocks = getLockedChampions(soft, 'blue'); // TeamB's G1 picks only
  const redLocks = getLockedChampions(soft, 'red');   // TeamA's G1 picks only
  for (const c of ['Rumble', 'Sejuani', 'Orianna', 'Varus', 'Nautilus']) {
    assert.ok(blueLocks.has(c), `TeamB pick ${c} must be locked for TeamB (now blue)`);
    assert.ok(!redLocks.has(c), `TeamB pick ${c} must stay legal for TeamA (now red)`);
  }
  for (const c of ['KSante', 'Maokai', 'Azir', 'Jinx', 'Rell']) {
    assert.ok(redLocks.has(c), `TeamA pick ${c} must be locked for TeamA (now red)`);
    assert.ok(!blueLocks.has(c), `TeamA pick ${c} must stay legal for TeamB (now blue)`);
  }
  for (const ban of ['Kennen', 'Trundle', 'Camille', 'Nocturne', 'Nidalee', 'LeeSin', 'Gwen', 'Ornn', 'Jayce', 'Aatrox']) {
    assert.ok(!blueLocks.has(ban) && !redLocks.has(ban), `Soft Fearless must NOT lock G1 ban ${ban}`);
  }

  // Exact role pool check matches side-swapped lockouts
  const g2BlueMid = computeRemainingPoolByRole(soft, 'blue').find((r) => r.role === 'MID');
  const g2RedMid = computeRemainingPoolByRole(soft, 'red').find((r) => r.role === 'MID');
  assert.ok(g2BlueMid.availableMeta > 0 && g2RedMid.availableMeta > 0);

  // Advance through G2 bans (reusing G1 ban 'Kennen' legally!) and verify actual applyDraftAction pick legality!
  ['Kennen', 'Trundle', 'Camille', 'Nocturne', 'Nidalee', 'LeeSin'].forEach((c) => {
    assert.equal(applyDraftAction(soft, c).ok, true, `G1 ban ${c} must remain legal in G2`);
  });
  // Now BP1 (TeamB on Blue): TeamB's own G1 pick 'Rumble' MUST fail; TeamA's G1 pick 'KSante' MUST succeed!
  assert.equal(applyDraftAction(soft, 'Rumble').ok, false, 'TeamB cannot re-pick Rumble in G2');
  assert.equal(applyDraftAction(soft, 'KSante').ok, true, 'TeamB CAN pick TeamA G1 KSante in G2');
  // Now RP1 (TeamA on Red): TeamA's own G1 pick 'Azir' MUST fail; TeamB's G1 pick 'Orianna' MUST succeed!
  assert.equal(applyDraftAction(soft, 'Azir').ok, false, 'TeamA cannot re-pick Azir in G2');
  assert.equal(applyDraftAction(soft, 'Orianna').ok, true, 'TeamA CAN pick TeamB G1 Orianna in G2');
  assert.equal(undoDraftAction(soft), true);
});

test('Historical side/team/score-by-ID attribution works for swaps, no-swaps, Bo3/Bo5, missing winners & Vault restore', () => {
  const ds = buildSyntheticDataset(202612);
  const tA = ds.teams[0], tB = ds.teams[1];
  const teamsById = new Map(ds.teams.map((t) => [t.id, t]));
  const mA = computeTeamMetrics(ds, tA.id), mB = computeTeamMetrics(ds, tB.id);

  // 1) G1-G3 with swaps (all three won by BLUE -> MUST read tA 2-1 tB, NOT 3-0!)
  const swapped = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: tA.id, redTeamId: tB.id });
  swapped.completedGames = [
    { gameNumber: 1, blueTeamId: tA.id, redTeamId: tB.id, blueBans: [], redBans: [], bluePicks: ['KSante'], redPicks: ['Varus'], winnerSide: 'blue' },
    { gameNumber: 2, blueTeamId: tB.id, redTeamId: tA.id, blueBans: [], redBans: [], bluePicks: ['Ashe'], redPicks: ['Ezreal'], winnerSide: 'blue' },
    { gameNumber: 3, blueTeamId: tA.id, redTeamId: tB.id, blueBans: [], redBans: [], bluePicks: ['Rumble'], redPicks: ['Renekton'], winnerSide: 'blue' }
  ];
  swapped.gameNumber = 4;
  swapped.blueTeamId = tB.id; // current turn has sides swapped relative to Game 1!
  swapped.redTeamId = tA.id;
  // Pass tA, tB explicitly (matching app anchor teamAId/teamBId) and test Vault clone roundtrip
  const restored = JSON.parse(JSON.stringify(swapped));
  const sumSwap = summarizeCompletedGames(restored, tA, tB, teamsById);
  assert.equal(sumSwap.winsA, 2);
  assert.equal(sumSwap.winsB, 1);
  assert.equal(sumSwap.scoreLabel, '2–1');
  assert.deepEqual(sumSwap.games.map((g) => g.winnerLabel), [`${tA.tag} · BLUE`, `${tB.tag} · BLUE`, `${tA.tag} · BLUE`]);
  assert.deepEqual(sumSwap.games.map((g) => g.cumulativeScoreLabel), ['1–0', '1–1', '2–1']);

  const html = exportWarRoomHtml({
    teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: null, draftSeries: restored,
    datasetMode: 'SYNTHETIC DEMO', teamsById,
    seriesPreObjectiveSummary: analyzeSeriesPreObjectiveSummary(ds.games.slice(0, 3), { source: 'synthetic-demo', seriesId: '900100' })
  });
  assert.ok(html.includes(`Completed Practice Draft Log — Active Series (${tA.tag} 2–1 ${tB.tag})`));
  assert.ok(html.includes(`${tB.tag} · BLUE`));
  assert.ok(html.includes('<td><strong>1–1</strong></td>') && html.includes('<td><strong>2–1</strong></td>'));
  assert.ok(html.includes('Separate from the replay scouting dataset below'));
  assert.ok(html.includes('Synthetic Replay Dataset'));

  const draftJson = JSON.parse(exportDraftJson(restored, tA, tB, [], 'SYNTHETIC DEMO', teamsById));
  assert.equal(draftJson.score_summary.team_a_wins, 2);
  assert.equal(draftJson.score_summary.team_b_wins, 1);
  assert.equal(draftJson.score_summary.score_label, `${tA.tag} 2–1 ${tB.tag}`);
  assert.equal(draftJson.completed_games[1].winner_side_label, `${tB.tag} · BLUE`);
  assert.equal(draftJson.completed_games[1].cumulative_score_label, '1–1');

  // 2) No swaps (3-0 sweep)
  const noSwap = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: tA.id, redTeamId: tB.id });
  noSwap.completedGames = [1, 2, 3].map((n) => ({ gameNumber: n, blueTeamId: tA.id, redTeamId: tB.id, blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'blue' }));
  assert.equal(summarizeCompletedGames(noSwap, tA, tB, teamsById).scoreLabel, '3–0');

  // 3) Bo3 with swap + missing winner / unknown team ID -> N/A
  const bo3 = createDraftSeries({ mode: 'hard', bestOf: 3, blueTeamId: tA.id, redTeamId: tB.id });
  bo3.completedGames = [
    { gameNumber: 1, blueTeamId: tA.id, redTeamId: tB.id, blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: null },
    { gameNumber: 2, blueTeamId: 'UNKNOWN_TM', redTeamId: tA.id, blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'blue' },
    { gameNumber: 3, blueTeamId: tB.id, redTeamId: tA.id, blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'red' }
  ];
  const sumBo3 = summarizeCompletedGames(bo3, tA, tB, teamsById);
  assert.equal(sumBo3.winsA, 1);
  assert.equal(sumBo3.winsB, 0);
  assert.equal(sumBo3.unknownResults, 2);
  assert.equal(sumBo3.games[0].winnerLabel, 'N/A');
  assert.equal(sumBo3.games[0].cumulativeScoreLabel, 'N/A');
  assert.equal(sumBo3.games[1].cumulativeScoreLabel, 'N/A');
  assert.equal(sumBo3.games[1].invalidReason, 'mismatched-teams');
  assert.equal(sumBo3.games[2].winnerLabel, `${tA.tag} · RED`);
  assert.equal(sumBo3.games[2].isPartial, true);
  assert.equal(sumBo3.games[2].cumulativeScoreLabel, '1–0 (partial · 2 N/A)');

  // 4) QA regressions: A/A self-match & A/X mismatched participants MUST yield 0-0 (NOT 2-0!) + invalid game excluded
  const badTeams = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: tA.id, redTeamId: tB.id });
  badTeams.completedGames = [
    { gameNumber: 1, blueTeamId: tA.id, redTeamId: tA.id, blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'blue' },
    { gameNumber: 2, blueTeamId: tA.id, redTeamId: 'EXTERNAL_X', blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'blue' },
    { gameNumber: 3, valid: false, blueTeamId: tA.id, redTeamId: tB.id, blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'blue' }
  ];
  const sumBad = summarizeCompletedGames(badTeams, tA, tB, teamsById);
  assert.equal(sumBad.winsA, 0, 'A/A, A/X, and valid:false must NEVER count toward winsA');
  assert.equal(seriesScore(badTeams).wA, 0, 'seriesScore must reject A/A, A/X, and valid:false too');
  assert.equal(seriesScore(badTeams).wB, 0);
  assert.equal(sumBad.winsB, 0);
  assert.equal(sumBad.unknownResults, 3);
  assert.equal(sumBad.invalidGames, 3);
  assert.equal(sumBad.isPartial, true);
  assert.deepEqual(sumBad.games.map((g) => g.invalidReason), ['self-match', 'mismatched-teams', 'invalid-game']);
  assert.deepEqual(sumBad.games.map((g) => g.cumulativeScoreLabel), ['N/A', 'N/A', 'N/A']);

  const badJson = JSON.parse(exportDraftJson(badTeams, tA, tB, [], 'SYNTHETIC DEMO', teamsById));
  assert.equal(badJson.score_summary.team_a_wins, 0);
  assert.equal(badJson.score_summary.is_partial, true);
  assert.equal(badJson.score_summary.invalid_games, 3);
  assert.deepEqual(badJson.completed_games.map((g) => g.valid_matchup), [false, false, false]);
  const badHtml = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: null, draftSeries: badTeams, datasetMode: 'SYNTHETIC DEMO', teamsById });
  assert.ok(badHtml.includes('(self-match)') && badHtml.includes('(mismatched-teams)') && badHtml.includes('(invalid-game)'));
  assert.ok(badHtml.includes('Partial score: excludes 3 missing/invalid game(s).'));

  // 5) G1 unknown + G2 valid + G3 valid -> subsequent rows MUST signal partial/N/A (NOT plain 1-1!)
  const partialSeq = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: tA.id, redTeamId: tB.id });
  partialSeq.completedGames = [
    { gameNumber: 1, blueTeamId: tA.id, redTeamId: tB.id, blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: null },
    { gameNumber: 2, blueTeamId: tB.id, redTeamId: tA.id, blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'red' },
    { gameNumber: 3, blueTeamId: tA.id, redTeamId: tB.id, blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'red' }
  ];
  const sumPart = summarizeCompletedGames(partialSeq, tA, tB, teamsById);
  assert.equal(sumPart.winsA, 1);
  assert.equal(sumPart.winsB, 1);
  assert.equal(sumPart.isPartial, true);
  assert.deepEqual(sumPart.games.map((g) => g.cumulativeScoreLabel), ['N/A', '1–0 (partial · 1 N/A)', '1–1 (partial · 1 N/A)']);
  const partJson = JSON.parse(exportDraftJson(partialSeq, tA, tB, [], 'SYNTHETIC DEMO', teamsById));
  assert.equal(partJson.completed_games[2].is_partial_score, true);
  assert.equal(partJson.completed_games[2].prior_unknown_count, 1);
  assert.equal(partJson.completed_games[2].cumulative_score_label, '1–1 (partial · 1 N/A)');
  const partHtml = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: null, draftSeries: partialSeq, datasetMode: 'SYNTHETIC DEMO', teamsById });
  assert.ok(partHtml.includes('1–0 (partial · 1 N/A)') && partHtml.includes('1–1 (partial · 1 N/A)'));
  assert.ok(partHtml.includes('Partial score: excludes 1 missing/invalid game(s).'));
});

test('G4->G5 legality for Corki/Maokai across Hard, Soft & Ironman + tactical comparator & report rule', () => {
  const ds = buildSyntheticDataset(202612);
  const tA = ds.teams[0], tB = ds.teams[1];
  const teamsById = new Map(ds.teams.map((t) => [t.id, t]));
  // Verify real curated roles of Corki and Maokai from CHAMP_MAP
  assert.deepEqual(CHAMP_MAP.get('Corki').roles, ['MID', 'ADC']);
  assert.deepEqual(CHAMP_MAP.get('Maokai').roles, ['JGL', 'SUP', 'TOP']);

  // Helper: advance through 20 draft actions picking legal champs from catalog, forcing requested moves
  const playGame = (series, forced = {}, winnerSide = 'blue') => {
    const allIds = [...CHAMP_MAP.keys()];
    for (let s = 0; s < 20; s++) {
      const want = forced[s];
      if (want) {
        assert.equal(applyDraftAction(series, want).ok, true, `Forced ${series.mode} G${series.gameNumber} step ${s} (${want})`);
      } else {
        const skip = new Set(Object.values(forced));
        const pick = allIds.find((id) => !skip.has(id) && applyDraftAction(series, id).ok);
        assert.ok(pick, `Need legal fallback in ${series.mode} G${series.gameNumber} step ${s}`);
      }
    }
    assert.equal(lockGameAndAdvance(series, winnerSide).ok, true);
  };

  // Real default Game 4 Hard Fearless state matches UI (#gameFourDemo)
  const g4Hard = simulateFullBo5Script({ teamA: tA, teamB: tB, mode: 'hard', stopAfter: 3 });
  assert.equal(g4Hard.gameNumber, 4);
  assert.equal(getLockedChampions(g4Hard).size, 30);
  assert.equal(getLockedChampions(g4Hard).has('Corki'), false);
  assert.equal(getLockedChampions(g4Hard).has('Maokai'), false);

  // Compare #1 Corki vs #2 Maokai before deciding (zero mutation, zero "Kuhn" jargon in user-facing note)
  const beforeSnap = JSON.stringify(g4Hard);
  const cmp = compareTwoDraftAlternatives(g4Hard, tA, tB, 'Corki', 'Maokai', null);
  assert.equal(cmp.ok, true);
  assert.equal(JSON.stringify(g4Hard), beforeSnap);
  assert.doesNotMatch(cmp.note, /kuhn/i);
  assert.match(cmp.alternatives[1].nextGameEffect.guaranteedLabel, /Maokai stays legal/i);
  assert.match(cmp.alternatives[1].nextGameEffect.leavingOpenNote, /Corki left open: legal in G5 only if unpicked in G4/i);

  // 1) HARD FEARLESS G4->G5: banning Maokai keeps Maokai legal in G5; Corki stays legal ONLY if unpicked in G4
  const hUnpicked = JSON.parse(JSON.stringify(g4Hard));
  playGame(hUnpicked, { 0: 'Maokai' }, 'red'); // BB1 Maokai ban, Corki untouched (2-2 tie -> G5!)
  assert.equal(hUnpicked.gameNumber, 5);
  assert.equal(getLockedChampions(hUnpicked).has('Maokai'), false, 'Hard: banned Maokai MUST stay legal in G5');
  assert.equal(getLockedChampions(hUnpicked).has('Corki'), false, 'Hard: unpicked Corki stays legal in G5');

  const hPicked = JSON.parse(JSON.stringify(g4Hard));
  playGame(hPicked, { 0: 'Maokai', 7: 'Corki' }, 'red'); // BB1 Maokai ban, RP1 Corki picked by opponent
  assert.equal(hPicked.gameNumber, 5);
  assert.equal(getLockedChampions(hPicked).has('Maokai'), false, 'Hard: banned Maokai stays legal in G5');
  assert.equal(getLockedChampions(hPicked).has('Corki'), true, 'Hard: Corki picked in G4 MUST lock out of G5 for BOTH teams');
  assert.equal(getLockedChampions(hPicked, 'blue').has('Corki'), true);
  assert.equal(getLockedChampions(hPicked, 'red').has('Corki'), true);

  // 2) SOFT FEARLESS G4->G5 (with side swap): keep Corki/Maokai unpicked in G1-G3, then ban Maokai & pick Corki in G4
  const g4Soft = createDraftSeries({ mode: 'soft', bestOf: 5, blueTeamId: tA.id, redTeamId: tB.id });
  const reserveG4 = (s) => {
    const allIds = [...CHAMP_MAP.keys()].filter((id) => id !== 'Maokai' && id !== 'Corki');
    for (let i = 0; i < 20; i++) {
      const pick = allIds.find((id) => applyDraftAction(s, id).ok);
      assert.ok(pick, `Need legal fallback in soft G${s.gameNumber} step ${i}`);
    }
    assert.equal(lockGameAndAdvance(s, s.gameNumber === 2 ? 'blue' : 'blue').ok, true);
  };
  reserveG4(g4Soft); // G1 A
  swapSeriesSides(g4Soft);
  reserveG4(g4Soft); // G2 B
  swapSeriesSides(g4Soft);
  reserveG4(g4Soft); // G3 A
  swapSeriesSides(g4Soft); // G4: B blue, A red
  assert.equal(g4Soft.gameNumber, 4);
  playGame(g4Soft, { 0: 'Maokai', 6: 'Corki' }, 'blue'); // B (blue) bans Maokai & picks Corki; B wins -> 2-2
  swapSeriesSides(g4Soft);      // G5: A blue, B red
  assert.equal(g4Soft.gameNumber, 5);
  assert.equal(getLockedChampions(g4Soft, 'blue').has('Maokai'), false, 'Soft: G4 ban Maokai legal for A');
  assert.equal(getLockedChampions(g4Soft, 'red').has('Maokai'), false, 'Soft: G4 ban Maokai legal for B');
  assert.equal(getLockedChampions(g4Soft, 'red').has('Corki'), true, 'Soft: Corki locked for picking team B in G5');
  assert.equal(getLockedChampions(g4Soft, 'blue').has('Corki'), false, 'Soft: Corki stays legal for A in G5');

  // 3) IRONMAN G1->G2 + G4 carryover rule: banning Maokai or Corki permanently locks next game
  const iron = createDraftSeries({ mode: 'ironman', bestOf: 5, blueTeamId: tA.id, redTeamId: tB.id });
  playGame(iron, { 0: 'Maokai', 1: 'Corki' }, 'blue');
  assert.equal(getLockedChampions(iron).has('Maokai'), true, 'Ironman: banned Maokai MUST lock in next game');
  assert.equal(getLockedChampions(iron).has('Corki'), true, 'Ironman: banned Corki MUST lock in next game');
  const ironCarry = evaluateNextGameCarryover({ mode: 'ironman', gameNumber: 4, bestOf: 5, completedGames: [] }, 'Maokai', 'ban');
  assert.equal(ironCarry.guaranteedStatus, 'locked-both');
  assert.match(ironCarry.guaranteedLabel, /permanently locked/i);
  assert.match(ironCarry.leavingOpenNote('Corki'), /neither picked nor banned/i);

  // 4) Manual override decision log + HTML report carry exact Next-Game Rule column
  const carryHard = evaluateNextGameCarryover(g4Hard, 'Maokai', 'ban');
  const note = 'Deny Maokai flex now (58.4% adj, 4g Low). G5: Maokai stays legal; Corki only if unpicked.';
  const html = exportWarRoomHtml({
    teamA: tA, teamB: tB, metricsA: computeTeamMetrics(ds, tA.id), metricsB: computeTeamMetrics(ds, tB.id),
    mc: null, draftSeries: g4Hard, datasetMode: 'SYNTHETIC DEMO', teamsById,
    decisions: [{ gameNumber: 4, stepLabel: 'BB1', side: 'blue', action: 'ban', champId: 'Maokai', champName: 'Maokai', override: true, nextGameEffect: carryHard, coachNote: note }]
  });
  assert.ok(html.includes('Next-Game Rule (Guaranteed vs Conditional)'));
  assert.ok(html.includes('Ban → G5 legal (Hard locks picks only)'));
  assert.ok(html.includes(note));
});

test('exportDraftJson tracks swapped active blue_team/red_team accurately and HTML discloses Monte Carlo start score', () => {
  const ds = buildSyntheticDataset(202612);
  const tA = ds.teams[0], tB = ds.teams[1];
  const teamsById = new Map(ds.teams.map((t) => [t.id, t]));
  const swapped = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: tB.id, redTeamId: tA.id });
  const json = JSON.parse(exportDraftJson(swapped, tA, tB, [], 'SYNTHETIC DEMO', teamsById));
  assert.equal(json.blue_team, tB.name, 'blue_team must follow series.blueTeamId after side swap');
  assert.equal(json.red_team, tA.name, 'red_team must follow series.redTeamId after side swap');
  assert.equal(json.score_summary.team_a_id, tA.id);
  assert.equal(json.score_summary.team_b_id, tB.id);

  // Case-collision participants rejected by summarizeCompletedGames
  const selfCase = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'TeamA', redTeamId: 'TeamB' });
  selfCase.completedGames = [{ gameNumber: 1, blueTeamId: 'TeamA', redTeamId: 'teama', blueBans: [], redBans: [], bluePicks: ['Azir'], redPicks: ['Ahri'], winnerSide: 'blue' }];
  const sumSelf = summarizeCompletedGames(selfCase, { id: 'TeamA', tag: 'TA', name: 'Team A' }, { id: 'TeamB', tag: 'TB', name: 'Team B' });
  assert.equal(sumSelf.winsA, 0);
  assert.equal(sumSelf.games[0].invalidReason, 'self-match');

  const htmlMc = exportWarRoomHtml({
    teamA: tA, teamB: tB, metricsA: computeTeamMetrics(ds, tA.id), metricsB: computeTeamMetrics(ds, tB.id),
    mc: { startWinsA: 2, startWinsB: 1, samplingSePct: 1.5, teamA: { seriesWinPct: 68 }, teamB: { seriesWinPct: 32 }, disclaimer: 'Experimental' },
    draftSeries: swapped, datasetMode: 'SYNTHETIC DEMO', teamsById
  });
  assert.ok(htmlMc.includes('from 2–1 · SE ±1.5%'), 'War-Room HTML must disclose Monte Carlo starting score');
});

test('Macro-to-decision audit: undecided/contradictory outcomes never inflate WR bonus, metadata-only yields N/A, protected export omits decision diagnostics', () => {
  // 1) 5 total games (4 undecided/contradictory + 1 decided win) -> decidedGames=1 must NOT trigger >=2 WR bonus!
  const games = [
    { gameId: 'g1', valid: true, ageDays: 1, blueTeamId: 'A', redTeamId: 'B', winnerTeamId: 'A', winnerSide: 'blue', bluePicks: [{ champId: 'Ahri', role: 'MID' }], redPicks: [] },
    { gameId: 'g2', valid: true, ageDays: 1, blueTeamId: 'A', redTeamId: 'B', winnerTeamId: 'A', winnerSide: 'red', bluePicks: [{ champId: 'Ahri', role: 'MID' }], redPicks: [] }, // contradictory!
    { gameId: 'g3', valid: true, ageDays: 1, blueTeamId: 'A', redTeamId: 'B', winnerTeamId: null, winnerSide: null, bluePicks: [{ champId: 'Ahri', role: 'MID' }], redPicks: [] },
    { gameId: 'g4', valid: true, ageDays: 1, blueTeamId: 'A', redTeamId: 'B', winnerTeamId: null, winnerSide: null, bluePicks: [{ champId: 'Ahri', role: 'MID' }], redPicks: [] },
    { gameId: 'g5', valid: true, ageDays: 1, blueTeamId: 'A', redTeamId: 'B', winnerTeamId: null, winnerSide: null, bluePicks: [{ champId: 'Ahri', role: 'MID' }], redPicks: [] }
  ];
  const mA = computeTeamMetrics({ source: 'local-grid-meta', games }, 'A');
  const ahri = mA.topPicks.find((p) => p.champId === 'Ahri');
  assert.equal(ahri.games, 5);
  assert.equal(ahri.decidedGames, 1);
  assert.equal(mA.decidedGames, 1);

  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'B', redTeamId: 'A' });
  const tMap = new Map([['B', { id: 'B', tag: 'B', name: 'B', roster: [] }], ['A', { id: 'A', tag: 'A', name: 'A', roster: [] }]]);
  const live = { allyMetrics: { topPicks: [] }, oppMetrics: mA };
  const recAhri = getDraftRecommendations(s, tMap, 64, live).recs.find((r) => r.champ.id === 'Ahri');
  assert.ok(!recAhri.reasons.some((r) => /Opp .*WR/i.test(r)), '1 decided game (with 4 undecided/contradictory) must NOT trigger WR bonus');
  const sensMeta = analyzeRecommendationSensitivity(s, tMap, live);
  assert.equal(sensMeta.calibrated, false);

  // 2) Metadata-only with zero decided games -> N/A sample uncertainty in sensitivity diagnostic
  const mNa = computeTeamMetrics({ source: 'local-grid-meta', games: [{ gameId: 'm1', valid: true, blueTeamId: 'A', redTeamId: 'B', winnerTeamId: null, winnerSide: null, events: null, bluePicks: [{ champId: 'Ahri', role: 'MID' }], redPicks: [] }] }, 'A');
  assert.equal(mNa.avgGd15, null);
  assert.equal(mNa.topPicks[0].adjWinRate, null);
  const sensNa = analyzeRecommendationSensitivity(s, tMap, { allyMetrics: { topPicks: [] }, oppMetrics: mNa });
  assert.match(sensNa.sampleUncertainty.label, /0g decided match sample/i);

  // 3) Synthetic demo HTML includes Decision Check; protected HTML & JSON suppress diagnostics; #draft= never includes decisionLog
  const ds = buildSyntheticDataset(202612);
  const tA = ds.teams[0], tB = ds.teams[1];
  const g4 = simulateFullBo5Script({ teamA: tA, teamB: tB, mode: 'hard', stopAfter: 3 });
  const teamsById = new Map(ds.teams.map((t) => [t.id, t]));
  const sensDemo = analyzeRecommendationSensitivity(g4, teamsById, { allyMetrics: computeTeamMetrics(ds, g4.blueTeamId), oppMetrics: computeTeamMetrics(ds, g4.redTeamId) });
  const decs = [{ gameNumber: 4, stepLabel: 'BB1', side: 'blue', action: 'ban', champId: 'Maokai', champName: 'Maokai', override: true, sensitivitySnapshot: sensDemo.decisionSnapshot, coachNote: 'SECRET_NOTE_CHECK' }];
  const synHtml = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: computeTeamMetrics(ds, tA.id), metricsB: computeTeamMetrics(ds, tB.id), mc: null, draftSeries: g4, datasetMode: 'SYNTHETIC DEMO', decisions: decs, teamsById });
  assert.ok(synHtml.includes('Check (') && synHtml.includes('uncalibrated'), 'Synthetic demo HTML must include plain-English Decision Check');
  const protHtml = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: computeTeamMetrics(ds, tA.id), metricsB: computeTeamMetrics(ds, tB.id), mc: null, draftSeries: g4, datasetMode: 'LOCAL GRID DATA', decisions: decs, teamsById });
  assert.ok(!protHtml.includes('Check (') && protHtml.includes('PROTECTED LOCAL DATA'), 'Protected HTML must suppress diagnostic snapshot text');
  const protJson = JSON.parse(exportDraftJson(g4, tA, tB, decs, 'LOCAL GRID DATA', teamsById));
  assert.deepEqual(protJson.decisions, [], 'Protected JSON export must omit decision diagnostics');
  assert.ok(protJson.protected_decision_note);
  const hash = encodeDraftHash(g4);
  assert.ok(!hash.includes('SECRET_NOTE_CHECK') && !hash.includes('sensitivitySnapshot'));
});

test('G4 Blue/Red model vs presentation consistency across BB1/RB1/BP1/RP1, manual override & undo', () => {
  const ds = buildSyntheticDataset();
  const teamsById = new Map(ds.teams.map((t) => [t.id, t]));
  const g4 = simulateFullBo5Script({ teamA: ds.teams[0], teamB: ds.teams[1], mode: 'hard', stopAfter: 3 });

  for (const target of [0, 1, 6, 7]) {
    const s = structuredClone(g4);
    for (let i = 0; i < target; i++) {
      const st = s.current.stepIdx;
      const side = [0, 2, 4, 6, 9, 10, 13, 15, 17, 18].includes(st) ? 'blue' : 'red';
      const ctx = {
        allyMetrics: computeTeamMetrics(ds, side === 'blue' ? s.blueTeamId : s.redTeamId, { halfLifeDays: 30 }),
        oppMetrics: computeTeamMetrics(ds, side === 'blue' ? s.redTeamId : s.blueTeamId, { halfLifeDays: 30 })
      };
      applyDraftAction(s, runFearlessLookahead(s, teamsById, ctx).candidates[0].champId);
    }
    const isBlue = [0, 2, 4, 6, 9, 10, 13, 15, 17, 18].includes(s.current.stepIdx);
    const allyId = isBlue ? s.blueTeamId : s.redTeamId;
    const oppId = isBlue ? s.redTeamId : s.blueTeamId;
    const ctx = { allyMetrics: computeTeamMetrics(ds, allyId, { halfLifeDays: 30 }), oppMetrics: computeTeamMetrics(ds, oppId, { halfLifeDays: 30 }) };
    const la = runFearlessLookahead(s, teamsById, ctx);
    const strats = compareDraftStrategies(la);
    const sens = analyzeRecommendationSensitivity(s, teamsById, ctx);
    const alt = compareTwoDraftAlternatives(s, teamsById.get(allyId), teamsById.get(oppId), la.candidates[0].champId, la.candidates[1].champId, la);
    const g5 = evaluateNextGameCarryover(s, la.candidates[0].champId, DRAFT_STEPS[s.current.stepIdx].action);

    // Consistent top1 & G5 rule across lookahead, Strategy A, comparator, and sensitivity baseline
    assert.equal(strats[0].champId, la.candidates[0].champId);
    assert.equal(alt.alternatives[0].champId, la.candidates[0].champId);
    assert.equal(alt.alternatives[1].champId, la.candidates[1].champId);
    assert.equal(sens.baseline.topChampId, la.candidates[0].champId);
    assert.equal(alt.alternatives[0].nextGameEffect.guaranteedLabel, g5.guaranteedLabel);

    // Override with #2 -> log & export HTML/JSON match -> undo restores board & log cleanly
    const log = createDecisionLog();
    const overridePick = la.candidates[1];
    const carry2 = evaluateNextGameCarryover(s, overridePick.champId, g5.action);
    const beforeBoard = JSON.stringify(s.current);
    assert.equal(applyDraftAction(s, overridePick.champId).ok, true);
    appendDecision(log, {
      gameNumber: s.gameNumber, stepLabel: la.rootStepLabel, side: la.rootSide, action: g5.action,
      champId: overridePick.champId, champName: overridePick.name, alternatives: la.candidates.slice(0, 3),
      nextGameEffect: carry2, sensitivitySnapshot: sens.decisionSnapshot, coachNote: 'Manual #2 test', override: true
    });
    const html = exportWarRoomHtml({
      teamA: ds.teams[0], teamB: ds.teams[1], metricsA: computeTeamMetrics(ds, ds.teams[0].id), metricsB: computeTeamMetrics(ds, ds.teams[1].id),
      mc: null, draftSeries: s, datasetMode: 'SYNTHETIC DEMO', decisions: log, teamsById
    });
    const json = JSON.parse(exportDraftJson(s, ds.teams[0], ds.teams[1], log, 'SYNTHETIC DEMO', teamsById));
    assert.ok(html.includes(overridePick.name) && html.includes('(Override)') && html.includes(carry2.shortTag));
    assert.equal(json.decisions[0].champId, overridePick.champId);
    assert.equal(json.decisions[0].override, true);
    assert.equal(undoDraftAction(s), true);
    assert.equal(JSON.stringify(s.current), beforeBoard);
  }
});

test('12 format x mode crosses x both sides: shared print-safe MC scope, incompatible MC rejection & protected privacy', () => {
  const ds = buildSyntheticDataset();
  const tA = ds.teams[0], tB = ds.teams[1];
  const teamsById = new Map(ds.teams.map((t) => [t.id, t]));
  const mA = computeTeamMetrics(ds, tA.id), mB = computeTeamMetrics(ds, tB.id);
  const validMc = {
    teamA: { id: tA.id, seriesWinPct: 58 }, teamB: { id: tB.id, seriesWinPct: 42 },
    startWinsA: 0, startWinsB: 0, samplingSePct: 1.4,
    integrity: { duplicatePicks: 0, bannedPicks: 0, lockedViolations: 0, exhaustedSlots: 0 },
    disclaimer: 'Experimental simulation'
  };
  const modes = ['standard', 'soft', 'hard', 'ironman'];
  const bestOfs = [1, 3, 5];
  let count = 0;
  for (const mode of modes) {
    for (const bestOf of bestOfs) {
      count++;
      for (const [blueT, redT] of [[tA, tB], [tB, tA]]) {
        const s = createDraftSeries({ mode, bestOf, blueTeamId: blueT.id, redTeamId: redT.id });
        const isHardBo5 = mode === 'hard' && bestOf === 5;
        const htmlNull = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: null, draftSeries: s, datasetMode: 'SYNTHETIC DEMO', teamsById });
        assert.ok(htmlNull.includes(`Mode: <strong>${mode.toUpperCase()}</strong> · Bo${bestOf}`));
        assert.ok(htmlNull.includes('id="mcScopeBanner"'));
        assert.ok(htmlNull.includes(`${blueT.tag} BLUE vs ${redT.tag} RED`), `Shared banner must show actual active sides for ${mode} Bo${bestOf}`);
        assert.ok(htmlNull.includes(`both ${tA.tag} and ${tB.tag}`));
        assert.ok(!htmlNull.includes('Estimated Draft Advantage (Bo5):'));
        const naCount = (htmlNull.match(new RegExp(`Series Draft Advantage \\(${mode.toUpperCase()} Bo${bestOf}\\): <strong>N/A</strong>`, 'g')) || []).length;
        assert.equal(naCount, 2, `Both team cards must share N/A label for ${mode} Bo${bestOf}`);

        if (!isHardBo5) {
          assert.ok(!htmlNull.includes('Estimated Draft Advantage (Hard Bo5 MC):'), `Non-Hard-Bo5 card must NOT claim Hard Bo5 MC (${mode} Bo${bestOf})`);
          const htmlMismatch = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: validMc, draftSeries: s, datasetMode: 'SYNTHETIC DEMO', teamsById });
          assert.ok(!htmlMismatch.includes('58%'), `Incompatible MC percentage must NEVER appear on ${mode} Bo${bestOf}`);
          assert.ok(htmlMismatch.includes('incompatible simulation withheld'));
        } else {
          const htmlValid = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: validMc, draftSeries: s, datasetMode: 'SYNTHETIC DEMO', teamsById });
          assert.equal((htmlValid.match(/Estimated Draft Advantage \(Hard Bo5 MC\): <strong>(58|42)%<\/strong>/g) || []).length, 2);
          assert.ok(htmlValid.includes(`applies to both ${tA.tag} and ${tB.tag}`));
        }
        // Protected mode strips decisions & sensitivity snapshots across all 12x2 crosses
        const decs = [{ gameNumber: 1, stepLabel: 'BB1', side: 'blue', action: 'ban', champId: 'Azir', champName: 'Azir', coachNote: 'SECRET_X', sensitivitySnapshot: { available: true, stability: 'STABLE', plainHeadline: 'LEAK_CHECK', sampleLabel: '4g' } }];
        const protHtml = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: null, draftSeries: s, datasetMode: 'METADATA ONLY', decisions: [], teamsById });
        assert.ok(!protHtml.includes('LEAK_CHECK') && !protHtml.includes('SECRET_X'));
        const protJson = JSON.parse(exportDraftJson(s, tA, tB, decs, 'METADATA ONLY', teamsById));
        assert.equal(protJson.mode, mode);
        assert.equal(protJson.best_of, bestOf);
        assert.equal(protJson.blue_team, blueT.name);
        assert.equal(protJson.red_team, redT.name);
        assert.equal(protJson.protected_local_data, true);
        assert.deepEqual(protJson.decisions, []);
      }
    }
  }
  assert.equal(count, 12);

  // Incompatible MC inside Hard Bo5: wrong team order, bad integrity, bad sum, wrong mode/bestOf -> ALL withheld as N/A!
  const hardBo5 = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: tA.id, redTeamId: tB.id });
  const badMcs = [
    { ...validMc, teamA: { id: tB.id, seriesWinPct: 58 }, teamB: { id: tA.id, seriesWinPct: 42 } },
    { ...validMc, integrity: { duplicatePicks: 0, bannedPicks: 0, lockedViolations: 0, exhaustedSlots: 2 } },
    { ...validMc, teamA: { id: tA.id, seriesWinPct: 80 }, teamB: { id: tB.id, seriesWinPct: 60 } },
    { ...validMc, mode: 'soft' },
    { ...validMc, bestOf: 3 }
  ];
  for (const bm of badMcs) {
    const out = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: bm, draftSeries: hardBo5, datasetMode: 'SYNTHETIC DEMO', teamsById });
    assert.ok(out.includes('incompatible simulation withheld'));
    assert.equal((out.match(/Series Draft Advantage \(HARD Bo5\): <strong>N\/A<\/strong>/g) || []).length, 2);
  }
  // @media print keeps .scope-note unsplit
  const sampleOut = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: null, draftSeries: hardBo5, datasetMode: 'SYNTHETIC DEMO', teamsById });
  assert.match(sampleOut, /@media print[\s\S]*\.scope-note\s*\{\s*break-inside:\s*avoid/);
});

test('Stage 45: pre-objective multi-session summary orders ses.2 before ses.10, excludes invalid/rollback/other-series & stays leak-free in HTML', () => {
  const mkObj = (sec, side = 'blue') => ({ sec, type: 'player-completed-slayMountainDrake', side, detail: 'Drake' });
  const mkKill = (sec, side = 'blue') => ({ sec, type: 'player-killed-player', side, detail: 'Kill' });
  const games = [
    // Session 10 intentionally BEFORE Session 2 to catch lexicographic sort bugs ('10' < '2'!)
    { seriesId: 'MS', session: 10, gameId: '1', gameNumber: 1, valid: true, sessionValid: true, blueTeamName: 'Alpha', redTeamName: 'Beta', events: [mkKill(270, 'red'), mkObj(300, 'red')] },
    { seriesId: 'MS', session: 2, gameId: '1', gameNumber: 1, valid: true, sessionValid: true, blueTeamName: 'Alpha', redTeamName: 'Beta', events: [mkKill(280, 'blue'), mkObj(300, 'blue')] },
    { seriesId: 'MS', session: 3, gameId: 'bad1', gameNumber: 2, valid: false, sessionValid: true, blueTeamName: 'BAD_INV', redTeamName: 'Beta', events: [mkKill(290, 'blue'), mkObj(300, 'blue')] },
    { seriesId: 'MS', session: 4, gameId: 'rb1', gameNumber: 2, valid: true, rolledBack: true, sessionValid: true, blueTeamName: 'BAD_RB', redTeamName: 'Beta', events: [mkKill(290, 'blue'), mkObj(300, 'blue')] },
    { seriesId: 'MS', session: 5, gameId: 'sv1', gameNumber: 2, valid: true, sessionValid: false, blueTeamName: 'BAD_SV', redTeamName: 'Beta', events: [mkKill(290, 'blue'), mkObj(300, 'blue')] },
    { seriesId: 'OTHER', session: 1, gameId: 'o1', gameNumber: 1, valid: true, sessionValid: true, blueTeamName: 'LEAK_OTHER', redTeamName: 'Beta', events: [mkKill(290, 'blue'), mkObj(300, 'blue')] }
  ];
  const sum = analyzeSeriesPreObjectiveSummary(games, { windowSec: 45, source: 'grid-feed', seriesId: 'MS' });
  assert.equal(sum.available, true);
  assert.equal(sum.multiSession, true);
  assert.deepEqual(sum.distinctSessions, ['2', '10'], 'Numeric session order must place 2 before 10');
  assert.equal(sum.excludedInvalidCount, 3);
  assert.equal(sum.excludedOtherSeriesCount, 1);
  assert.equal(sum.ambiguousCount, 0);
  assert.equal(sum.gamesTotal, 2);
  assert.equal(sum.perGame[0].gameKey, 'lol:MS:2:1');
  assert.equal(sum.perGame[1].gameKey, 'lol:MS:10:1');
  assert.equal(sum.totalPreWindowBlueKills, 1);
  assert.equal(sum.totalPreWindowRedKills, 1);
  assert.equal(sum.complete, false, 'Excluded invalid/reverted games must keep complete=false');

  // All-invalid series yields honest N/A (null totals, never fabricated 0s)
  const allBad = analyzeSeriesPreObjectiveSummary(
    [{ seriesId: 'MS', session: 1, gameId: 'x', valid: false, events: [mkObj(300, 'blue')] }],
    { windowSec: 45, source: 'grid-feed', seriesId: 'MS' }
  );
  assert.equal(allBad.available, false);
  assert.equal(allBad.gamesTotal, 0);
  assert.equal(allBad.excludedInvalidCount, 1);
  assert.equal(allBad.totalPreWindowBlueKills, null);
  assert.match(allBad.reason, /N\/A.*1 invalid\/reverted excluded/i);

  // Duplicate canonical key flagged explicitly without merging silently
  const dupSum = analyzeSeriesPreObjectiveSummary([
    { seriesId: 'DP', session: 1, gameId: '1', gameNumber: 1, valid: true, events: [mkObj(300, 'blue')] },
    { seriesId: 'DP', session: 1, gameId: '1', gameNumber: 1, valid: true, events: [mkObj(360, 'red')] }
  ], { windowSec: 45, source: 'grid-feed', seriesId: 'DP' });
  assert.equal(dupSum.ambiguousCount, 2);
  assert.equal(dupSum.complete, false);
  assert.equal(dupSum.perGame[0].ambiguousKey, true);

  // Printable HTML renders ses.2 before ses.10, canonical gameKeys, exclusion count & zero leaked names
  const ds = buildSyntheticDataset();
  const tA = ds.teams[0], tB = ds.teams[1];
  const html = exportWarRoomHtml({
    teamA: tA, teamB: tB, metricsA: computeTeamMetrics(ds, tA.id), metricsB: computeTeamMetrics(ds, tB.id),
    mc: null, draftSeries: createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: tA.id, redTeamId: tB.id }),
    datasetMode: 'LOCAL GRID DATA', seriesPreObjectiveSummary: sum
  });
  const idxSes2 = html.indexOf('lol:MS:2:1');
  const idxSes10 = html.indexOf('lol:MS:10:1');
  assert.ok(idxSes2 > 0 && idxSes10 > idxSes2, 'HTML report must render ses.2 before ses.10');
  assert.ok(html.includes('G1 (ses.2)') && html.includes('G1 (ses.10)'));
  assert.ok(html.includes('Excluded invalid/reverted: <strong>3</strong>'));
  assert.ok(!html.includes('BAD_INV') && !html.includes('BAD_RB') && !html.includes('BAD_SV') && !html.includes('LEAK_OTHER'));
});

test('Stage 46: G4 2-1 Fearless with PICKS + bans — 3-1 closure (no G5), 2-2 G5 carry-over, preview vs real, undo & export parity', () => {
  const ds = buildSyntheticDataset(202612);
  const tA = ds.teams[0], tB = ds.teams[1];
  const teamsById = new Map(ds.teams.map((t) => [t.id, t]));
  const mA = computeTeamMetrics(ds, tA.id), mB = computeTeamMetrics(ds, tB.id);

  // Helper: build a legal G4 2-1 Hard or Soft Fearless series (30 picks locked in Hard)
  const buildG4 = (mode) => {
    const g4 = simulateFullBo5Script({ teamA: tA, teamB: tB, mode, stopAfter: 3 });
    assert.equal(g4.gameNumber, 4);
    assert.equal(g4.completedGames.length, 3);
    const sc = seriesScore(g4);
    assert.equal(sc.wA, 2);
    assert.equal(sc.wB, 1);
    return g4;
  };
  const nextLegalId = (s) => {
    const rec = getDraftRecommendations(s, teamsById, 12).recs.find((r) => applyDraftAction(structuredClone(s), r.champ.id).ok);
    assert.ok(rec, 'Expected at least one legal recommendation');
    return rec.champ.id;
  };

  // --- Branch A (Hard G4 2-1 -> 3-1, NO G5!) + real pick vs preview + undo/redo ---
  const g4Hard = buildG4('hard');
  const banChamps = [];
  for (let i = 0; i < 6; i++) {
    const cid = nextLegalId(g4Hard);
    banChamps.push(cid);
    assert.equal(applyDraftAction(g4Hard, cid).ok, true);
  }
  // Now at BP1 (step 6 — first PICK of G4!)
  assert.equal(DRAFT_STEPS[g4Hard.current.stepIdx].action, 'pick');
  const poolBeforePick = analyzePoolPressure(g4Hard, tA, null);
  const beforePickBoard = JSON.stringify({ cur: g4Hard.current, histLen: g4Hard.history.length });
  const pickCandidate = nextLegalId(g4Hard);
  const previewClone = structuredClone(g4Hard);
  const previewImpact = evaluatePickPoolImpact(previewClone, tA, pickCandidate);
  assert.equal(applyDraftAction(previewClone, pickCandidate).ok, true);
  assert.equal(JSON.stringify({ cur: g4Hard.current, histLen: g4Hard.history.length }), beforePickBoard, 'Previewing a pick must not mutate real G4 draft');
  assert.equal(previewImpact.afterPickViable <= previewImpact.currentViable, true);

  // Commit real pick, check carry-over rules (pick LOCKED vs ban LEGAL in Hard G5), then undo & redo!
  const carryPickHard = evaluateNextGameCarryover(g4Hard, pickCandidate, 'pick');
  const carryBanHard = evaluateNextGameCarryover(g4Hard, banChamps[0], 'ban');
  assert.equal(carryPickHard.guaranteedStatus, 'locked-both');
  assert.equal(carryBanHard.guaranteedStatus, 'stays-legal');
  assert.equal(applyDraftAction(g4Hard, pickCandidate).ok, true);
  const poolAfterPick = analyzePoolPressure(g4Hard, tA, null);
  assert.ok(poolAfterPick.find((r) => r.role === previewImpact.role).currentViable === previewImpact.afterPickViable, 'Real pick pool delta must match preview delta');
  assert.equal(undoDraftAction(g4Hard), true);
  assert.deepEqual(analyzePoolPressure(g4Hard, tA, null).map((r) => r.currentViable), poolBeforePick.map((r) => r.currentViable), 'Undo must restore exact per-role pool counts');
  assert.equal(redoDraftAction(g4Hard), true);

  // Finish remaining G4 actions (picks + phase-2 bans) cleanly -> clone for 3-1 and 2-2 branches!
  while (g4Hard.current.stepIdx < 20) {
    assert.equal(applyDraftAction(g4Hard, nextLegalId(g4Hard)).ok, true);
  }
  const g4PicksAll = [...g4Hard.current.bluePicks, ...g4Hard.current.redPicks];
  const g4BansAll = [...g4Hard.current.blueBans, ...g4Hard.current.redBans];
  assert.equal(g4PicksAll.length, 10);
  assert.equal(g4BansAll.length, 10);

  // Branch A: Blue wins G4 -> series closes IMMEDIATELY 3-1 (NO G5!)
  const s31 = structuredClone(g4Hard);
  assert.equal(lockGameAndAdvance(s31, 'blue').ok, true);
  const sc31 = seriesScore(s31);
  assert.equal(sc31.wA, 3);
  assert.equal(sc31.wB, 1);
  assert.equal(sc31.over, true);
  assert.equal(s31.completedGames.length, 4);
  assert.equal(s31.gameNumber, 4, 'Closed 3-1 series must stay on G4 and never advance to G5');

  // Branch B: Red wins G4 -> advances to G5 (2-2)! Verify ALL 10 G4 picks are locked while G4 bans remain legal (Hard)
  const s22 = structuredClone(g4Hard);
  assert.equal(lockGameAndAdvance(s22, 'red').ok, true);
  const sc22 = seriesScore(s22);
  assert.equal(sc22.wA, 2);
  assert.equal(sc22.wB, 2);
  assert.equal(sc22.over, false);
  assert.equal(s22.gameNumber, 5);
  assert.equal(s22.completedGames.length, 4);
  for (const p of g4PicksAll) {
    assert.equal(applyDraftAction(structuredClone(s22), p).ok, false, `Hard G5 must lock G4 pick ${p}`);
  }
  const g5BanCheck = g4BansAll.find((b) => !getLockedChampions(s22).has(b));
  assert.ok(g5BanCheck, 'Expected G4 ban not picked in G1-G4 to stay legal in Hard G5');
  assert.equal(applyDraftAction(structuredClone(s22), g5BanCheck).ok, true, `Hard G5 must keep unpicked G4 ban ${g5BanCheck} legal`);

  // Strengthened 3-1 rejection: use g5BanCheck (proven LEGAL in G5 2-2!) and verify exact 'Series complete' reason + bit-exact snapshot invariance!
  const snap31 = JSON.stringify(s31);
  const rejAct31 = applyDraftAction(s31, g5BanCheck);
  assert.equal(rejAct31.ok, false, 'Closed 3-1 series must reject candidate proven legal in G5 2-2');
  assert.match(rejAct31.reason, /Series complete/i);
  const rejLock31 = lockGameAndAdvance(s31, 'red');
  assert.equal(rejLock31.ok, false, 'Closed 3-1 series must reject locking a 5th game');
  assert.match(rejLock31.reason, /Series complete/i);
  assert.equal(JSON.stringify(s31), snap31, 'Rejected action and lock must leave closed 3-1 snapshot bit-exact unchanged');

  const html31 = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: null, draftSeries: s31, datasetMode: 'SYNTHETIC DEMO', teamsById });
  const json31 = JSON.parse(exportDraftJson(s31, tA, tB, [], 'SYNTHETIC DEMO', teamsById));
  assert.equal(json31.score_summary.team_a_wins, 3);
  assert.equal(json31.score_summary.team_b_wins, 1);
  assert.equal(json31.completed_games.length, 4);
  assert.equal(json31.active_game.game_number, 4);
  assert.ok(html31.includes('3–1'));
  const html22 = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: null, draftSeries: s22, datasetMode: 'SYNTHETIC DEMO', teamsById });
  const json22 = JSON.parse(exportDraftJson(s22, tA, tB, [], 'SYNTHETIC DEMO', teamsById));
  assert.equal(json22.score_summary.team_a_wins, 2);
  assert.equal(json22.score_summary.team_b_wins, 2);
  assert.equal(json22.active_game.game_number, 5);
  assert.ok(html22.includes('2–2'));

  // 0-0 fresh Bo5 vs G4 2-1 MC labeling & mismatch rejection in War-Room HTML export
  const mc00 = runFearlessMonteCarlo({ teamA: tA, teamB: tB, iterations: 200, startWinsA: 0, startWinsB: 0, initialLocked: [], seed: 2026 });
  const g4Locks = [...getLockedChampions(g4Hard)];
  const mc21 = runFearlessMonteCarlo({ teamA: tA, teamB: tB, iterations: 200, startWinsA: 2, startWinsB: 1, initialLocked: g4Locks, seed: 2026 });
  assert.equal(mc00.initialLockedCount, 0);
  assert.equal(mc00.calibrated, false);
  assert.equal(mc21.initialLockedCount, 30);
  assert.equal(mc21.calibrated, false);

  const freshBo5 = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: tA.id, redTeamId: tB.id });
  const html00 = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: mc00, draftSeries: freshBo5, datasetMode: 'SYNTHETIC DEMO', teamsById });
  assert.match(html00, /from 0–0 · SE ±.*0 locked · fresh Bo5 baseline · calibrated: false, uncalibrated heuristic/);
  const html21 = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: mc21, draftSeries: g4Hard, datasetMode: 'SYNTHETIC DEMO', teamsById });
  assert.match(html21, /from 2–1 · SE ±.*30 locked · active G4 state · conditional G4–G5 · calibrated: false, uncalibrated heuristic/);
  const htmlMismatch00on21 = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: mc00, draftSeries: g4Hard, datasetMode: 'SYNTHETIC DEMO', teamsById });
  assert.ok(htmlMismatch00on21.includes('incompatible simulation withheld') && htmlMismatch00on21.includes('simulation start score (0–0) does not match active series score (2–1)'));
  const htmlMismatch21on00 = exportWarRoomHtml({ teamA: tA, teamB: tB, metricsA: mA, metricsB: mB, mc: mc21, draftSeries: freshBo5, datasetMode: 'SYNTHETIC DEMO', teamsById });
  assert.ok(htmlMismatch21on00.includes('incompatible simulation withheld') && htmlMismatch21on00.includes('simulation start score (2–1) does not match active series score (0–0)'));

  // --- Soft Fearless G4 2-1 -> G5 2-2 with side swap: Blue G4 pick locked for Blue side ONLY, legal for Red! ---
  const g4Soft = buildG4('soft');
  while (g4Soft.current.stepIdx < 20) assert.equal(applyDraftAction(g4Soft, nextLegalId(g4Soft)).ok, true);
  const blueOnlyPick = g4Soft.current.bluePicks.find((c) => !g4Soft.completedGames.some((g) => g.redPicks.includes(c) || g.bluePicks.includes(c)));
  assert.ok(blueOnlyPick, 'Expected distinct Blue G4 pick in Soft Fearless');
  assert.equal(lockGameAndAdvance(g4Soft, 'red').ok, true);
  assert.equal(g4Soft.gameNumber, 5);
  // Swap sides for G5: tB is now Blue, tA is now Red (Soft Fearless tracks locks by team/side — verify exact engine rule!)
  const blueBeforePick = g4Soft.current.stepIdx;
  const g5BlueLocked = getLockedChampions(g4Soft, 'blue');
  const g5RedLocked = getLockedChampions(g4Soft, 'red');
  assert.equal(g5BlueLocked.has(blueOnlyPick), true, 'Soft G5 must lock tA G4 pick for tA side');
  assert.equal(g5RedLocked.has(blueOnlyPick), false, 'Soft G5 must keep tA G4 pick legal for tB side');
  assert.equal(blueBeforePick, 0);
});

console.log(`\nALL ${passed} COACH WORKFLOW TESTS PASSED`);
