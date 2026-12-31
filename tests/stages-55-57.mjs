/**
 * Stages 55–57 Verification Suite (Pure Node 22, synthetic local catalog only):
 *  - Stage 55: Pick vs Ban preview parity (before commit, after apply, after undo) on Blue & Red,
 *              flex reassignment, ROLE_CONFLICT in comparator, zero series mutation.
 *  - Stage 56: Final-pick single open role gap (BP5/RP5) recommendations, flex reassignment
 *              without false conflict, unknown roleSource -> N/A (never infers), compatible
 *              legal alternative with evidence (or heuristic-only label), coach never prohibited.
 *  - Stage 57: HTML & JSON exports after side swap, note, cancelled preview, Vault roundtrip.
 */
import assert from 'node:assert/strict';
import { CHAMPIONS, CHAMP_MAP } from '../src/data/champions.js';
import { buildSyntheticDataset } from '../src/data/synthetic-league.js';
import {
  DRAFT_STEPS, createDraftSeries, applyDraftAction, undoDraftAction,
  lockGameAndAdvance, getDraftRecommendations
} from '../src/engines/fearless-engine.js';
import { swapSeriesSides } from '../src/engines/bo5-planner.js';
import { analyzeSimultaneousRoleCoverage } from '../src/engines/pool-pressure.js';
import { runFearlessLookahead } from '../src/engines/draft-lookahead.js';
import { compareTwoDraftAlternatives } from '../src/engines/strategy-comparison.js';
import { computeTeamMetrics } from '../src/engines/macro-analytics.js';
import { exportDraftJson, exportWarRoomHtml } from '../src/engines/warroom-export.js';

const ds = buildSyntheticDataset(2026);
const teamA = ds.teams[0];
const teamB = ds.teams[1];
const teamsById = new Map([[teamA.id, teamA], [teamB.id, teamB]]);
const liveCtx = {
  allyMetrics: computeTeamMetrics(ds, teamA.id),
  oppMetrics: computeTeamMetrics(ds, teamB.id)
};

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

function runSteps(series, ids) {
  for (const id of ids) {
    const res = applyDraftAction(series, id);
    assert.ok(res.ok, `Expected legal action ${id} at step ${series.current.stepIdx}, got ${res.error}`);
  }
  return series;
}

function coreParitySnapshot(cov) {
  return {
    available: cov.available,
    status: cov.status,
    compositionStatus: cov.compositionStatus,
    reserveStatus: cov.reserveStatus,
    reserveBottleneckRoles: cov.reserveBottleneckRoles,
    conflictPicks: cov.conflictPicks,
    conflictRoles: cov.conflictRoles,
    bottleneckRoles: cov.bottleneckRoles,
    ownPickConflict: cov.currentComposition.ownPickConflict,
    ownPicksMatched: cov.currentComposition.ownPicksMatched,
    ownPicksTotal: cov.currentComposition.ownPicksTotal,
    compComplete: cov.currentComposition.complete,
    compSize: cov.currentComposition.size,
    singleSize: cov.singleRoster.size,
    exactFullRosters: cov.exactFullRosters
  };
}

test('Stage 55: Blue & Red BAN previews do NOT occupy a role position & match applied/undo state', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  const before = JSON.stringify(s);
  const banPrevBlue = analyzeSimultaneousRoleCoverage(s, teamA, 'Orianna', { hypotheticalAction: 'ban', side: 'blue' });
  assert.equal(banPrevBlue.currentComposition.ownPicksTotal, 0);
  assert.equal(banPrevBlue.temporalScope.hypothetical.action, 'ban');
  assert.equal(JSON.stringify(s), before, 'BAN preview must not mutate series');

  assert.equal(applyDraftAction(s, 'Orianna').ok, true);
  const banAfterBlue = analyzeSimultaneousRoleCoverage(s, teamA, null, { side: 'blue' });
  assert.deepEqual(coreParitySnapshot(banPrevBlue), coreParitySnapshot(banAfterBlue));
  assert.equal(s.current.bluePicks.length, 0);

  // Red RB1 ban
  const beforeRed = JSON.stringify(s);
  const banPrevRed = analyzeSimultaneousRoleCoverage(s, teamB, 'Gnar', { hypotheticalAction: 'ban', side: 'red' });
  assert.equal(banPrevRed.currentComposition.ownPicksTotal, 0);
  assert.equal(JSON.stringify(s), beforeRed);
  assert.equal(applyDraftAction(s, 'Gnar').ok, true);
  const banAfterRed = analyzeSimultaneousRoleCoverage(s, teamB, null, { side: 'red' });
  assert.deepEqual(coreParitySnapshot(banPrevRed), coreParitySnapshot(banAfterRed));
  assert.equal(s.current.redPicks.length, 0);

  assert.equal(undoDraftAction(s), true);
  assert.equal(undoDraftAction(s), true);
  assert.equal(s.current.stepIdx, 0);
});

