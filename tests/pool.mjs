/**
 * Adversarial & Invariant Test Suite for Exact Bipartite Role Matching & Pool Pressure (v6).
 * Proves:
 *  - ZERO double-counting of flex champions across roles.
 *  - Exact Kuhn augmenting-path matching strictly beats greedy assignment on adversarial graphs.
 *  - Side-aware Soft Fearless lockout resolution (does NOT wrongly lock opponent picks).
 *  - Explicit heuristic assumption provenance (Standard=0 burn, never falsely marked empiricallyValidated).
 *  - Duplicate player mains never inflate comfort depth.
 *  - Full backward-compatible API for `analyzePoolPressure` and `evaluatePickPoolImpact`.
 */
import assert from 'node:assert/strict';
import { CHAMPIONS, ROLES } from '../src/data/champions.js';
import { buildSyntheticDataset } from '../src/data/synthetic-league.js';
import { createDraftSeries, applyDraftAction, lockGameAndAdvance } from '../src/engines/fearless-engine.js';
import {
  DEFAULT_DEPLETION_ASSUMPTIONS,
  solveExactRoleCoverage,
  maxSingleRosterMatching,
  analyzePoolPressure,
  evaluatePickPoolImpact
} from '../src/engines/pool-pressure.js';

/**
 * Naive greedy matcher (baseline intentionally WITHOUT augmenting-path reassignment)
 * used ONLY inside this test to confirm our adversarial fixtures genuinely defeat greedy!
 */
function naiveGreedyMatch(champs, roles) {
  const used = new Set();
  for (const ch of champs) {
    for (const r of ch.roles) {
      if (roles.includes(r) && !used.has(r)) {
        used.add(r);
        break;
      }
    }
  }
  return used.size;
}

const ds = buildSyntheticDataset(2026);
const teamA = ds.teams[0];
const teamB = ds.teams[1];

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

test('Adversarial graph #1: exact Kuhn beats naive greedy on single-roster flex trap', () => {
  const roles = ['TOP', 'JGL', 'MID', 'ADC'];
  // Greedy assigns F1->TOP, F2->JGL, F3->MID, then F4 has no free role (only TOP/JGL/MID)...
  // Optimal reassigns F1->TOP, F2->JGL, F3->ADC, F4->MID = 4/4!
  const champs = [
    { id: 'F1', roles: ['TOP', 'JGL'] },
    { id: 'F2', roles: ['JGL', 'MID'] },
    { id: 'F3', roles: ['MID', 'ADC'] },
    { id: 'F4', roles: ['TOP'] }
  ];
  // Put F4 last so naive order traps TOP first on F1!
  assert.equal(naiveGreedyMatch(champs, roles), 3, 'Fixture must trap naive greedy at 3');
  const exact = maxSingleRosterMatching(champs, roles);
  assert.equal(exact.size, 4, `Expected exact 4/4, got ${exact.size}`);
  assert.equal(exact.complete, true);
  assert.equal(new Set(Object.values(exact.assignment)).size, 4, 'Duplicate champion assigned!');
  for (const [role, cid] of Object.entries(exact.assignment)) {
    const ch = champs.find((c) => c.id === cid);
    assert.ok(ch.roles.includes(role), `Illegal role assignment ${cid} -> ${role}`);
  }
});

test('Adversarial graph #2: min-bucket/degree-sorted greedy trap beaten by augmenting-path capacity matching', () => {
  const roles = ['TOP', 'JGL', 'MID'];
  // 6 champions -> mathematically 2 full distinct rosters exist!
  // Check: TOP={A1, A2, B1}, JGL={A1, C1}, MID={B1, C2, C3}
  // Exact 2-roster solution:
  //   R1: TOP<-A2, JGL<-A1, MID<-C2
  //   R2: TOP<-B1, JGL<-C1, MID<-C3
  const champs = [
    { id: 'A1', roles: ['TOP', 'JGL'] },
    { id: 'A2', roles: ['TOP'] },
    { id: 'B1', roles: ['TOP', 'MID'] },
    { id: 'C1', roles: ['JGL'] },
    { id: 'C2', roles: ['MID'] },
    { id: 'C3', roles: ['MID'] }
  ];
  const cov = solveExactRoleCoverage(champs, roles);
  assert.equal(cov.exactFullRosters, 2, `Expected 2 full rosters, got ${cov.exactFullRosters}`);
  assert.equal(cov.totalAssigned, 6);
  assert.equal(cov.uniqueAssignedValid, true);
  assert.equal(cov.allEligibleValid, true);
});

