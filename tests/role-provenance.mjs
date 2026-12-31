/**
 * Stage 59 — Role Provenance & Permutation Invariance Suite (synthetic local fixtures only).
 * Proves:
 *  - Undocumented player roles NEVER fall back to array index (`ROLES[i]`) OR champion primaryRole.
 *  - Reversing `players` in `buildDatasetFromGridFeed` or rows in `rosters.csv` leaves every
 *    player's observed role (`Unknown` / `N/A`), metrics, synergies, matchups & exports identical.
 *  - Technical slot (`slotIndex`) is strictly separated from observed role (`observedRole`).
 *  - Substitutes in multi-game feeds and CSVs are preserved without overwriting starters or roles.
 *  - Explicit valid role tokens (`TOP`, `jungle`, `MIDDLE`, `bot`, `SUPPORT`) are preserved
 *    verbatim (normalized) even when permuted, and power pair-synergy / lane-matchup analytics.
 *  - Non-role tokens and `{ x, y }` position objects stay `null` / `'Unknown'`.
 */
import assert from 'node:assert/strict';
import { parseCsv, parseGridJsonl } from '../src/engines/grid-parser.js';
import { buildDatasetFromGridFeed, buildDatasetFromGridMeta, normalizeExplicitRole } from '../src/engines/dataset-adapter.js';
import { computeTeamMetrics, computePlayerMetrics } from '../src/engines/macro-analytics.js';
import { computePairSynergies } from '../src/engines/pair-synergy.js';
import { computeLaneMatchup } from '../src/engines/matchup-engine.js';
import { exportWarRoomHtml, exportScoutingCsv } from '../src/engines/warroom-export.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

const makeFeedPlayers = (prefix, champs, roles = null) => champs.map((champion, i) => {
  const p = { id: `${prefix}${i}`, name: `${prefix}Player${i}`, champion, kills: i, deaths: 1, assists: 2 };
  if (roles) p.role = roles[i];
  return p;
});

test('normalizeExplicitRole accepts only explicit valid role strings (never objects/aliases/guesses)', () => {
  assert.equal(normalizeExplicitRole('TOP'), 'TOP');
  assert.equal(normalizeExplicitRole(' jungle '), 'JGL');
  assert.equal(normalizeExplicitRole('MIDDLE'), 'MID');
  assert.equal(normalizeExplicitRole('bot'), 'ADC');
  assert.equal(normalizeExplicitRole('SUPPORT'), 'SUP');
  assert.equal(normalizeExplicitRole('utility'), 'SUP');
  for (const bad of ['', '   ', null, undefined, 'unknown', 'flex', 'fill', 'coach', 'TOP/MID', 0, true, { x: 100, y: 200 }]) {
    assert.equal(normalizeExplicitRole(bad), null, `Expected null for ${JSON.stringify(bad)}`);
  }
});

test('Exact reproduced case: reversing 5 role-less players (Sion, New Hero, Ahri, Jinx, Rell) never flips blue0 from TOP to SUP', () => {
  const champs = ['Sion', 'New Hero', 'Ahri', 'Jinx', 'Rell'];
  const build = (reverse) => {
    const bp = makeFeedPlayers('blue', champs);
    const rp = makeFeedPlayers('red', champs);
    if (reverse) { bp.reverse(); rp.reverse(); }
    return buildDatasetFromGridFeed({
      totalEvents: 0,
      validGames: [{
        seriesId: '17',
        gameId: '42',
        teams: [
          { id: 'tB', name: 'BlueTeam', side: 'blue', won: true, players: bp },
          { id: 'tR', name: 'RedTeam', side: 'red', won: false, players: rp }
        ]
      }]
    });
  };
  const dsFwd = build(false);
  const dsRev = build(true);

  const b0FwdRoster = dsFwd.teams.find((t) => t.id === 'tB').roster.find((p) => p.id === 'blue0');
  const b0RevRoster = dsRev.teams.find((t) => t.id === 'tB').roster.find((p) => p.id === 'blue0');
  const b0FwdPick = dsFwd.games[0].bluePicks.find((p) => p.playerId === 'blue0');
  const b0RevPick = dsRev.games[0].bluePicks.find((p) => p.playerId === 'blue0');
  assert.equal(b0FwdRoster.slotIndex, 0);
  assert.equal(b0RevRoster.slotIndex, 4);
  for (const rec of [b0FwdRoster, b0RevRoster, b0FwdPick, b0RevPick]) {
    assert.equal(rec.role, 'Unknown');
    assert.equal(rec.observedRole, null);
    assert.equal(rec.roleObserved, false);
    assert.equal(rec.roleSource, 'unknown');
  }
  // Even curated champions (Ahri, Jinx, Rell) must NEVER infer roles from catalog!
  for (const champ of champs) {
    const pF = dsFwd.games[0].bluePicks.find((p) => p.champId === champ);
    const pR = dsRev.games[0].bluePicks.find((p) => p.champId === champ);
    assert.equal(pF.role, 'Unknown', `${champ} must not infer role`);
    assert.equal(pR.role, 'Unknown', `${champ} must not infer role when reversed`);
  }

  // Metrics, synergies, matchups & exports stay strictly identical & show N/A!
  const mFwd = computeTeamMetrics(dsFwd, 'tB');
  const mRev = computeTeamMetrics(dsRev, 'tB');
  assert.deepEqual(
    mFwd.topPicks.map((p) => ({ id: p.champId, role: p.role, games: p.games, wr: p.winRate })),
    mRev.topPicks.map((p) => ({ id: p.champId, role: p.role, games: p.games, wr: p.winRate }))
  );
  assert.ok(mFwd.topPicks.every((p) => p.role === 'Unknown' && p.roleObserved === false));
  assert.equal(computePlayerMetrics(dsFwd, 'tB').every((p) => p.role === 'Unknown'), true);
  const syn = computePairSynergies(dsFwd, 'tB');
  assert.deepEqual(syn.botDuos, []);
  assert.deepEqual(syn.midJglDuos, []);
  assert.equal(computeLaneMatchup(dsFwd, { role: 'MID', allyChamp: 'Ahri', enemyChamp: 'Ahri' }).available, false);

  const html = exportWarRoomHtml({
    teamA: dsFwd.teams[0], teamB: dsFwd.teams[1],
    metricsA: mFwd, metricsB: computeTeamMetrics(dsFwd, 'tR'),
    mc: null, draftSeries: null, datasetMode: 'LOCAL GRID DATA'
  });
  assert.ok(html.includes('Undocumented Match Roles'));
  assert.ok(html.includes('<td>N/A</td>'));
  assert.ok(exportScoutingCsv('BlueTeam', mFwd, 'LOCAL GRID DATA').includes('"Ahri","N/A"'));
});