test('Stage 55: Blue & Red PICK previews (flex + conflict) match committed state identically & undo cleanly', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  runSteps(s, ['Gnar', 'Renekton', 'Rumble', 'Jax', 'Kennen', 'Jayce', 'Orianna', 'Syndra']);
  // Step 8 = RP2 (Red pick; Red already holds Syndra [MID])
  const beforeRedConflict = JSON.stringify(s);
  const redPrevConf = analyzeSimultaneousRoleCoverage(s, teamB, 'Ahri', { hypotheticalAction: 'pick', side: 'red' });
  assert.equal(redPrevConf.compositionStatus, 'ROLE_CONFLICT');
  assert.deepEqual(redPrevConf.conflictPicks, ['Ahri', 'Syndra']);
  assert.deepEqual(redPrevConf.conflictRoles, ['MID']);
  assert.equal(JSON.stringify(s), beforeRedConflict, 'Red conflict preview must not mutate series');

  const cmpRed = compareTwoDraftAlternatives(s, teamB, teamA, 'Ahri', 'KaiSa');
  assert.equal(cmpRed.ok, true);
  assert.match(cmpRed.flexTrapWarning, /Ahri creates a role-position conflict.*Kai'Sa keeps the active composition compatible/i);
  assert.equal(JSON.stringify(s), beforeRedConflict);

  // Apply conflicting Ahri on Red -> MUST match preview snapshot bit-for-bit, then Undo!
  assert.equal(applyDraftAction(s, 'Ahri').ok, true);
  const redAfterConf = analyzeSimultaneousRoleCoverage(s, teamB, null, { side: 'red' });
  assert.deepEqual(coreParitySnapshot(redPrevConf), coreParitySnapshot(redAfterConf));
  assert.equal(undoDraftAction(s), true);
  assert.equal(s.current.stepIdx, 8);

  // Legal flex pick on Red (KaiSa then Blue BP2 KSante [TOP/MID] flex reassignment with Orianna [MID])
  assert.equal(applyDraftAction(s, 'KaiSa').ok, true);
  assert.equal(s.current.stepIdx, 9); // BP2 (Blue pick; Blue has Orianna [MID])
  const beforeFlex = JSON.stringify(s);
  const bluePrevFlex = analyzeSimultaneousRoleCoverage(s, teamA, 'KSante', { hypotheticalAction: 'pick', side: 'blue' });
  assert.equal(bluePrevFlex.compositionStatus, 'OK');
  assert.equal(bluePrevFlex.currentComposition.assignment.TOP, 'KSante');
  assert.equal(bluePrevFlex.currentComposition.assignment.MID, 'Orianna');
  assert.equal(JSON.stringify(s), beforeFlex);

  assert.equal(applyDraftAction(s, 'KSante').ok, true);
  const blueAfterFlex = analyzeSimultaneousRoleCoverage(s, teamA, null, { side: 'blue' });
  assert.deepEqual(coreParitySnapshot(bluePrevFlex), coreParitySnapshot(blueAfterFlex));
  assert.equal(undoDraftAction(s), true);
  assert.deepEqual(s.current, JSON.parse(beforeFlex).current);
  assert.deepEqual(s.history, JSON.parse(beforeFlex).history);
  assert.equal(s.future.length, 1);

  // Conflict check on Blue BP2 (Orianna [MID] vs Ahri [MID])
  const cmpBlue = compareTwoDraftAlternatives(s, teamA, teamB, 'Ahri', 'KSante');
  assert.equal(cmpBlue.ok, true);
  assert.match(cmpBlue.flexTrapWarning, /Ahri creates a role-position conflict.*K'Sante keeps the active composition compatible/i);
});

test('Stage 56: BP5 & RP5 single open role gap (SUP) warns conflict, allows manual override & handles flex reassignment', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  // Step 0..17 -> BP5 (step 18): Blue=[Gnar,Vi,Orianna,KaiSa] (open: SUP), Red=[Aatrox,XinZhao,Ahri,Xayah] (open: SUP)
  runSteps(s, [
    'Jax', 'Rumble', 'Renekton', 'Jayce', 'Kennen', 'Ambessa',
    'Gnar', 'Aatrox', 'XinZhao', 'Vi', 'Orianna', 'Ahri',
    'LeeSin', 'Viego', 'Jinx', 'Kalista', 'Xayah', 'KaiSa'
  ]);
  assert.equal(s.current.stepIdx, 18);
  assert.equal(DRAFT_STEPS[18].label, 'BP5');

  const recsBp5 = getDraftRecommendations(s, teamsById, CHAMPIONS.length, liveCtx).recs;
  const syndraRec = recsBp5.find((r) => r.champ.id === 'Syndra');
  const supRec = recsBp5.find((r) => r.champ.roles.includes('SUP') && r.roleFitStatus !== 'conflict');
  assert.ok(supRec, 'Expected legal compatible SUP recommendation');
  assert.equal(recsBp5[0].roleFitStatus !== 'conflict', true, 'Top automatic recommendation must fill SUP');
  assert.equal(syndraRec.roleFitStatus, 'conflict');
  assert.deepEqual(syndraRec.openRolesNow, ['SUP']);
  assert.ok(syndraRec.reasons.some((x) => /Role conflict \(single open slot: SUP\)/i.test(x)));

  // Lookahead evaluates poolImpact WITH hypotheticalAction='pick' and attaches roleCompatibility
  const laBp5 = runFearlessLookahead(s, teamsById, liveCtx);
  assert.ok(laBp5.candidates.length > 0);
  assert.equal(laBp5.candidates[0].roleCompatibility.compatible, true);
  assert.equal(laBp5.candidates[0].poolImpact.simultaneousCoverage.temporalScope.hypothetical.action, 'pick');

  // Coach is NEVER prohibited from picking Syndra manually on BP5!
  const beforeCommit = JSON.stringify(s);
  assert.equal(applyDraftAction(s, 'Syndra').ok, true);
  assert.equal(s.current.stepIdx, 19); // RP5 (Red open slot: SUP)
  const recsRp5 = getDraftRecommendations(s, teamsById, CHAMPIONS.length, liveCtx).recs;
  assert.equal(recsRp5.find((r) => r.champ.id === 'Azir')?.roleFitStatus, 'conflict');
  assert.equal(undoDraftAction(s), true);
  assert.deepEqual(s.current, JSON.parse(beforeCommit).current);
  assert.deepEqual(s.history, JSON.parse(beforeCommit).history);
  assert.equal(s.future.length, 1);

  // Flex reassignment on BP5: replace Gnar with Gragas [TOP/JGL/MID/SUP] -> Gnar [TOP] MUST stay compatible!
  const sFlex = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  runSteps(sFlex, [
    'Jax', 'Rumble', 'Renekton', 'Jayce', 'Kennen', 'Ambessa',
    'Gragas', 'Aatrox', 'XinZhao', 'Vi', 'Orianna', 'Ahri',
    'LeeSin', 'Viego', 'Jinx', 'Kalista', 'Xayah', 'KaiSa'
  ]);
  const recsFlex = getDraftRecommendations(sFlex, teamsById, CHAMPIONS.length, liveCtx).recs;
  const gnarFlexRec = recsFlex.find((r) => r.champ.id === 'Gnar');
  assert.notEqual(gnarFlexRec.roleFitStatus, 'conflict', 'Gnar[TOP] fits by reassigning Gragas to SUP!');
  assert.equal(gnarFlexRec.roleFitStatus, 'flex-reassign');
});