test('Adversarial graph #3: Hall bottleneck blocks impossible 2nd roster without double-counting flex', () => {
  const roles = ['TOP', 'JGL', 'MID'];
  // 4 flex champs all restricted to {TOP, JGL}; only 1 champ plays MID!
  // Naive per-role count would look like TOP:4, JGL:4, MID:1 (sum=9!).
  // Exact bipartite matching MUST report totalAssigned=5 and exactFullRosters=1 with MID bottleneck!
  const champs = [
    { id: 'X1', roles: ['TOP', 'JGL'] },
    { id: 'X2', roles: ['TOP', 'JGL'] },
    { id: 'X3', roles: ['TOP', 'JGL'] },
    { id: 'X4', roles: ['TOP', 'JGL'] },
    { id: 'M1', roles: ['MID'] }
  ];
  const cov = solveExactRoleCoverage(champs, roles);
  assert.equal(cov.totalAssigned, 5, 'Double-counted flex champions!');
  assert.equal(cov.exactFullRosters, 1);
  assert.deepEqual(cov.bottleneckRoles, ['MID']);
  assert.equal(cov.counts.MID, 1);
  assert.equal(cov.counts.TOP + cov.counts.JGL + cov.counts.MID, 5);
});

test('Adversarial graph #4: Hall bottleneck inside 2-role union ({TOP, JGL} shares only 1 champ)', () => {
  const roles = ['TOP', 'JGL', 'MID', 'ADC', 'SUP'];
  const champs = [
    { id: 'TJ1', roles: ['TOP', 'JGL'] }, // ONLY 1 champ covers BOTH TOP and JGL!
    { id: 'M1', roles: ['MID'] },
    { id: 'A1', roles: ['ADC'] },
    { id: 'S1', roles: ['SUP'] }
  ];
  const single = maxSingleRosterMatching(champs, roles);
  assert.equal(single.size, 4, 'Cannot cover 5 roles with 4 champs');
  assert.equal(single.complete, false);
  const cov = solveExactRoleCoverage(champs, roles);
  assert.equal(cov.exactFullRosters, 0);
  assert.equal(cov.totalAssigned, 4);
  assert.equal(cov.uniqueAssignedValid, true);
});

test('Live champion catalog: zero double-counting & exact conservation of unique S/A pool', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  const pp = analyzePoolPressure(s, teamA);
  const totalSA = CHAMPIONS.filter((c) => c.metaTier === 'S' || c.metaTier === 'A').length;
  const assignedAll = pp.flatMap((r) => r.assignedChamps);
  assert.equal(assignedAll.length, totalSA, `Expected ${totalSA}, got ${assignedAll.length}`);
  assert.equal(new Set(assignedAll).size, totalSA, 'Duplicate champion across role buckets!');
  assert.equal(pp.reduce((sum, r) => sum + r.currentViable, 0), totalSA);
  for (const r of pp) {
    assert.ok(r.exactFullRosters >= 1);
    assert.equal(r.feasibleNow, true);
    for (const cid of r.assignedChamps) {
      const ch = CHAMPIONS.find((c) => c.id === cid);
      assert.ok(ch.roles.includes(r.role), `${cid} assigned to illegal role ${r.role}`);
    }
  }
});

