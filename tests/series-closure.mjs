import assert from 'node:assert/strict';
import { CHAMPIONS, CHAMP_MAP } from '../src/data/champions.js';
import { createDraftSeries, applyDraftAction, undoDraftAction, redoDraftAction, lockGameAndAdvance, validateSeriesIntegrity, validateHistoryStacks, isCleanDraftId, isCanonicalDraftChampId, seriesScore, inspectCompletedHistoryCompleteness, getDraftRecommendations } from '../src/engines/fearless-engine.js';
import { runFearlessLookahead } from '../src/engines/draft-lookahead.js';
import { computeRemainingPoolByRole, swapSeriesSides } from '../src/engines/bo5-planner.js';
import { analyzePoolPressure } from '../src/engines/pool-pressure.js';
import { predictOpponentResponses } from '../src/engines/opponent-response.js';
import { compareTwoDraftAlternatives } from '../src/engines/strategy-comparison.js';
import { runFearlessMonteCarlo } from '../src/engines/monte-carlo.js';
import { encodeDraftHash, decodeDraftHash } from '../src/engines/share-state.js';
import { exportWarRoomHtml, exportDraftJson } from '../src/engines/warroom-export.js';
import { buildSyntheticDataset } from '../src/data/synthetic-league.js';
import { computeTeamMetrics } from '../src/engines/macro-analytics.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

// Temporarily add 60 synthetic champions ONLY in this isolated test process so Ironman Bo5 3-2 (100 champs) can be tested
const addedIds = [];
function withExpandedCatalog(fn) {
  const startLen = CHAMPIONS.length;
  for (let i = 0; i < 60; i++) {
    const id = `SynIron${i}`;
    const obj = {
      id, name: id, roles: ['MID'], primaryRole: 'MID', dmgType: 'AP',
      blindScore: 5, flexScore: 2, metaTier: 'B',
      stats: { engage: 5, poke: 5, pick: 5, split: 5, teamfight: 5, scaling: 5, cc: 5, waveclear: 5, early: 5 },
      counters: [], synergies: [], roleSource: 'heuristic', tierSource: 'heuristic', confidence: 'low', verified: false
    };
    CHAMPIONS.push(obj);
    CHAMP_MAP.set(id, obj);
    addedIds.push(id);
  }
  try {
    fn();
  } finally {
    CHAMPIONS.length = startLen;
    while (addedIds.length) CHAMP_MAP.delete(addedIds.pop());
  }
}

function playGame(series, winnerSide) {
  for (let i = 0; i < 20; i++) {
    const ch = CHAMPIONS.find((c) => applyDraftAction(series, c.id).ok);
    assert.ok(ch, `Expected legal champ in ${series.mode} Bo${series.bestOf} G${series.gameNumber} step ${i}`);
  }
  const res = lockGameAndAdvance(series, winnerSide);
  assert.equal(res.ok, true, `lockGameAndAdvance failed: ${res.reason}`);
}

function makeClosedSeries(mode, bestOf, winnerSeq, swapBetween = false) {
  const s = createDraftSeries({ mode, bestOf, blueTeamId: 'A', redTeamId: 'B' });
  winnerSeq.forEach((w, idx) => {
    if (swapBetween && idx > 0) swapSeriesSides(s);
    // Validate every intermediate state BEFORE finishing each game
    assert.equal(validateSeriesIntegrity(s), true, `Intermediate start invalid: ${mode} Bo${bestOf} G${s.gameNumber}`);
    assert.ok(decodeDraftHash(encodeDraftHash(s)), `Intermediate hash invalid: ${mode} Bo${bestOf} G${s.gameNumber}`);
    playGame(s, w);
    if (idx < winnerSeq.length - 1) {
      assert.equal(validateSeriesIntegrity(s), true, `Post-game open invalid: ${mode} Bo${bestOf} G${s.gameNumber}`);
      assert.ok(decodeDraftHash(encodeDraftHash(s)), `Post-game hash invalid: ${mode} Bo${bestOf} G${s.gameNumber}`);
    }
  });
  return s;
}

test('ALL 20 closures (4 modes x Bo1/Bo3 2-0/Bo3 2-1/Bo5 3-0/Bo5 3-2) pass integrity, hash roundtrip & final-board identity', () => {
  withExpandedCatalog(() => {
    const modes = ['standard', 'soft', 'hard', 'ironman'];
    const formats = [
      [1, ['blue']],
      [3, ['blue', 'blue']],
      [3, ['blue', 'red', 'blue']],
      [5, ['blue', 'blue', 'blue']],
      [5, ['blue', 'red', 'blue', 'red', 'blue']]
    ];
    let count = 0;
    for (const mode of modes) {
      for (const [bo, seq] of formats) {
        const s = makeClosedSeries(mode, bo, seq, false);
        assert.equal(seriesScore(s).over, true);
        assert.equal(validateSeriesIntegrity(s), true, `Closed invalid: ${mode} Bo${bo} ${seq.length}g`);
        const dec = decodeDraftHash(encodeDraftHash(s));
        assert.ok(dec, `Closed hash rejected: ${mode} Bo${bo} ${seq.length}g`);
        const lastG = s.completedGames.at(-1);
        assert.equal(dec.current.stepIdx, 20);
        assert.deepEqual(dec.current.blueBans, lastG.blueBans);
        assert.deepEqual(dec.current.redBans, lastG.redBans);
        assert.deepEqual(dec.current.bluePicks, lastG.bluePicks);
        assert.deepEqual(dec.current.redPicks, lastG.redPicks);
        assert.equal(dec.blueTeamId, lastG.blueTeamId);
        assert.equal(dec.redTeamId, lastG.redTeamId);
        count++;
      }
    }
    assert.equal(count, 20);
  });
});

