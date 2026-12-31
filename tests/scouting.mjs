/**
 * Adversarial Scouting Suite for `pair-synergy.js` and `opponent-exploits.js`.
 * Covers missing metrics (`null`/`NaN`/metadata-only), minimum samples, unknown & contradictory
 * outcomes, invalid games, side-bias detection, and backward-compatible API shape.
 */
import assert from 'node:assert/strict';
import { computeTeamMetrics } from '../src/engines/macro-analytics.js';
import { computePairSynergies } from '../src/engines/pair-synergy.js';
import { detectOpponentExploits } from '../src/engines/opponent-exploits.js';
import { exportWarRoomHtml } from '../src/engines/warroom-export.js';
import { createDraftSeries } from '../src/engines/fearless-engine.js';
import { buildSyntheticDataset } from '../src/data/synthetic-league.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

function makeGame({
  id = 'g1', valid = true, blue = 'tA', red = 'tB',
  winnerSide = 'blue', winnerTeamId = undefined,
  gd15 = 500, durationSec = 1700,
  bAdc = 'Varus', bSup = 'Rell', bMid = 'Azir', bJgl = 'Sejuani',
  rAdc = 'Jinx', rSup = 'Braum', rMid = 'Orianna', rJgl = 'Maokai'
} = {}) {
  const wtId = winnerTeamId !== undefined
    ? winnerTeamId
    : (winnerSide === 'blue' ? blue : winnerSide === 'red' ? red : null);
  return {
    gameId: id,
    valid,
    blueTeamId: blue,
    redTeamId: red,
    winnerSide,
    winnerTeamId: wtId,
    gd15,
    durationSec,
    bluePicks: [
      { role: 'ADC', champId: bAdc },
      { role: 'SUP', champId: bSup },
      { role: 'MID', champId: bMid },
      { role: 'JGL', champId: bJgl }
    ],
    redPicks: [
      { role: 'ADC', champId: rAdc },
      { role: 'SUP', champId: rSup },
      { role: 'MID', champId: rMid },
      { role: 'JGL', champId: rJgl }
    ]
  };
}

// --- pair-synergy.js ---
test('pair-synergy handles missing/NaN gd15, unknown/contradictory outcomes & invalid games', () => {
  const ds = {
    games: [
      makeGame({ id: 'g1', winnerSide: null, winnerTeamId: null, gd15: null }),
      makeGame({ id: 'g2', winnerSide: 'blue', winnerTeamId: 'tB', gd15: NaN }), // Contradictory!
      makeGame({ id: 'g3', winnerSide: 'red', winnerTeamId: 'tB', gd15: Infinity }), // Non-finite gd15
      makeGame({ id: 'g4', valid: false, winnerSide: 'blue', winnerTeamId: 'tA', gd15: 9999 }) // Invalid!
    ]
  };
  const syn = computePairSynergies(ds, 'tA');
  assert.equal(syn.botDuos.length, 1);
  const duo = syn.botDuos[0];
  assert.equal(duo.games, 3); // g4 invalid excluded
  assert.equal(duo.decided, 1); // only g3 valid non-contradictory
  assert.equal(duo.unknownOutcomes, 2); // g1 null + g2 contradictory
  assert.equal(duo.winRate, 0);
  assert.equal(duo.avgGd15, null, 'Missing/NaN/Infinity gd15 must yield null, never 0 or NaN');
  assert.equal(duo.gd15SampleSize, 0);
  assert.ok(duo.adjWinRate > 0 && duo.adjWinRate < 100);
});

test('pair-synergy flags severe side bias & respects custom minGames option', () => {
  const ds = {
    games: [
      makeGame({ id: 'g1', blue: 'tA', red: 'tB', winnerSide: 'blue' }),
      makeGame({ id: 'g2', blue: 'tA', red: 'tB', winnerSide: 'blue' }),
      makeGame({ id: 'g3', blue: 'tA', red: 'tB', winnerSide: 'blue' }),
      makeGame({ id: 'g4', blue: 'tA', red: 'tB', winnerSide: 'blue' }),
      makeGame({ id: 'g5', blue: 'tB', red: 'tA', winnerSide: 'blue', rAdc: 'KaiSa', rSup: 'Nautilus' })
    ]
  };
  const synDefault = computePairSynergies(ds, 'tA');
  const vr = synDefault.botDuos.find((d) => d.pair.includes('Varus'));
  assert.equal(vr.blueGames, 4);
  assert.equal(vr.redGames, 0);
  assert.equal(vr.dominantSide, 'blue');
  assert.equal(vr.sideBiasFlag, true);

  const synStrict = computePairSynergies(ds, 'tA', { minGames: 5 });
  assert.equal(synStrict.botDuos.length, 0);
});