test('Soft Fearless isolates Blue vs Red pool pressure (does NOT over-lock opponent picks)', () => {
  const s = createDraftSeries({ mode: 'soft', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  for (let i = 0; i < 20; i++) applyDraftAction(s, CHAMPIONS[i].id);
  assert.ok(lockGameAndAdvance(s, 'blue').ok);

  const ppBlueSoft = analyzePoolPressure(s, teamA);
  const sHard = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  for (let i = 0; i < 20; i++) applyDraftAction(sHard, CHAMPIONS[i].id);
  assert.ok(lockGameAndAdvance(sHard, 'blue').ok);
  const ppBlueHard = analyzePoolPressure(sHard, teamA);

  const sumSoft = ppBlueSoft.reduce((sum, r) => sum + r.currentViable, 0);
  const sumHard = ppBlueHard.reduce((sum, r) => sum + r.currentViable, 0);
  assert.ok(sumSoft > sumHard, `Soft (${sumSoft}) must retain more viable champs than Hard (${sumHard})`);
});

test('Duplicate player mains & cross-role flex comfort do NOT inflate exactComfortFullRosters', () => {
  const dupTeam = {
    id: 'dup-team',
    roster: [
      { role: 'TOP', mains: ['Flex1', 'Flex1', 'Flex2'] },
      { role: 'JGL', mains: ['Flex1', 'Flex2'] },
      { role: 'MID', mains: ['Flex1', 'Flex2'] },
      { role: 'ADC', mains: ['Adc1', 'Adc2'] },
      { role: 'SUP', mains: ['Sup1', 'Sup2'] }
    ]
  };
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'dup-team', redTeamId: teamB.id });
  const pp = analyzePoolPressure(s, dupTeam);
  // TOP/JGL/MID share ONLY 2 unique champions {Flex1, Flex2} -> IMPOSSIBLE to fill even 1 full comfort roster!
  assert.equal(pp[0].exactComfortFullRosters, 0, 'Double-counted shared comfort mains!');
  const top = pp.find((r) => r.role === 'TOP');
  assert.equal(top.comfortLeft, 2, `Duplicate Flex1 must deduplicate to 2, got ${top.comfortLeft}`);
  assert.equal(pp.reduce((sum, r) => sum + r.comfortAssigned, 0), 6, 'Unique comfort pool size must be 6');
});

