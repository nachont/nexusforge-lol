/**
 * Stage 58 — Out-of-Catalog Champion Audit (synthetic local fixtures only, zero GRID/keys).
 * Covers `Sion` and an unknown champion name (`MysteryChamp99` + banned `MysteryBan99`):
 *  - Preserves exact IDs and history evidence (games, outcomes, bans, KDA) — never drops or zeroes.
 *  - Never invents role, flexScore, blindScore, or curated provenance.
 *  - Never confuses unknown with illegal or zero.
 *  - Explains partial catalog coverage in Draft metrics, HTML, JSON, and CSV exports.
 */
import assert from 'node:assert/strict';
import { CHAMP_MAP } from '../src/data/champions.js';
import { parseCsv, parseGridJsonl } from '../src/engines/grid-parser.js';
import { buildDatasetFromGridMeta, buildDatasetFromGridFeed, resolveChampId } from '../src/engines/dataset-adapter.js';
import { computeTeamMetrics, computePlayerMetrics } from '../src/engines/macro-analytics.js';
import { createDraftSeries, validateSeriesIntegrity } from '../src/engines/fearless-engine.js';
import { analyzeSimultaneousRoleCoverage } from '../src/engines/pool-pressure.js';
import { exportWarRoomHtml, exportDraftJson, exportScoutingCsv } from '../src/engines/warroom-export.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

test('resolveChampId preserves Sion and unknown names verbatim without aliasing', () => {
  assert.equal(CHAMP_MAP.has('Sion'), false);
  assert.equal(CHAMP_MAP.has('MysteryChamp99'), false);
  assert.equal(resolveChampId('Sion'), 'Sion');
  assert.equal(resolveChampId('MysteryChamp99'), 'MysteryChamp99');
  assert.equal(resolveChampId('Azir'), 'Azir');
});

test('GRID meta import preserves Sion & MysteryChamp99 without inventing role/flex/blind/priority', () => {
  const gamesCsv = [
    'title,series_id,session,game_id,game_number,patch,session_valid,team1_id,team1_name,team2_id,team2_name,team1_side,winner_team_id',
    'lol,9001,1,10,1,16.24,true,tA,Alpha Team,tB,Beta Team,blue,tB'
  ].join('\n');
  const rosterCsv = [
    'title,series_id,session,game_id,team_id,player_id,player_name,character_name',
    'lol,9001,1,10,tA,p1,TopA,Gnar',
    'lol,9001,1,10,tB,p2,TopB,Sion',
    'lol,9001,1,10,tB,p3,MidB,MysteryChamp99'
  ].join('\n');
  const ds = buildDatasetFromGridMeta({ gamesRows: parseCsv(gamesCsv), rosterRows: parseCsv(rosterCsv) });
  const g = ds.games[0];
  const sionPick = g.redPicks.find((p) => p.champId === 'Sion');
  const unkPick = g.redPicks.find((p) => p.champId === 'MysteryChamp99');
  assert.ok(sionPick && unkPick, 'Exact out-of-catalog IDs must be preserved');
  assert.equal(sionPick.inCatalog, false);
  assert.equal(sionPick.role, 'Unknown');
  assert.equal(sionPick.roleSource, 'unknown');
  assert.equal(unkPick.inCatalog, false);
  assert.equal(unkPick.role, 'Unknown');
  assert.equal(unkPick.roleSource, 'unknown');
  // In-catalog Gnar WITHOUT explicit CSV role MUST NOT infer 'TOP' from champion registry!
  const gnarPick = g.bluePicks.find((p) => p.champId === 'Gnar');
  assert.equal(gnarPick.inCatalog, true);
  assert.equal(gnarPick.role, 'Unknown');
  assert.equal(gnarPick.roleObserved, false);
  assert.equal(gnarPick.catalogRoleSource, 'curated');

  const mB = computeTeamMetrics(ds, 'tB');
  assert.equal(mB.games, 1);
  assert.equal(mB.wins, 1);
  assert.equal(mB.winRate, 100);
  const sionStat = mB.topPicks.find((p) => p.champId === 'Sion');
  const unkStat = mB.topPicks.find((p) => p.champId === 'MysteryChamp99');
  assert.equal(sionStat.inCatalog, false);
  assert.equal(sionStat.role, 'Unknown');
  assert.equal(sionStat.flexScore, null);
  assert.equal(sionStat.blindScore, null);
  assert.equal(sionStat.kda, null);
  assert.equal(sionStat.games, 1);
  assert.equal(unkStat.role, 'Unknown');
  assert.equal(unkStat.flexScore, null);
  assert.equal(unkStat.blindScore, null);
  assert.deepEqual(mB.catalogCoverage.outsideCatalogIds, ['MysteryChamp99', 'Sion']);
  assert.equal(mB.catalogCoverage.hasPartialCoverage, true);

  // Target ban priority MUST NOT add fabricated flexScore=2 (+5) bonus!
  const sionBan = mB.targetBans.find((b) => b.champId === 'Sion');
  assert.equal(sionBan.priorityPartial, true);
  const expectedPrio = Math.round(1 * 5.5 + sionBan.adjWinRate * 0.45 + 0 * 7.5 + 0);
  assert.equal(sionBan.priority, expectedPrio, 'Out-of-catalog priority must not include fabricated flexScore bonus');

  const plB = computePlayerMetrics(ds, 'tB');
  assert.equal(plB.find((p) => p.id === 'p2').topChamps[0].inCatalog, false);
});