test('pair-synergy skips malformed picks and derives side from winnerTeamId when winnerSide null', () => {
  const ds = {
    games: [
      { gameId: 'm1', valid: true, blueTeamId: 'tA', redTeamId: 'tB', winnerSide: null, winnerTeamId: 'tA', gd15: 200, bluePicks: [null, { role: 'ADC', champId: 'Varus' }, { role: 'SUP', champId: 'Rell' }, { role: 'ADC', champId: 'Jinx' }], redPicks: [] },
      { gameId: 'm2', valid: true, blueTeamId: 'tA', redTeamId: 'tB', winnerSide: null, winnerTeamId: 'tA', gd15: 400, bluePicks: [{ role: 'ADC', champId: 'Varus' }, { role: 'SUP', champId: 'Rell' }], redPicks: [] }
    ]
  };
  const syn = computePairSynergies(ds, 'tA');
  assert.equal(syn.botDuos.length, 1);
  assert.equal(syn.botDuos[0].pair, 'Varus + Rell');
  assert.equal(syn.botDuos[0].winRate, 100);
  assert.equal(syn.botDuos[0].avgGd15, 300);
});

// --- opponent-exploits.js ---
test('opponent-exploits suppresses SIDE_GAP and TEMPO_CLIFF on tiny / skewed samples', () => {
  const tiny = {
    games: [
      makeGame({ id: 't1', blue: 'tA', red: 'tB', winnerSide: 'blue', durationSec: 1500 }),
      makeGame({ id: 't2', blue: 'tB', red: 'tA', winnerSide: 'blue', durationSec: 2100 })
    ]
  };
  const m = computeTeamMetrics(tiny, 'tA');
  const ex = detectOpponentExploits(tiny, 'tA', m);
  assert.equal(ex.some((e) => e.tag === 'SIDE_GAP'), false, 'Tiny 1B/1R sample must NOT trigger SIDE_GAP!');
  assert.equal(ex.some((e) => e.tag === 'TEMPO_CLIFF'), false, 'Tiny 1/1 duration split must NOT trigger TEMPO_CLIFF!');

  // 5 short games + 1 long game (old code allowed this because total was 6!)
  const skewedDur = {
    games: [
      makeGame({ id: 's1', blue: 'tA', red: 'tB', winnerSide: 'blue', durationSec: 1500 }),
      makeGame({ id: 's2', blue: 'tA', red: 'tB', winnerSide: 'blue', durationSec: 1500 }),
      makeGame({ id: 's3', blue: 'tA', red: 'tB', winnerSide: 'blue', durationSec: 1500 }),
      makeGame({ id: 's4', blue: 'tA', red: 'tB', winnerSide: 'blue', durationSec: 1500 }),
      makeGame({ id: 's5', blue: 'tA', red: 'tB', winnerSide: 'blue', durationSec: 1500 }),
      makeGame({ id: 'l1', blue: 'tB', red: 'tA', winnerSide: 'blue', durationSec: 2200 })
    ]
  };
  const exSkew = detectOpponentExploits(skewedDur, 'tA', computeTeamMetrics(skewedDur, 'tA'));
  assert.equal(exSkew.some((e) => e.tag === 'TEMPO_CLIFF'), false, '5-vs-1 duration split must NOT trigger TEMPO_CLIFF!');
  assert.equal(exSkew.some((e) => e.tag === 'SIDE_GAP'), false, '5B-vs-1R must NOT trigger SIDE_GAP!');
});

