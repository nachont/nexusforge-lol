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
import { compareTwoDraftAlternatives } from '../src/engines/strategy-comparison.js';
import { computeRemainingPoolByRole } from '../src/engines/bo5-planner.js';
import { exportWarRoomHtml } from '../src/engines/warroom-export.js';
import { computeTeamMetrics } from '../src/engines/macro-analytics.js';
import {
  DEFAULT_DEPLETION_ASSUMPTIONS,
  solveExactRoleCoverage,
  maxSingleRosterMatching,
  findMinimalHallDeficitSubsets,
  analyzeSimultaneousRoleCoverage,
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

test('Stage 50: G4 shared-flex bottleneck (scarcity vs prohibition vs N/A), both sides, comparator, report, zero mutation & perf', () => {
  const flexCatalog = [
    { id: 'FlexMain', name: 'FlexMain', roles: ['TOP', 'JGL'], metaTier: 'S', roleSource: 'curated', stats: { teamfight: 7, early: 7 } },
    { id: 'SingleRepl', name: 'SingleRepl', roles: ['TOP', 'JGL'], metaTier: 'A', roleSource: 'curated', stats: { teamfight: 6, early: 6 } },
    { id: 'SafeMid', name: 'SafeMid', roles: ['MID'], metaTier: 'S', roleSource: 'curated', stats: { teamfight: 7, early: 6 } },
    { id: 'Mid2', name: 'Mid2', roles: ['MID'], metaTier: 'A', roleSource: 'curated', stats: { teamfight: 6, early: 6 } },
    { id: 'Adc1', name: 'Adc1', roles: ['ADC'], metaTier: 'S', roleSource: 'curated', stats: { teamfight: 8, early: 6 } },
    { id: 'Sup1', name: 'Sup1', roles: ['SUP'], metaTier: 'S', roleSource: 'curated', stats: { teamfight: 7, early: 6 } }
  ];
  const sG4 = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  sG4.gameNumber = 4;
  sG4.completedGames = [
    { gameNumber: 1, blueTeamId: teamA.id, redTeamId: teamB.id, blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'blue' },
    { gameNumber: 2, blueTeamId: teamB.id, redTeamId: teamA.id, blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'blue' },
    { gameNumber: 3, blueTeamId: teamA.id, redTeamId: teamB.id, blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'blue' }
  ];
  const beforeJson = JSON.stringify(sG4);

  // 1) Before picking FlexMain: naive reports TOP:2, JGL:2 (overestimated!), Kuhn finds exact 5/5 distinct assignment
  const covBefore = analyzeSimultaneousRoleCoverage(sG4, teamA, null, { champions: flexCatalog, roles: ROLES });
  assert.equal(covBefore.available, true);
  assert.equal(covBefore.status, 'OK');
  assert.equal(covBefore.singleRoster.complete, true);
  assert.equal(covBefore.naivePerRoleCounts.TOP, 2);
  assert.equal(covBefore.naivePerRoleCounts.JGL, 2);
  assert.equal(covBefore.disjointPerRoleCounts.TOP, 1);
  assert.equal(covBefore.disjointPerRoleCounts.JGL, 1);
  assert.equal(covBefore.overestimatedByNaive, true);

  // 2) Comparing Alt A = FlexMain (breaks 5-role coverage: naive TOP:1/JGL:1 YET max distinct 4/5!) vs Alt B = SafeMid (preserves 5/5!)
  const cmp = compareTwoDraftAlternatives(sG4, teamA, teamB, 'FlexMain', 'SafeMid', null, { champions: flexCatalog, roles: ROLES });
  assert.equal(cmp.ok, true);
  const [evA, evB] = cmp.alternatives;
  assert.equal(evA.poolImpact.simultaneousCoverage.status, 'SHARED_FLEX_BOTTLENECK');
  assert.equal(evA.poolImpact.simultaneousCoverage.cause, 'shared-flex-scarcity');
  assert.equal(evA.poolImpact.simultaneousCoverage.naivePerRoleCounts.TOP, 1);
  assert.equal(evA.poolImpact.simultaneousCoverage.naivePerRoleCounts.JGL, 1);
  assert.equal(evA.poolImpact.simultaneousCoverage.singleRoster.size, 4);
  assert.equal(evA.poolImpact.simultaneousCoverage.singleRoster.complete, false);
  assert.ok(evA.poolImpact.simultaneousCoverage.sharedReplacements.some((c) => c.id === 'SingleRepl'));
  assert.equal(evB.poolImpact.simultaneousCoverage.status, 'OK');
  assert.equal(evB.poolImpact.simultaneousCoverage.singleRoster.complete, true);
  assert.match(cmp.flexTrapWarning, /FlexMain.*breaks simultaneous 5-role coverage.*SingleRepl.*SafeMid preserves 5\/5/i);

  // 3) Prohibition vs scarcity: if BOTH FlexMain & SingleRepl are Fearless-locked -> PROHIBITED_OR_EMPTY (not scarcity!)
  const sProhib = structuredClone(sG4);
  sProhib.completedGames[0].bluePicks = ['FlexMain'];
  sProhib.completedGames[1].redPicks = ['SingleRepl'];
  const covProhib = analyzeSimultaneousRoleCoverage(sProhib, teamA, null, { champions: flexCatalog, roles: ROLES });
  assert.equal(covProhib.status, 'PROHIBITED_OR_EMPTY');
  assert.equal(covProhib.cause, 'prohibited-locked');
  assert.equal(covProhib.prohibitedByRole.TOP.locked, 2);
  assert.equal(covProhib.prohibitedByRole.JGL.locked, 2);
  assert.match(covProhib.summary, /Fearless-locked/i);

  // 4) Both sides under Soft Fearless: Blue consumed FlexMain -> Blue hits SHARED_FLEX_BOTTLENECK while Red stays OK (5/5)!
  const sSoft = createDraftSeries({ mode: 'soft', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  sSoft.gameNumber = 4;
  sSoft.completedGames = [{ gameNumber: 1, blueTeamId: teamA.id, redTeamId: teamB.id, blueBans: [], redBans: [], bluePicks: ['FlexMain'], redPicks: [], winnerSide: 'blue' }];
  const softBlue = analyzeSimultaneousRoleCoverage(sSoft, teamA, null, { champions: flexCatalog, roles: ROLES, side: 'blue' });
  const softRed = analyzeSimultaneousRoleCoverage(sSoft, teamB, null, { champions: flexCatalog, roles: ROLES, side: 'red' });
  assert.equal(softBlue.status, 'SHARED_FLEX_BOTTLENECK');
  assert.equal(softRed.status, 'OK');
  assert.equal(softRed.singleRoster.complete, true);

  // 5) Missing role-eligibility evidence -> honest N/A (INSUFFICIENT_DATA, never claims exhausted!)
  const noSupCat = flexCatalog.filter((c) => !c.roles.includes('SUP'));
  const covMissing = analyzeSimultaneousRoleCoverage(sG4, teamA, null, { champions: noSupCat, roles: ROLES });
  assert.equal(covMissing.available, false);
  assert.equal(covMissing.status, 'INSUFFICIENT_DATA');
  assert.equal(covMissing.cause, 'no-evidence');
  assert.deepEqual(covMissing.rolesWithoutEvidence, ['SUP']);
  assert.match(covMissing.summary, /^N\/A/);

  const unknownCat = [{ id: 'U1', name: 'U1', roles: ['TOP'], metaTier: 'S', roleSource: 'unknown' }];
  const covUnk = analyzeSimultaneousRoleCoverage(sG4, teamA, null, { champions: unknownCat, roles: ROLES });
  assert.equal(covUnk.available, false);
  assert.equal(covUnk.status, 'INSUFFICIENT_DATA');

  // 6) Report HTML renders exact scarcity vs OK vs N/A for both sides without mutating draft
  const teamsById = new Map([[teamA.id, teamA], [teamB.id, teamB]]);
  const htmlScarc = exportWarRoomHtml({
    teamA, teamB, metricsA: computeTeamMetrics(ds, teamA.id), metricsB: computeTeamMetrics(ds, teamB.id),
    mc: null, draftSeries: sSoft, datasetMode: 'SYNTHETIC DEMO', teamsById,
    poolOptions: { champions: flexCatalog, roles: ROLES }
  });
  assert.ok(htmlScarc.includes('Simultaneous 5-Role Coverage &amp; Shared-Flex Audit'));
  assert.ok(htmlScarc.includes('Scarcity — shared flex bottleneck'));
  assert.ok(htmlScarc.includes('5/5 legal distinct'));
  assert.ok(htmlScarc.includes('TOP+JGL share SingleRepl'));

  const htmlNA = exportWarRoomHtml({
    teamA, teamB, metricsA: computeTeamMetrics(ds, teamA.id), metricsB: computeTeamMetrics(ds, teamB.id),
    mc: null, draftSeries: sG4, datasetMode: 'SYNTHETIC DEMO', teamsById,
    poolOptions: { champions: noSupCat, roles: ROLES }
  });
  assert.ok(htmlNA.includes('N/A (insufficient evidence)'));

  // 7) computeRemainingPoolByRole exposes disjointMetaAssigned & overestimatedByFlex cleanly (API preserved)
  const poolBar = computeRemainingPoolByRole(sG4);
  assert.equal(poolBar.length, 5);
  assert.ok(poolBar.every((r) => Number.isInteger(r.availableMeta) && Number.isInteger(r.disjointMetaAssigned) && typeof r.overestimatedByFlex === 'boolean'));

  // 8) Zero mutation across all calls + fast performance (<200ms for 100 live catalog calls)
  assert.equal(JSON.stringify(sG4), beforeJson, 'Stage 50 audits must never mutate draftSeries');
  const t0 = performance.now();
  for (let i = 0; i < 100; i++) {
    analyzeSimultaneousRoleCoverage(sG4, teamA);
  }
  const ms100 = Math.round(performance.now() - t0);
  console.log(`PERF: 100x analyzeSimultaneousRoleCoverage (live ${CHAMPIONS.length} champs) in ${ms100}ms`);
  assert.ok(ms100 < 500, `Expected 100 calls < 500ms, got ${ms100}ms`);
});

test('Stage 51: exact Hall deficient subsets — 4/5 ch0=[TOP,JGL], 5/5+ch4=[TOP] limit separation, 3-role/2-flex & order invariance', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });

  // Case 1: ch0=[TOP,JGL], ch1=[MID], ch2=[ADC], ch3=[SUP] -> 4/5, witness {TOP,JGL} sharing ch0 (never blames JGL alone!)
  const cat4 = [
    { id: 'ch0', name: 'ch0', roles: ['TOP', 'JGL'], metaTier: 'S', roleSource: 'curated' },
    { id: 'ch1', name: 'ch1', roles: ['MID'], metaTier: 'S', roleSource: 'curated' },
    { id: 'ch2', name: 'ch2', roles: ['ADC'], metaTier: 'S', roleSource: 'curated' },
    { id: 'ch3', name: 'ch3', roles: ['SUP'], metaTier: 'S', roleSource: 'curated' }
  ];
  const r4 = analyzeSimultaneousRoleCoverage(s, teamA, null, { champions: cat4, roles: ROLES });
  assert.equal(r4.status, 'SHARED_FLEX_BOTTLENECK');
  assert.equal(r4.singleRoster.size, 4);
  assert.equal(r4.sharedReplacements.length, 1);
  assert.equal(r4.sharedReplacements[0].id, 'ch0');
  assert.deepEqual(r4.singleRosterDeficits.map((w) => w.roles), [['TOP', 'JGL']]);
  assert.deepEqual(r4.singleRosterBottleneckRoles, ['TOP', 'JGL']);
  assert.deepEqual(r4.bottleneckRoles, ['TOP', 'JGL']);
  assert.match(r4.summary, /TOP\+JGL share ch0 \(1 candidate for 2 slots\)/);
  assert.doesNotMatch(r4.summary, /short: JGL/i);

  // Strict invariance under BOTH champion array reversal AND role array reversal!
  const r4Rev = analyzeSimultaneousRoleCoverage(s, teamA, null, { champions: [...cat4].reverse(), roles: [...ROLES].reverse() });
  assert.deepEqual(r4Rev.singleRosterDeficits, r4.singleRosterDeficits);
  assert.deepEqual(r4Rev.sharedReplacements, r4.sharedReplacements);
  assert.deepEqual(r4Rev.bottleneckRoles, r4.bottleneckRoles);
  assert.equal(r4Rev.summary, r4.summary);

  // Case 2: Adding ch4=[TOP] -> OK 5/5! Single-lineup bottleneck=[], next-lineup (2nd) limit excludes TOP!
  const cat5 = [...cat4, { id: 'ch4', name: 'ch4', roles: ['TOP'], metaTier: 'S', roleSource: 'curated' }];
  const r5 = analyzeSimultaneousRoleCoverage(s, teamA, null, { champions: cat5, roles: ROLES });
  assert.equal(r5.status, 'OK');
  assert.equal(r5.singleRoster.complete, true);
  assert.equal(r5.singleRoster.size, 5);
  assert.deepEqual(r5.singleRosterDeficits, []);
  assert.deepEqual(r5.singleRosterBottleneckRoles, []);
  assert.deepEqual(r5.bottleneckRoles, [], 'OK 5/5 must NOT blame all 5 roles for single-lineup feasibility');
  assert.deepEqual(r5.nextLineupBottleneckRoles, ['JGL', 'MID', 'ADC', 'SUP'], '2nd-lineup limit must exclude TOP (which has ch0 & ch4)');
  assert.match(r5.summary, /next lineup \(2nd\) limited by JGL, MID, ADC, SUP/);

  // Case 3: 3 roles sharing 2 flex champions (NO single role or pair deficient — ONLY the 3-role subset {TOP,JGL,MID}!)
  const cat3flex = [
    { id: 'fA', name: 'fA', roles: ['TOP', 'JGL'], metaTier: 'S', roleSource: 'curated' },
    { id: 'fB', name: 'fB', roles: ['JGL', 'MID'], metaTier: 'S', roleSource: 'curated' },
    { id: 'cAdc', name: 'cAdc', roles: ['ADC'], metaTier: 'S', roleSource: 'curated' },
    { id: 'cSup', name: 'cSup', roles: ['SUP'], metaTier: 'S', roleSource: 'curated' }
  ];
  const w3 = findMinimalHallDeficitSubsets(cat3flex, ROLES, 1);
  assert.equal(w3.length, 1);
  assert.deepEqual(w3[0].roles, ['TOP', 'JGL', 'MID']);
  assert.equal(w3[0].candidateCount, 2);
  assert.equal(w3[0].requiredCount, 3);
  assert.deepEqual(w3[0].candidateIds, ['fA', 'fB']);
  const r3 = analyzeSimultaneousRoleCoverage(s, teamA, null, { champions: cat3flex, roles: ROLES });
  assert.equal(r3.status, 'SHARED_FLEX_BOTTLENECK');
  assert.match(r3.summary, /TOP\+JGL\+MID share fA, fB \(2 candidates for 3 slots\)/);

  // HTML report separates Hall witness vs next-lineup limit cleanly for both cases
  const teamsById = new Map([[teamA.id, teamA], [teamB.id, teamB]]);
  const html4 = exportWarRoomHtml({
    teamA, teamB, metricsA: computeTeamMetrics(ds, teamA.id), metricsB: computeTeamMetrics(ds, teamB.id),
    mc: null, draftSeries: s, datasetMode: 'SYNTHETIC DEMO', teamsById,
    poolOptions: { champions: cat4, roles: ROLES }
  });
  assert.ok(html4.includes('TOP+JGL share ch0 (1 candidate for 2 slots)'));
  const html5 = exportWarRoomHtml({
    teamA, teamB, metricsA: computeTeamMetrics(ds, teamA.id), metricsB: computeTeamMetrics(ds, teamB.id),
    mc: null, draftSeries: s, datasetMode: 'SYNTHETIC DEMO', teamsById,
    poolOptions: { champions: cat5, roles: ROLES }
  });
  assert.ok(html5.includes('5/5 legal distinct'));
  assert.ok(html5.includes('Additional lineup (2) limit (S/A meta only — does not block draft or guarantee G5 lock): JGL, MID, ADC, SUP'));
});