test('Closed series with legal side swaps (Bo3 2-1, Bo5 3-1, Bo5 3-2) pass integrity and hash roundtrip', () => {
  withExpandedCatalog(() => {
    for (const mode of ['standard', 'soft', 'hard', 'ironman']) {
      // With swap every game: A starts blue (G1), red (G2), blue (G3), red (G4), blue (G5)
      const bo3 = makeClosedSeries(mode, 3, ['blue', 'blue', 'blue'], true); // A=1, B=1, A=2 (2-1)
      assert.equal(validateSeriesIntegrity(bo3), true);
      assert.ok(decodeDraftHash(encodeDraftHash(bo3)));

      const bo5_31 = makeClosedSeries(mode, 5, ['blue', 'blue', 'blue', 'red'], true); // A=1, B=1, A=2, A=3 (3-1)
      assert.equal(validateSeriesIntegrity(bo5_31), true);
      assert.ok(decodeDraftHash(encodeDraftHash(bo5_31)));

      const bo5_32 = makeClosedSeries(mode, 5, ['blue', 'blue', 'blue', 'blue', 'blue'], true); // A=1, B=1, A=2, B=2, A=3 (3-2)
      assert.equal(validateSeriesIntegrity(bo5_32), true);
      assert.ok(decodeDraftHash(encodeDraftHash(bo5_32)));
    }
  });
});

test('Empty G3 without history is rejected across ALL 4 modes (integrity & hash)', () => {
  for (const mode of ['standard', 'soft', 'hard', 'ironman']) {
    const s = createDraftSeries({ mode, bestOf: 5, blueTeamId: 'A', redTeamId: 'B' });
    s.gameNumber = 3;
    assert.equal(validateSeriesIntegrity(s), false, `${mode} empty G3 must be rejected`);
    assert.equal(decodeDraftHash(encodeDraftHash(s)), null, `${mode} empty G3 hash must be rejected`);
  }
});

test('Closed-series mutations, out-of-order games, early-finish extras, and invalid modes/types are rejected', () => {
  withExpandedCatalog(() => {
    const base = makeClosedSeries('hard', 3, ['blue', 'blue'], false);
    assert.equal(validateSeriesIntegrity(base), true);

    // 1. Mutate pick on visible closed final board
    const mutPick = structuredClone(base);
    mutPick.current.bluePicks[0] = 'Syndra';
    assert.equal(validateSeriesIntegrity(mutPick), false);
    assert.equal(decodeDraftHash(encodeDraftHash(mutPick)), null);

    // 2. Mutate ban on visible closed final board
    const mutBan = structuredClone(base);
    mutBan.current.redBans[0] = 'Syndra';
    assert.equal(validateSeriesIntegrity(mutBan), false);

    // 3. Truncate stepIdx on closed final board
    const mutStep = structuredClone(base);
    mutStep.current.stepIdx = 19;
    mutStep.current.redPicks.pop();
    assert.equal(validateSeriesIntegrity(mutStep), false);

    // 4. Empty current board on closed series
    const mutEmpty = structuredClone(base);
    mutEmpty.current = { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] };
    assert.equal(validateSeriesIntegrity(mutEmpty), false);

    // 5. Post-close side swap (mismatches last completed game's sides)
    const mutSwap = structuredClone(base);
    swapSeriesSides(mutSwap);
    assert.equal(validateSeriesIntegrity(mutSwap), false);
    assert.equal(decodeDraftHash(encodeDraftHash(mutSwap)), null);

    // 6. Extra game recorded after an early finish (Bo3 2-0 followed by G3)
    const g3Extra = structuredClone(base);
    g3Extra.gameNumber = 3;
    g3Extra.completedGames.push({
      gameNumber: 3, blueTeamId: 'A', redTeamId: 'B',
      blueBans: ['Syndra'], redBans: ['LeBlanc'], bluePicks: ['Ziggs'], redPicks: ['Caitlyn'], winnerSide: 'red'
    });
    assert.equal(validateSeriesIntegrity(g3Extra), false);

    // 7. Out-of-order completed games (2, 1 instead of 1, 2)
    const outOfOrder = structuredClone(base);
    outOfOrder.completedGames.reverse();
    assert.equal(validateSeriesIntegrity(outOfOrder), false);
    assert.equal(decodeDraftHash(encodeDraftHash(outOfOrder)), null);

    // 8. Missing winnerSide in completed game
    const noWin = structuredClone(base);
    noWin.completedGames[0].winnerSide = null;
    assert.equal(validateSeriesIntegrity(noWin), false);
    assert.equal(decodeDraftHash(encodeDraftHash(noWin)), null);

    // 9. Unknown mode in hash must NOT silently coerce to 'hard'
    const bogusMode = structuredClone(base);
    bogusMode.mode = 'bogus';
    assert.equal(validateSeriesIntegrity(bogusMode), false);
    assert.equal(decodeDraftHash(encodeDraftHash(bogusMode)), null);

    // 10. Completed game with non-contiguous gameNumber (1, 3) on open Bo5
    const gap = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'A', redTeamId: 'B' });
    playGame(gap, 'blue');
    gap.completedGames[0].gameNumber = 2;
    gap.gameNumber = 3;
    assert.equal(validateSeriesIntegrity(gap), false);
    assert.equal(decodeDraftHash(encodeDraftHash(gap)), null);

    // 11. Completed game violating Hard Fearless prior pick via BAN slot
    const hardBanViol = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'A', redTeamId: 'B' });
    playGame(hardBanViol, 'blue');
    const priorPick = hardBanViol.completedGames[0].bluePicks[0];
    hardBanViol.current = { stepIdx: 1, blueBans: [priorPick], redBans: [], bluePicks: [], redPicks: [] };
    assert.equal(validateSeriesIntegrity(hardBanViol), false);

    // 12. Strict integer type check (reject string '5' / boolean true)
    const strBo = structuredClone(base);
    strBo.bestOf = '3';
    assert.equal(validateSeriesIntegrity(strBo), false);
    const badGnHash = '#draft=' + Buffer.from(JSON.stringify({
      v: 1, m: 'hard', bo: 3, b: 'A', r: 'B', g: 2,
      cg: [{ gameNumber: 'oops', blueTeamId: 'A', redTeamId: 'B', blueBans: [], redBans: [], bluePicks: ['Azir'], redPicks: ['Ahri'], winnerSide: 'blue' }],
      c: { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] }
    })).toString('base64url');
    assert.equal(decodeDraftHash(badGnHash), null);
  });
});