test('opponent-exploits suppresses objective alerts below min sample & handles missing/contradictory data', () => {
  const ds = {
    games: [
      makeGame({ id: 'o1', winnerSide: 'blue', winnerTeamId: 'tB', gd15: null, durationSec: NaN }), // contradictory!
      makeGame({ id: 'o2', winnerSide: null, winnerTeamId: null, gd15: null, durationSec: -10 }),
      makeGame({ id: 'o3', valid: false, winnerSide: 'blue', durationSec: 1500 })
    ]
  };
  const fakeLowSampleMetrics = {
    blueWr: 100, redWr: 0, decidedGames: 2, effectiveN: 2,
    firstGrubPct: 0, firstDrakePct: 0, baronConvPct: 0,
    provenance: {
      firstGrub: { available: true, sampleSize: 2 },
      firstDrake: { available: true, sampleSize: 1 },
      baronConv: { available: true, sampleSize: 1 }
    },
    topPicks: [{ name: 'Azir', games: 2, adjWinRate: 55, effectiveN: 2, confidence: 'Very Low' }]
  };
  const ex = detectOpponentExploits(ds, 'tA', fakeLowSampleMetrics);
  assert.equal(ex.length, 0, `Expected 0 alerts on insufficient/invalid sample, got ${ex.map((x) => x.tag).join(',')}`);
});

test('opponent-exploits surfaces legitimate SIDE_GAP, TEMPO_CLIFF, objectives & sideConfounded caveat', () => {
  const games = [
    // 6 Blue wins (short), 3 Red losses (long) -> sideConfounded (6B vs 3R = 0.33? add 2 more Blue -> 8B vs 3R = 0.45!)
    ...Array.from({ length: 8 }, (_, i) => makeGame({ id: `b${i}`, blue: 'tA', red: 'tB', winnerSide: 'blue', durationSec: 1550 })),
    ...Array.from({ length: 3 }, (_, i) => makeGame({ id: `r${i}`, blue: 'tB', red: 'tA', winnerSide: 'blue', durationSec: 2150 }))
  ];
  const ds = { games };
  const metrics = {
    ...computeTeamMetrics(ds, 'tA'),
    firstGrubPct: 25,
    firstDrakePct: 30,
    baronConvPct: 40,
    provenance: {
      firstGrub: { available: true, sampleSize: 8 },
      firstDrake: { available: true, sampleSize: 8 },
      baronConv: { available: true, sampleSize: 5 }
    }
  };
  const ex = detectOpponentExploits(ds, 'tA', metrics);
  const tags = ex.map((e) => e.tag);
  assert.ok(tags.includes('SIDE_GAP'));
  assert.ok(tags.includes('TEMPO_CLIFF'));
  assert.ok(tags.includes('EARLY_OBJECTIVE'));
  assert.ok(tags.includes('BOT_TEMPO'));
  assert.ok(tags.includes('CLOSING'));
  const sideGap = ex.find((e) => e.tag === 'SIDE_GAP');
  assert.equal(sideGap.sampleSize, 3, 'Confidence N must use min(blue, red), not combined 11');
  assert.equal(sideGap.confidence, 'Low');
  assert.equal(sideGap.sideBalance.sideConfounded, true);
  assert.ok(sideGap.caveat.includes('imbalance'));
});

test('opponent-exploits ignores unavailable telemetry cleanly (metadata-only mode)', () => {
  const ds = { games: Array.from({ length: 10 }, (_, i) => makeGame({ id: `m${i}`, blue: i % 2 ? 'tA' : 'tB', red: i % 2 ? 'tB' : 'tA', winnerSide: 'blue', gd15: null, durationSec: null })) };
  const m = computeTeamMetrics(ds, 'tA');
  const ex = detectOpponentExploits(ds, 'tA', m);
  assert.equal(ex.some((e) => e.tag === 'EARLY_OBJECTIVE' || e.tag === 'BOT_TEMPO' || e.tag === 'CLOSING' || e.tag === 'TEMPO_CLIFF'), false);
});