test('GRID JSONL event feed preserves Sion, MysteryChamp99 & banned MysteryBan99 without inventing role/stats', () => {
  const mkEnv = (id, seq, events) => JSON.stringify({
    id, seriesId: 's58', sequenceNumber: seq, occurredAt: '2026-12-01T12:00:00Z', events
  });
  const lines = [
    mkEnv('e1', 1, [{
      type: 'grid-started-feed', includesFullState: true,
      seriesState: {
        title: { nameShortened: 'lol' }, valid: true,
        games: [{
          id: 'g1', sequenceNumber: 1,
          teams: [
            { id: 'tA', name: 'Alpha', side: 'blue', won: false, players: [{ id: 'a1', name: 'A1', character: { name: 'Azir' }, kills: 2, deaths: 1, killAssistsReceived: 3 }] },
            { id: 'tB', name: 'Beta', side: 'red', won: true, players: [
              { id: 'b1', name: 'B1', character: { name: 'Sion' }, kills: 4, deaths: 0, killAssistsReceived: 5 },
              { id: 'b2', name: 'B2', character: { name: 'MysteryChamp99' } }
            ] }
          ]
        }]
      }
    }]),
    mkEnv('e2', 2, [{
      type: 'team-banned-character',
      actor: { id: 'tA', type: 'team', state: { id: 'tA', name: 'Alpha' } },
      target: { id: 'mb99', type: 'character', state: { name: 'MysteryBan99' } },
      seriesStateDelta: { games: [{ id: 'g1' }] }
    }]),
    mkEnv('e3', 3, [{ type: 'series-ended-game', includesFullState: false, seriesStateDelta: { games: [{ id: 'g1' }] } }])
  ].join('\n');

  const parsed = parseGridJsonl(lines);
  const ds = buildDatasetFromGridFeed(parsed);
  const g = ds.games[0];
  assert.equal(g.redPicks[0].champId, 'Sion');
  assert.equal(g.redPicks[0].role, 'Unknown');
  assert.equal(g.redPicks[0].inCatalog, false);
  assert.equal(g.redPicks[0].kills, 4);
  assert.equal(g.redPicks[1].champId, 'MysteryChamp99');
  assert.equal(g.redPicks[1].role, 'Unknown');
  assert.equal(g.redPicks[1].kills, null, 'Missing kills must remain null, never 0');
  assert.ok(g.blueBans.includes('MysteryBan99'));

  const mB = computeTeamMetrics(ds, 'tB');
  assert.deepEqual(mB.catalogCoverage.outsideCatalogIds, ['MysteryBan99', 'MysteryChamp99', 'Sion']);
  const banEntry = mB.bannedAgainst.find((b) => b.champId === 'MysteryBan99');
  assert.ok(banEntry && banEntry.inCatalog === false && banEntry.count === 1);
});