test('CODEX_REVIEW_39: Empty G1 phantom history & blank names rejected across all 4 modes; partial Azir/Ahri swap kept and flagged', () => {
  for (const mode of ['standard', 'soft', 'hard', 'ironman']) {
    const s = createDraftSeries({ mode, bestOf: 5, blueTeamId: 'A', redTeamId: 'B' });
    playGame(s, 'blue'); // Legal G1 -> advances to G2 Bo5
    // Wipe all 4 lists of completedGames[0]
    s.completedGames[0].blueBans = [];
    s.completedGames[0].redBans = [];
    s.completedGames[0].bluePicks = [];
    s.completedGames[0].redPicks = [];
    assert.equal(validateSeriesIntegrity(s), false, `${mode}: empty completedGames[0] must be rejected`);
    assert.equal(decodeDraftHash(encodeDraftHash(s)), null, `${mode}: empty completedGames[0] hash must be rejected`);

    // Missing one side's picks
    const oneSide = structuredClone(s);
    oneSide.completedGames[0].bluePicks = ['Azir'];
    assert.equal(validateSeriesIntegrity(oneSide), false, `${mode}: win with empty redPicks must be rejected`);
    assert.equal(decodeDraftHash(encodeDraftHash(oneSide)), null);

    // Blank/whitespace team ID and champion names
    const blankTeam = createDraftSeries({ mode, bestOf: 5, blueTeamId: '   ', redTeamId: 'B' });
    assert.equal(validateSeriesIntegrity(blankTeam), false);
    assert.equal(decodeDraftHash(encodeDraftHash(blankTeam)), null);
    const blankChamp = structuredClone(s);
    blankChamp.completedGames[0].bluePicks = ['   '];
    blankChamp.completedGames[0].redPicks = ['Ahri'];
    assert.equal(validateSeriesIntegrity(blankChamp), false);
    assert.equal(decodeDraftHash(encodeDraftHash(blankChamp)), null);
    const blankCur = createDraftSeries({ mode, bestOf: 5, blueTeamId: 'A', redTeamId: 'B' });
    blankCur.current = { stepIdx: 1, blueBans: ['   '], redBans: [], bluePicks: [], redPicks: [] };
    assert.equal(validateSeriesIntegrity(blankCur), false);
    assert.equal(decodeDraftHash(encodeDraftHash(blankCur)), null);
  }

  // Legacy compatible partial swapped Azir/Ahri history stays valid AND is flagged explicitly!
  const ds = buildSyntheticDataset(202612);
  const tA = ds.teams[0], tB = ds.teams[1];
  const teamsById = new Map(ds.teams.map((t) => [t.id, t]));
  const partial = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: tB.id, redTeamId: tA.id });
  partial.gameNumber = 2;
  partial.completedGames = [{ gameNumber: 1, blueTeamId: tA.id, redTeamId: tB.id, blueBans: [], redBans: [], bluePicks: ['Azir'], redPicks: ['Ahri'], winnerSide: 'blue' }];
  assert.equal(validateSeriesIntegrity(partial), true, 'Compatible Azir/Ahri swapped partial history must stay valid');
  const dec = decodeDraftHash(encodeDraftHash(partial));
  assert.ok(dec, 'Compatible Azir/Ahri swapped partial hash must decode');

  const hc = inspectCompletedHistoryCompleteness(dec);
  assert.equal(hc.isPartial, true);
  assert.equal(hc.partialGames, 1);
  assert.equal(hc.missingPicksTotal, 8);
  assert.equal(hc.missingBansTotal, 10);
  assert.equal(hc.missingLocksWarning, true);
  assert.match(hc.summary, /Partial history.*incomplete for simulation/i);

  const html = exportWarRoomHtml({
    teamA: tB, teamB: tA,
    metricsA: computeTeamMetrics(ds, tB.id), metricsB: computeTeamMetrics(ds, tA.id),
    mc: null, draftSeries: dec, datasetMode: 'SYNTHETIC DEMO', teamsById
  });
  assert.ok(html.includes('Partial 2/10p · 0/10b'));
  assert.ok(html.includes('Fearless lockouts are incomplete for simulation'));

  const json = JSON.parse(exportDraftJson(dec, tB, tA, [], 'SYNTHETIC DEMO', teamsById));
  assert.equal(json.history_completeness.is_partial_history, true);
  assert.equal(json.history_completeness.missing_picks_total, 8);
  assert.equal(json.history_completeness.missing_bans_total, 10);
});

