/**
 * Stage 62 — Multi-Game Player Role Aggregation & Cross-Role Isolation Suite.
 * Synthetic local fixtures only (zero GRID, zero API keys).
 * Verifies order invariance across JSONL & CSV for:
 *  - Tie (`1 TOP Sion`, `1 MID Syndra`): `role: 'FLEX'`, `FLEX (MID:1 / TOP:1)`
 *  - Unequal frequency (`2 MID`, `1 TOP`): `role: 'MID'`, `MID (MID:2 / TOP:1)`, `TOP` kept separate
 *  - Missing roles (`1 TOP` + `1 Unknown`, and all `Unknown`): `unknownRoleGames` tracked, never leaked
 *  - Substitute player (`blueSub`): preserved cleanly with own role distribution
 *  - Downstream invariance: `computePlayerMetrics`, `computeTeamMetrics`, `analyzePoolPressure`
 *    (strictly `mainsByRole`, zero MID->TOP contamination), `getDraftRecommendations`, `exportScoutingCsv`
 */
import assert from 'node:assert/strict';
import { parseCsv } from '../src/engines/grid-parser.js';
import { buildDatasetFromGridFeed, buildDatasetFromGridMeta } from '../src/engines/dataset-adapter.js';
import { computeTeamMetrics, computePlayerMetrics } from '../src/engines/macro-analytics.js';
import { analyzePoolPressure } from '../src/engines/pool-pressure.js';
import { createDraftSeries, getDraftRecommendations } from '../src/engines/fearless-engine.js';
import { exportScoutingCsv } from '../src/engines/warroom-export.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

const mkGame = (gameId, gameNumber, bluePlayers, redWon = false) => ({
  seriesId: '62', gameId, gameNumber,
  teams: [
    { id: 'tB', name: 'BlueOrg', side: 'blue', won: !redWon, players: bluePlayers },
    { id: 'tR', name: 'RedOrg', side: 'red', won: redWon, players: [{ id: 'red0', name: 'R0', champion: 'Orianna', role: 'MID' }] }
  ]
});