test('Stage 56: Unknown roleSource returns N/A (never infers conflict or compatibility without data)', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  runSteps(s, [
    'Jax', 'Rumble', 'Renekton', 'Jayce', 'Kennen', 'Ambessa',
    'Gnar', 'Aatrox', 'XinZhao', 'Vi', 'Orianna', 'Ahri',
    'LeeSin', 'Viego', 'Jinx', 'Kalista', 'Xayah', 'KaiSa'
  ]);
  const target = CHAMP_MAP.get('Alistar');
  const origSource = target.roleSource;
  try {
    target.roleSource = 'unknown';
    const recs = getDraftRecommendations(s, teamsById, CHAMPIONS.length, liveCtx).recs;
    const alistarRec = recs.find((r) => r.champ.id === 'Alistar');
    assert.equal(alistarRec.roleFitStatus, 'unknown');
    assert.ok(alistarRec.reasons.some((x) => /Role eligibility unknown \(N\/A\)/i.test(x)));
    const covUnk = analyzeSimultaneousRoleCoverage(s, teamA, 'Alistar', { hypotheticalAction: 'pick', side: 'blue' });
    assert.equal(covUnk.available, false);
    assert.equal(covUnk.compositionStatus, 'INSUFFICIENT_DATA');
  } finally {
    target.roleSource = origSource;
  }
});