test('Whitespace/tab/NBSP draft IDs rejected across 4 modes (internal spaces preserved) & history/future stacks guarded', () => {
  const badIds = [' Azir ', ' Azir', 'Azir ', '\tAzir', 'Azir\t', '\u00A0Azir', 'Azir\u00A0', '\u200BAzir', '\uFEFFAzir', 'Azir\n'];
  for (const mode of ['standard', 'soft', 'hard', 'ironman']) {
    for (const bad of badIds) {
      const s = {
        mode, bestOf: 5, blueTeamId: 'B', redTeamId: 'A', gameNumber: 2,
        completedGames: [{ gameNumber: 1, blueTeamId: 'A', redTeamId: 'B', blueBans: [], redBans: [], bluePicks: ['Azir'], redPicks: [bad], winnerSide: 'blue' }],
        current: { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] }
      };
      assert.equal(validateSeriesIntegrity(s), false, `${mode} must reject ${JSON.stringify(bad)}`);
      assert.equal(decodeDraftHash(encodeDraftHash(s)), null, `${mode} hash must reject ${JSON.stringify(bad)}`);
    }
    const badTeam = {
      mode, bestOf: 5, blueTeamId: ' B', redTeamId: 'A', gameNumber: 1,
      completedGames: [], current: { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] }
    };
    assert.equal(validateSeriesIntegrity(badTeam), false);
    assert.equal(decodeDraftHash(encodeDraftHash(badTeam)), null);
  }

  // Internal spaces in real champ names & team IDs remain valid!
  assert.equal(isCleanDraftId('Lee Sin'), true);
  assert.equal(isCleanDraftId('Jarvan IV'), true);
  assert.equal(isCleanDraftId('Xin Zhao'), true);
  assert.equal(isCleanDraftId('Renata Glasc'), true);
  assert.equal(isCleanDraftId('Tahm Kench'), true);
  const internalOk = {
    mode: 'hard', bestOf: 5, blueTeamId: 'team beta', redTeamId: 'team alpha', gameNumber: 2,
    completedGames: [{ gameNumber: 1, blueTeamId: 'team alpha', redTeamId: 'team beta', blueBans: [], redBans: [], bluePicks: ['Lee Sin'], redPicks: ['Jarvan IV'], winnerSide: 'blue' }],
    current: { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] }
  };
  assert.equal(validateSeriesIntegrity(internalOk), true);
  assert.ok(decodeDraftHash(encodeDraftHash(internalOk)));
  assert.equal(applyDraftAction(createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'A', redTeamId: 'B' }), ' Azir ').ok, false);

  // History / future undo/redo stack validation + runtime undo/redo guards
  const open = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'A', redTeamId: 'B' });
  applyDraftAction(open, 'Azir');
  assert.equal(validateHistoryStacks(open), true);

  for (const badStack of [
    'not-an-array',
    [null],
    [{ stepIdx: 99, blueBans: [], redBans: [], bluePicks: [], redPicks: [] }],
    [{ stepIdx: 1, blueBans: [' Azir '], redBans: [], bluePicks: [], redPicks: [] }],
    [{ stepIdx: 2, blueBans: ['Azir'], redBans: ['Azir'], bluePicks: [], redPicks: [] }]
  ]) {
    const hBad = structuredClone(open);
    hBad.history = badStack;
    assert.equal(validateHistoryStacks(hBad), false, `Invalid history must fail: ${JSON.stringify(badStack)}`);
    const fBad = structuredClone(open);
    fBad.future = badStack;
    assert.equal(validateHistoryStacks(fBad), false, `Invalid future must fail: ${JSON.stringify(badStack)}`);
  }

  // Runtime undoDraftAction / redoDraftAction never pop corrupt board into live current
  const liveUndo = structuredClone(open);
  liveUndo.history.push({ stepIdx: 1, blueBans: ['\u00A0Azir'], redBans: [], bluePicks: [], redPicks: [] });
  const beforeUndo = JSON.stringify(liveUndo.current);
  assert.equal(undoDraftAction(liveUndo), false);
  assert.equal(JSON.stringify(liveUndo.current), beforeUndo);

  const liveRedo = structuredClone(open);
  liveRedo.future.push({ stepIdx: 2, blueBans: ['Corki', 'Corki'], redBans: [], bluePicks: [], redPicks: [] });
  const beforeRedo = JSON.stringify(liveRedo.current);
  assert.equal(redoDraftAction(liveRedo), false);
  assert.equal(JSON.stringify(liveRedo.current), beforeRedo);

  // Fearless lock violation inside history snapshot rejected
  const g2 = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'A', redTeamId: 'B' });
  playGame(g2, 'blue');
  const priorPick = g2.completedGames[0].bluePicks[0];
  g2.history = [{ stepIdx: 1, blueBans: [priorPick], redBans: [], bluePicks: [], redPicks: [] }];
  assert.equal(validateHistoryStacks(g2), false);

  // Closed series must not carry non-empty history/future stacks
  const closed = createDraftSeries({ mode: 'hard', bestOf: 1, blueTeamId: 'A', redTeamId: 'B' });
  playGame(closed, 'blue');
  assert.equal(validateHistoryStacks(closed), true);
  closed.history = [{ stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] }];
  assert.equal(validateHistoryStacks(closed), false);
});