test('Depletion assumptions are explicit, mode-aware, and never falsely claim empirical validation', () => {
  assert.equal(DEFAULT_DEPLETION_ASSUMPTIONS.source, 'heuristic-assumption');
  assert.equal(DEFAULT_DEPLETION_ASSUMPTIONS.empiricallyValidated, false);

  const sStd = createDraftSeries({ mode: 'standard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  const ppStd = analyzePoolPressure(sStd, teamA);
  for (const r of ppStd) {
    assert.equal(r.assumptions.viableBurnPerGame, 0);
    assert.equal(r.assumptions.totalViableBurnAssumed, 0);
    assert.equal(r.projectedG5Viable, r.currentViable);
    assert.equal(r.assumptions.empiricallyValidated, false);
  }

  const sIron = createDraftSeries({ mode: 'ironman', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  const sHard = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  const ppIron = analyzePoolPressure(sIron, teamA);
  const ppHard = analyzePoolPressure(sHard, teamA);
  assert.ok(ppIron[0].assumptions.viableBurnPerGame > ppHard[0].assumptions.viableBurnPerGame);
  assert.equal(ppIron[0].assumptions.matchingMethod, 'kuhn-bipartite-exact');
});

test('Custom depletion override and evaluatePickPoolImpact monotonicity + API preservation', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  const custom = analyzePoolPressure(s, teamA, null, { depletionRates: { viableBurnPerGame: 0.5, comfortBurnPerGame: 0.5, source: 'test-override' } });
  assert.equal(custom[0].assumptions.source, 'test-override');
  assert.equal(custom[0].assumptions.totalViableBurnAssumed, 2); // round(4 * 0.5)

  const imp = evaluatePickPoolImpact(s, teamA, 'Varus');
  for (const k of ['champId', 'name', 'role', 'currentViable', 'afterPickViable', 'projectedG5Viable', 'comfortBefore', 'comfortAfter', 'risk', 'allRolesAfter', 'fullRostersBefore', 'fullRostersAfter', 'matchingMethod']) {
    assert.ok(k in imp, `Missing evaluatePickPoolImpact.${k}`);
  }
  const sumBefore = analyzePoolPressure(s, teamA).reduce((sum, r) => sum + r.currentViable, 0);
  const sumAfter = imp.allRolesAfter.reduce((sum, r) => sum + r.currentViable, 0);
  assert.equal(sumAfter, sumBefore - 1, 'Picking 1 S-tier champ must reduce total assigned pool by exactly 1');
  assert.ok(imp.fullRostersAfter <= imp.fullRostersBefore);
  assert.equal(imp.matchingMethod, 'kuhn-bipartite-exact');
});

test('Input order invariance & strict determinism on shuffled champion arrays', () => {
  const base = [
    { id: 'Rumble', roles: ['TOP', 'MID', 'JGL'] },
    { id: 'Gragas', roles: ['TOP', 'JGL', 'MID', 'SUP'] },
    { id: 'Poppy', roles: ['JGL', 'SUP', 'TOP'] },
    { id: 'Varus', roles: ['ADC', 'MID', 'TOP'] },
    { id: 'Maokai', roles: ['JGL', 'SUP', 'TOP'] },
    { id: 'Ashe', roles: ['ADC', 'SUP'] },
    { id: 'Azir', roles: ['MID', 'TOP'] },
    { id: 'Rell', roles: ['SUP', 'JGL'] },
    { id: 'Orianna', roles: ['MID'] },
    { id: 'Gnar', roles: ['TOP'] }
  ];
  const r1 = solveExactRoleCoverage(base, ROLES);
  const r2 = solveExactRoleCoverage([...base].reverse(), ROLES);
  assert.deepEqual(r1, r2, 'Matcher output must not depend on input array order!');
});

test('30 deterministic random flex graphs match independent Kuhn k-roster feasibility oracle', () => {
  // Independent fresh capacity-k feasibility checker (Kuhn on expanded slots)
  function isKFeasible(champs, roles, k) {
    if (k <= 0) return true;
    const slots = [];
    for (let i = 0; i < k; i++) for (const r of roles) slots.push(r);
    const slotOwner = new Array(slots.length).fill(-1);
    function aug(cIdx, seen) {
      for (let s = 0; s < slots.length; s++) {
        if (seen[s] || !champs[cIdx].roles.includes(slots[s])) continue;
        seen[s] = true;
        if (slotOwner[s] === -1 || aug(slotOwner[s], seen)) {
          slotOwner[s] = cIdx;
          return true;
        }
      }
      return false;
    }
    let matched = 0;
    for (let c = 0; c < champs.length; c++) {
      if (aug(c, new Array(slots.length).fill(false))) matched++;
    }
    return matched === slots.length;
  }

  let seed = 987654321;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

  for (let trial = 0; trial < 30; trial++) {
    const n = 5 + Math.floor(rnd() * 14);
    const champs = [];
    for (let i = 0; i < n; i++) {
      const elig = ROLES.filter(() => rnd() < 0.38);
      if (!elig.length) elig.push(ROLES[Math.floor(rnd() * ROLES.length)]);
      champs.push({ id: `C${trial}_${i}`, roles: elig });
    }
    const cov = solveExactRoleCoverage(champs, ROLES);
    assert.equal(cov.uniqueAssignedValid, true, `trial ${trial}: double count`);
    assert.equal(cov.allEligibleValid, true, `trial ${trial}: ineligible assignment`);
    assert.equal(isKFeasible(champs, ROLES, cov.exactFullRosters), true, `trial ${trial}: claimed k=${cov.exactFullRosters} infeasible`);
    assert.equal(isKFeasible(champs, ROLES, cov.exactFullRosters + 1), false, `trial ${trial}: missed feasible k=${cov.exactFullRosters + 1}`);
    assert.equal(cov.exactFullRosters, cov.minRoleCount, `trial ${trial}: exactFullRosters != minRoleCount`);
  }
});

test('Game 5 (0 games remaining) projects zero future burn & evaluatePickPoolImpact reports roleDeltas', () => {
  const sG5 = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  sG5.gameNumber = 5;
  const ppG5 = analyzePoolPressure(sG5, teamA);
  for (const r of ppG5) {
    assert.equal(r.gamesRemaining, 0);
    assert.equal(r.projectedG5Viable, r.currentViable);
    assert.equal(r.projectedG5Comfort, r.comfortAssigned);
  }
  const imp = evaluatePickPoolImpact(sG5, teamA, 'KSante');
  assert.ok(Array.isArray(imp.roleDeltas));
  assert.equal(imp.roleDeltas.reduce((sum, d) => sum + d.viableDelta, 0), -1);
});

console.log(`\nALL ${passed} POOL-PRESSURE & EXACT BIPARTITE TESTS PASSED`);