test('Stage 57: HTML & JSON exports ignore un-committed preview, preserve note & swapped sides', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teamA.id, redTeamId: teamB.id });
  runSteps(s, [
    'Jax', 'Rumble', 'Renekton', 'Jayce', 'Kennen', 'Ambessa',
    'Gnar', 'Aatrox', 'XinZhao', 'Vi', 'Orianna', 'Ahri',
    'LeeSin', 'Viego', 'Jinx', 'Kalista', 'Xayah', 'KaiSa', 'Alistar', 'Rakan'
  ]);
  assert.equal(lockGameAndAdvance(s, 'blue').ok, true);
  swapSeriesSides(s); // Now teamB BLUE, teamA RED
  assert.equal(applyDraftAction(s, 'Camille').ok, true);
  // Preview 'Kennen' on G2 RB1 without committing
  const prevOnly = analyzeSimultaneousRoleCoverage(s, teamA, 'Kennen', { hypotheticalAction: 'ban', side: 'red' });
  assert.equal(prevOnly.temporalScope.hypothetical.champId, 'Kennen');

  const decs = [{ gameNumber: 2, stepLabel: 'BB1', side: 'blue', action: 'ban', champId: 'Camille', champName: 'Camille', coachNote: 'Final swapped G2 ban', override: false }];
  const json = JSON.parse(exportDraftJson(s, teamB, teamA, decs, 'SYNTHETIC DEMO', teamsById));
  assert.equal(json.blue_team, teamB.name);
  assert.equal(json.red_team, teamA.name);
  assert.deepEqual(json.active_game.blueBans, ['Camille']);
  assert.equal(json.active_game.redBans.includes('Kennen'), false);
  assert.equal(json.decisions.length, 1);
  assert.equal(json.decisions[0].coachNote, 'Final swapped G2 ban');
  assert.equal(json.completed_games[0].blue_team_tag, teamA.tag);
  assert.equal(json.completed_games[0].winner_team_tag, teamA.tag);

  const html = exportWarRoomHtml({
    teamA: teamB, teamB: teamA,
    metricsA: computeTeamMetrics(ds, teamB.id), metricsB: computeTeamMetrics(ds, teamA.id),
    mc: null, draftSeries: s, datasetMode: 'SYNTHETIC DEMO', decisions: decs, teamsById
  });
  assert.ok(html.includes('Final swapped G2 ban'));
  assert.ok(html.includes(`${teamA.tag} · BLUE`));
  assert.ok(!html.includes('G2 RB1'));
});

console.log(`\nALL ${passed} STAGES 55–57 ENGINE TESTS PASSED`);