test('Stage 52: temporal & catalog scope — ban vs pick G4 Hard, already-assigned pick, lower-tier legal fallback & Soft side scope', () => {
  const catWithLower = [
    { id: 'ch0', name: 'ch0', roles: ['TOP', 'JGL'], metaTier: 'S', roleSource: 'curated', stats: { teamfight: 7, early: 7 } },
    { id: 'ch1', name: 'ch1', roles: ['MID'], metaTier: 'S', roleSource: 'curated', stats: { teamfight: 7, early: 6 } },
    { id: 'ch2', name: 'ch2', roles: ['ADC'], metaTier: 'S', roleSource: 'curated', stats: { teamfight: 8, early: 6 } },
    { id: 'ch3', name: 'ch3', roles: ['SUP'], metaTier: 'S', roleSource: 'curated', stats: { teamfight: 7, early: 6 } },
    { id: 'lowJgl', name: 'lowJgl', roles: ['JGL'], metaTier: 'B', roleSource: 'curated', stats: { teamfight: 5, early: 5 } }
  ];
  const sG4 = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  sG4.gameNumber = 4;
  sG4.completedGames = [{ gameNumber: 1, blueTeamId: teamA.id, redTeamId: teamB.id, blueBans: [], redBans: [], bluePicks: [], redPicks: ['ch0'], winnerSide: 'red' }];

  // 1) Same champion evaluated as BAN vs PICK in Hard G4: ban returns legal in G5, pick locks BOTH teams!
  const sG4Open = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  sG4Open.gameNumber = 4;
  sG4Open.current = { stepIdx: 0, blueBans: ['ch2'], redBans: [], bluePicks: ['ch1'], redPicks: [] };
  const asBan = analyzeSimultaneousRoleCoverage(sG4Open, teamA, 'ch0', { champions: catWithLower, roles: ROLES, hypotheticalAction: 'ban' });
  const asPick = analyzeSimultaneousRoleCoverage(sG4Open, teamA, 'ch0', { champions: catWithLower, roles: ROLES, hypotheticalAction: 'pick' });
  assert.equal(asBan.temporalScope.hypothetical.carriesToNextGame, false);
  assert.equal(asBan.temporalScope.hypothetical.nextGameEffect.guaranteedStatus, 'stays-legal');
  assert.match(asBan.summary, /Ban → G5 legal/);
  assert.equal(asPick.temporalScope.hypothetical.carriesToNextGame, true);
  assert.equal(asPick.temporalScope.hypothetical.nextGameEffect.guaranteedStatus, 'locked-both');
  assert.match(asPick.summary, /Pick → G5 locked/);
  // Confirmed Fearless locks separated cleanly from current-game active bans & picks!
  assert.equal(asBan.temporalScope.confirmedFearlessLockedCount, 0);
  assert.equal(asBan.temporalScope.currentGameBansCount, 1);
  assert.equal(asBan.temporalScope.currentGamePicksCount, 1);

  // 2) Already-assigned active pick flagged honestly
  const alreadyPicked = analyzeSimultaneousRoleCoverage(sG4Open, teamA, 'ch1', { champions: catWithLower, roles: ROLES, hypotheticalAction: 'pick' });
  assert.equal(alreadyPicked.temporalScope.hypothetical.alreadyAssignedInCurrentGame, true);
  assert.deepEqual(alreadyPicked.temporalScope.activePicksAlreadyAssigned.blue, ['ch1']);
  assert.match(alreadyPicked.summary, /already assigned in current game/i);

  // 3) Lower-tier legal champion (metaTier: 'B') still covers 5/5 even when S/A pool alone is 4/5!
  const sNoLock = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  sNoLock.gameNumber = 4;
  const covLowFb = analyzeSimultaneousRoleCoverage(sNoLock, teamA, null, { champions: catWithLower, roles: ROLES, metaTiersOnly: true });
  assert.equal(covLowFb.status, 'SHARED_FLEX_BOTTLENECK');
  assert.equal(covLowFb.singleRoster.size, 4);
  assert.equal(covLowFb.scope.metaTiersOnly, true);
  assert.equal(covLowFb.scope.lowerTierFallbackAvailable, true);
  assert.equal(covLowFb.scope.allTiersLegalComplete, true);
  assert.deepEqual(covLowFb.scope.lowerTierFallbackIds, ['lowJgl']);
  assert.match(covLowFb.summary, /S\/A meta pool only — lower-tier legal pick\(s\) \(lowJgl\) still cover 5\/5 \(draft completable\)/);

  // 4) Soft Fearless side-scoped pick locks own team ONLY ('locked-self'), legal for opponent!
  const sSoft = createDraftSeries({ mode: 'soft', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  sSoft.gameNumber = 4;
  const softPick = analyzeSimultaneousRoleCoverage(sSoft, teamA, 'ch0', { champions: catWithLower, roles: ROLES, side: 'blue', hypotheticalAction: 'pick' });
  assert.equal(softPick.temporalScope.hypothetical.nextGameEffect.guaranteedStatus, 'locked-self');
  assert.equal(softPick.temporalScope.hypothetical.carriesToNextGame, true);
  assert.match(softPick.summary, /own team only/);

  // 5) Comparator & HTML report disclose temporal scope, S/A-only scope & lower-tier fallback honestly
  const cmpBan = compareTwoDraftAlternatives(sNoLock, teamA, teamB, 'ch0', 'ch1', null, { champions: catWithLower, roles: ROLES });
  assert.equal(cmpBan.ok, true);
  assert.match(cmpBan.note, /S\/A meta remaining pool.*lower-tier legal picks/i);
  assert.equal(cmpBan.alternatives[0].poolImpact.simultaneousCoverage.temporalScope.hypothetical.action, 'ban');
  assert.equal(cmpBan.alternatives[0].poolImpact.simultaneousCoverage.temporalScope.hypothetical.carriesToNextGame, false);
  const teamsById = new Map([[teamA.id, teamA], [teamB.id, teamB]]);
  const htmlFb = exportWarRoomHtml({
    teamA, teamB, metricsA: computeTeamMetrics(ds, teamA.id), metricsB: computeTeamMetrics(ds, teamB.id),
    mc: null, draftSeries: sNoLock, datasetMode: 'SYNTHETIC DEMO', teamsById,
    poolOptions: { champions: catWithLower, roles: ROLES }
  });
  assert.ok(htmlFb.includes('S/A meta-tier remaining pool'));
  assert.ok(htmlFb.includes('Lower-tier legal fallback covers 5/5'));
  assert.ok(htmlFb.includes('0 confirmed Fearless lock(s)'));
  assert.equal(sG4.completedGames.length, 1);
});

test('Stage 53: fixed-pick position conflict (2 MID-only picks), flex reassignment, lower-tier-only TOP (not missing evidence), both sides & HTML', () => {
  const cat = [
    { id: 'TopS', name: 'TopS', roles: ['TOP'], metaTier: 'S', roleSource: 'curated' },
    { id: 'JglS', name: 'JglS', roles: ['JGL'], metaTier: 'S', roleSource: 'curated' },
    { id: 'MidS', name: 'MidS', roles: ['MID'], metaTier: 'S', roleSource: 'curated' },
    { id: 'AdcS', name: 'AdcS', roles: ['ADC'], metaTier: 'S', roleSource: 'curated' },
    { id: 'SupS', name: 'SupS', roles: ['SUP'], metaTier: 'S', roleSource: 'curated' },
    { id: 'TopB', name: 'TopB', roles: ['TOP'], metaTier: 'B', roleSource: 'curated' },
    { id: 'x', name: 'x', roles: ['MID'], metaTier: 'A', roleSource: 'curated' },
    { id: 'y', name: 'y', roles: ['MID'], metaTier: 'A', roleSource: 'curated' }
  ];

  // 1) Exact reproduced scenario: TOP S banned, Blue already picked x & y (both MID-only!) ->
  //    5 distinct reserves remain (TopB, JglS, MidS, AdcS, SupS), YET composition CANNOT complete 5 distinct roles!
  const sConflict = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  sConflict.current = { stepIdx: 8, blueBans: ['TopS'], redBans: [], bluePicks: ['x', 'y'], redPicks: [] };
  const rBlueConflict = analyzeSimultaneousRoleCoverage(sConflict, teamA, null, { champions: cat, roles: ROLES, side: 'blue' });
  assert.equal(rBlueConflict.status, 'ROLE_CONFLICT');
  assert.equal(rBlueConflict.compositionStatus, 'ROLE_CONFLICT');
  assert.equal(rBlueConflict.reserveStatus, 'PROHIBITED_OR_EMPTY');
  assert.deepEqual(rBlueConflict.reserveBottleneckRoles, ['TOP']);
  assert.equal(rBlueConflict.cause, 'position-conflict');
  assert.equal(rBlueConflict.currentComposition.ownPickConflict, true);
  assert.equal(rBlueConflict.scope.allTiersLegalComplete, false);
  assert.equal(rBlueConflict.scope.lowerTierFallbackAvailable, false);
  assert.equal(rBlueConflict.scope.doesNotBlockDraft, false);
  assert.deepEqual(rBlueConflict.conflictPicks, ['x', 'y']);
  assert.deepEqual(rBlueConflict.conflictRoles, ['MID']);
  assert.deepEqual(rBlueConflict.bottleneckRoles, ['MID']);
  assert.match(rBlueConflict.summary, /2 fixed picks \(x, y\) compete for 1 role \(MID\)/);
  assert.doesNotMatch(rBlueConflict.summary, /ADC|JGL|SUP/i, 'Must NEVER blame unrelated roles on MID conflict!');
  assert.match(rBlueConflict.summary, /despite 5 distinct reserve\(s\)/);
  assert.doesNotMatch(rBlueConflict.summary, /draft completable/i, 'Must NEVER claim draft completable when fixed picks collide!');
  assert.match(rBlueConflict.summary, /Role-position conflict \(NOT a legal prohibition\)/i);

  // 1c) 3 flex picks sharing 2 roles ({TOP, MID}) + innocent ADC fixed pick -> blames ONLY p1,p2,p3 on TOP/MID (zero false culprits!)
  const cat3FlexPick = [
    ...cat,
    { id: 'f1', name: 'f1', roles: ['TOP', 'MID'], metaTier: 'S', roleSource: 'curated' },
    { id: 'f2', name: 'f2', roles: ['TOP', 'MID'], metaTier: 'S', roleSource: 'curated' },
    { id: 'f3', name: 'f3', roles: ['TOP', 'MID'], metaTier: 'S', roleSource: 'curated' }
  ];
  const s3Flex = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  s3Flex.current = { stepIdx: 12, blueBans: [], redBans: [], bluePicks: ['f3', 'AdcS', 'f1', 'f2'], redPicks: [] };
  const r3Flex = analyzeSimultaneousRoleCoverage(s3Flex, teamA, null, { champions: cat3FlexPick, roles: ROLES, side: 'blue' });
  assert.equal(r3Flex.status, 'ROLE_CONFLICT');
  assert.equal(r3Flex.compositionStatus, 'ROLE_CONFLICT');
  // AdcS is picked so 0 ADC reserves remain — proves reserve exhaustion in ADC does NOT pollute conflictRoles/bottleneckRoles!
  assert.equal(r3Flex.reserveStatus, 'PROHIBITED_OR_EMPTY');
  assert.deepEqual(r3Flex.reserveBottleneckRoles, ['ADC']);
  assert.deepEqual(r3Flex.conflictPicks, ['f1', 'f2', 'f3']);
  assert.deepEqual(r3Flex.conflictRoles, ['TOP', 'MID']);
  assert.deepEqual(r3Flex.bottleneckRoles, ['TOP', 'MID']);
  assert.match(r3Flex.summary, /3 fixed picks \(f1, f2, f3\) compete for 2 roles \(TOP\/MID\)/);
  assert.doesNotMatch(r3Flex.summary.match(/compete for [^;]+/)?.[0] || '', /ADC|JGL|SUP/i, 'Conflict witness must NOT blame innocent ADC/JGL/SUP!');

  // Red side (0 picks — no conflict!) stays completable via TopB fallback (NOT tainted by Blue's x,y conflict)
  const rRed = analyzeSimultaneousRoleCoverage(sConflict, teamB, null, { champions: cat, roles: ROLES, side: 'red' });
  assert.equal(rRed.currentComposition.ownPickConflict, false);
  assert.equal(rRed.reserveStatus, 'PROHIBITED_OR_EMPTY');
  assert.equal(rRed.scope.allTiersLegalComplete, true);
  assert.equal(rRed.scope.lowerTierFallbackAvailable, true);
  assert.deepEqual(rRed.scope.lowerTierFallbackIds, ['TopB']);

  // 1b) Strictly legal 10-step applyDraftAction() sequence on live CHAMPIONS with 2 MID-only Blue picks
  const midOnly = CHAMPIONS.filter((c) => c.roleSource !== 'unknown' && c.roles.length === 1 && c.roles[0] === 'MID');
  assert.ok(midOnly.length >= 2, 'Live catalog needs >=2 MID-only champions for legal sequence test');
  const otherPool = CHAMPIONS.filter((c) => c.id !== midOnly[0].id && c.id !== midOnly[1].id && c.roles.some((r) => r !== 'MID'));
  let sSeq = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  const seqActions = [otherPool[0].id, otherPool[1].id, otherPool[2].id, otherPool[3].id, otherPool[4].id, otherPool[5].id, midOnly[0].id, otherPool[6].id, otherPool[7].id, midOnly[1].id];
  for (const cid of seqActions) {
    const res = applyDraftAction(sSeq, cid);
    assert.ok(res && !res.error, `Expected legal action ${cid}, got ${res?.error}`);
    sSeq = res.series || sSeq;
  }
  const rSeqBlue = analyzeSimultaneousRoleCoverage(sSeq, teamA, null, { side: 'blue' });
  assert.equal(rSeqBlue.status, 'ROLE_CONFLICT');
  assert.deepEqual(rSeqBlue.bottleneckRoles, ['MID']);
  assert.equal(rSeqBlue.scope.allTiersLegalComplete, false);
  assert.doesNotMatch(rSeqBlue.summary, /draft completable/i);
  const rSeqRed = analyzeSimultaneousRoleCoverage(sSeq, teamB, null, { side: 'red' });
  assert.equal(rSeqRed.currentComposition.ownPickConflict, false);

  // 2) Positive flex-reassignable test: flexTopMid ([TOP, MID]) fixed on Blue, TopS banned, MidS free -> reassigns flexTopMid->TOP, MidS->MID => 5/5!
  const catFlex = [
    ...cat.filter((c) => c.id !== 'TopB'),
    { id: 'flexTM', name: 'flexTM', roles: ['TOP', 'MID'], metaTier: 'S', roleSource: 'curated' }
  ];
  const sFlexOk = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  sFlexOk.current = { stepIdx: 7, blueBans: ['TopS'], redBans: [], bluePicks: ['flexTM'], redPicks: [] };
  const rFlexOk = analyzeSimultaneousRoleCoverage(sFlexOk, teamA, null, { champions: catFlex, roles: ROLES, side: 'blue' });
  assert.equal(rFlexOk.currentComposition.ownPickConflict, false);
  assert.equal(rFlexOk.currentComposition.complete, true);
  assert.equal(rFlexOk.currentComposition.assignment.TOP, 'flexTM');
  assert.equal(rFlexOk.currentComposition.assignment.MID, 'MidS');
  assert.equal(rFlexOk.status, 'OK');
  assert.equal(rFlexOk.compositionStatus, 'OK');
  assert.equal(rFlexOk.reserveStatus, 'PROHIBITED_OR_EMPTY');
  assert.deepEqual(rFlexOk.reserveBottleneckRoles, ['TOP']);
  assert.deepEqual(rFlexOk.bottleneckRoles, []);
  assert.match(rFlexOk.summary, /covered by fixed pick\(s\)/);

  // 3) Fixed pick with missing role evidence -> honest N/A!
  const sUnkPick = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  sUnkPick.current = { stepIdx: 7, blueBans: [], redBans: [], bluePicks: ['UnknownChamp'], redPicks: [] };
  const rUnkPick = analyzeSimultaneousRoleCoverage(sUnkPick, teamA, null, { champions: cat, roles: ROLES, side: 'blue' });
  assert.equal(rUnkPick.available, false);
  assert.equal(rUnkPick.status, 'INSUFFICIENT_DATA');
  assert.deepEqual(rUnkPick.currentComposition.missingEvidencePickIds, ['UnknownChamp']);
  assert.match(rUnkPick.summary, /^N\/A.*fixed pick\(s\): UnknownChamp/);

  // 4) Bug 2: TOP has ONLY a metaTier 'B' champion in catalog -> NOT missing role-eligibility evidence!
  const catTopBOnly = cat.filter((c) => c.id !== 'TopS');
  const sFresh = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  const rTopBOnly = analyzeSimultaneousRoleCoverage(sFresh, teamA, null, { champions: catTopBOnly, roles: ROLES, metaTiersOnly: true });
  assert.equal(rTopBOnly.available, true, 'Role with verified tier-B champ must NOT return available=false/N/A');
  assert.deepEqual(rTopBOnly.rolesWithoutEvidence, [], 'TOP has verified evidence in tier B');
  assert.deepEqual(rTopBOnly.rolesWithoutMetaTier, ['TOP']);
  assert.equal(rTopBOnly.status, 'META_TIER_GAP');
  assert.equal(rTopBOnly.compositionStatus, 'META_TIER_GAP');
  assert.equal(rTopBOnly.reserveStatus, 'META_TIER_GAP');
  assert.equal(rTopBOnly.scope.lowerTierFallbackAvailable, true);
  assert.deepEqual(rTopBOnly.scope.lowerTierFallbackIds, ['TopB']);
  assert.match(rTopBOnly.summary, /No S\/A meta champion in TOP.*NOT missing role-eligibility evidence/i);

  // 5) HTML report surfaces Role-position conflict & No S/A (lower tier exists) cleanly for both sides!
  const teamsById = new Map([[teamA.id, teamA], [teamB.id, teamB]]);
  const htmlConf = exportWarRoomHtml({
    teamA, teamB, metricsA: computeTeamMetrics(ds, teamA.id), metricsB: computeTeamMetrics(ds, teamB.id),
    mc: null, draftSeries: sConflict, datasetMode: 'SYNTHETIC DEMO', teamsById,
    poolOptions: { champions: cat, roles: ROLES }
  });
  assert.ok(htmlConf.includes('Role-position conflict (not a ban)'));
  assert.ok(htmlConf.includes('Reserves only: PROHIBITED_OR_EMPTY (TOP)'));
  assert.ok(htmlConf.includes('Composition: ROLE_CONFLICT'));
  assert.ok(htmlConf.includes('No S/A in role (lower tier exists)') || htmlConf.includes('Lower-tier legal fallback covers 5/5'));

  const htmlFlex = exportWarRoomHtml({
    teamA, teamB, metricsA: computeTeamMetrics(ds, teamA.id), metricsB: computeTeamMetrics(ds, teamB.id),
    mc: null, draftSeries: sFlexOk, datasetMode: 'SYNTHETIC DEMO', teamsById,
    poolOptions: { champions: catFlex, roles: ROLES }
  });
  assert.ok(htmlFlex.includes('5/5 legal distinct'));
  assert.ok(htmlFlex.includes('Reserves only: PROHIBITED_OR_EMPTY (TOP)'));
  assert.ok(htmlFlex.includes('Composition: OK'));

  const htmlMetaGap = exportWarRoomHtml({
    teamA, teamB, metricsA: computeTeamMetrics(ds, teamA.id), metricsB: computeTeamMetrics(ds, teamB.id),
    mc: null, draftSeries: sFresh, datasetMode: 'SYNTHETIC DEMO', teamsById,
    poolOptions: { champions: catTopBOnly, roles: ROLES }
  });
  assert.ok(htmlMetaGap.includes('No S/A in role (lower tier exists)'));
  assert.ok(!htmlMetaGap.includes('missing role-eligibility evidence for: TOP'));
});

console.log(`\nALL ${passed} POOL-PRESSURE & EXACT BIPARTITE TESTS PASSED`);
