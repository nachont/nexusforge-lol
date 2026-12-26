/**
 * Synthetic Integrity, Leakage-Invariance & Incomplete-GRID Edge Suite.
 * Verifies:
 *  1. Every synthetic game across multiple seeds has 20 unique actions, zero locked/banned picks,
 *     cross-game Hard Fearless uniqueness within each series, and uniform `ageDays` per seriesId.
 *  2. Mutating validation outcomes (`winnerSide`/`winnerTeamId`) changes ZERO training samples,
 *     ZERO validation feature vectors, and ZERO fitted model weights/bias.
 *  3. Incomplete synthetic GRID inputs (missing winner, invalid/unknown validity, truncated JSONL,
 *     missing telemetry) preserve explicit `null`/`protectedData: true` without mixing demo data.
 */
import assert from 'node:assert/strict';
import { buildSyntheticDataset } from '../src/data/synthetic-league.js';
import { buildCalibrationSamples, auditDraftHistory } from '../src/engines/history-audit.js';
import { evaluateSeriesHoldout } from '../src/engines/calibration-engine.js';
import { parseCsv, parseGridJsonl, parseGridMetaBundle } from '../src/engines/grid-parser.js';
import { buildDatasetFromGridMeta, buildDatasetFromGridFeed } from '../src/engines/dataset-adapter.js';
import { computeTeamMetrics } from '../src/engines/macro-analytics.js';
import { computePairSynergies } from '../src/engines/pair-synergy.js';
import { detectOpponentExploits } from '../src/engines/opponent-exploits.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

test('Synthetic dataset: 20 unique actions, zero Fearless repeats & uniform series day across 8 seeds', () => {
  const seeds = [202612, 42, 12345, 99999, 7, 0, 2026, 777];
  for (const seed of seeds) {
    const ds = buildSyntheticDataset(seed);
    assert.ok(ds.series.length > 0 && ds.games.length > 0);
    for (const s of ds.series) {
      const days = new Set(s.games.map((g) => g.ageDays));
      assert.equal(days.size, 1, `seed=${seed} series=${s.seriesId} spans multiple days: ${[...days]}`);
      const priorPicks = new Set();
      for (const g of s.games) {
        const bPicks = g.bluePicks.map((p) => p.champId);
        const rPicks = g.redPicks.map((p) => p.champId);
        const bBans = g.blueBans;
        const rBans = g.redBans;
        assert.equal(bPicks.length, 5);
        assert.equal(rPicks.length, 5);
        assert.equal(bBans.length, 5);
        assert.equal(rBans.length, 5);

        const all20 = [...bBans, ...rBans, ...bPicks, ...rPicks];
        assert.equal(new Set(all20).size, 20, `seed=${seed} game=${g.gameId} has duplicate action`);
        for (const cid of all20) {
          assert.equal(priorPicks.has(cid), false, `seed=${seed} game=${g.gameId} reused Fearless-locked ${cid}`);
        }
        for (const cid of [...bPicks, ...rPicks]) priorPicks.add(cid);
      }
    }
  }
});