test('Zero-width (U+200B/ZWNJ/ZWJ/word-joiner) and case-collision IDs rejected in draft (GRID IDs untouched) + stack monotonicity', () => {
  const invisibles = [
    '\u200BAzir', 'A\u200Bzir', 'Azir\u200B',
    '\u200CAzir', 'A\u200Czir', 'Azir\u200C',
    '\u200DAzir', 'A\u200Dzir', 'Azir\u200D',
    '\u2060Azir', 'A\u034Fzir', 'A\u00ADzir', 'Azir\u200E'
  ];
  for (const mode of ['standard', 'soft', 'hard', 'ironman']) {
    for (const bad of invisibles) {
      assert.equal(isCleanDraftId(bad), false, `isCleanDraftId must reject ${JSON.stringify(bad)}`);
      const s = {
        mode, bestOf: 5, blueTeamId: 'B', redTeamId: 'A', gameNumber: 2,
        completedGames: [{ gameNumber: 1, blueTeamId: 'A', redTeamId: 'B', blueBans: [], redBans: [], bluePicks: ['Azir'], redPicks: [bad], winnerSide: 'blue' }],
        current: { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] }
      };
      assert.equal(validateSeriesIntegrity(s), false, `${mode} must reject ${JSON.stringify(bad)}`);
      assert.equal(decodeDraftHash(encodeDraftHash(s)), null, `${mode} hash must reject ${JSON.stringify(bad)}`);
      assert.equal(applyDraftAction(createDraftSeries({ mode, bestOf: 5, blueTeamId: 'A', redTeamId: 'B' }), bad).ok, false);
    }

    // Case-collision within same completed game
    for (const variant of ['azir', 'AZIR', 'aZiR']) {
      const sameGame = {
        mode, bestOf: 5, blueTeamId: 'B', redTeamId: 'A', gameNumber: 2,
        completedGames: [{ gameNumber: 1, blueTeamId: 'A', redTeamId: 'B', blueBans: [], redBans: [], bluePicks: ['Azir'], redPicks: [variant], winnerSide: 'blue' }],
        current: { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] }
      };
      assert.equal(validateSeriesIntegrity(sameGame), false, `${mode} must reject G1 Azir vs ${variant}`);
      assert.equal(decodeDraftHash(encodeDraftHash(sameGame)), null, `${mode} hash must reject G1 Azir vs ${variant}`);

      // Case-collision on active board via applyDraftAction & hash
      const live = createDraftSeries({ mode, bestOf: 5, blueTeamId: 'A', redTeamId: 'B' });
      assert.equal(applyDraftAction(live, 'Azir').ok, true);
      assert.equal(applyDraftAction(live, variant).ok, false, `${mode} applyDraftAction must reject ${variant} after Azir`);
      const liveDup = createDraftSeries({ mode, bestOf: 5, blueTeamId: 'A', redTeamId: 'B' });
      liveDup.current = { stepIdx: 2, blueBans: ['Azir'], redBans: [variant], bluePicks: [], redPicks: [] };
      assert.equal(validateSeriesIntegrity(liveDup), false);
      assert.equal(decodeDraftHash(encodeDraftHash(liveDup)), null);
    }

    // Case-collision on team IDs (TeamA vs teama)
    const teamColl = {
      mode, bestOf: 5, blueTeamId: 'TeamA', redTeamId: 'teama', gameNumber: 1,
      completedGames: [], current: { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] }
    };
    assert.equal(validateSeriesIntegrity(teamColl), false, `${mode} must reject TeamA vs teama`);
    assert.equal(decodeDraftHash(encodeDraftHash(teamColl)), null);
    assert.equal(seriesScore({
      mode, bestOf: 5, blueTeamId: 'TeamA', redTeamId: 'teama', gameNumber: 2,
      completedGames: [{ gameNumber: 1, blueTeamId: 'TeamA', redTeamId: 'teama', blueBans: [], redBans: [], bluePicks: ['Azir'], redPicks: ['Ahri'], winnerSide: 'blue' }]
    }).wA, 0, 'seriesScore must reject TeamA vs teama self-match');
  }

  // Cross-game Fearless lock case-collision (G1 Azir -> G2 azir)
  for (const mode of ['soft', 'hard', 'ironman']) {
    const g2Pick = {
      mode, bestOf: 5, blueTeamId: 'A', redTeamId: 'B', gameNumber: 2,
      completedGames: [{ gameNumber: 1, blueTeamId: 'A', redTeamId: 'B', blueBans: [], redBans: [], bluePicks: ['Azir'], redPicks: ['Ahri'], winnerSide: 'blue' }],
      current: { stepIdx: 7, blueBans: ['Kennen', 'Trundle', 'Camille'], redBans: ['Nocturne', 'Nidalee', 'LeeSin'], bluePicks: ['azir'], redPicks: [] }
    };
    assert.equal(validateSeriesIntegrity(g2Pick), false, `${mode} must reject G2 pick azir when G1 picked Azir`);
    assert.equal(decodeDraftHash(encodeDraftHash(g2Pick)), null);

    if (mode === 'hard' || mode === 'ironman') {
      const g2Ban = {
        mode, bestOf: 5, blueTeamId: 'A', redTeamId: 'B', gameNumber: 2,
        completedGames: [{ gameNumber: 1, blueTeamId: 'A', redTeamId: 'B', blueBans: [], redBans: [], bluePicks: ['Azir'], redPicks: ['Ahri'], winnerSide: 'blue' }],
        current: { stepIdx: 1, blueBans: ['azir'], redBans: [], bluePicks: [], redPicks: [] }
      };
      assert.equal(validateSeriesIntegrity(g2Ban), false, `${mode} must reject G2 ban azir when G1 picked Azir`);
      assert.equal(decodeDraftHash(encodeDraftHash(g2Ban)), null);
    }
  }

  // History / future stepIdx monotonicity + runtime undo/redo direction guards
  const mono = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'A', redTeamId: 'B' });
  applyDraftAction(mono, 'Azir');
  applyDraftAction(mono, 'Orianna');
  assert.equal(validateHistoryStacks(mono), true);

  const nonMonoHist = structuredClone(mono);
  nonMonoHist.history = [
    { stepIdx: 1, blueBans: ['Azir'], redBans: [], bluePicks: [], redPicks: [] },
    { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] }
  ];
  assert.equal(validateHistoryStacks(nonMonoHist), false, 'Decreasing history stack must fail');

  const equalHist = structuredClone(mono);
  equalHist.history = [
    { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] },
    { stepIdx: 2, blueBans: ['Azir'], redBans: ['Orianna'], bluePicks: [], redPicks: [] }
  ];
  assert.equal(validateHistoryStacks(equalHist), false, 'history stepIdx >= current.stepIdx must fail');

  const badDirUndo = structuredClone(mono);
  badDirUndo.history.push({ stepIdx: 2, blueBans: ['Azir'], redBans: ['Orianna'], bluePicks: [], redPicks: [] });
  assert.equal(undoDraftAction(badDirUndo), false, 'undoDraftAction must reject snapshot with stepIdx >= current');

  const badDirRedo = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'A', redTeamId: 'B' });
  applyDraftAction(badDirRedo, 'Azir');
  badDirRedo.future = [{ stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] }];
  assert.equal(redoDraftAction(badDirRedo), false, 'redoDraftAction must reject snapshot with stepIdx <= current');
});