test('Substitutes in multi-game feed and CSV are preserved without dropping starters or fabricating roles', () => {
  const dsFeed = buildDatasetFromGridFeed({
    totalEvents: 0,
    validGames: [
      {
        seriesId: '17', gameId: '1', gameNumber: 1,
        teams: [
          { id: 'tB', name: 'Blue', side: 'blue', won: true, players: makeFeedPlayers('b', ['Sion', 'Ahri', 'Jinx', 'Rell', 'New Hero']) },
          { id: 'tR', name: 'Red', side: 'red', won: false, players: makeFeedPlayers('r', ['Gnar', 'Vi', 'Orianna', 'KaiSa', 'Alistar']) }
        ]
      },
      {
        seriesId: '17', gameId: '2', gameNumber: 2,
        teams: [
          { id: 'tB', name: 'Blue', side: 'blue', won: false, players: [
            ...makeFeedPlayers('b', ['Sion', 'Ahri', 'Jinx', 'Rell', 'Gnar']).slice(0, 4),
            { id: 'bSub', name: 'BlueSub', champion: 'Leona', kills: 1, deaths: 2, assists: 5 }
          ] },
          { id: 'tR', name: 'Red', side: 'red', won: true, players: makeFeedPlayers('r', ['Gnar', 'Vi', 'Orianna', 'KaiSa', 'Alistar']) }
        ]
      }
    ]
  });
  const blueRoster = dsFeed.teams.find((t) => t.id === 'tB').roster;
  assert.equal(blueRoster.length, 6, 'Substitute bSub must be preserved in roster (never truncated to 5)');
  assert.ok(blueRoster.some((p) => p.id === 'bSub' && p.role === 'Unknown' && p.mains.includes('Leona')));
  assert.equal(new Set(blueRoster.map((p) => p.id)).size, 6);

  // CSV with 6 players (no role column) preserves all 6 as Unknown
  const gCsv = 'title,series_id,session,game_id,game_number,patch,session_valid,team1_id,team1_name,team2_id,team2_name,team1_side,winner_team_id\nlol,17,1,1,1,16.24,true,tB,Blue,tR,Red,blue,tB\nlol,17,1,2,2,16.24,true,tB,Blue,tR,Red,blue,tR';
  const rCsv = [
    'title,series_id,session,game_id,team_id,player_id,player_name,character_name',
    'lol,17,1,1,tB,b0,B0,Sion',
    'lol,17,1,1,tB,b1,B1,New Hero',
    'lol,17,1,1,tB,b2,B2,Ahri',
    'lol,17,1,1,tB,b3,B3,Jinx',
    'lol,17,1,1,tB,b4,B4,Rell',
    'lol,17,1,2,tB,bSub,BSub,Leona'
  ].join('\n');
  const dsMeta = buildDatasetFromGridMeta({ gamesRows: parseCsv(gCsv), rosterRows: parseCsv(rCsv) });
  const metaBlue = dsMeta.teams.find((t) => t.id === 'tB').roster;
  assert.equal(metaBlue.length, 6);
  assert.ok(metaBlue.every((p) => p.role === 'Unknown' && p.roleObserved === false));
});