test('Flipping validation outcomes leaves train samples, val features & fitted model unchanged', () => {
  const ds = buildSyntheticDataset(202612);
  const runAudit = (games) => {
    const ordered = games.map((g) => ({ ...g, timestamp: -g.ageDays * 86400000 }));
    let captured = null;
    const report = evaluateSeriesHoldout(ordered, (train, val) => {
      const trS = buildCalibrationSamples({ games: train });
      const allS = buildCalibrationSamples({ games: [...train, ...val] }, new Set(val));
      const vaS = allS.slice(trS.length);
      captured = { trS, vaS, valIds: val.map((g) => g.gameId) };
      return { train: trS, val: vaS };
    }, { minSamples: 25, buildMode: 'split' });
    return { report, captured };
  };

  const base = runAudit(ds.games);
  assert.equal(base.report.leakageAudit.zeroSeriesLeakage, true);
  assert.equal(base.report.leakageAudit.zeroDayLeakage, true);
  const valIdSet = new Set(base.captured.valIds);
  const flippedGames = ds.games.map((g) => {
    if (!valIdSet.has(g.gameId)) return g;
    const nextSide = g.winnerSide === 'blue' ? 'red' : 'blue';
    return {
      ...g,
      winnerSide: nextSide,
      winnerTeamId: nextSide === 'blue' ? g.blueTeamId : g.redTeamId
    };
  });
  const flipped = runAudit(flippedGames);

  assert.deepEqual(flipped.captured.trS, base.captured.trS, 'Validation label flip changed train samples!');
  assert.deepEqual(
    flipped.captured.vaS.map((s) => s.features),
    base.captured.vaS.map((s) => s.features),
    'Validation label flip changed validation features!'
  );
  assert.deepEqual(flipped.report.model.weights, base.report.model.weights, 'Model weights changed!');
  assert.equal(flipped.report.model.bias, base.report.model.bias, 'Model bias changed!');
  assert.notDeepEqual(
    flipped.captured.vaS.map((s) => s.label),
    base.captured.vaS.map((s) => s.label),
    'Labels did not flip!'
  );
  // Confirm auditDraftHistory matches exact zero-leakage report
  const direct = auditDraftHistory(ds);
  assert.equal(direct.calibrated, false);
  assert.equal(direct.brier, base.report.brier);
  assert.equal(direct.leakageAudit.zeroSeriesLeakage, true);
  assert.equal(direct.leakageAudit.zeroDayLeakage, true);
});

test('Incomplete synthetic GRID CSV + truncated JSONL stay protected and null-safe', () => {
  const gCsv = '\uFEFFtitle,series_id,session,game_id,game_number,team1_id,team1_name,team2_id,team2_name,team1_side,team2_side,winner_team_id,session_valid\n' +
    'lol,S1,1,G1,1,T1,"Alpha, Org",T2,Beta,blue,red,,true\n' +
    'lol,S2,1,G2,1,T1,Alpha,T2,Beta,blue,red,T1,false\n' +
    'lol,S3,1,G3,1,T1,Alpha,T2,Beta,blue,red,T1,\n';
  const rCsv = '\uFEFFtitle,series_id,session,game_id,team_id,player_id,player_name,character_name\n' +
    'lol,S1,1,G1,T1,P1,Mid,Azir\n' +
    'lol,S1,1,G1,T2,P2,Mid,Orianna\n';
  const bundle = parseGridMetaBundle({ gamesCsv: gCsv, rostersCsv: rCsv });
  assert.equal(bundle.lolGamesValid, 1);
  assert.equal(bundle.invalidSessionsFiltered, 1);
  assert.equal(bundle.unknownValidityFiltered, 1);
  assert.equal(bundle.teams[0].winRate, null);

  const metaDs = buildDatasetFromGridMeta({ gamesRows: parseCsv(gCsv), rosterRows: parseCsv(rCsv) });
  assert.equal(metaDs.protectedData, true);
  assert.equal(metaDs.games.length, 1);
  const m = computeTeamMetrics(metaDs, 'T1');
  assert.equal(m.winRate, null);
  assert.equal(m.avgGd15, null);
  assert.equal(m.firstDrakePct, null);
  assert.equal(auditDraftHistory(metaDs).brier, null);
  assert.equal(computePairSynergies(metaDs, 'T1').botDuos.length, 0);
  assert.equal(detectOpponentExploits(metaDs, 'T1', m).length, 0);

  const feed = parseGridJsonl('{truncated\n' + JSON.stringify({
    id: 'e1', seriesId: 'S9', sequenceNumber: 1, occurredAt: null,
    events: [{ type: 'series-ended-game', includesFullState: true, seriesState: { valid: true, games: [{ id: 'g9', sequenceNumber: 1, teams: [{ id: 'a', name: 'A', side: 'blue', players: [] }, { id: 'b', name: 'B', side: 'red', players: [] }] }] } }]
  }));
  const fDs = buildDatasetFromGridFeed(feed);
  assert.equal(fDs.protectedData, true);
  assert.equal(fDs.modeLabel, 'INCOMPLETE FEED');
  assert.equal(fDs.games[0].winnerTeamId, null);
});

console.log(`\nALL ${passed} INTEGRITY, LEAKAGE & INCOMPLETE-GRID TESTS PASSED`);