test('Standard Bo1 20-action contiguous stack invariants: blocks pop 20->18, ban rewrite, future reverse, closed-lock undo & preserves valid flows', () => {
  const make20Standard = () => {
    const s = createDraftSeries({ mode: 'standard', bestOf: 1, blueTeamId: 'A', redTeamId: 'B' });
    const picks = CHAMPIONS.slice(0, 20).map((c) => c.id);
    assert.equal(new Set(picks).size, 20);
    for (const cid of picks) {
      assert.equal(applyDraftAction(s, cid).ok, true);
    }
    assert.equal(s.current.stepIdx, 20);
    assert.equal(s.history.length, 20);
    assert.equal(validateSeriesIntegrity(s), true);
    assert.equal(validateHistoryStacks(s), true);
    return { s, picks };
  };

  // Repro 1: history.pop() must NOT allow undo 20 -> 18 (non-contiguous gap)
  {
    const { s } = make20Standard();
    s.history.pop();
    const before = JSON.stringify(s);
    assert.equal(validateSeriesIntegrity(s), true, 'Board itself remains valid');
    assert.equal(validateHistoryStacks(s), false, 'history.pop() 20->18 gap must fail validateHistoryStacks');
    assert.equal(undoDraftAction(s), false, 'undoDraftAction must reject 20->18 gap');
    assert.equal(JSON.stringify(s), before, 'Failed undo must not mutate series');
  }

  // Repro 2: rewriting history.at(-1).blueBans[0] with action #20 champ must fail without mutation
  {
    const { s, picks } = make20Standard();
    s.history.at(-1).blueBans[0] = picks[19];
    const before = JSON.stringify(s);
    assert.equal(validateHistoryStacks(s), false, 'Rewritten first ban in history[-1] must fail validateHistoryStacks');
    assert.equal(undoDraftAction(s), false, 'undoDraftAction must reject rewritten prefix');
    assert.equal(JSON.stringify(s), before, 'Failed undo on rewritten prefix must not mutate series');
  }

  // Repro 3: undo followed by future[0].blueBans.reverse() must fail redo without mutation
  {
    const { s } = make20Standard();
    assert.equal(undoDraftAction(s), true);
    assert.equal(s.current.stepIdx, 19);
    assert.equal(s.future.length, 1);
    s.future[0].blueBans.reverse();
    const before = JSON.stringify(s);
    assert.equal(validateHistoryStacks(s), false, 'Reversed blueBans in future[0] must fail validateHistoryStacks');
    assert.equal(redoDraftAction(s), false, 'redoDraftAction must reject reversed prefix');
    assert.equal(JSON.stringify(s), before, 'Failed redo must not mutate series');
  }

  // Repro 4: after final lock, injecting history must NOT allow direct undo to mutate closed board
  {
    const { s } = make20Standard();
    const snap19 = structuredClone(s.history.at(-1));
    assert.equal(lockGameAndAdvance(s, 'blue').over, true);
    s.history = [snap19];
    const before = JSON.stringify(s);
    assert.equal(validateHistoryStacks(s), false, 'Closed series with injected history must fail validateHistoryStacks');
    assert.equal(undoDraftAction(s), false, 'Direct undoDraftAction on closed series must return false');
    assert.equal(JSON.stringify(s), before, 'Closed series must remain untouched after rejected undo');
    // Also reject injected future on closed series
    s.history = [];
    s.future = [structuredClone(s.current)];
    assert.equal(validateHistoryStacks(s), false);
    assert.equal(redoDraftAction(s), false);
  }

  // Length limits & sparse array holes & internal mutation deep in stack
  {
    const { s } = make20Standard();
    const extra = structuredClone(s);
    extra.history.unshift(structuredClone(extra.history[0])); // length 21 > stepIdx 20
    assert.equal(validateHistoryStacks(extra), false, 'history length > stepIdx must fail');
    assert.equal(undoDraftAction(extra), false);

    const holey = structuredClone(s);
    delete holey.history[5]; // sparse array hole
    assert.equal(validateHistoryStacks(holey), false, 'Sparse history array hole must fail');
    assert.equal(undoDraftAction(holey), false);

    const deepRewrite = structuredClone(s);
    deepRewrite.history[10].redBans[0] = deepRewrite.history[10].blueBans[0]; // invalid or prefix mismatch
    assert.equal(validateHistoryStacks(deepRewrite), false);
    assert.equal(undoDraftAction(deepRewrite), false);

    // Undo all 20 to step 0 and reject future length 21 > 20 - 0
    const allBack = structuredClone(s);
    for (let i = 0; i < 20; i++) assert.equal(undoDraftAction(allBack), true);
    assert.equal(allBack.current.stepIdx, 0);
    assert.equal(allBack.future.length, 20);
    assert.equal(validateHistoryStacks(allBack), true, 'Full 20-step future stack at step 0 is valid');
    allBack.future.unshift(structuredClone(allBack.future[0]));
    assert.equal(validateHistoryStacks(allBack), false, 'future length > 20 - stepIdx must fail');
    assert.equal(redoDraftAction(allBack), false);
  }

  // Non-array future during undo must NOT be overwritten
  {
    const { s } = make20Standard();
    s.future = 'corrupt';
    const before = JSON.stringify(s);
    assert.equal(undoDraftAction(s), false);
    assert.equal(JSON.stringify(s), before);
  }

  // Preserved valid flows: empty-history #draft= link at mid-draft, branching, side swap, undo/redo cycle
  {
    const s0 = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: 'A', redTeamId: 'B' });
    swapSeriesSides(s0);
    assert.equal(s0.blueTeamId, 'B');
    const c = CHAMPIONS.map((x) => x.id);
    for (let i = 0; i < 6; i++) assert.equal(applyDraftAction(s0, c[i]).ok, true);
    // Share link preserves empty history/future at step 6
    const linked = decodeDraftHash(encodeDraftHash(s0));
    assert.ok(linked);
    assert.equal(linked.current.stepIdx, 6);
    assert.deepEqual(linked.history, []);
    assert.deepEqual(linked.future, []);
    assert.equal(validateHistoryStacks(linked), true, 'Mid-draft #draft= link with empty stacks must remain valid');
    // Continue from linked state, undo, redo, branch with alternate pick
    assert.equal(applyDraftAction(linked, c[6]).ok, true);
    assert.equal(applyDraftAction(linked, c[7]).ok, true);
    assert.equal(validateHistoryStacks(linked), true);
    assert.equal(undoDraftAction(linked), true);
    assert.equal(validateHistoryStacks(linked), true);
    assert.equal(redoDraftAction(linked), true);
    assert.equal(validateHistoryStacks(linked), true);
    assert.equal(undoDraftAction(linked), true);
    assert.equal(applyDraftAction(linked, c[8]).ok, true); // branch clears future cleanly
    assert.deepEqual(linked.future, []);
    assert.equal(validateHistoryStacks(linked), true);
  }
});