test('Exact reproduced tie (G1 TOP Sion, G2 MID Syndra): reversing validGames keeps FLEX + counts + mainsByRole identical', () => {
  const g1 = mkGame('1', 1, [{ id: 'blue0', name: 'B0', champion: 'Sion', role: 'TOP' }]);
  const g2 = mkGame('2', 2, [{ id: 'blue0', name: 'B0', champion: 'Syndra', role: 'MID' }]);

  const dsFwd = buildDatasetFromGridFeed({ totalEvents: 0, validGames: [g1, g2] });
  const dsRev = buildDatasetFromGridFeed({ totalEvents: 0, validGames: [g2, g1] });

  const b0Fwd = dsFwd.teams.find((t) => t.id === 'tB').roster.find((p) => p.id === 'blue0');
  const b0Rev = dsRev.teams.find((t) => t.id === 'tB').roster.find((p) => p.id === 'blue0');
  assert.deepEqual(b0Fwd.role, 'FLEX');
  assert.deepEqual(b0Rev.role, 'FLEX');
  assert.equal(b0Fwd.observedRole, null);
  assert.equal(b0Fwd.isFlexRole, true);
  assert.equal(b0Fwd.roleSource, 'multi-explicit');
  assert.deepEqual(b0Fwd.tiedRoles, ['MID', 'TOP']);
  assert.deepEqual(b0Fwd.roleCounts, { MID: 1, TOP: 1 });
  assert.equal(b0Fwd.roleLabel, 'FLEX (MID:1 / TOP:1)');
  assert.deepEqual(b0Fwd.mainsByRole, { MID: ['Syndra'], TOP: ['Sion'] });
  assert.deepEqual(b0Fwd, b0Rev, 'Reversing validGames must yield bit-exact identical roster entry');

  // Downstream metrics, pool comfort isolation & draft recommendations stay identical!
  const plFwd = computePlayerMetrics(dsFwd, 'tB');
  const plRev = computePlayerMetrics(dsRev, 'tB');
  assert.equal(plFwd[0].role, 'FLEX');
  assert.equal(plFwd[0].roleLabel, 'FLEX (MID:1 / TOP:1)');
  assert.deepEqual(plFwd[0].champsByRole, { MID: { Syndra: 1 }, TOP: { Sion: 1 } });
  assert.deepEqual(
    plFwd.map(({ role, roleCounts, roleLabel, champsByRole }) => ({ role, roleCounts, roleLabel, champsByRole })),
    plRev.map(({ role, roleCounts, roleLabel, champsByRole }) => ({ role, roleCounts, roleLabel, champsByRole }))
  );

  // Pool pressure MUST isolate Sion->TOP and Syndra->MID (never leak Syndra into TOP comfort!)
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'tB', redTeamId: 'tR' });
  const ppFwd = analyzePoolPressure(s, dsFwd.teams.find((t) => t.id === 'tB'));
  const ppRev = analyzePoolPressure(s, dsRev.teams.find((t) => t.id === 'tB'));
  assert.equal(ppFwd.find((r) => r.role === 'TOP').comfortLeft, 1);
  assert.equal(ppFwd.find((r) => r.role === 'MID').comfortLeft, 1);
  assert.equal(ppFwd.find((r) => r.role === 'ADC').comfortLeft, 0);
  assert.deepEqual(ppFwd, ppRev);

  const teamsFwd = new Map(dsFwd.teams.map((t) => [t.id, t]));
  const teamsRev = new Map(dsRev.teams.map((t) => [t.id, t]));
  const recFwd = getDraftRecommendations(s, teamsFwd, 8, { allyMetrics: computeTeamMetrics(dsFwd, 'tB'), oppMetrics: computeTeamMetrics(dsFwd, 'tR') });
  const recRev = getDraftRecommendations(s, teamsRev, 8, { allyMetrics: computeTeamMetrics(dsRev, 'tB'), oppMetrics: computeTeamMetrics(dsRev, 'tR') });
  assert.deepEqual(recFwd.recs.map((r) => ({ id: r.champ.id, score: r.score })), recRev.recs.map((r) => ({ id: r.champ.id, score: r.score })));
});

test('Skewed frequency (2 MID, 1 TOP), missing roles & substitute preserve order invariance and never contaminate mainsByRole', () => {
  const g1 = mkGame('1', 1, [{ id: 'blue0', name: 'B0', champion: 'Sion', role: 'TOP' }]);
  const g2 = mkGame('2', 2, [{ id: 'blue0', name: 'B0', champion: 'Syndra', role: 'MID' }, { id: 'blueSub', name: 'Sub', champion: 'Rell', role: 'SUP' }]);
  const g3 = mkGame('3', 3, [{ id: 'blue0', name: 'B0', champion: 'Ahri', role: 'MID' }]);
  const g4 = mkGame('4', 4, [{ id: 'blue0', name: 'B0', champion: 'Jinx' }]); // undocumented role!
  const g5 = mkGame('5', 5, [{ id: 'bUnk', name: 'Unk', champion: 'Gnar' }]); // all undocumented

  const dsFwd = buildDatasetFromGridFeed({ totalEvents: 0, validGames: [g1, g2, g3, g4, g5] });
  const dsRev = buildDatasetFromGridFeed({ totalEvents: 0, validGames: [g5, g4, g3, g2, g1] });

  const rFwd = dsFwd.teams.find((t) => t.id === 'tB').roster;
  const rRev = dsRev.teams.find((t) => t.id === 'tB').roster;
  assert.equal(rFwd.length, 3);
  assert.deepEqual(rFwd.map(({ id, role, roleCounts, unknownRoleGames, roleLabel, mainsByRole }) => ({ id, role, roleCounts, unknownRoleGames, roleLabel, mainsByRole })),
    rRev.map(({ id, role, roleCounts, unknownRoleGames, roleLabel, mainsByRole }) => ({ id, role, roleCounts, unknownRoleGames, roleLabel, mainsByRole })));

  const b0 = rFwd.find((p) => p.id === 'blue0');
  assert.equal(b0.role, 'MID');
  assert.equal(b0.isFlexRole, true);
  assert.deepEqual(b0.roleCounts, { MID: 2, TOP: 1 });
  assert.equal(b0.unknownRoleGames, 1);
  assert.equal(b0.roleLabel, 'MID (MID:2 / TOP:1, N/A:1)');
  assert.deepEqual(b0.mainsByRole, { MID: ['Ahri', 'Syndra'], TOP: ['Sion'] }, 'Jinx (unknown role) must NOT leak into MID or TOP');

  const sub = rFwd.find((p) => p.id === 'blueSub');
  assert.equal(sub.role, 'SUP');
  assert.deepEqual(sub.mainsByRole, { SUP: ['Rell'] });

  const unk = rFwd.find((p) => p.id === 'bUnk');
  assert.equal(unk.role, 'Unknown');
  assert.equal(unk.roleLabel, 'N/A');
  assert.equal(unk.unknownRoleGames, 1);
  assert.deepEqual(unk.mainsByRole, {});
});

