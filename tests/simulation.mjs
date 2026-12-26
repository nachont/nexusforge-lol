/**
 * Monte Carlo Bo5 Fearless Simulation Verification Suite.
 * Covers pool legality, zero repeats/banned/locked picks, reproducibility,
 * already-won series, partial scores, conditional metrics, exhaustion, API, and perf.
 */
import assert from 'node:assert/strict';
import { CHAMPIONS, ROLES } from '../src/data/champions.js';
import { buildSyntheticDataset } from '../src/data/synthetic-league.js';
import { runFearlessMonteCarlo } from '../src/engines/monte-carlo.js';

const ds = buildSyntheticDataset(2026);
const teamA = ds.teams[0];
const teamB = ds.teams[1];

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

test('API preservation & honest experimental heuristic disclaimer', () => {
  const res = runFearlessMonteCarlo({ teamA, teamB, iterations: 500, seed: 2026 });
  for (const k of ['iterations', 'seed', 'elapsedMs', 'modelType', 'disclaimer', 'samplingSePct', 'reachProbPct', 'outcomeCounts', 'teamA', 'teamB', 'winProbCurveA', 'poisonPills', 'integrity']) {
    assert.ok(k in res, `Missing key ${k}`);
  }
  assert.equal(res.modelType, 'experimental-heuristic');
  assert.match(res.disclaimer, /experimental/i);
  assert.equal(res.teamA.seriesWinPct + res.teamB.seriesWinPct, 100);
  assert.equal(res.winProbCurveA.length, 5);
  assert.equal(res.teamA.roles.length, 5);
  assert.equal(res.teamB.roles.length, 5);
});

test('Zero repeated, banned, or Fearless-locked champions (even under heavy exhaustion)', () => {
  const preLocked = CHAMPIONS.slice(0, 42).map((c) => c.id);
  const res = runFearlessMonteCarlo({
    teamA,
    teamB,
    iterations: 300,
    bansPerGame: 10,
    poisonBan: CHAMPIONS[42].id,
    initialLocked: preLocked,
    seed: 101
  });
  assert.equal(res.integrity.duplicatePicks, 0);
  assert.equal(res.integrity.bannedPicks, 0);
  assert.equal(res.integrity.lockedViolations, 0);
  assert.ok(res.integrity.maxPicksInSingleGame <= 10);
});

test('Fallback pick respects bans when comfort pool is completely empty', () => {
  const emptyA = { id: 'ea', name: 'Empty A', tag: 'EA', roster: ROLES.map((role) => ({ role, mains: [] })) };
  const emptyB = { id: 'eb', name: 'Empty B', tag: 'EB', roster: ROLES.map((role) => ({ role, mains: [] })) };
  const forcedBan = CHAMPIONS[0].id;
  const res = runFearlessMonteCarlo({
    teamA: emptyA,
    teamB: emptyB,
    iterations: 200,
    poisonBan: forcedBan,
    bansPerGame: 6,
    seed: 77
  });
  assert.equal(res.integrity.duplicatePicks, 0);
  assert.equal(res.integrity.bannedPicks, 0, 'Fallback picked a banned champion!');
  assert.equal(res.integrity.lockedViolations, 0);
  assert.equal(res.integrity.maxPicksInSingleGame, 10);
});

test('Duplicate mains inside player roster are deduplicated in initialPool', () => {
  const dupA = {
    id: 'da',
    name: 'Dup A',
    tag: 'DA',
    roster: ROLES.map((role, i) => ({ role, mains: i === 0 ? ['KSante', 'KSante', 'Gnar'] : [CHAMPIONS[i + 5].id] }))
  };
  const res = runFearlessMonteCarlo({ teamA: dupA, teamB, iterations: 100, seed: 5 });
  assert.equal(res.teamA.roles.find((r) => r.role === 'TOP').initialPool, 2);
  assert.equal(res.integrity.duplicatePicks, 0);
  assert.equal(res.integrity.bannedPicks, 0);
});

test('Seed reproducibility & seed=0 distinct from default seed=424242', () => {
  const r1 = runFearlessMonteCarlo({ teamA, teamB, iterations: 1000, seed: 2026 });
  const r2 = runFearlessMonteCarlo({ teamA, teamB, iterations: 1000, seed: 2026 });
  assert.deepEqual(r1.outcomeCounts, r2.outcomeCounts);
  assert.deepEqual(r1.winProbCurveA, r2.winProbCurveA);
  assert.equal(r1.samplingSePct, r2.samplingSePct);

  const rZero = runFearlessMonteCarlo({ teamA, teamB, iterations: 2000, seed: 0 });
  const rDef = runFearlessMonteCarlo({ teamA, teamB, iterations: 2000, seed: 424242 });
  assert.notDeepEqual(rZero.outcomeCounts, rDef.outcomeCounts, 'seed=0 must not alias 424242');
});