test('Unknown champions are NOT rejected as illegal in draft integrity, yield N/A in role coverage & disclose cleanly in HTML/JSON/CSV', () => {
  const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'tA', redTeamId: 'tB' });
  s.current = { stepIdx: 2, blueBans: ['Sion'], redBans: ['MysteryBan99'], bluePicks: [], redPicks: [] };
  assert.equal(validateSeriesIntegrity(s), true, 'Out-of-catalog IDs must NOT be rejected as illegal');

  const sPick = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'tA', redTeamId: 'tB' });
  sPick.current = { stepIdx: 7, blueBans: [], redBans: [], bluePicks: ['Sion'], redPicks: [] };
  const cov = analyzeSimultaneousRoleCoverage(sPick, { id: 'tA', name: 'Alpha', roster: [] }, null, { side: 'blue' });
  assert.equal(cov.available, false);
  assert.equal(cov.compositionStatus, 'INSUFFICIENT_DATA');
  assert.match(cov.summary, /^N\/A.*Sion/);

  const ds = buildDatasetFromGridMeta({
    gamesRows: parseCsv('title,series_id,session,game_id,game_number,patch,session_valid,team1_id,team1_name,team2_id,team2_name,team1_side,winner_team_id\nlol,1,1,1,1,16.24,true,tA,Alpha,tB,Beta,blue,tB'),
    rosterRows: parseCsv('title,series_id,session,game_id,team_id,player_id,player_name,character_name\nlol,1,1,1,tB,p1,P1,Sion\nlol,1,1,1,tB,p2,P2,MysteryChamp99')
  });
  const mA = computeTeamMetrics(ds, 'tA');
  const mB = computeTeamMetrics(ds, 'tB');
  const html = exportWarRoomHtml({
    teamA: ds.teams[0], teamB: ds.teams[1], metricsA: mA, metricsB: mB,
    mc: null, draftSeries: s, datasetMode: 'METADATA ONLY'
  });
  assert.ok(html.includes('Partial Catalog Coverage'));
  assert.ok(html.includes('Outside catalog'));
  assert.ok(html.includes('MysteryBan99'));
  assert.ok(html.includes('MysteryChamp99'));
  assert.ok(html.includes('Sion'));
  assert.ok(html.includes('(flex N/A)'));
  assert.ok(html.includes('NOT treated as illegal picks or zero-game entries'));

  const jsonSeriesOnly = JSON.parse(exportDraftJson(s, ds.teams[0], ds.teams[1], [], 'METADATA ONLY'));
  assert.equal(jsonSeriesOnly.catalog_coverage.has_partial_coverage, true);
  assert.deepEqual(jsonSeriesOnly.catalog_coverage.outside_catalog_ids, ['MysteryBan99', 'Sion']);

  const jsonWithMetrics = JSON.parse(exportDraftJson(s, ds.teams[0], ds.teams[1], [], 'METADATA ONLY', null, { metricsA: mA, metricsB: mB }));
  assert.equal(jsonWithMetrics.catalog_coverage.has_partial_coverage, true);
  assert.deepEqual(jsonWithMetrics.catalog_coverage.outside_catalog_ids, ['MysteryBan99', 'MysteryChamp99', 'Sion']);

  const csv = exportScoutingCsv('Beta', mB, 'METADATA ONLY');
  assert.ok(csv.includes('"Sion","N/A"'));
  assert.ok(csv.includes('"MysteryChamp99","N/A"'));
  const sionLine = csv.split('\n').find((l) => l.includes('"Sion"'));
  const cols = sionLine.split(',');
  const prioCol = Number(cols[cols.length - 1].replace(/"/g, ''));
  assert.equal(prioCol, mB.targetBans.find((b) => b.champId === 'Sion').priority, 'CSV priority must match metrics without fake flex bonus');
});

console.log(`\nALL ${passed} OUT-OF-CATALOG CHAMPION TESTS PASSED`);