test('P0 Codex 256-case non-canonical champ alias rejected at boundary & 0 illegal recommendations (hash, Vault, swap, lookahead, pools)', () => {
  const ds = buildSyntheticDataset(202612);
  const teamsById = new Map(ds.teams.map((t) => [t.id, t]));
  let boundaryRejected = 0;
  let canonicalOk = 0;
  let illegalRecs = 0;
  let illegalLookahead = 0;

  for (const mode of ['standard', 'soft', 'hard', 'ironman']) {
    for (const ch of CHAMPIONS) {
      const lower = ch.id.toLowerCase();
      const other = ch.id === 'Ahri' ? 'Azir' : 'Ahri';
      const base = {
        mode, bestOf: 5, blueTeamId: 'A', redTeamId: 'B', gameNumber: 2,
        completedGames: [{ gameNumber: 1, blueTeamId: 'A', redTeamId: 'B', blueBans: [], redBans: [], bluePicks: [lower], redPicks: [other], winnerSide: 'blue' }],
        current: { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] },
        history: [], future: []
      };
      // 1) Boundary rejects lowercase alias in integrity, hash, and direct applyDraftAction
      assert.equal(isCanonicalDraftChampId(lower), false, `Must reject alias ${lower}`);
      assert.equal(validateSeriesIntegrity(base), false, `${mode}/${lower} must fail validateSeriesIntegrity`);
      assert.equal(decodeDraftHash(encodeDraftHash(base)), null, `${mode}/${lower} must fail decodeDraftHash`);
      assert.equal(applyDraftAction(createDraftSeries({ mode, bestOf: 5, blueTeamId: 'A', redTeamId: 'B' }), lower).ok, false);
      boundaryRejected++;

      // 2) Defense-in-depth even if caller bypasses boundary (and after Vault clone + side swap)
      for (const swapped of [false, true]) {
        const bypassed = JSON.parse(JSON.stringify(base));
        if (swapped) swapSeriesSides(bypassed);
        const before = JSON.stringify(bypassed);
        const { recs } = getDraftRecommendations(bypassed, new Map(), 8);
        for (const r of recs) {
          const clone = structuredClone(bypassed);
          if (!applyDraftAction(clone, r.champ.id).ok) illegalRecs++;
        }
        const metaPool = computeRemainingPoolByRole(bypassed, 'blue');
        const pp = analyzePoolPressure(bypassed, { id: bypassed.blueTeamId, roster: [] });
        const opp = predictOpponentResponses(bypassed, { id: bypassed.redTeamId, roster: [] }, 'blue', null, 8);
        const dummyBlueBan = CHAMPIONS.find((c) => !recs.length || c.id === recs[0].champ.id);
        for (const o of opp) {
          const clone = structuredClone(bypassed);
          if (dummyBlueBan && dummyBlueBan.id !== o.champ.id) {
            assert.equal(applyDraftAction(clone, dummyBlueBan.id).ok, true);
            if (!applyDraftAction(clone, o.champ.id).ok) illegalRecs++;
          }
        }
        assert.ok(metaPool.length === 5 && pp.length === 5);
        assert.equal(JSON.stringify(bypassed), before, 'Read-only checks must never mutate series');
      }

      // 3) Lookahead checked on alias-bypassed Soft/Hard/Ironman case (sample Ambessa + Ahri + every 8th champ)
      if (ch.id === 'Ambessa' || ch.id === 'Ahri' || ch.id === 'Rumble') {
        const la = runFearlessLookahead(base, teamsById, null, { searchDepth: 2, beamWidth: 4, maxCandidates: 8 });
        for (const c of la.candidates) {
          const clone = structuredClone(base);
          if (!applyDraftAction(clone, c.champId).ok) illegalLookahead++;
        }
        // compareTwoDraftAlternatives must reject canonical Ambessa when alias 'ambessa' is locked in Hard/Soft/Ironman
        if (mode !== 'standard') {
          const alt = compareTwoDraftAlternatives(base, ds.teams[0], ds.teams[1], ch.id, ch.id === 'Syndra' ? 'Orianna' : 'Syndra', la);
          assert.equal(alt.ok, false, `${mode}: comparator must reject locked ${ch.id} even if G1 stored ${lower}`);
        }
      }

      // 4) Canonical control succeeds end-to-end across hash, Vault clone, swap, recs & lookahead
      const canon = {
        mode, bestOf: 5, blueTeamId: ds.teams[0].id, redTeamId: ds.teams[1].id, gameNumber: 2,
        completedGames: [{ gameNumber: 1, blueTeamId: ds.teams[0].id, redTeamId: ds.teams[1].id, blueBans: [], redBans: [], bluePicks: [ch.id], redPicks: [other], winnerSide: 'blue' }],
        current: { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] },
        history: [], future: []
      };
      const dec = decodeDraftHash(encodeDraftHash(canon));
      assert.ok(dec, `${mode}/${ch.id} canonical control must decode`);
      assert.equal(validateSeriesIntegrity(dec), true);
      const { recs } = getDraftRecommendations(dec, teamsById, 8);
      assert.ok(recs.length > 0);
      for (const r of recs) {
        assert.equal(applyDraftAction(structuredClone(dec), r.champ.id).ok, true, `${mode}/${ch.id} rec ${r.champ.id} must execute`);
      }
      canonicalOk++;
    }
  }
  assert.equal(boundaryRejected, 256);
  assert.equal(canonicalOk, 256);
  assert.equal(illegalRecs, 0, 'ZERO illegal recommendations allowed even on bypassed alias state');
  assert.equal(illegalLookahead, 0, 'ZERO illegal lookahead candidates allowed even on bypassed alias state');
  // Also preserve multi-word display names with spaces (not aliases of CHAMP_MAP keys)
  assert.equal(isCanonicalDraftChampId('Lee Sin'), true);
});

