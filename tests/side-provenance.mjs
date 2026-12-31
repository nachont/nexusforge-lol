/**
 * Stage 60 — Order-Invariant Team Side Provenance Suite (parser -> adapter -> analytics -> export).
 * Synthetic local fixtures only (zero GRID, zero API keys).
 * Covers:
 *  - Both sides `unknown` (normal vs reversed `teams` order): NO fallback to first team;
 *    team identity, picks, bans & winner-by-ID preserved; side metrics (Blue/Red WR, GD@15,
 *    objective side attribution, SIDE_GAP) stay N/A.
 *  - Duplicate sides `blue`/`blue` and `red`/`red`: marked `sideSource: 'conflict'`,
 *    `INCOMPLETE FEED`, never assigned Blue/Red by array order.
 *  - Single explicit side first (`[red, unknown]` and `[blue, unknown]`): distinguished cleanly
 *    as valid `sideSource: 'elimination'` with `inferredSideTeamId`.
 *  - Explicit opposite sides reversed (`[red, blue]`): `sideSource: 'explicit'`.
 *  - CSV meta parity (missing `team1_side`, `red` only elimination, duplicate `blue`/`blue`).
 *  - Active manual Draft choice stays strictly separate from unknown historical sides.
 */
import assert from 'node:assert/strict';
import { parseCsv, parseGridJsonl, resolveTwoTeamSides } from '../src/engines/grid-parser.js';
import { buildDatasetFromGridFeed, buildDatasetFromGridMeta } from '../src/engines/dataset-adapter.js';
import { computeTeamMetrics } from '../src/engines/macro-analytics.js';
import { detectOpponentExploits } from '../src/engines/opponent-exploits.js';
import { computePairSynergies } from '../src/engines/pair-synergy.js';
import { computeLaneMatchup } from '../src/engines/matchup-engine.js';
import { analyzeSeriesPreObjectiveSummary } from '../src/engines/pre-objective.js';
import { createDraftSeries } from '../src/engines/fearless-engine.js';
import { exportWarRoomHtml } from '../src/engines/warroom-export.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

function makeJsonlFeed(teams, { extraEvents = [] } = {}) {
  const lines = [
    JSON.stringify({
      id: 'e1', seriesId: 's60', sequenceNumber: 1, occurredAt: '2026-12-01T12:00:00Z',
      events: [{
        type: 'grid-started-feed', includesFullState: true,
        seriesState: {
          title: { nameShortened: 'lol' }, valid: true,
          games: [{ id: 'g1', sequenceNumber: 1, teams }]
        }
      }]
    }),
    ...extraEvents.map((ev, i) => JSON.stringify({
      id: `ex${i}`, seriesId: 's60', sequenceNumber: 2 + i, occurredAt: `2026-12-01T12:0${i + 1}:00Z`, events: [ev]
    })),
    JSON.stringify({
      id: 'end1', seriesId: 's60', sequenceNumber: 10, occurredAt: '2026-12-01T12:30:00Z',
      events: [{ type: 'series-ended-game', includesFullState: false, seriesStateDelta: { games: [{ id: 'g1' }] } }]
    })
  ];
  return lines.join('\n');
}

const mkTeam = (id, name, side, won, champ, role = null) => ({
  id, name, side, won,
  players: [{ id: `${id}-p1`, name: `${name}P1`, character: { name: champ }, ...(role ? { role } : {}), kills: 3, deaths: 1, killAssistsGiven: 4 }]
});

test('resolveTwoTeamSides is strictly order-invariant across explicit, elimination, unknown & conflict pairs', () => {
  const A = { id: 'A' }, B = { id: 'B' };
  const exp1 = resolveTwoTeamSides(A, 'blue', B, 'red');
  const exp2 = resolveTwoTeamSides(B, 'red', A, 'blue');
  assert.equal(exp1.sideSource, 'explicit');
  assert.deepEqual([exp1.blueTeam.id, exp1.redTeam.id], ['A', 'B']);
  assert.deepEqual([exp2.blueTeam.id, exp2.redTeam.id], ['A', 'B']);

  const elRed1 = resolveTwoTeamSides(A, 'red', B, 'unknown');
  const elRed2 = resolveTwoTeamSides(B, null, A, 'RED');
  assert.equal(elRed1.sideSource, 'elimination');
  assert.equal(elRed1.inferredSideTeamId, 'B');
  assert.deepEqual([elRed1.blueTeam.id, elRed1.redTeam.id], ['B', 'A']);
  assert.deepEqual([elRed2.blueTeam.id, elRed2.redTeam.id], ['B', 'A']);

  const unk = resolveTwoTeamSides(A, 'unknown', B, '');
  assert.equal(unk.sidesKnown, false);
  assert.equal(unk.sideSource, 'unknown');
  assert.equal(unk.sideConflict, false);
  assert.equal(unk.blueTeam, null);
  assert.equal(unk.redTeam, null);

  for (const dupSide of ['blue', 'red']) {
    const conf = resolveTwoTeamSides(A, dupSide, B, dupSide);
    assert.equal(conf.sidesKnown, false);
    assert.equal(conf.sideSource, 'conflict');
    assert.equal(conf.sideConflict, true);
    assert.equal(conf.blueTeam, null);
    assert.equal(conf.redTeam, null);
  }
});