test('opponent-exploits selects true max-games anchor even if topPicks is unsorted', () => {
  const ds = { games: Array.from({ length: 8 }, (_, i) => makeGame({ id: `u${i}`, blue: i % 2 ? 'tA' : 'tB', red: i % 2 ? 'tB' : 'tA', winnerSide: 'blue' })) };
  const m = {
    ...computeTeamMetrics(ds, 'tA'),
    topPicks: [
      { name: 'LowChamp', games: 1, adjWinRate: 50, effectiveN: 1, confidence: 'Very Low' },
      { name: 'AnchorChamp', games: 6, adjWinRate: 62.5, effectiveN: 6, confidence: 'Low' }
    ]
  };
  const ex = detectOpponentExploits(ds, 'tA', m);
  const pinch = ex.find((e) => e.tag === 'POOL_PINCH');
  assert.ok(pinch && pinch.title.includes('AnchorChamp'));
});

test('Per-objective denominators match across macro-analytics, exploits & War-Room HTML export (no kill-only 0%)', () => {
  const mkEvt = (type, side, sec) => ({ type, side, sec, detail: type });
  const ds = {
    source: 'grid-feed',
    games: [
      { ...makeGame({ id: 'g1', winnerSide: 'blue', durationSec: 1800 }), events: [mkEvt('player-killed-player', 'blue', 120), mkEvt('player-completed-slayDragon', 'blue', 360), mkEvt('player-completed-slayBaron', 'blue', 1320), mkEvt('player-completed-slayBaron', 'blue', 1650)] },
      { ...makeGame({ id: 'g2', winnerSide: 'red', durationSec: 1850 }), events: [mkEvt('player-killed-player', 'red', 140), mkEvt('player-completed-slayDragon', 'red', 400)] },
      { ...makeGame({ id: 'g3', winnerSide: 'blue', durationSec: 1700 }), events: [mkEvt('player-killed-player', 'blue', 90)] }, // kill-only!
      { ...makeGame({ id: 'g4', winnerSide: null, winnerTeamId: null, durationSec: 1750 }), events: [mkEvt('player-killed-player', 'red', 110)] } // undecided + kill-only!
    ]
  };
  const mA = computeTeamMetrics(ds, 'tA');
  const mB = computeTeamMetrics(ds, 'tB');
  assert.equal(mA.games, 4);
  assert.equal(mA.decidedGames, 3);
  assert.equal(mA.unknownOutcomes, 1);
  assert.equal(mA.provenance.firstDrake.sampleSize, 2, 'Kill-only games must NOT dilute First Drake denominator');
  assert.equal(mA.firstDrakePct, 50);
  assert.equal(mA.provenance.firstGrub.available, false);
  assert.equal(mA.firstGrubPct, null, 'Zero VoidGrub games must yield null, never 0%');
  assert.equal(mA.provenance.firstHerald.available, false);
  assert.equal(mA.provenance.firstTower.available, false);
  assert.equal(mA.provenance.baronConv.sampleSize, 1, 'Two Barons in 1 game count as 1 Baron game');
  assert.equal(mA.baronConvPct, 100);

  const html = exportWarRoomHtml({
    teamA: { id: 'tA', tag: 'TA', name: 'Team A' },
    teamB: { id: 'tB', tag: 'TB', name: 'Team B' },
    metricsA: mA, metricsB: mB, mc: null,
    draftSeries: createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'tA', redTeamId: 'tB' }),
    datasetMode: 'LOCAL GRID DATA'
  });
  assert.ok(html.includes('Games: 4 (decided n=3) · Blue: 67% (n=3) · Red: N/A (n=0)'));
  assert.ok(html.includes('First Drake: 50% (n=2) · Baron Conv: 100% (n=1g)'));
});