test('CSV meta parity: reversed game/roster rows keep FLEX tie, partial unknown & CSV roleLabel identical', () => {
  const gRows = [
    'lol,62,1,1,1,16.24,true,tB,BlueOrg,tR,RedOrg,blue,tB',
    'lol,62,1,2,2,16.24,true,tB,BlueOrg,tR,RedOrg,blue,tB',
    'lol,62,1,3,3,16.24,true,tB,BlueOrg,tR,RedOrg,blue,tB'
  ];
  const gHdr = 'title,series_id,session,game_id,game_number,patch,session_valid,team1_id,team1_name,team2_id,team2_name,team1_side,winner_team_id';
  const rRows = [
    'lol,62,1,1,tB,blue0,B0,Sion,TOP',
    'lol,62,1,2,tB,blue0,B0,Syndra,MID',
    'lol,62,1,3,tB,blue0,B0,Jinx,',
    'lol,62,1,2,tB,blueSub,Sub,Rell,SUPPORT'
  ];
  const rHdr = 'title,series_id,session,game_id,team_id,player_id,player_name,character_name,role';
  const m1 = buildDatasetFromGridMeta({ gamesRows: parseCsv([gHdr, ...gRows].join('\n')), rosterRows: parseCsv([rHdr, ...rRows].join('\n')) });
  const m2 = buildDatasetFromGridMeta({ gamesRows: parseCsv([gHdr, ...[...gRows].reverse()].join('\n')), rosterRows: parseCsv([rHdr, ...[...rRows].reverse()].join('\n')) });

  const b01 = m1.teams.find((t) => t.id === 'tB').roster.find((p) => p.id === 'blue0');
  const b02 = m2.teams.find((t) => t.id === 'tB').roster.find((p) => p.id === 'blue0');
  assert.equal(b01.role, 'FLEX');
  assert.equal(b01.roleLabel, 'FLEX (MID:1 / TOP:1, N/A:1)');
  assert.deepEqual(b01.mainsByRole, { MID: ['Syndra'], TOP: ['Sion'] });
  assert.equal(b01.roleLabel, b02.roleLabel);
  assert.deepEqual(b01.roleCounts, b02.roleCounts);
  assert.deepEqual(b01.mainsByRole, b02.mainsByRole);

  const sub = m1.teams.find((t) => t.id === 'tB').roster.find((p) => p.id === 'blueSub');
  assert.equal(sub.role, 'SUP');

  // Verify CSV scouting export uses observed role (no leak across roles)
  const tm = computeTeamMetrics(m1, 'tB');
  const csv = exportScoutingCsv('BlueOrg', tm, 'METADATA ONLY');
  assert.ok(csv.includes('"Sion","TOP"'));
  assert.ok(csv.includes('"Syndra","MID"'));
  assert.ok(csv.includes('"Jinx","N/A"'));
});

console.log(`\nALL ${passed} PLAYER ROLE-AGGREGATION & INVARIANCE TESTS PASSED`);