test('Positive control: explicit valid roles survive permutation in feed & CSV and power synergy/matchup; JSONL coordinate object ignored', () => {
  const champs = ['Gnar', 'Vi', 'Ahri', 'Jinx', 'Rell'];
  const explicitRoles = ['TOP', 'jungle', 'MIDDLE', 'bot', 'SUPPORT'];
  const bpFwd = makeFeedPlayers('b', champs, explicitRoles);
  const rpFwd = makeFeedPlayers('r', ['Aatrox', 'LeeSin', 'Orianna', 'KaiSa', 'Alistar'], explicitRoles);
  const dsExpFwd = buildDatasetFromGridFeed({ totalEvents: 0, validGames: [{ seriesId: '18', gameId: '1', teams: [{ id: 'tB', name: 'B', side: 'blue', won: true, players: bpFwd }, { id: 'tR', name: 'R', side: 'red', won: false, players: rpFwd }] }] });
  const dsExpRev = buildDatasetFromGridFeed({ totalEvents: 0, validGames: [{ seriesId: '18', gameId: '1', teams: [{ id: 'tB', name: 'B', side: 'blue', won: true, players: [...bpFwd].reverse() }, { id: 'tR', name: 'R', side: 'red', won: false, players: [...rpFwd].reverse() }] }] });

  for (const ds of [dsExpFwd, dsExpRev]) {
    const picks = ds.games[0].bluePicks;
    assert.equal(picks.find((p) => p.playerId === 'b0').role, 'TOP');
    assert.equal(picks.find((p) => p.playerId === 'b1').role, 'JGL');
    assert.equal(picks.find((p) => p.playerId === 'b2').role, 'MID');
    assert.equal(picks.find((p) => p.playerId === 'b3').role, 'ADC');
    assert.equal(picks.find((p) => p.playerId === 'b4').role, 'SUP');
    assert.ok(picks.every((p) => p.roleObserved === true && p.roleSource === 'explicit'));
    const syn = computePairSynergies(ds, 'tB', { minGames: 1 });
    assert.equal(syn.botDuos.length, 1);
    assert.equal(syn.midJglDuos.length, 1);
    assert.equal(computeLaneMatchup(ds, { role: 'MID', allyChamp: 'Ahri', enemyChamp: 'Orianna' }).available, true);
  }

  // CSV permutation with explicit role column
  const gCsv = 'title,series_id,session,game_id,game_number,patch,session_valid,team1_id,team1_name,team2_id,team2_name,team1_side,winner_team_id\nlol,19,1,1,1,16.24,true,tB,B,tR,R,blue,tB';
  const rows = [
    'lol,19,1,1,tB,b0,B0,Gnar,TOP',
    'lol,19,1,1,tB,b1,B1,Ahri,MIDDLE',
    'lol,19,1,1,tB,b2,B2,Jinx,bot'
  ];
  const hdr = 'title,series_id,session,game_id,team_id,player_id,player_name,character_name,role';
  const m1 = buildDatasetFromGridMeta({ gamesRows: parseCsv(gCsv), rosterRows: parseCsv([hdr, ...rows].join('\n')) });
  const m2 = buildDatasetFromGridMeta({ gamesRows: parseCsv(gCsv), rosterRows: parseCsv([hdr, ...[...rows].reverse()].join('\n')) });
  assert.equal(m1.games[0].bluePicks.find((p) => p.playerId === 'b0').role, 'TOP');
  assert.equal(m2.games[0].bluePicks.find((p) => p.playerId === 'b0').role, 'TOP');
  assert.equal(m2.games[0].bluePicks.find((p) => p.playerId === 'b2').role, 'ADC');

  // JSONL player with { x, y } map coordinate object under `position` must NOT become a role!
  const env = JSON.stringify({
    id: 'e1', seriesId: 's59', sequenceNumber: 1, occurredAt: '2026-12-01T12:00:00Z',
    events: [{
      type: 'grid-started-feed', includesFullState: true,
      seriesState: {
        title: { nameShortened: 'lol' }, valid: true,
        games: [{
          id: 'g1', sequenceNumber: 1,
          teams: [
            { id: 'tA', name: 'A', side: 'blue', won: true, players: [
              { id: 'p0', name: 'P0', character: { name: 'Ahri' }, position: { x: 123, y: 456 } },
              { id: 'p1', name: 'P1', character: { name: 'Jinx' }, role: 'bottom' }
            ] },
            { id: 'tB', name: 'B', side: 'red', won: false, players: [] }
          ]
        }]
      }
    }, { type: 'series-ended-game', includesFullState: false, seriesStateDelta: { games: [{ id: 'g1' }] } }]
  });
  const dsJsonl = buildDatasetFromGridFeed(parseGridJsonl(env));
  assert.equal(dsJsonl.games[0].bluePicks.find((p) => p.playerId === 'p0').role, 'Unknown');
  assert.equal(dsJsonl.games[0].bluePicks.find((p) => p.playerId === 'p1').role, 'ADC');
});

console.log(`\nALL ${passed} ROLE-PROVENANCE & PERMUTATION TESTS PASSED`);
