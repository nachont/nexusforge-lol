/**
 * Stage 61 — Character ID String Preservation, Partial Merge & Export Privacy Suite.
 * Synthetic local fixtures only (zero GRID, zero API keys, zero outbound calls).
 * Covers:
 *  - `series-ended-game` `includesFullState: true`, `valid: true` with:
 *      - `{ id: "90071992547409930" }` (no name) + explicit `role: "TOP"`
 *      - `{ id: "90071992547409931", name: "Sion" }`
 *      - `{ id: "90071992547409932", name: "Sion" }` (same name, DISTINCT ID -> never merged!)
 *      - `{ id: "uuid-char-opaque-99" }` (non-numeric opaque ID -> redacted in protected exports!)
 *      - two players with missing `character: {}` (distinct unknown identities -> never grouped!)
 *  - Partial update (`includesFullState: false`) enriching `character.name` & `role` without
 *    dropping `character.id` or admitting unauthorized game `"ghost"`.
 *  - Export privacy: HTML, JSON & CSV omit ALL raw protected `characterId`s.
 */
import assert from 'node:assert/strict';
import { mergePartialState, parseGridJsonl } from '../src/engines/grid-parser.js';
import { buildDatasetFromGridFeed } from '../src/engines/dataset-adapter.js';
import { computeTeamMetrics } from '../src/engines/macro-analytics.js';
import { exportWarRoomHtml, exportDraftJson, exportScoutingCsv } from '../src/engines/warroom-export.js';
import { generateCoachingBrief } from '../src/engines/byok-coach.js';

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

const RAW_LINES = [
  JSON.stringify({
    id: 'e1', seriesId: 's61', sequenceNumber: 1, occurredAt: '2026-12-01T12:00:00Z',
    events: [{ type: 'grid-started-feed', includesFullState: false }]
  }),
  JSON.stringify({
    id: 'e2', seriesId: 's61', sequenceNumber: 2, occurredAt: '2026-12-01T12:30:00Z',
    events: [{
      type: 'series-ended-game', includesFullState: true,
      seriesState: {
        title: { nameShortened: 'lol' }, valid: true,
        games: [{
          id: 'g1', sequenceNumber: 1,
          teams: [
            {
              id: 'tA', name: 'Alpha', side: 'blue', won: true,
              players: [
                { id: 'p1', name: 'P1', role: 'TOP', character: { id: '90071992547409930' }, kills: 1, deaths: 0, killAssistsGiven: 2 },
                { id: 'p2', name: 'P2', character: { id: '90071992547409931', name: 'Sion' } },
                { id: 'p3', name: 'P3', character: { id: '90071992547409932', name: 'Sion' } },
                { id: 'p4', name: 'P4', character: { id: 'uuid-char-opaque-99' } },
                { id: 'p5', name: 'P5', character: {} }
              ]
            },
            {
              id: 'tB', name: 'Beta', side: 'red', won: false,
              players: [
                { id: 'q1', name: 'Q1' },
                { id: 'q2', name: 'Q2', character: {} }
              ]
            }
          ]
        }]
      }
    }]
  }),
  // Partial event after valid full state: enriches p2's role + p4's character name, tries to inject unauthorized "ghost" game!
  JSON.stringify({
    id: 'e3', seriesId: 's61', sequenceNumber: 3, occurredAt: '2026-12-01T12:31:00Z',
    events: [{
      type: 'player-metadata-patch', includesFullState: false,
      seriesState: {
        valid: false,
        games: [
          { id: 'g1', teams: [{ id: 'tA', players: [{ id: 'p2', role: 'MID' }, { id: 'p4', character: { name: 'OpaqueHero' } }] }] },
          { id: 'ghost', teams: [] }
        ]
      }
    }]
  })
].join('\n');