test('Parser->adapter->metrics->export with BOTH sides unknown & reversed teams: order-invariant, winner-by-ID kept, side metrics N/A', () => {
  const tA = mkTeam('tA', 'Alpha', 'unknown', true, 'Ahri', 'MID');
  const tB = mkTeam('tB', 'Beta', 'unknown', false, 'Orianna', 'MID');
  const drakeEvt = {
    type: 'player-completed-slayDragon',
    actor: { id: 'tA-p1', type: 'player', state: { name: 'AlphaP1', side: 'blue' } },
    seriesStateDelta: { games: [{ id: 'g1' }] }
  };
  const banEvt = {
    type: 'team-banned-character',
    actor: { id: 'tB', type: 'team', state: { id: 'tB', name: 'Beta' } },
    target: { id: 'bn1', type: 'character', state: { name: 'Azir' } },
    seriesStateDelta: { games: [{ id: 'g1' }] }
  };
  const ds1 = buildDatasetFromGridFeed(parseGridJsonl(makeJsonlFeed([tA, tB], { extraEvents: [drakeEvt, banEvt] })));
  const ds2 = buildDatasetFromGridFeed(parseGridJsonl(makeJsonlFeed([tB, tA], { extraEvents: [drakeEvt, banEvt] })));

  for (const ds of [ds1, ds2]) {
    const g = ds.games[0];
    assert.equal(g.sidesKnown, false);
    assert.equal(g.sideSource, 'unknown');
    assert.equal(g.sideConflict, false);
    assert.equal(g.blueTeamId, null);
    assert.equal(g.redTeamId, null);
    assert.equal(g.bluePicks, null);
    assert.equal(g.redPicks, null);
    assert.equal(g.winnerTeamId, 'tA', 'Winner by ID must be preserved!');
    assert.equal(g.winnerSide, null, 'Winner side must stay null when sides unknown!');
    assert.deepEqual(g.teamIds, ['tA', 'tB']);
    assert.equal(ds.diagnostics.unknownSideGames, 1);
  }
  assert.deepEqual(ds1.teams.map((t) => t.id), ds2.teams.map((t) => t.id));
  assert.equal(ds1.series[0].teamAId, ds2.series[0].teamAId);
  assert.equal(ds1.series[0].scoreA, 1);
  assert.equal(ds2.series[0].scoreA, 1);

  const mA1 = computeTeamMetrics(ds1, 'tA');
  const mA2 = computeTeamMetrics(ds2, 'tA');
  assert.equal(mA1.games, 1);
  assert.equal(mA1.wins, 1);
  assert.equal(mA1.winRate, 100);
  assert.equal(mA1.blueWr, null);
  assert.equal(mA1.redWr, null);
  assert.equal(mA1.firstDrakePct, null);
  assert.equal(mA1.unknownSideGames, 1);
  assert.equal(mA1.topPicks[0].champId, 'Ahri');
  assert.equal(mA1.topPicks[0].bansAgainst, 0);
  assert.equal(mA1.bannedAgainst[0].champId, 'Azir');
  assert.deepEqual(mA1.provenance.blueWr.value, null);
  assert.equal(mA1.provenance.blueWr.available, false);
  assert.deepEqual(mA1.winRate, mA2.winRate);

  // Downstream consumers abstain from inventing side exploits/matchups
  assert.equal(detectOpponentExploits(ds1, 'tA', mA1).some((e) => e.tag === 'SIDE_GAP'), false);
  assert.equal(computeLaneMatchup(ds1, { role: 'MID', allyChamp: 'Ahri', enemyChamp: 'Orianna' }).available, false);
  const syn = computePairSynergies(ds1, 'tA', { minGames: 1 });
  assert.equal(syn.botDuos.length, 0);
  const poSum = analyzeSeriesPreObjectiveSummary(ds1.games, { source: 'grid-feed', seriesId: 's60' });
  assert.ok(!poSum.perGame[0].blueTeamName.includes('null'));

  // Active manual draft series with tA Blue / tB Red stays separate from unknown historical sides!
  const manualDraft = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'tA', redTeamId: 'tB' });
  const html = exportWarRoomHtml({
    teamA: ds1.teams[0], teamB: ds1.teams[1], metricsA: mA1, metricsB: computeTeamMetrics(ds1, 'tB'),
    mc: null, draftSeries: manualDraft, datasetMode: 'LOCAL GRID DATA'
  });
  assert.ok(html.includes('Unknown/Conflicting Historical Sides'));
  assert.ok(html.includes('independent') || html.includes('separate from the active manual Blue/Red draft board'));
});