test('Contextual evidenceLink: same gameId across sessions, ambiguous bare IDs, reverted & untimed games', () => {
  // 1) Same gameId='1' across session 1 and session 2 -> composite gameKey disambiguates cleanly!
  const multiSesGames = [
    ...Array.from({ length: 4 }, (_, i) => ({
      ...makeGame({ id: '1', blue: i % 2 ? 'tA' : 'tB', red: i % 2 ? 'tB' : 'tA', winnerSide: 'blue', durationSec: 1800 }),
      seriesId: 'S1', session: i + 1, gameKey: `lol:S1:${i + 1}:1`, gameNumber: 1,
      events: [{ type: 'player-completed-slayVoidGrub', side: i % 2 ? 'red' : 'blue', sec: 360 + i * 10, detail: 'Grub' }] // tA loses all 4 first grubs
    }))
  ];
  const mMulti = computeTeamMetrics({ games: multiSesGames }, 'tA');
  const exMulti = detectOpponentExploits({ games: multiSesGames }, 'tA', mMulti);
  const grubEx = exMulti.find((e) => e.tag === 'EARLY_OBJECTIVE');
  assert.ok(grubEx && grubEx.evidenceLink.available === true);
  assert.equal(grubEx.evidenceLink.gameKey, 'lol:S1:1:1');
  assert.equal(grubEx.evidenceLink.session, 1);
  assert.equal(grubEx.evidenceLink.objectiveClock, '06:00');
  assert.equal(grubEx.evidenceLink.windowStartSec, 315);
  assert.deepEqual(grubEx.evidenceLink.coverage, { timed: 1, total: 1, complete: true });
  assert.match(grubEx.evidenceLink.disclaimer, /does not establish causality/i);
  assert.equal(grubEx.evidenceLink.matchingGameKeys.length, 4);

  // 2) Duplicate bare gameId without session/gameKey -> ambiguous, available=false (no jump!)
  const ambigGames = Array.from({ length: 4 }, (_, i) => ({
    ...makeGame({ id: 'DUP', blue: i % 2 ? 'tA' : 'tB', red: i % 2 ? 'tB' : 'tA', winnerSide: 'blue', durationSec: 1800 }),
    events: [{ type: 'player-completed-slayVoidGrub', side: i % 2 ? 'red' : 'blue', sec: 360, detail: 'Grub' }]
  }));
  const exAmbig = detectOpponentExploits({ games: ambigGames }, 'tA', computeTeamMetrics({ games: ambigGames }, 'tA'));
  const ambigGrub = exAmbig.find((e) => e.tag === 'EARLY_OBJECTIVE');
  assert.equal(ambigGrub.evidenceLink.available, false);
  assert.equal(ambigGrub.evidenceLink.ambiguous, true);
  assert.match(ambigGrub.evidenceLink.reason, /Ambiguous/i);

  // 3) Untimed objective event -> available=true for game inspection, clock=null & coverage.complete=false
  const untimedGames = Array.from({ length: 4 }, (_, i) => ({
    ...makeGame({ id: `u${i}`, blue: i % 2 ? 'tA' : 'tB', red: i % 2 ? 'tB' : 'tA', winnerSide: 'blue', durationSec: null }),
    seriesId: 'SU', session: 1, gameKey: `lol:SU:1:u${i}`, gameNumber: i + 1,
    events: [{ type: 'player-completed-slayVoidGrub', side: i % 2 ? 'red' : 'blue', sec: null, detail: 'Grub' }]
  }));
  const exUnt = detectOpponentExploits({ games: untimedGames }, 'tA', computeTeamMetrics({ games: untimedGames }, 'tA'));
  const untGrub = exUnt.find((e) => e.tag === 'EARLY_OBJECTIVE');
  assert.equal(untGrub.evidenceLink.available, true);
  assert.equal(untGrub.evidenceLink.objectiveClock, null);
  assert.equal(untGrub.evidenceLink.windowStartSec, null);
  assert.equal(untGrub.evidenceLink.coverage.complete, false);

  // 4) Reverted games (rolledBack: true) are excluded from matching/jumping
  const rbGames = [
    ...Array.from({ length: 3 }, (_, i) => ({
      ...makeGame({ id: `rb${i}`, blue: 'tA', red: 'tB', winnerSide: 'red', durationSec: 1800 }),
      rolledBack: true, seriesId: 'SR', session: 1, gameKey: `lol:SR:1:rb${i}`,
      events: [{ type: 'player-completed-slayVoidGrub', side: 'red', sec: 360, detail: 'Grub' }]
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      ...makeGame({ id: `ok${i}`, blue: 'tA', red: 'tB', winnerSide: 'blue', durationSec: 1800 }),
      seriesId: 'SR', session: 1, gameKey: `lol:SR:1:ok${i}`, gameNumber: i + 1,
      events: [{ type: 'player-completed-slayVoidGrub', side: 'red', sec: 380, detail: 'Grub' }]
    }))
  ];
  const exRb = detectOpponentExploits({ games: rbGames }, 'tA', computeTeamMetrics({ games: rbGames }, 'tA'));
  const rbGrub = exRb.find((e) => e.tag === 'EARLY_OBJECTIVE');
  assert.equal(rbGrub.evidenceLink.gameKey, 'lol:SR:1:ok0', 'Must never link to rolled-back game');
});