await test('parseGridJsonl preserves long string character IDs, explicit role TOP, missing entries & safe partial merge', () => {
  const parsed = parseGridJsonl(RAW_LINES);
  assert.equal(parsed.validGames.length, 1, 'Partial snapshot must NEVER admit unauthorized ghost game');
  assert.equal(parsed.validGames[0].gameId, 'g1');
  const players = parsed.validGames[0].teams[0].players;

  const p1 = players.find((p) => p.id === 'p1');
  assert.equal(p1.characterId, '90071992547409930');
  assert.equal(p1.characterName, null);
  assert.equal(p1.champion, 'Unknown');
  assert.equal(p1.role, 'TOP');

  const p2 = players.find((p) => p.id === 'p2');
  assert.equal(p2.characterId, '90071992547409931');
  assert.equal(p2.characterName, 'Sion');
  assert.equal(p2.champion, 'Sion');
  assert.equal(p2.role, 'MID', 'Partial enrichment must preserve explicit role');

  const p3 = players.find((p) => p.id === 'p3');
  assert.equal(p3.characterId, '90071992547409932');
  assert.equal(p3.characterName, 'Sion');

  const p4 = players.find((p) => p.id === 'p4');
  assert.equal(p4.characterId, 'uuid-char-opaque-99', 'Partial name update must NOT overwrite character.id');
  assert.equal(p4.characterName, 'OpaqueHero');

  const p5 = players.find((p) => p.id === 'p5');
  assert.equal(p5.characterId, null);
  assert.equal(p5.characterName, null);
  assert.equal(p5.champion, 'Unknown');
});

await test('Adapter & analytics keep distinct IDs separate (even same name or unnamed) and redact raw IDs from protected exports', () => {
  const parsed = parseGridJsonl(RAW_LINES);
  const ds = buildDatasetFromGridFeed(parsed);
  const mA = computeTeamMetrics(ds, 'tA');
  const mB = computeTeamMetrics(ds, 'tB');

  // Team A has 5 distinct picks: 90071992547409930, 90071992547409931(Sion), 90071992547409932(Sion), uuid-char-opaque-99, missing p5
  assert.equal(mA.topPicks.length, 5, 'Same name Sion with distinct IDs must NOT merge');
  assert.equal(mA.topPicks.filter((p) => p.characterName === 'Sion').length, 2);
  assert.equal(mA.topPicks.find((p) => p.characterId === '90071992547409930').role, 'TOP');
  assert.equal(mA.topPicks.find((p) => p.characterId === '90071992547409930').name, 'Unknown');
  assert.equal(mA.topPicks.find((p) => p.characterId === '90071992547409930').inCatalog, false);
  assert.equal(mA.catalogCoverage.unknownIdentityCount, 1);

  // Team B has 2 distinct unnamed missing-ID picks -> MUST NOT collapse into games: 2!
  assert.equal(mB.topPicks.length, 2, 'Distinct missing-character picks must NOT collapse into one Unknown row');
  assert.ok(mB.topPicks.every((p) => p.games === 1 && p.unknownIdentity === true));

  // Protected exports MUST omit ALL raw character IDs (numeric AND opaque UUID)!
  const html = exportWarRoomHtml({
    teamA: ds.teams[0], teamB: ds.teams[1], metricsA: mA, metricsB: mB,
    mc: null, draftSeries: null, datasetMode: 'LOCAL GRID DATA'
  });
  const json = exportDraftJson(
    { mode: 'hard', bestOf: 5, blueTeamId: 'tA', redTeamId: 'tB', gameNumber: 1, completedGames: [], current: { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] } },
    ds.teams[0], ds.teams[1], [], 'LOCAL GRID DATA', null, { metricsA: mA, metricsB: mB }
  );
  const csv = exportScoutingCsv('Alpha', mA, 'LOCAL GRID DATA');
  for (const secretId of ['90071992547409930', '90071992547409931', '90071992547409932', 'uuid-char-opaque-99']) {
    assert.equal(html.includes(secretId), false, `HTML leaked protected ID ${secretId}`);
    assert.equal(json.includes(secretId), false, `JSON leaked protected ID ${secretId}`);
    assert.equal(csv.includes(secretId), false, `CSV leaked protected ID ${secretId}`);
  }
  assert.ok(html.includes('raw protected ID(s) omitted from export'));
  assert.equal(JSON.parse(json).catalog_coverage.redacted_protected_id_count, 4);
});