test('Duplicate blue/blue & red/red sides mark conflict + INCOMPLETE FEED and preserve winner by ID', () => {
  for (const dup of ['blue', 'red']) {
    const tA = mkTeam('tA', 'Alpha', dup, false, 'Gnar', 'TOP');
    const tB = mkTeam('tB', 'Beta', dup, true, 'Aatrox', 'TOP');
    const ds = buildDatasetFromGridFeed(parseGridJsonl(makeJsonlFeed([tA, tB])));
    assert.equal(ds.modeLabel, 'INCOMPLETE FEED');
    assert.equal(ds.diagnostics.duplicateSideGames, 1);
    const g = ds.games[0];
    assert.equal(g.sidesKnown, false);
    assert.equal(g.sideSource, 'conflict');
    assert.equal(g.sideConflict, true);
    assert.equal(g.blueTeamId, null);
    assert.equal(g.redTeamId, null);
    assert.equal(g.winnerTeamId, 'tB');
    assert.equal(g.winnerSide, null);
    const mB = computeTeamMetrics(ds, 'tB');
    assert.equal(mB.winRate, 100);
    assert.equal(mB.blueWr, null);
    assert.equal(mB.redWr, null);
  }
});

test('Single explicit RED first ([red, unknown]) & [red, blue] reversed deduce sides validly without order bias', () => {
  const redFirst = mkTeam('tR', 'RedOrg', 'red', true, 'Jinx', 'ADC');
  const unkSecond = mkTeam('tB', 'BlueOrg', 'unknown', false, 'KaiSa', 'ADC');
  const dsElim = buildDatasetFromGridFeed(parseGridJsonl(makeJsonlFeed([redFirst, unkSecond])));
  const gE = dsElim.games[0];
  assert.equal(gE.sidesKnown, true);
  assert.equal(gE.sideSource, 'elimination');
  assert.equal(gE.inferredSideTeamId, 'tB');
  assert.equal(gE.blueTeamId, 'tB');
  assert.equal(gE.redTeamId, 'tR');
  assert.equal(gE.winnerTeamId, 'tR');
  assert.equal(gE.winnerSide, 'red');
  assert.equal(dsElim.diagnostics.eliminationSideGames, 1);
  assert.equal(computeTeamMetrics(dsElim, 'tR').redWr, 100);
  assert.equal(computeTeamMetrics(dsElim, 'tB').blueWr, 0);

  // CSV parity: missing team1_side -> unknown; red-only -> elimination; duplicate blue/blue -> conflict
  const mkCsv = (hdr, row) => buildDatasetFromGridMeta({ gamesRows: parseCsv(`${hdr}\n${row}`), rosterRows: [] });
  const cUnk = mkCsv(
    'title,series_id,session,game_id,game_number,patch,session_valid,team1_id,team1_name,team2_id,team2_name,team1_side,winner_team_id',
    'lol,1,1,1,1,16.24,true,tA,Alpha,tB,Beta,,tA'
  );
  assert.equal(cUnk.games[0].sidesKnown, false);
  assert.equal(cUnk.games[0].sideSource, 'unknown');
  assert.equal(cUnk.games[0].winnerTeamId, 'tA');
  assert.equal(cUnk.games[0].winnerSide, null);

  const cRed = mkCsv(
    'title,series_id,session,game_id,game_number,patch,session_valid,team1_id,team1_name,team2_id,team2_name,team1_side,winner_team_id',
    'lol,1,1,1,1,16.24,true,tA,Alpha,tB,Beta,red,tA'
  );
  assert.equal(cRed.games[0].sideSource, 'elimination');
  assert.equal(cRed.games[0].blueTeamId, 'tB');
  assert.equal(cRed.games[0].redTeamId, 'tA');
  assert.equal(cRed.games[0].winnerSide, 'red');

  const cDup = mkCsv(
    'title,series_id,session,game_id,game_number,patch,session_valid,team1_id,team1_name,team2_id,team2_name,team1_side,team2_side,winner_team_id',
    'lol,1,1,1,1,16.24,true,tA,Alpha,tB,Beta,blue,blue,tB'
  );
  assert.equal(cDup.games[0].sideSource, 'conflict');
  assert.equal(cDup.games[0].sideConflict, true);
  assert.equal(cDup.games[0].winnerTeamId, 'tB');
  assert.equal(cDup.games[0].winnerSide, null);
});

console.log(`\nALL ${passed} SIDE-PROVENANCE & ORDER-INVARIANCE TESTS PASSED`);
