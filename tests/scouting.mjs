/**
 * Adversarial Scouting Suite for `pair-synergy.js` and `opponent-exploits.js`.
 * Covers missing metrics (`null`/`NaN`/metadata-only), minimum samples, unknown & contradictory
 * outcomes, invalid games, side-bias detection, and backward-compatible API shape.
 */
import assert from 'node:assert/strict';
import { computeTeamMetrics } from '../src/engines/macro-analytics.js';
import { computePairSynergies } from '../src/engines/pair-synergy.js';
import { detectOpponentExploits } from '../src/engines/opponent-exploits.js';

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

console.log(`\nALL ${passed} SCOUTING (SYNERGY + EXPLOITS) TESTS PASSED`);