test('Already-won series (3-0 and 0-3) run zero games & return null conditional metrics', () => {
  const wA = runFearlessMonteCarlo({ teamA, teamB, iterations: 250, startWinsA: 3, startWinsB: 0 });
  assert.equal(wA.alreadyDecided, true);
  assert.equal(wA.teamA.seriesWinPct, 100);
  assert.equal(wA.teamB.seriesWinPct, 0);
  assert.equal(wA.samplingSePct, 0);
  assert.equal(wA.outcomeCounts['3-0'], 250);
  assert.deepEqual(wA.reachedCounts, [0, 0, 0, 0, 0]);
  assert.ok(wA.winProbCurveA.every((c) => c.pct === null && c.reachPct === 0));
  assert.ok(wA.teamA.roles.every((r) => r.collapsePct.every((v) => v === null)));

  const wB = runFearlessMonteCarlo({ teamA, teamB, iterations: 250, startWinsA: 0, startWinsB: 3 });
  assert.equal(wB.alreadyDecided, true);
  assert.equal(wB.teamA.seriesWinPct, 0);
  assert.equal(wB.teamB.seriesWinPct, 100);
  assert.equal(wB.outcomeCounts['0-3'], 250);
  assert.deepEqual(wB.reachedCounts, [0, 0, 0, 0, 0]);
  assert.throws(() => runFearlessMonteCarlo({ teamA, teamB, startWinsA: 3, startWinsB: 3 }), RangeError);
});

test('Partial scores (2-0, 2-1, 1-2, 2-2) enforce valid outcomes & exact game reach', () => {
  const s20 = runFearlessMonteCarlo({ teamA, teamB, iterations: 600, startWinsA: 2, startWinsB: 0, seed: 11 });
  assert.equal(s20.reachedCounts[0], 0);
  assert.equal(s20.reachedCounts[1], 0);
  assert.equal(s20.reachedCounts[2], 600);
  assert.equal(s20.outcomeCounts['1-3'], 0);
  assert.equal(s20.outcomeCounts['0-3'], 0);
  assert.equal(Object.values(s20.outcomeCounts).reduce((a, b) => a + b, 0), 600);

  const s21 = runFearlessMonteCarlo({ teamA, teamB, iterations: 600, startWinsA: 2, startWinsB: 1, seed: 12 });
  assert.deepEqual(s21.reachedCounts.slice(0, 3), [0, 0, 0]);
  assert.equal(s21.reachedCounts[3], 600);
  assert.equal(s21.outcomeCounts['3-0'], 0);
  assert.equal(s21.outcomeCounts['1-3'], 0);
  assert.equal(s21.outcomeCounts['0-3'], 0);

  const s22 = runFearlessMonteCarlo({ teamA, teamB, iterations: 600, startWinsA: 2, startWinsB: 2, seed: 13 });
  assert.deepEqual(s22.reachedCounts, [0, 0, 0, 0, 600]);
  assert.equal(s22.outcomeCounts['3-2'] + s22.outcomeCounts['2-3'], 600);
  assert.ok(s22.winProbCurveA.slice(0, 4).every((c) => c.pct === null));
  assert.ok(typeof s22.winProbCurveA[4].pct === 'number');
});

test('Conditional reach monotonicity & onProgress finishes at 100% for odd iteration count', () => {
  const ticks = [];
  const res = runFearlessMonteCarlo({
    teamA,
    teamB,
    iterations: 155,
    seed: 9,
    onProgress: (p) => ticks.push(p.pct)
  });
  assert.equal(ticks[ticks.length - 1], 100);
  assert.equal(res.reachedCounts[0], 155);
  assert.equal(res.reachedCounts[1], 155);
  assert.equal(res.reachedCounts[2], 155);
  assert.ok(res.reachedCounts[3] <= res.reachedCounts[2]);
  assert.ok(res.reachedCounts[4] <= res.reachedCounts[3]);
  assert.equal(res.integrity.duplicatePicks + res.integrity.bannedPicks + res.integrity.lockedViolations, 0);
});

test('Performance: 2,000 sims well under 1,000ms (prints real timing)', () => {
  const res = runFearlessMonteCarlo({ teamA, teamB, iterations: 2000, seed: 2026 });
  assert.ok(res.elapsedMs < 1000, `Too slow: ${res.elapsedMs}ms`);
  console.log(`PERF: 2000 sims in ${res.elapsedMs}ms | A=${res.teamA.seriesWinPct}% (SE ±${res.samplingSePct}%) | reach=${JSON.stringify(res.reachProbPct)} | outcomes=${JSON.stringify(res.outcomeCounts)}`);
});

test('Total catalog exhaustion never crashes or reuses locked/banned champs', () => {
  const allLocked = CHAMPIONS.map((c) => c.id);
  const res = runFearlessMonteCarlo({ teamA, teamB, iterations: 20, initialLocked: allLocked, seed: 3 });
  assert.equal(res.integrity.duplicatePicks, 0);
  assert.equal(res.integrity.bannedPicks, 0);
  assert.equal(res.integrity.lockedViolations, 0);
  assert.ok(res.integrity.exhaustedSlots > 0);
});

console.log(`\nALL ${passed} MONTE CARLO SIMULATION TESTS PASSED`);