await test('Stage 64: character ID change replaces object without carrying stale name/attrs (direct, A->B->A, null, role & metrics)', () => {
  const ID_A = '90071992547409930';
  const ID_B = '90071992547409931';
  const mkBase = () => ({
    valid: true,
    games: [{
      id: '42',
      teams: [{
        id: '1', name: 'One', side: 'blue', won: true,
        players: [{
          id: 'p', name: 'P', role: 'TOP', kills: 1,
          character: { id: ID_A, name: 'Sion', skin: 'Mecha' },
          meta: { id: 'm1', note: 'unrelated-keep' }
        }]
      }, {
        id: '2', name: 'Two', side: 'red', won: false,
        players: [{ id: 'q', name: 'Q', role: 'MID', character: { id: 'opp-1', name: 'Orianna' } }]
      }]
    }]
  });

  // 1) Explicit ID change replaces character completely; player role/kills & unrelated meta object preserved
  const replaced = mergePartialState(mkBase(), {
    games: [{ id: '42', teams: [{ id: '1', players: [{ id: 'p', character: { id: ID_B }, meta: { id: 'm2' } }] }] }]
  });
  const rp = replaced.games[0].teams[0].players[0];
  assert.deepEqual(rp.character, { id: ID_B });
  assert.equal(rp.role, 'TOP');
  assert.equal(rp.kills, 1);
  assert.deepEqual(rp.meta, { id: 'm2', note: 'unrelated-keep' }, 'Unrelated object must NOT use character-replacement rule');

  // 2) Same ID, kills-only, character:null, and character:{id:null} preserve Sion
  const sameId = mergePartialState(mkBase(), {
    games: [{ id: '42', teams: [{ id: '1', players: [{ id: 'p', character: { id: ID_A, name: null, tag: 'ok' } }] }] }]
  });
  assert.deepEqual(sameId.games[0].teams[0].players[0].character, { id: ID_A, name: 'Sion', skin: 'Mecha', tag: 'ok' });

  const killsOnly = mergePartialState(mkBase(), {
    games: [{ id: '42', teams: [{ id: '1', players: [{ id: 'p', kills: 5 }] }] }]
  });
  assert.deepEqual(killsOnly.games[0].teams[0].players[0].character, { id: ID_A, name: 'Sion', skin: 'Mecha' });
  assert.equal(killsOnly.games[0].teams[0].players[0].kills, 5);

  const nullChar = mergePartialState(mkBase(), {
    games: [{ id: '42', teams: [{ id: '1', players: [{ id: 'p', character: null }] }] }]
  });
  assert.deepEqual(nullChar.games[0].teams[0].players[0].character, { id: ID_A, name: 'Sion', skin: 'Mecha' });

  const nullId = mergePartialState(mkBase(), {
    games: [{ id: '42', teams: [{ id: '1', players: [{ id: 'p', character: { id: null, patchNote: 'x' } }] }] }]
  });
  assert.deepEqual(nullId.games[0].teams[0].players[0].character, { id: ID_A, name: 'Sion', skin: 'Mecha', patchNote: 'x' });

  // 3) A -> B -> A directly must NOT resurrect Sion or skin
  const aba = mergePartialState(replaced, {
    games: [{ id: '42', teams: [{ id: '1', players: [{ id: 'p', character: { id: ID_A } }] }] }]
  });
  assert.deepEqual(aba.games[0].teams[0].players[0].character, { id: ID_A });

  // 4) End-to-end JSONL -> adapter -> metrics (both A->B and A->B->A)
  const makeStream = (patches) => [
    JSON.stringify({ id: 'e1', seriesId: 's64', sequenceNumber: 1, events: [{ type: 'grid-started-feed', includesFullState: false }] }),
    JSON.stringify({ id: 'e2', seriesId: 's64', sequenceNumber: 2, events: [{ type: 'series-ended-game', includesFullState: true, seriesState: mkBase() }] }),
    ...patches.map((pt, i) => JSON.stringify({ id: `e${i + 3}`, seriesId: 's64', sequenceNumber: i + 3, events: [{ type: 'player-patch', includesFullState: false, seriesState: pt }] }))
  ].join('\n');

  const dsB = buildDatasetFromGridFeed(parseGridJsonl(makeStream([
    { games: [{ id: '42', teams: [{ id: '1', players: [{ id: 'p', character: { id: ID_B } }] }] }] }
  ])));
  const mB = computeTeamMetrics(dsB, '1');
  assert.equal(mB.topPicks.length, 1);
  assert.equal(mB.topPicks[0].characterId, ID_B);
  assert.equal(mB.topPicks[0].characterName, null);
  assert.equal(mB.topPicks[0].name, 'Unknown');
  assert.equal(mB.topPicks[0].role, 'TOP');
  assert.equal(JSON.stringify(mB).includes('Sion'), false, 'Stale Sion must NOT leak into team metrics');

  const dsABA = buildDatasetFromGridFeed(parseGridJsonl(makeStream([
    { games: [{ id: '42', teams: [{ id: '1', players: [{ id: 'p', character: { id: ID_B } }] }] }] },
    { games: [{ id: '42', teams: [{ id: '1', players: [{ id: 'p', character: { id: ID_A } }] }] }] }
  ])));
  const mABA = computeTeamMetrics(dsABA, '1');
  assert.equal(mABA.topPicks.length, 1);
  assert.equal(mABA.topPicks[0].characterId, ID_A);
  assert.equal(mABA.topPicks[0].characterName, null, 'A->B->A in finalize() must NOT resurrect stale Sion from finalState');
  assert.equal(mABA.topPicks[0].name, 'Unknown');
  assert.equal(mABA.topPicks[0].role, 'TOP');
  assert.equal(JSON.stringify(mABA).includes('Sion'), false, 'Stale Sion must NOT resurrect into team metrics after A->B->A');
});