test('CAX (syn-crx) evidence audit: First Drake vs post-30m TEMPO_CLIFF, all 6 tags & CVG absent signals', () => {
  const ds = buildSyntheticDataset(202612);
  const cax = ds.teams.find((t) => t.tag === 'CAX');
  assert.ok(cax, 'Expected CAX team');
  const caxEx = detectOpponentExploits(ds, cax.id, computeTeamMetrics(ds, cax.id));
  const drakeEx = caxEx.find((e) => e.tag === 'BOT_TEMPO');
  const tempoEx = caxEx.find((e) => e.tag === 'TEMPO_CLIFF');
  assert.ok(drakeEx && tempoEx, 'Expected BOT_TEMPO and TEMPO_CLIFF for CAX');

  // 1) BOT_TEMPO verifies exact chronologically first Drake taken by opponent (g-4, BLUE vs CAX RED, 05:40)
  assert.equal(drakeEx.evidenceLink.gameKey, 'lol:900101:1:g-4');
  assert.equal(drakeEx.evidenceLink.side, 'red');
  assert.equal(drakeEx.evidenceLink.objectiveSide, 'blue');
  assert.notEqual(drakeEx.evidenceLink.objectiveSide, drakeEx.evidenceLink.side);
  assert.match(drakeEx.evidenceLink.objectiveEventType, /slay.*(Drake|Dragon)/i);
  assert.equal(drakeEx.evidenceLink.objectiveType, 'First Drake (opponent)');
  assert.equal(drakeEx.evidenceLink.objectiveClock, '05:40');
  assert.equal(drakeEx.evidenceLink.windowStartSec, 295);
  assert.equal(drakeEx.evidenceLink.outcome, 'LOSS');

  // 2) TEMPO_CLIFF (post-30 min) MUST NOT jump to g-4 @05:40 Drake; links to g-17 late-game Baron (>=30m illustration)
  assert.notEqual(tempoEx.evidenceLink.gameKey, 'lol:900101:1:g-4', 'TEMPO_CLIFF >=30m must never link to g-4 early Drake');
  assert.notEqual(tempoEx.evidenceLink.objectiveClock, '05:40', 'TEMPO_CLIFF >=30m must never jump to 05:40');
  const g17Fixture = ds.games.find((g) => g.gameId === 'g-17');
  assert.ok(g17Fixture, 'Expected g-17 fixture');
  assert.equal(g17Fixture.seriesId, '900105');
  assert.equal(tempoEx.evidenceLink.gameKey, `lol:${g17Fixture.seriesId}:${g17Fixture.session}:${g17Fixture.gameId}`);
  assert.equal(tempoEx.evidenceLink.gameKey, 'lol:900105:1:g-17');
  assert.equal(tempoEx.evidenceLink.outcome, 'LOSS');
  assert.equal(tempoEx.evidenceLink.durationSec, 2130);
  assert.equal(tempoEx.evidenceLink.durationClock, '35:30');
  assert.ok(tempoEx.evidenceLink.objectiveSec >= 1800, 'Illustration event for >=30m must occur at >=1800s');
  assert.equal(tempoEx.evidenceLink.objectiveEventType, 'player-completed-slayBaron');
  assert.equal(tempoEx.evidenceLink.objectiveClock, '30:27');
  assert.equal(tempoEx.evidenceLink.windowStartSec, 1782);
  assert.equal(tempoEx.evidenceLink.objectiveIllustration, true);
  assert.match(tempoEx.evidenceLink.disclaimer, /does not establish causality/i);
  assert.equal(tempoEx.evidenceLink.cohorts.kind, 'duration');
  assert.equal(tempoEx.evidenceLink.cohorts.shortTotal, 9);
  assert.equal(tempoEx.evidenceLink.cohorts.longTotal, 20);
  assert.equal(tempoEx.evidenceLink.cohorts.shortWr, 56);
  assert.equal(tempoEx.evidenceLink.cohorts.longWr, 40);

  // 3) Audit ALL 6 teams in default synthetic dataset: zero bogus early-dragon jumps on aggregate/cohort signals!
  for (const t of ds.teams) {
    const exList = detectOpponentExploits(ds, t.id, computeTeamMetrics(ds, t.id));
    for (const ex of exList) {
      const lnk = ex.evidenceLink;
      if (ex.tag === 'SIDE_GAP' || ex.tag === 'POOL_PINCH') {
        assert.equal(lnk.objectiveSec, null, `${t.tag} ${ex.tag} must not highlight an arbitrary objective`);
        assert.equal(lnk.windowStartSec, null);
        assert.equal(lnk.objectiveClock, null);
      } else if (ex.tag === 'TEMPO_CLIFF') {
        if (lnk.cohorts.weakBucket === 'short') {
          assert.equal(lnk.objectiveSec, null, `${t.tag} pre-30m TEMPO_CLIFF must not jump to an early dragon`);
        } else if (lnk.objectiveSec !== null) {
          assert.ok(lnk.objectiveSec >= 1800, `${t.tag} post-30m TEMPO_CLIFF event must be >=1800s`);
        }
      } else if (ex.tag === 'BOT_TEMPO' || ex.tag === 'EARLY_OBJECTIVE') {
        assert.notEqual(lnk.objectiveSide, lnk.side, `${t.tag} ${ex.tag} must verify opponent secured the first objective`);
      } else if (ex.tag === 'CLOSING') {
        assert.equal(lnk.objectiveSide, lnk.side, `${t.tag} CLOSING must verify team took Baron`);
        assert.equal(lnk.outcome, 'LOSS');
      }
    }
  }

  // 4) Default absent signals: CVG produces 0 exploits (never forces findings)
  const cvg = ds.teams.find((t) => t.tag === 'CVG');
  assert.ok(cvg, 'Expected CVG team');
  assert.deepEqual(detectOpponentExploits(ds, cvg.id, computeTeamMetrics(ds, cvg.id)), []);
});