test('Offline 64-champ Ironman exhaustion never falsely declares complete/win; expanded 124-champ catalog completes Bo5 3-2; exhausted MC flags integrity', () => {
  // 1) Offline 64 champions -> Ironman Bo5 G1-G3 consume 60 (4 left) -> G4 stops at step 4!
  assert.equal(CHAMPIONS.length, 64);
  const s64 = createDraftSeries({ mode: 'ironman', bestOf: 5, blueTeamId: 'A', redTeamId: 'B' });
  for (let g = 0; g < 3; g++) playGame(s64, g % 2 === 0 ? 'blue' : 'red');
  assert.equal(s64.gameNumber, 4);
  let playedG4 = 0;
  for (let i = 0; i < 20; i++) {
    const ch = CHAMPIONS.find((c) => applyDraftAction(s64, c.id).ok);
    if (!ch) break;
    playedG4++;
  }
  assert.equal(playedG4, 4, 'Offline 64-champ Ironman G4 must stall after exactly 4 remaining champs');
  assert.equal(getDraftRecommendations(s64, new Map(), 8).recs.length, 0);
  assert.equal(lockGameAndAdvance(s64, 'blue').ok, false, 'Incomplete exhausted G4 must NOT lock as a win');
  assert.equal(seriesScore(s64).over, false, 'Exhausted G4 must NOT declare series over');
  const ds = buildSyntheticDataset(202612);
  const teamsById = new Map(ds.teams.map((t) => [t.id, t]));
  assert.equal(compareTwoDraftAlternatives(s64, ds.teams[0], ds.teams[1], 'Azir', 'Ahri', null).ok, false);

  // 2) Expanded catalog (124 champs) completes Ironman Bo5 3-2 legally
  withExpandedCatalog(() => {
    const s124 = makeClosedSeries('ironman', 5, ['blue', 'red', 'blue', 'red', 'blue'], false);
    assert.equal(seriesScore(s124).over, true);
    assert.equal(validateSeriesIntegrity(s124), true);
  });

  // 3) Exhausted Monte Carlo (all 64 champions locked) MUST flag integrity.exhaustedSlots > 0 (UI withholds fake win rate!)
  const mcExh = runFearlessMonteCarlo({
    teamA: ds.teams[0], teamB: ds.teams[1], iterations: 50,
    initialLocked: CHAMPIONS.map((c) => c.id), seed: 2026
  });
  assert.ok(mcExh.integrity.exhaustedSlots > 0, 'Exhausted Monte Carlo must flag exhaustedSlots > 0 so UI withholds prediction');
  void teamsById;
});

console.log(`\nALL ${passed} SERIES CLOSURE & INTEGRITY TESTS PASSED`);