await test('Stage 66: opaque non-numeric ban-only IDs preserve local provenance & redact across HTML/JSON/CSV/BYOK (positive controls kept)', async () => {
  const OPAQUE_BAN_A = 'uuid-ban-only-opaque-77';
  const OPAQUE_BAN_B = 'opaque_ban_delta_88';
  const NAMED_EXT_ID = 'uuid-named-ban-55';
  const NAMED_CAT_ID = 'uuid-ahri-66';

  const makeBanStream = (sidesKnown = true) => [
    JSON.stringify({ id: 'b1', seriesId: 's66', sequenceNumber: 1, occurredAt: '2026-12-01T12:00:00Z', events: [{ type: 'grid-started-feed', includesFullState: false }] }),
    JSON.stringify({
      id: 'b2', seriesId: 's66', sequenceNumber: 2, occurredAt: '2026-12-01T12:05:00Z',
      events: [
        { type: 'team-banned-character', actor: { id: 'tB', state: { name: 'Beta', game: { id: 'g66' } } }, target: { id: OPAQUE_BAN_A, state: {} } },
        { type: 'team-banned-character', actor: { id: 'tA', state: { name: 'Alpha', game: { id: 'g66' } } }, target: { id: OPAQUE_BAN_B } },
        { type: 'team-banned-character', actor: { id: 'tB', state: { name: 'Beta', game: { id: 'g66' } } }, target: { id: NAMED_EXT_ID, state: { name: 'MysteryBan99' } } },
        { type: 'team-banned-character', actor: { id: 'tB', state: { name: 'Beta', game: { id: 'g66' } } }, target: { id: NAMED_CAT_ID, state: { name: 'Ahri' } } }
      ]
    }),
    JSON.stringify({
      id: 'b3', seriesId: 's66', sequenceNumber: 3, occurredAt: '2026-12-01T12:30:00Z',
      events: [{
        type: 'series-ended-game', includesFullState: true,
        seriesState: {
          title: { nameShortened: 'lol' }, valid: true,
          games: [{
            id: 'g66', sequenceNumber: 1,
            teams: [
              { id: 'tA', name: 'Alpha', ...(sidesKnown ? { side: 'blue' } : {}), won: true, players: [{ id: 'p1', name: 'P1', role: 'MID', character: { id: 'cat-azir', name: 'Azir' } }] },
              { id: 'tB', name: 'Beta', ...(sidesKnown ? { side: 'red' } : {}), won: false, players: [{ id: 'q1', name: 'Q1', role: 'MID', character: { id: 'cat-ori', name: 'Orianna' } }] }
            ]
          }]
        }
      }]
    })
  ].join('\n');

  for (const sidesKnown of [true, false]) {
    const parsed = parseGridJsonl(makeBanStream(sidesKnown));
    const ds = buildDatasetFromGridFeed(parsed);
    const g = ds.games[0];

    // Local provenance preserved!
    assert.deepEqual(g.protectedBanIds, [OPAQUE_BAN_B, OPAQUE_BAN_A].sort());
    assert.ok(g.teamBanEntriesById.tB.find((e) => e.characterId === OPAQUE_BAN_A && e.isProtectedId === true && e.characterName === null));
    assert.ok(g.teamBanEntriesById.tA.find((e) => e.characterId === OPAQUE_BAN_B && e.isProtectedId === true && e.characterName === null));
    assert.ok(g.teamBanEntriesById.tB.find((e) => e.characterId === NAMED_EXT_ID && e.isProtectedId === false && e.characterName === 'MysteryBan99'));
    assert.ok(g.teamBanEntriesById.tB.find((e) => e.characterId === NAMED_CAT_ID && e.isProtectedId === false && e.champId === 'Ahri'));

    const mA = computeTeamMetrics(ds, 'tA');
    const mB = computeTeamMetrics(ds, 'tB');

    // Unnamed opaque bans show 'Unknown' & enter outsideCatalogProtectedIds; legitimate names remain intact
    const banOpaqueA = mA.bannedAgainst.find((b) => b.champId === OPAQUE_BAN_A);
    assert.equal(banOpaqueA.isProtectedId, true);
    assert.equal(banOpaqueA.name, 'Unknown');
    const banNamed = mA.bannedAgainst.find((b) => b.champId === 'MysteryBan99');
    assert.equal(banNamed.isProtectedId, false);
    assert.equal(banNamed.name, 'MysteryBan99');
    const banCat = mA.bannedAgainst.find((b) => b.champId === 'Ahri');
    assert.equal(banCat.isProtectedId, false);
    assert.equal(banCat.name, 'Ahri');
    assert.ok(mA.catalogCoverage.outsideCatalogProtectedIds.includes(OPAQUE_BAN_A));
    assert.ok(mA.catalogCoverage.outsideCatalogProtectedIds.includes(OPAQUE_BAN_B));
    assert.equal(mA.catalogCoverage.outsideCatalogProtectedIds.includes('MysteryBan99'), false);

    // Exports redact ALL opaque IDs even if echoed into active draft board or decision log
    const leakySeries = {
      mode: 'hard', bestOf: 5, blueTeamId: 'tA', redTeamId: 'tB', gameNumber: 1,
      completedGames: [{ gameNumber: 1, blueTeamId: 'tA', redTeamId: 'tB', winnerSide: 'blue', blueBans: [OPAQUE_BAN_B], redBans: [OPAQUE_BAN_A, 'MysteryBan99'], bluePicks: ['Azir'], redPicks: ['Orianna'] }],
      current: { stepIdx: 1, blueBans: [OPAQUE_BAN_A], redBans: [], bluePicks: [], redPicks: [] }
    };
    const html = exportWarRoomHtml({
      teamA: ds.teams[0], teamB: ds.teams[1], metricsA: mA, metricsB: mB,
      mc: null, draftSeries: leakySeries, datasetMode: 'LOCAL GRID DATA',
      decisions: [{ gameNumber: 1, stepLabel: 'BB1', side: 'blue', action: 'ban', champId: OPAQUE_BAN_A, champName: OPAQUE_BAN_A, coachNote: 'check' }]
    });
    const json = exportDraftJson(
      leakySeries, ds.teams[0], ds.teams[1],
      [{ gameNumber: 1, stepLabel: 'BB1', side: 'blue', action: 'ban', champId: OPAQUE_BAN_A }],
      'LOCAL GRID DATA', null, { metricsA: mA, metricsB: mB }
    );
    const csv = exportScoutingCsv('Alpha', mA, 'LOCAL GRID DATA');

    for (const secret of [OPAQUE_BAN_A, OPAQUE_BAN_B, NAMED_EXT_ID, NAMED_CAT_ID]) {
      assert.equal(html.includes(secret), false, `HTML leaked ${secret} (sidesKnown=${sidesKnown})`);
      assert.equal(json.includes(secret), false, `JSON leaked ${secret} (sidesKnown=${sidesKnown})`);
      assert.equal(csv.includes(secret), false, `CSV leaked ${secret} (sidesKnown=${sidesKnown})`);
    }
    // Positive controls preserved in exports
    assert.ok(html.includes('MysteryBan99'));
    assert.ok(json.includes('MysteryBan99'));
    assert.ok(html.includes('raw protected ID(s) omitted from export'));
    assert.ok(JSON.parse(json).catalog_coverage.redacted_protected_id_count >= 2);

    // BYOK local privacy guard blocks outbound calls and never emits opaque ban IDs
    const origFetch = globalThis.fetch;
    let fetchCalled = false;
    globalThis.fetch = async () => { fetchCalled = true; throw new Error('must not call network'); };
    try {
      const brief = await generateCoachingBrief({ teamA: ds.teams[0], teamB: ds.teams[1], metricsA: mA, metricsB: mB, mc: null, draftMode: 'hard', protectedData: true });
      assert.equal(brief.mode, 'local-privacy-guard');
      assert.equal(fetchCalled, false);
      for (const secret of [OPAQUE_BAN_A, OPAQUE_BAN_B, NAMED_EXT_ID, NAMED_CAT_ID]) {
        assert.equal(brief.text.includes(secret), false, `BYOK local brief leaked ${secret}`);
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  }
});

await test('Stage 69: separate protected source ID privacy from curated catalog coverage (Azir/Orianna, anon ban, collision, unknown)', () => {
  const mkFeed = (bluePlayers, redPlayers, extraEvents = []) => [
    JSON.stringify({ id: 'e1', seriesId: 's69', sequenceNumber: 1, occurredAt: '2026-12-01T12:00:00Z', events: [{ type: 'grid-started-feed', includesFullState: false }] }),
    ...(extraEvents.length ? [JSON.stringify({ id: 'e2', seriesId: 's69', sequenceNumber: 2, occurredAt: '2026-12-01T12:05:00Z', events: extraEvents })] : []),
    JSON.stringify({
      id: 'e3', seriesId: 's69', sequenceNumber: extraEvents.length ? 3 : 2, occurredAt: '2026-12-01T12:30:00Z',
      events: [{
        type: 'series-ended-game', includesFullState: true,
        seriesState: {
          title: { nameShortened: 'lol' }, valid: true,
          games: [{
            id: 'g69', sequenceNumber: 1,
            teams: [
              { id: 'tA', name: 'Alpha69', side: 'blue', won: true, players: bluePlayers },
              { id: 'tB', name: 'Beta69', side: 'red', won: false, players: redPlayers }
            ]
          }]
        }
      }]
    })
  ].join('\n');

  const draftClean = {
    mode: 'hard', bestOf: 5, blueTeamId: 'tA', redTeamId: 'tB', gameNumber: 1, completedGames: [],
    current: { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] }
  };

  // A) Azir (cat-azir) + Orianna (cat-ori), NO anonymous ban -> 100% curated coverage, ZERO outside catalog, IDs still redacted!
  const dsClean = buildDatasetFromGridFeed(parseGridJsonl(mkFeed(
    [{ id: 'p1', name: 'P1', role: 'MID', character: { id: 'cat-azir', name: 'Azir' } }],
    [{ id: 'q1', name: 'Q1', role: 'MID', character: { id: 'cat-ori', name: 'Orianna' } }]
  )));
  const mAClean = computeTeamMetrics(dsClean, 'tA');
  const mBClean = computeTeamMetrics(dsClean, 'tB');
  assert.equal(mAClean.topPicks[0].champId, 'cat-azir'); // grouped by source ID!
  assert.equal(mAClean.topPicks[0].catalogChampId, 'Azir');
  assert.equal(mAClean.topPicks[0].catalogMatchKind, 'exact-name');
  assert.equal(mAClean.topPicks[0].inCatalog, true);
  assert.equal(mAClean.catalogCoverage.curatedPickCount, 1);
  assert.equal(mBClean.catalogCoverage.curatedPickCount, 1);
  assert.equal(mAClean.catalogCoverage.curatedNameMatchedCount, 1);
  assert.deepEqual(mAClean.catalogCoverage.outsideCatalogPickIds, []);
  assert.deepEqual(mAClean.catalogCoverage.outsideCatalogIds, []);
  assert.deepEqual(mAClean.catalogCoverage.outsideCatalogProtectedIds, []);
  assert.deepEqual(mAClean.catalogCoverage.protectedSourceIds, ['cat-azir']);
  assert.equal(mAClean.catalogCoverage.hasPartialCoverage, false);
  assert.equal(mBClean.catalogCoverage.hasPartialCoverage, false);

  const htmlClean = exportWarRoomHtml({ teamA: dsClean.teams[0], teamB: dsClean.teams[1], metricsA: mAClean, metricsB: mBClean, mc: null, draftSeries: draftClean, datasetMode: 'LOCAL GRID DATA' });
  const jsonCleanRaw = exportDraftJson(draftClean, dsClean.teams[0], dsClean.teams[1], [], 'LOCAL GRID DATA', null, { metricsA: mAClean, metricsB: mBClean });
  const jsonClean = JSON.parse(jsonCleanRaw);
  const csvClean = exportScoutingCsv('Alpha69', mAClean, 'LOCAL GRID DATA');
  for (const s of ['cat-azir', 'cat-ori']) {
    assert.equal(htmlClean.includes(s), false);
    assert.equal(jsonCleanRaw.includes(s), false);
    assert.equal(csvClean.includes(s), false);
  }
  assert.equal(htmlClean.includes('Partial Catalog Coverage'), false, 'Clean curated dataset must NOT show Partial Catalog Coverage');
  assert.equal(jsonClean.catalog_coverage.has_partial_coverage, false);
  assert.deepEqual(jsonClean.catalog_coverage.outside_catalog_ids, []);
  assert.equal(jsonClean.catalog_coverage.redacted_outside_catalog_id_count, 0);
  assert.equal(jsonClean.catalog_coverage.redacted_protected_id_count, 2);
  assert.ok(jsonClean.catalog_coverage.redaction_definition.includes('including curated-matched IDs'));

  // B) Same Azir/Orianna + anonymous ban -> curated picks remain 1/1, partial coverage flips TRUE for the ban only!
  const dsWithBan = buildDatasetFromGridFeed(parseGridJsonl(mkFeed(
    [{ id: 'p1', name: 'P1', role: 'MID', character: { id: 'cat-azir', name: 'Azir' } }],
    [{ id: 'q1', name: 'Q1', role: 'MID', character: { id: 'cat-ori', name: 'Orianna' } }],
    [{ type: 'team-banned-character', actor: { id: 'tB', state: { name: 'Beta69', game: { id: 'g69' } } }, target: { id: 'uuid-anon-ban-69', state: {} } }]
  )));
  const mABan = computeTeamMetrics(dsWithBan, 'tA');
  const mBBan = computeTeamMetrics(dsWithBan, 'tB');
  assert.equal(mABan.catalogCoverage.curatedPickCount, 1);
  assert.deepEqual(mABan.catalogCoverage.outsideCatalogPickIds, []);
  assert.deepEqual(mABan.catalogCoverage.outsideCatalogBanIds, ['uuid-anon-ban-69']);
  assert.deepEqual(mABan.catalogCoverage.outsideCatalogProtectedIds, ['uuid-anon-ban-69']);
  assert.equal(mABan.catalogCoverage.hasPartialCoverage, true);
  const jsonBanRaw = exportDraftJson(draftClean, dsWithBan.teams[0], dsWithBan.teams[1], [], 'LOCAL GRID DATA', null, { metricsA: mABan, metricsB: mBBan });
  const jsonBan = JSON.parse(jsonBanRaw);
  assert.equal(jsonBanRaw.includes('uuid-anon-ban-69'), false);
  assert.equal(jsonBanRaw.includes('cat-azir'), false);
  assert.equal(jsonBan.catalog_coverage.has_partial_coverage, true);
  assert.equal(jsonBan.catalog_coverage.redacted_outside_catalog_id_count, 1);
  assert.equal(jsonBan.catalog_coverage.redacted_protected_id_count, 3);

  // C) Two distinct IDs claiming curated name "Azir" -> NEVER merged, marked ambiguous, NOT curated-matched!
  const dsCol = buildDatasetFromGridFeed(parseGridJsonl(mkFeed(
    [
      { id: 'p1', name: 'P1', role: 'MID', character: { id: 'az-dup-1', name: 'Azir' } },
      { id: 'p2', name: 'P2', role: 'TOP', character: { id: 'az-dup-2', name: 'Azir' } }
    ],
    [{ id: 'q1', name: 'Q1', role: 'MID', character: { id: 'cat-ori', name: 'Orianna' } }]
  )));
  const mACol = computeTeamMetrics(dsCol, 'tA');
  const mBCol = computeTeamMetrics(dsCol, 'tB');
  assert.equal(mACol.topPicks.length, 2, 'Two distinct IDs named Azir must stay separate');
  assert.ok(mACol.topPicks.every((p) => p.ambiguousCuratedMatch === true && p.inCatalog === false && p.catalogMatchKind === 'ambiguous-name' && p.flexScore === null));
  assert.equal(mACol.catalogCoverage.curatedPickCount, 0);
  assert.equal(mACol.catalogCoverage.ambiguousMatchCount, 2);
  assert.equal(mACol.catalogCoverage.hasPartialCoverage, true);
  assert.deepEqual(mACol.catalogCoverage.outsideCatalogProtectedIds, ['az-dup-1', 'az-dup-2']);
  const htmlCol = exportWarRoomHtml({ teamA: dsCol.teams[0], teamB: dsCol.teams[1], metricsA: mACol, metricsB: mBCol, mc: null, draftSeries: draftClean, datasetMode: 'LOCAL GRID DATA' });
  const jsonCol = JSON.parse(exportDraftJson(draftClean, dsCol.teams[0], dsCol.teams[1], [], 'LOCAL GRID DATA', null, { metricsA: mACol, metricsB: mBCol }));
  assert.equal(htmlCol.includes('az-dup-1'), false);
  assert.equal(htmlCol.includes('az-dup-2'), false);
  assert.ok(htmlCol.includes('2 ambiguous curated-name collision(s)'));
  assert.equal(jsonCol.catalog_coverage.ambiguous_match_count, 2);
  assert.equal(jsonCol.catalog_coverage.redacted_outside_catalog_id_count, 2);
  assert.equal(jsonCol.catalog_coverage.redacted_protected_id_count, 3);

  // D) Unnamed / unknown ID -> NEVER inferred, outside catalog, protected!
  const dsUnk = buildDatasetFromGridFeed(parseGridJsonl(mkFeed(
    [{ id: 'p1', name: 'P1', role: 'MID', character: { id: 'unk-69' } }],
    [{ id: 'q1', name: 'Q1', role: 'MID', character: { id: 'cat-ori', name: 'Orianna' } }]
  )));
  const mAUnk = computeTeamMetrics(dsUnk, 'tA');
  assert.equal(mAUnk.topPicks[0].inCatalog, false);
  assert.equal(mAUnk.topPicks[0].name, 'Unknown');
  assert.equal(mAUnk.catalogCoverage.curatedPickCount, 0);
  assert.deepEqual(mAUnk.catalogCoverage.outsideCatalogPickIds, ['unk-69']);
  assert.equal(mAUnk.catalogCoverage.hasPartialCoverage, true);
});

console.log(`\nALL ${passed} CHARACTER-ID PROVENANCE & PRIVACY TESTS PASSED`);