test('TEMPO_CLIFF >=30m without late objectives never jumps to early Drake; unsorted/2nd Drake & CLOSING strictness', () => {
  // 1) >=30m losses with ONLY early 05:40 drake + late kills -> objectiveSec MUST be null!
  const noLateObjGames = [
    ...Array.from({ length: 3 }, (_, i) => ({
      ...makeGame({ id: `s${i}`, blue: 'tA', red: 'tB', winnerSide: 'blue', durationSec: 1500 }),
      seriesId: 'NL', session: 1, gameKey: `lol:NL:1:s${i}`, gameNumber: i + 1,
      events: [{ type: 'player-completed-slayDragon', side: 'blue', sec: 340 }]
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      ...makeGame({ id: `l${i}`, blue: 'tA', red: 'tB', winnerSide: 'red', durationSec: 2100 }),
      seriesId: 'NL', session: 1, gameKey: `lol:NL:1:l${i}`, gameNumber: i + 4,
      events: [
        { type: 'player-completed-slayDragon', side: 'red', sec: 340 },
        { type: 'player-killed-player', side: 'red', sec: 1950 }
      ]
    }))
  ];
  const exNoLate = detectOpponentExploits({ games: noLateObjGames }, 'tA', computeTeamMetrics({ games: noLateObjGames }, 'tA'));
  const tcNoLate = exNoLate.find((e) => e.tag === 'TEMPO_CLIFF');
  assert.ok(tcNoLate && tcNoLate.evidenceLink.available === true);
  assert.equal(tcNoLate.evidenceLink.objectiveSec, null, 'Must never jump to 05:40 dragon when no >=30m objective exists');
  assert.equal(tcNoLate.evidenceLink.windowStartSec, null);
  assert.equal(tcNoLate.evidenceLink.objectiveClock, null);
  assert.equal(tcNoLate.evidenceLink.outcome, 'LOSS');
  assert.equal(tcNoLate.evidenceLink.durationClock, '35:00');
  assert.deepEqual(
    { s: tcNoLate.evidenceLink.cohorts.shortWins, st: tcNoLate.evidenceLink.cohorts.shortTotal, l: tcNoLate.evidenceLink.cohorts.longWins, lt: tcNoLate.evidenceLink.cohorts.longTotal },
    { s: 3, st: 3, l: 0, lt: 3 }
  );
  assert.match(tcNoLate.evidenceLink.reason, /no early-game jump/i);

  // 2) Unsorted events & allied 1st drake + opponent 2nd drake: never report 2nd drake as "First Drake"!
  const drakeOrderGames = [
    // g0: tA secures 1st drake @340 (listed SECOND in array!), tB takes 2nd drake @680 (listed FIRST!)
    {
      ...makeGame({ id: 'd0', blue: 'tA', red: 'tB', winnerSide: 'blue', durationSec: 1800 }),
      seriesId: 'DO', session: 1, gameKey: 'lol:DO:1:d0', gameNumber: 1,
      events: [
        { type: 'player-completed-slayDragon', side: 'red', sec: 680 },
        { type: 'player-completed-slayDragon', side: 'blue', sec: 340 }
      ]
    },
    // g1..g3: tB legitimately takes 1st drake @350, tA takes 2nd @700
    ...Array.from({ length: 3 }, (_, i) => ({
      ...makeGame({ id: `d${i + 1}`, blue: 'tA', red: 'tB', winnerSide: 'red', durationSec: 1800 }),
      seriesId: 'DO', session: 1, gameKey: `lol:DO:1:d${i + 1}`, gameNumber: i + 2,
      events: [
        { type: 'player-completed-slayDragon', side: 'blue', sec: 700 },
        { type: 'player-completed-slayDragon', side: 'red', sec: 350 + i * 5 }
      ]
    }))
  ];
  const mDO = computeTeamMetrics({ games: drakeOrderGames }, 'tA');
  assert.equal(mDO.firstDrakePct, 25, 'Chronological sort must credit tA with 1/4 first drakes even when unsorted');
  const exDO = detectOpponentExploits({ games: drakeOrderGames }, 'tA', mDO);
  const btDO = exDO.find((e) => e.tag === 'BOT_TEMPO');
  assert.ok(btDO);
  assert.equal(btDO.evidenceLink.gameKey, 'lol:DO:1:d1', 'Must skip d0 where tA secured 1st drake (even though opp took 2nd)');
  assert.equal(btDO.evidenceLink.objectiveSec, 350);
  assert.equal(btDO.evidenceLink.objectiveSide, 'red');

  // 3) CLOSING links strictly to a lost Baron game taken by teamId (never a Baron win)
  const baronGames = [
    {
      ...makeGame({ id: 'bw', blue: 'tA', red: 'tB', winnerSide: 'blue', durationSec: 1900 }),
      seriesId: 'BR', session: 1, gameKey: 'lol:BR:1:bw', gameNumber: 1, ageDays: 5,
      events: [{ type: 'player-completed-slayBaron', side: 'blue', sec: 1300 }]
    },
    ...Array.from({ length: 2 }, (_, i) => ({
      ...makeGame({ id: `bl${i}`, blue: 'tA', red: 'tB', winnerSide: 'red', durationSec: 2100 }),
      seriesId: 'BR', session: 1, gameKey: `lol:BR:1:bl${i}`, gameNumber: i + 2, ageDays: 2,
      events: [
        { type: 'player-completed-slayBaron', side: 'red', sec: 1250 },
        { type: 'player-completed-slayBaron', side: 'blue', sec: 1560 + i * 10 }
      ]
    }))
  ];
  const exBR = detectOpponentExploits({ games: baronGames }, 'tA', computeTeamMetrics({ games: baronGames }, 'tA'));
  const closeEx = exBR.find((e) => e.tag === 'CLOSING');
  assert.ok(closeEx);
  assert.equal(closeEx.evidenceLink.gameKey, 'lol:BR:1:bl0');
  assert.equal(closeEx.evidenceLink.outcome, 'LOSS');
  assert.equal(closeEx.evidenceLink.objectiveSide, 'blue');
  assert.equal(closeEx.evidenceLink.objectiveSec, 1560);
});

console.log(`\nALL ${passed} SCOUTING (SYNERGY + EXPLOITS) TESTS PASSED`);
