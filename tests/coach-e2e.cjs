const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(process.env.NF_SERVE_ROOT || process.cwd());
const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8'
};
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1) || 'index.html';
  const full = path.resolve(root, rel);
  const type = MIME[path.extname(full)];
  if (!type || !full.startsWith(root + path.sep) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': type });
  fs.createReadStream(full).pipe(res);
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' });
  try {
    const errors = [];
    const page = await browser.newPage({ viewport: { width: 1366, height: 840 }, acceptDownloads: true });
    page.setDefaultTimeout(7000);
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('response', (r) => {
      if (r.url().startsWith(origin) && r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
    });
    await page.route('https://**/*', (r) => r.abort());
    await page.goto(origin + '/');

    // 0. Zero unlabeled visible inputs/selects across the shell
    const unlabeled = await page.evaluate(() => [...document.querySelectorAll('input,select,textarea')].filter((el) => {
      if (el.type === 'file' || el.hidden) return false;
      return !(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || (el.id && document.querySelector(`label[for="${el.id}"]`)));
    }).map((el) => el.id));
    assert.deepEqual(unlabeled, [], `Unlabeled controls: ${JSON.stringify(unlabeled)}`);
    // Confirm 6 tabs <-> tabpanels ARIA wiring
    const ariaOk = await page.evaluate(() => {
      const tabs = [...document.querySelectorAll('.nav-tab[role="tab"]')];
      return tabs.length === 6 && tabs.every((t) => {
        const panelId = t.getAttribute('aria-controls');
        const panel = panelId && document.getElementById(panelId);
        return panel && panel.getAttribute('role') === 'tabpanel' && panel.getAttribute('aria-labelledby') === t.id;
      });
    });
    assert.equal(ariaOk, true, 'All 6 tabs must wire aria-controls to matching role="tabpanel"');

    // 1. Draft Room: two legal alternatives comparison, preview isolation, Esc Coach Mode
    await page.click('[data-ws=draft]');
    assert.ok(await page.getAttribute('#compareAltA', 'aria-label'));
    assert.ok(await page.getAttribute('#compareAltB', 'aria-label'));
    const bansBefore = await page.innerHTML('#blueBans');
    const logBefore = await page.innerText('#decisionLogCount');
    const altAVal = await page.inputValue('#compareAltA');
    const altBOpts = await page.locator('#compareAltB option').evaluateAll((els) => els.slice(0, 6).map((e) => e.value));
    const distinctB = altBOpts.find((v) => v !== altAVal);
    assert.ok(distinctB, 'Expected distinct legal alternative B');
    await page.selectOption('#compareAltB', distinctB);
    const cmpText = await page.innerText('#altCompareBox');
    assert.match(cmpText, /Δ Role TOP/);
    assert.match(cmpText, /Likely Enemy Responses/);
    assert.match(cmpText, /Legal Effect/);
    assert.match(cmpText, /Hard locks picks, not bans/);
    assert.match(cmpText, /only if unpicked/);
    assert.doesNotMatch(cmpText, /kuhn/i, 'User-facing comparator must avoid algorithm jargon like Kuhn');
    await page.click('[data-alt-preview]');
    assert.ok(await page.isVisible('#whatIfBanner'));
    assert.equal(await page.innerText('#decisionLogCount'), logBefore, 'Preview must not log a decision');
    await page.click('#cancelPreviewBtn');
    assert.equal(await page.innerHTML('#blueBans'), bansBefore, 'Cancel preview must restore board');

    // Also confirm selecting A === B auto-resolves cleanly to two distinct legal champs
    await page.selectOption('#compareAltB', altAVal);
    assert.notEqual(await page.inputValue('#compareAltA'), await page.inputValue('#compareAltB'));

    await page.focus('#coachModeBtn');
    await page.keyboard.press('c');
    await page.waitForSelector('#coachOverlay.open');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'exitCoachBtn', 'Coach Mode should move focus inside overlay');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#coachOverlay.open').count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'coachModeBtn', 'Esc must return focus to trigger');

    // Keyboard & focus on .champ-tile (ArrowRight, Shift+Enter preview, Enter commit + Undo)
    const firstTile = page.locator('#champGrid .champ-tile:not(.disabled)').first();
    const firstChamp = await firstTile.getAttribute('data-champ');
    await firstTile.focus();
    await page.keyboard.press('ArrowRight');
    const secondChamp = await page.evaluate(() => document.activeElement?.getAttribute('data-champ'));
    assert.ok(secondChamp && secondChamp !== firstChamp, 'ArrowRight must move focus to next enabled .champ-tile');
    await page.keyboard.press('Shift+Enter');
    assert.ok(await page.isVisible('#whatIfBanner'), 'Shift+Enter on .champ-tile must open non-destructive preview');
    await page.click('#cancelPreviewBtn');
    const tileAgain = page.locator(`#champGrid .champ-tile[data-champ="${secondChamp}"]`);
    await tileAgain.focus();
    await page.keyboard.press('Enter');
    assert.match(await page.innerText('#draftTurnLabel'), /RB1/, 'Enter on .champ-tile must commit action');
    assert.equal(await page.innerText('#decisionLogCount'), '1', 'Commit must log 1 decision');
    await page.click('#undoDraftBtn');
    assert.equal(await page.innerText('#decisionLogCount'), '0', 'Undo must pop matching undone decision so log stays synced');
    await page.click('#redoDraftBtn');
    assert.equal(await page.innerText('#decisionLogCount'), '1', 'Redo must restore matching decision');
    await page.click('#undoDraftBtn');
    assert.equal(await page.innerText('#decisionLogCount'), '0', 'Second Undo leaves log empty');
    await page.click('#roleFilterBar button[data-role="MID"]');
    assert.equal(await page.getAttribute('#roleFilterBar button[data-role="MID"]', 'aria-pressed'), 'true');
    assert.equal(await page.getAttribute('#roleFilterBar button[data-role="ALL"]', 'aria-pressed'), 'false');
    await page.click('#roleFilterBar button[data-role="ALL"]');

    // Keyboard cycling inside Command Palette (#cmdInput <-> #cmdList)
    await page.click('#cmdBtn');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'cmdInput');
    await page.keyboard.press('ArrowDown');
    const cmd0 = await page.evaluate(() => document.activeElement?.getAttribute('data-idx'));
    assert.equal(cmd0, '0');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-idx')), '1');
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-idx')), '0');
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'cmdInput');
    // Move to item 3 ('Workspace: 4. Macro & Rift Replay') and activate via Enter!
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.ok(await page.isVisible('#ws-rift.active'), 'Enter on #cmdList item must navigate to selected workspace');
    assert.match(await page.innerText('#seriesPreObjSummary'), /Series Rollup/);

    // 2. Macro Replay: 45s pre-objective windows, Space activation guard, Jump pauses active replay
    await page.click('[data-ws=rift]');
    assert.ok(await page.getAttribute('#replaySlider', 'aria-label'));
    assert.ok(await page.getAttribute('#replayGameSelect', 'aria-label'));
    assert.match(await page.innerText('#preObjCoveragePill'), /obj/);
    assert.match(await page.innerText('#preObjWindows'), /does not infer vision/i);
    const firstJump = page.locator('[data-jump-sec]').first();
    const expectedSec = await firstJump.getAttribute('data-jump-sec');
    await firstJump.focus();
    await page.keyboard.press('Space');
    assert.equal(await page.inputValue('#replaySlider'), expectedSec);
    assert.match(await page.innerText('#preObjJumpStatus'), /Jumped replay to/);
    assert.equal(await page.innerText('#replayPlayBtn'), '▶ Play', 'Space on Jump must not start replay');

    await page.click('#replayPlayBtn');
    assert.equal(await page.innerText('#replayPlayBtn'), '⏸ Pause');
    const secondJump = page.locator('[data-jump-sec]').nth(1);
    await secondJump.click();
    assert.equal(await page.innerText('#replayPlayBtn'), '▶ Play', 'Jump click must pause active replay');

    // Verify <details> expands cleanly via Enter/click
    const firstSummary = page.locator('#preObjWindows details summary').first();
    if (await firstSummary.count()) {
      await firstSummary.focus();
      await page.keyboard.press('Space');
      assert.equal(await page.locator('#preObjWindows details').first().evaluate((d) => d.open), true);
    }
    // Verify SVG chart accessibility (role="img" + aria-label + <title>) and Rift layer aria-pressed toggle
    const layerBtn = page.locator('[data-layer="kills"]');
    assert.equal(await layerBtn.getAttribute('aria-pressed'), 'true');
    await layerBtn.click();
    assert.equal(await layerBtn.getAttribute('aria-pressed'), 'false');
    await layerBtn.click();
    assert.equal(await layerBtn.getAttribute('aria-pressed'), 'true');
    await page.click('[data-ws=stress]');
    await page.waitForSelector('#mcCurveBox svg, #mcOutcomeBox svg');
    const chartA11y = await page.evaluate(() => {
      const svgs = [...document.querySelectorAll('#goldChartBox svg, #radarBox svg, #mcCurveBox svg, #mcOutcomeBox svg')];
      return svgs.length === 4 && svgs.every((s) => s.getAttribute('role') === 'img' && Boolean(s.getAttribute('aria-label')) && Boolean(s.querySelector('title')));
    });
    assert.equal(chartA11y, true, 'All 4 rendered SVG charts must expose role="img", aria-label, and <title>');

    // 3. Printable War-Room HTML export includes verifiable pre-objective section (synthetic demo)
    await page.click('[data-ws=grid]');
    const demoDl = page.waitForEvent('download');
    await page.click('#exportHtmlBtn');
    const demoHtml = fs.readFileSync(await (await demoDl).path(), 'utf8');
    assert.ok(demoHtml.includes('Pre-Objective 45s Event Windows'));
    assert.ok(demoHtml.includes('Series Pre-Objective 45s Summary'));
    assert.ok(demoHtml.includes('Completed Practice Draft Log'));
    assert.ok(demoHtml.includes('Synthetic Replay Dataset'));
    assert.ok(demoHtml.includes('does not infer vision'));
    assert.doesNotMatch(demoHtml, /undefined|NaN|null%/);
    const jsonDl = page.waitForEvent('download');
    await page.click('#exportJsonBtn');
    const draftJson = JSON.parse(fs.readFileSync(await (await jsonDl).path(), 'utf8'));
    assert.ok(draftJson.score_summary && draftJson.practice_series_note && draftJson.dataset_mode === 'SYNTHETIC DEMO');
    assert.ok((await page.innerHTML('.footer')).includes('github.com/nachont/nexusforge-lol'));
    assert.match(await page.innerText('#patchPill'), /curated/i, 'Header pill must distinguish curated analytics coverage');

    // 4. Protected metadata-only CSV import -> clears #draft= hash, N/A pre-objective windows in UI & export, zero outbound calls
    const outbound = [];
    await page.route('https://**/*', (r) => { outbound.push(r.request().url()); return r.abort(); });
    await page.evaluate(() => { location.hash = '#draft=stale-share-state'; });
    const csv = (name, body) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(body) });
    await page.setInputFiles('#gridFileInput', [
      csv('games.csv', 'title,series_id,session,game_id,session_valid,team1_id,team2_id,team1_name,team2_name,team1_side,team2_side,winner_team_id\nlol,0001,1,02,true,01,02,Maple,Cedar,blue,red,\n'),
      csv('rosters.csv', 'title,series_id,session,game_id,team_id,player_id,player_name,character_name\nlol,0001,1,02,01,0001,Test,Kaisa\nlol,0001,1,02,02,0002,Test2,Ahri\n')
    ]);
    await page.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('METADATA'));
    assert.equal(await page.evaluate(() => location.hash), '', 'Protected dataset import must clear #draft= URL hash');
    await page.click('[data-ws=rift]');
    assert.equal(await page.innerText('#preObjCoveragePill'), 'N/A');
    assert.match(await page.innerText('#preObjWindows'), /N\/A/);
    await page.click('[data-ws=grid]');
    const protDl = page.waitForEvent('download');
    await page.click('#exportHtmlBtn');
    const protHtml = fs.readFileSync(await (await protDl).path(), 'utf8');
    assert.ok(protHtml.includes('METADATA ONLY') && protHtml.includes('<strong>N/A</strong>') && protHtml.includes('PROTECTED LOCAL DATA'));
    assert.doesNotMatch(protHtml, /undefined|NaN|null%/);
    assert.deepEqual(outbound, []);

    // 5. Real responsive layout: 3 viewports x 6 workspaces -> 0 horizontal overflow
    await page.click('#backToDemoBtn');
    const overflows = [];
    for (const vp of [{ name: '390x844', width: 390, height: 844 }, { name: '768x1024', width: 768, height: 1024 }, { name: '1366x768', width: 1366, height: 768 }]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const w of ['warroom', 'draft', 'stress', 'rift', 'scouting', 'grid']) {
        await page.click(`[data-ws=${w}]`);
        const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
        if (m.sw > m.cw + 1) overflows.push(`${vp.name} ws-${w}: sw=${m.sw} cw=${m.cw}`);
      }
      await page.click('[data-ws=draft]');
      await page.click('#coachModeBtn');
      await page.waitForSelector('#coachOverlay.open');
      const cm = await page.evaluate(() => ({ sw: document.querySelector('#coachOverlay').scrollWidth, cw: document.querySelector('#coachOverlay').clientWidth }));
      if (cm.sw > cm.cw + 1) overflows.push(`${vp.name} coach: sw=${cm.sw} cw=${cm.cw}`);
      await page.keyboard.press('Escape');
    }
    assert.deepEqual(overflows, [], `Overflows: ${JSON.stringify(overflows)}`);

    // 6. Overview 95% credible intervals, Coach manual override (#2 + note), Vault reload restore,
    //    unique IDs, corrupt snapshot safety, stale practiceBackup clear & Worker cancel on reset
    await page.setViewportSize({ width: 1366, height: 840 });
    await page.click('[data-ws=warroom]');
    assert.match(await page.innerText('#overviewBanTable'), /\[\d+–\d+%\]/, 'Overview Target-Ban table must display 95% credible intervals');
    await page.click('[data-ws=draft]');
    await page.click('#resetSeriesBtn');
    const origBlueHdr = await page.innerText('#blueHdrName');
    await page.click('#swapSidesBtn');
    const swappedBlueHdr = await page.innerText('#blueHdrName');
    assert.notEqual(swappedBlueHdr, origBlueHdr, 'Swap sides must update Blue header team identity');
    await page.click('#coachModeBtn');
    await page.waitForSelector('#coachOverlay.open');
    assert.match(await page.innerText('#coachCompare12'), /Compare #1 vs #2 Before Deciding/i);
    await page.fill('#coachOverrideNote', 'Manual coach call on #2');
    const secondRec = page.locator('#coachTopRecs [data-coach-pick]').nth(1);
    assert.equal(await secondRec.getAttribute('role'), 'button');
    await secondRec.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    const decText = await page.innerText('#decisionLogList');
    assert.match(decText, /Override/);
    assert.match(decText, /Manual coach call on #2/);
    const savedBans = await page.innerHTML('#blueBans');
    const savedDecCount = await page.innerText('#decisionLogCount');
    await page.click('#saveSeriesBtn');
    await page.click('#saveSeriesBtn'); // Back-to-back saves must have distinct IDs
    assert.equal(await page.locator('[data-del-sv]').count(), 2);
    await page.locator('[data-del-sv]').first().click();
    assert.equal(await page.locator('[data-del-sv]').count(), 1, 'Deleting one snapshot must not delete sibling');

    // Reload page completely and verify saved series + swapped team + decision log restore cleanly
    await page.reload();
    await page.click('[data-ws=draft]');
    assert.equal(await page.locator('[data-load-sv]').count(), 1);
    // Enter Game 4 practice mode first to verify Vault Load clears stale practiceBackup!
    await page.click('[data-ws=warroom]');
    await page.click('#gameFourDemo');
    await page.keyboard.press('Escape');
    assert.equal(await page.isHidden('#leaveDemo'), false);
    await page.locator('[data-load-sv]').first().click();
    assert.equal(await page.innerText('#blueHdrName'), swappedBlueHdr, 'Vault load must restore swapped team identity');
    assert.equal(await page.innerHTML('#blueBans'), savedBans, 'Vault load must restore board state');
    assert.equal(await page.innerText('#decisionLogCount'), savedDecCount, 'Vault load must restore decision log');
    assert.equal(await page.isHidden('#leaveDemo'), true, 'Vault load must clear stale practiceBackup');

    // Inject corrupt Vault snapshot + A/A & A/X completed-game snapshots & verify Load rejects them cleanly
    await page.evaluate(() => {
      const list = JSON.parse(localStorage.getItem('nexusforge_saved_series_v1') || '[]');
      const baseCur = { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] };
      const teams = [...document.querySelectorAll('#teamASelect option')].map((o) => o.value);
      const tA = teams[0], tB = teams[1];
      list.unshift(
        { id: 'corrupt-1', name: 'Corrupt', mode: 'hard', bestOf: 5, gamesCompleted: 0, savedAt: 'now', snapshot: { mode: 'INVALID', current: {} } },
        { id: 'bad-self-aa', name: 'Self AA', mode: 'hard', bestOf: 5, gamesCompleted: 1, savedAt: 'now', snapshot: { mode: 'hard', bestOf: 5, blueTeamId: tA, redTeamId: tB, gameNumber: 2, current: baseCur, completedGames: [{ gameNumber: 1, blueTeamId: tA, redTeamId: tA, blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'blue' }] } },
        { id: 'bad-ext-ax', name: 'Mismatch AX', mode: 'hard', bestOf: 5, gamesCompleted: 1, savedAt: 'now', snapshot: { mode: 'hard', bestOf: 5, blueTeamId: tA, redTeamId: tB, gameNumber: 2, current: baseCur, completedGames: [{ gameNumber: 1, blueTeamId: tA, redTeamId: 'EXTERNAL_X', blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'blue' }] } }
      );
      localStorage.setItem('nexusforge_saved_series_v1', JSON.stringify(list));
    });
    await page.reload();
    await page.click('[data-ws=draft]');
    const beforeCorrupt = await page.innerHTML('#blueBans');
    for (const badId of ['corrupt-1', 'bad-self-aa', 'bad-ext-ax']) {
      await page.locator(`[data-load-sv="${badId}"]`).click();
      assert.equal(await page.innerHTML('#blueBans'), beforeCorrupt, `Vault load must reject ${badId}`);
      assert.match(await page.innerText('#savedVaultList'), /Rejected invalid snapshot/);
    }
    await page.evaluate(() => localStorage.removeItem('nexusforge_saved_series_v1'));

    // Worker cancel on side swap / reset and clean restart with a distinct seed
    await page.click('[data-ws=stress]');
    await page.selectOption('#mcIterations', '10000');
    await page.fill('#mcSeedInput', '777');
    await page.click('#runMcBtn');
    await page.waitForFunction(() => { const n = parseInt(document.querySelector('#mcProgressPct').textContent); return n > 0 && n < 100; });
    await page.click('[data-ws=draft]');
    await page.click('#resetSeriesBtn');
    await page.click('[data-ws=stress]');
    await page.waitForFunction(() => document.querySelector('#mcCancelBtn').disabled);
    assert.match(await page.innerText('#mcDisclaimerBanner'), /Seed 777/);

    // Shortcuts modal focus move & Esc return
    await page.focus('#shortcutsBtn');
    await page.click('#shortcutsBtn');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'closeShortcutsBtn');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'shortcutsBtn');

    // Ironman offline catalog warning (64 < 100 for Bo5) + ARIA live regions + closed-series hash/Vault roundtrip
    await page.click('[data-ws=draft]');
    await page.click('#resetSeriesBtn');
    assert.equal(await page.getAttribute('#draftTurnLabel', 'aria-live'), 'polite');
    assert.equal(await page.getAttribute('#gridAuditReport', 'aria-live'), 'polite');
    await page.selectOption('#bestOfSelect', '5');
    await page.selectOption('#fearlessModeSelect', 'ironman');
    assert.equal(await page.isHidden('#ironmanCatalogWarn'), false, 'Ironman Bo5 offline must warn about 64 < 100 champions');
    assert.match(await page.innerText('#ironmanCatalogWarn'), /Ironman catalog limit/i);
    await page.selectOption('#bestOfSelect', '3');
    assert.equal(await page.isHidden('#ironmanCatalogWarn'), true, 'Ironman Bo3 fits inside 64 champions');
    await page.selectOption('#fearlessModeSelect', 'hard');
    await page.selectOption('#bestOfSelect', '1');
    // Close Bo1 in-browser via Auto-Pick Best -> Record result -> Share hash -> Reload -> Vault restore!
    for (let i = 0; i < 20; i++) await page.click('#autoStepBtn');
    await page.selectOption('#gameWinner', 'blue');
    await page.click('#lockGameBtn');
    assert.match(await page.innerText('#draftTurnLabel'), /Series complete/);
    assert.equal(await page.isDisabled('#undoDraftBtn'), true, 'Undo must be disabled on closed series');
    assert.equal(await page.isDisabled('#redoDraftBtn'), true, 'Redo must be disabled on closed series');
    await page.click('#shareDraftBtn');
    const closedHash = await page.evaluate(() => location.hash);
    assert.ok(closedHash.startsWith('#draft='));
    await page.click('#saveSeriesBtn');
    await page.goto('about:blank');
    await page.goto(origin + '/' + closedHash);
    await page.waitForSelector('#ws-draft.active');
    assert.match(await page.innerText('#draftTurnLabel'), /Series complete/, 'Closed Bo1 #draft= hash must restore cleanly');
    await page.locator('[data-load-sv]').first().click();
    assert.match(await page.innerText('#draftTurnLabel'), /Series complete/, 'Closed Bo1 Vault snapshot must restore cleanly');
    // Keyboard accessibility check on Vault Load / Delete buttons (aria-label present)
    assert.ok(await page.locator('[data-load-sv]').first().getAttribute('aria-label'));
    assert.ok(await page.locator('[data-del-sv]').first().getAttribute('aria-label'));
    await page.evaluate(() => localStorage.removeItem('nexusforge_saved_series_v1'));

    // CODEX_REVIEW_39 browser checks (isolated synthetic localStorage / hashes):
    // A) Truncated JSON Vault must show alert and preserve exact raw bytes across Save & reload
    await page.evaluate(() => { localStorage.setItem('nexusforge_saved_series_v1', '[{"id":"keep"},'); });
    await page.reload();
    await page.click('[data-ws=draft]');
    assert.match(await page.innerText('#savedVaultList'), /corrupted data/i);
    await page.click('#saveSeriesBtn');
    assert.match(await page.innerText('#savedVaultList'), /Save aborted/i);
    assert.equal(await page.evaluate(() => localStorage.getItem('nexusforge_saved_series_v1')), '[{"id":"keep"},');

    // B) Mixed legacy record preserved untouched on Save & Delete
    await page.evaluate(() => { localStorage.setItem('nexusforge_saved_series_v1', JSON.stringify([{ id: 'keep' }, { legacy: true }])); });
    await page.reload();
    await page.click('[data-ws=draft]');
    assert.match(await page.innerText('#savedVaultList'), /Preserving 1 unrecognized legacy record/);
    await page.click('#saveSeriesBtn');
    const mixedAfterSave = await page.evaluate(() => JSON.parse(localStorage.getItem('nexusforge_saved_series_v1')));
    assert.ok(mixedAfterSave.some((e) => e.legacy === true) && mixedAfterSave.some((e) => e.id === 'keep'));
    await page.locator('[data-del-sv="keep"]').click();
    const mixedAfterDel = await page.evaluate(() => JSON.parse(localStorage.getItem('nexusforge_saved_series_v1')));
    assert.ok(mixedAfterDel.some((e) => e.legacy === true) && !mixedAfterDel.some((e) => e.id === 'keep'));
    // Keyboard Enter on Vault Delete button
    const delBtn = page.locator('[data-del-sv]').first();
    await delBtn.focus();
    await page.keyboard.press('Enter');
    const afterKbDel = await page.evaluate(() => JSON.parse(localStorage.getItem('nexusforge_saved_series_v1')));
    assert.deepEqual(afterKbDel, [{ legacy: true }], 'Keyboard delete must remove entry while keeping legacy record');
    await page.evaluate(() => localStorage.removeItem('nexusforge_saved_series_v1'));

    // B2) Live browser QuotaExceededError -> honest alert -> space freed -> recovery save succeeds; getItem throws -> 0 setItem calls
    const quotaCheck = await page.evaluate(() => {
      const origGet = Storage.prototype.getItem;
      const origSet = Storage.prototype.setItem;
      let writes = 0;
      try {
        Storage.prototype.setItem = () => { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; };
        document.querySelector('#saveSeriesBtn').click();
        const quotaMsg = document.querySelector('#savedVaultList').innerText;
        Storage.prototype.setItem = origSet;
        document.querySelector('#saveSeriesBtn').click();
        const recoveredCount = document.querySelectorAll('[data-del-sv]').length;
        // Now simulate getItem throwing while setItem is writable
        Storage.prototype.getItem = () => { throw new Error('SecurityError'); };
        Storage.prototype.setItem = () => { writes++; };
        document.querySelector('#saveSeriesBtn').click();
        const readErrMsg = document.querySelector('#savedVaultList').innerText;
        return { quotaMsg, recoveredCount, readErrMsg, writesOnReadErr: writes };
      } finally {
        Storage.prototype.getItem = origGet;
        Storage.prototype.setItem = origSet;
        localStorage.removeItem('nexusforge_saved_series_v1');
      }
    });
    assert.match(quotaCheck.quotaMsg, /quota exceeded/i);
    assert.equal(quotaCheck.recoveredCount, 1);
    assert.match(quotaCheck.readErrMsg, /could not be read/i);
    assert.equal(quotaCheck.writesOnReadErr, 0, 'Read error must cause zero setItem writes in browser');

    // B3) BYOK save failure displays explicit alert instead of silent failure
    await page.click('[data-ws=grid]');
    const byokFail = await page.evaluate(() => {
      const origSet = Storage.prototype.setItem;
      try {
        Storage.prototype.setItem = () => { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; };
        document.querySelector('#saveByokBtn').click();
        return { role: document.querySelector('#byokStatus').getAttribute('role'), txt: document.querySelector('#byokStatus').innerText };
      } finally {
        Storage.prototype.setItem = origSet;
      }
    });
    assert.equal(byokFail.role, 'alert');
    assert.match(byokFail.txt, /Could not save BYOK/i);

    // B4) Vault rejects corrupt history/future snapshots before undo/redo & warns before evicting at 15/15
    await page.click('[data-ws=draft]');
    await page.evaluate(() => {
      const teams = [...document.querySelectorAll('#teamASelect option')].map((o) => o.value);
      const tA = teams[0], tB = teams[1];
      const baseCur = { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] };
      const badHist1 = { id: 'bad-hist-ws', name: 'BadHistWS', mode: 'hard', bestOf: 5, gamesCompleted: 0, savedAt: 'now', snapshot: { mode: 'hard', bestOf: 5, blueTeamId: tA, redTeamId: tB, gameNumber: 1, completedGames: [], current: baseCur, history: [{ stepIdx: 1, blueBans: [' Azir '], redBans: [], bluePicks: [], redPicks: [] }], future: [] } };
      const badHist2 = { id: 'bad-hist-null', name: 'BadHistNull', mode: 'hard', bestOf: 5, gamesCompleted: 0, savedAt: 'now', snapshot: { mode: 'hard', bestOf: 5, blueTeamId: tA, redTeamId: tB, gameNumber: 1, completedGames: [], current: baseCur, history: [null], future: [] } };
      localStorage.setItem('nexusforge_saved_series_v1', JSON.stringify([badHist1, badHist2]));
    });
    await page.reload();
    await page.click('[data-ws=draft]');
    const beforeBadHist = await page.innerHTML('#blueBans');
    for (const bid of ['bad-hist-ws', 'bad-hist-null']) {
      await page.locator(`[data-load-sv="${bid}"]`).click();
      assert.equal(await page.innerHTML('#blueBans'), beforeBadHist, `${bid} must be rejected without mutating board`);
      assert.match(await page.innerText('#savedVaultList'), /history\/future/i);
    }

    // B4b) Contiguous single-action prefix checks in Vault (Standard Bo1 20 actions: pop 20->18, rewritten blueBans[0], reversed future[0], closed+history)
    //      AND mid-draft empty-history #draft= link branching + undo/redo cycle in-browser!
    const midHash = await page.evaluate(async () => {
      const { CHAMPIONS } = await import('./src/data/champions.js');
      const { createDraftSeries, applyDraftAction } = await import('./src/engines/fearless-engine.js');
      const { swapSeriesSides } = await import('./src/engines/bo5-planner.js');
      const { encodeDraftHash } = await import('./src/engines/share-state.js');
      const teams = [...document.querySelectorAll('#teamASelect option')].map((o) => o.value);
      const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teams[0], redTeamId: teams[1] });
      swapSeriesSides(s);
      for (let i = 0; i < 6; i++) applyDraftAction(s, CHAMPIONS[i].id);
      return encodeDraftHash(s);
    });
    await page.goto('about:blank');
    await page.goto(origin + '/' + midHash);
    await page.waitForSelector('#ws-draft.active');
    assert.match(await page.innerText('#draftTurnLabel'), /BP1/);
    assert.equal(await page.isDisabled('#undoDraftBtn'), true, 'Empty-history mid-draft #draft= link starts with Undo disabled');
    await page.click('#autoStepBtn');
    assert.match(await page.innerText('#draftTurnLabel'), /RP1/);
    assert.equal(await page.isDisabled('#undoDraftBtn'), false);
    await page.click('#undoDraftBtn');
    assert.match(await page.innerText('#draftTurnLabel'), /BP1/);
    await page.click('#redoDraftBtn');
    assert.match(await page.innerText('#draftTurnLabel'), /RP1/);
    await page.click('#undoDraftBtn');
    await page.locator('#champGrid .champ-tile:not(.disabled)').nth(1).click(); // branch pick clears future
    assert.equal(await page.isDisabled('#redoDraftBtn'), true, 'Branching pick must clear future stack');

    await page.evaluate(async () => {
      const { CHAMPIONS } = await import('./src/data/champions.js');
      const { createDraftSeries, applyDraftAction, undoDraftAction, lockGameAndAdvance } = await import('./src/engines/fearless-engine.js');
      const teams = [...document.querySelectorAll('#teamASelect option')].map((o) => o.value);
      const tA = teams[0], tB = teams[1];
      const mk20 = () => {
        const s = createDraftSeries({ mode: 'standard', bestOf: 1, blueTeamId: tA, redTeamId: tB });
        for (let i = 0; i < 20; i++) applyDraftAction(s, CHAMPIONS[i].id);
        return { s, lastChamp: CHAMPIONS[19].id };
      };
      const wrap = (id, name, snap) => ({ id, name, mode: 'standard', bestOf: 1, gamesCompleted: snap.completedGames.length, savedAt: 'now', snapshot: snap });
      const r1 = mk20(); r1.s.history.pop();
      const r2 = mk20(); r2.s.history.at(-1).blueBans[0] = r2.lastChamp;
      const r3 = mk20(); undoDraftAction(r3.s); r3.s.future[0].blueBans.reverse();
      const r4 = mk20(); const snap19 = JSON.parse(JSON.stringify(r4.s.history.at(-1))); lockGameAndAdvance(r4.s, 'blue'); r4.s.history = [snap19];
      localStorage.setItem('nexusforge_saved_series_v1', JSON.stringify([
        wrap('std-pop-18', 'Pop18', r1.s),
        wrap('std-rewrite-bb0', 'RewriteBB0', r2.s),
        wrap('std-rev-fut', 'RevFut', r3.s),
        wrap('std-closed-hist', 'ClosedHist', r4.s)
      ]));
    });
    await page.reload();
    await page.click('[data-ws=draft]');
    const beforeStdBad = await page.innerHTML('#blueBans');
    for (const badStdId of ['std-pop-18', 'std-rewrite-bb0', 'std-rev-fut', 'std-closed-hist']) {
      await page.locator(`[data-load-sv="${badStdId}"]`).click();
      assert.equal(await page.innerHTML('#blueBans'), beforeStdBad, `${badStdId} must be rejected without mutating board`);
      assert.match(await page.innerText('#savedVaultList'), /history\/future/i);
    }
    await page.evaluate(() => localStorage.removeItem('nexusforge_saved_series_v1'));

    // 15/15 capacity warning + Cancel keeps all 15 + OK evicts oldest while keeping legacy record
    await page.evaluate(() => {
      const teams = [...document.querySelectorAll('#teamASelect option')].map((o) => o.value);
      const tA = teams[0], tB = teams[1];
      const baseSnap = { mode: 'hard', bestOf: 5, blueTeamId: tA, redTeamId: tB, gameNumber: 1, completedGames: [], current: { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] } };
      const list = [];
      for (let i = 1; i <= 15; i++) list.push({ id: `f-${i}`, name: `Cap ${i}`, mode: 'hard', bestOf: 5, gamesCompleted: 0, savedAt: `2026-12-${String(i).padStart(2, '0')}`, snapshot: baseSnap });
      list.push({ legacy: true });
      localStorage.setItem('nexusforge_saved_series_v1', JSON.stringify(list));
    });
    await page.reload();
    await page.click('[data-ws=draft]');
    assert.match(await page.innerText('#savedVaultList'), /Vault full \(15\/15\)/);
    assert.match(await page.innerText('#savedVaultList'), /Cap 15/);
    page.once('dialog', (d) => d.dismiss());
    await page.click('#saveSeriesBtn');
    assert.match(await page.innerText('#savedVaultList'), /Save cancelled/);
    assert.equal(await page.locator('[data-del-sv]').count(), 15);
    page.once('dialog', (d) => d.accept());
    await page.click('#saveSeriesBtn');
    assert.match(await page.innerText('#savedVaultList'), /Discarded oldest entry: "Cap 15"/);
    const afterEvict = await page.evaluate(() => JSON.parse(localStorage.getItem('nexusforge_saved_series_v1')));
    assert.ok(afterEvict.some((e) => e.legacy === true) && !afterEvict.some((e) => e.id === 'f-15'));
    await page.evaluate(() => localStorage.removeItem('nexusforge_saved_series_v1'));

    // B5) Cross-module coherence: Game 4 (2-1, 30 locked) -> War-Room Overview MC reflects 2-1/30 locked & Export matches;
    //     Coach Note clears when loading a different series from Vault
    await page.click('[data-ws=warroom]');
    await page.click('#gameFourDemo');
    await page.waitForSelector('#coachOverlay.open');
    await page.fill('#coachOverrideNote', 'Stale note from G4');
    await page.keyboard.press('Escape');
    await page.click('[data-ws=warroom]');
    assert.match(await page.innerText('#heroKpis'), /from 2–1 · 30 locked/, 'War-Room MC KPI must match active Game 4 Hard Fearless Bo5');
    await page.click('[data-ws=grid]');
    const g4Dl = page.waitForEvent('download');
    await page.click('#exportHtmlBtn');
    const g4Html = fs.readFileSync(await (await g4Dl).path(), 'utf8');
    assert.ok(g4Html.includes('from 2–1 · SE ±'), 'Exported War-Room HTML must carry linked Game 4 MC start score');
    await page.click('[data-ws=draft]');
    await page.click('#leaveDemo');
    assert.equal(await page.inputValue('#coachOverrideNote'), '', 'Opening a different series must clear stale coach override note');
    // Also verify War-Room reverts cleanly back to 0-0 after leaving Game 4
    await page.click('[data-ws=warroom]');
    assert.match(await page.innerText('#heroKpis'), /from 0–0/, 'War-Room MC KPI must revert to 0-0 after leaving Game 4');

    // Also confirm non-canonical G1 "ambessa" hash is rejected in browser & canonical G2 Ambessa locks cleanly in UI!
    const { aliasHash, canonG2Hash } = await page.evaluate(async () => {
      const { encodeDraftHash } = await import('./src/engines/share-state.js');
      const teams = [...document.querySelectorAll('#teamASelect option')].map((o) => o.value);
      const tA = teams[0], tB = teams[1];
      const cur = { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] };
      return {
        aliasHash: encodeDraftHash({
          mode: 'hard', bestOf: 5, blueTeamId: tA, redTeamId: tB, gameNumber: 2,
          completedGames: [{ gameNumber: 1, blueTeamId: tA, redTeamId: tB, blueBans: [], redBans: [], bluePicks: ['ambessa'], redPicks: ['Ahri'], winnerSide: 'blue' }],
          current: cur
        }),
        canonG2Hash: encodeDraftHash({
          mode: 'hard', bestOf: 5, blueTeamId: tA, redTeamId: tB, gameNumber: 2,
          completedGames: [{ gameNumber: 1, blueTeamId: tA, redTeamId: tB, blueBans: [], redBans: [], bluePicks: ['Ambessa'], redPicks: ['Ahri'], winnerSide: 'blue' }],
          current: cur
        })
      };
    });
    await page.goto('about:blank');
    await page.goto(origin + '/' + aliasHash);
    await page.waitForSelector('#ws-warroom.active');
    await page.goto('about:blank');
    await page.goto(origin + '/' + canonG2Hash);
    await page.waitForSelector('#ws-draft.active');
    assert.equal(await page.getAttribute('#champGrid .champ-tile[data-champ="Ambessa"]', 'aria-disabled'), 'true');
    assert.equal(await page.locator('#draftRecs .rec-row[data-commit="Ambessa"]').count(), 0, 'Locked Ambessa must never appear in recommendations UI');

    // Also confirm swapped G1 Azir / " Azir " hash is rejected in browser!
    const badWsHash = await page.evaluate(async () => {
      const { encodeDraftHash } = await import('./src/engines/share-state.js');
      const teams = [...document.querySelectorAll('#teamASelect option')].map((o) => o.value);
      const tA = teams[0], tB = teams[1];
      return encodeDraftHash({
        mode: 'hard', bestOf: 5, blueTeamId: tB, redTeamId: tA, gameNumber: 2,
        completedGames: [{ gameNumber: 1, blueTeamId: tA, redTeamId: tB, blueBans: [], redBans: [], bluePicks: ['Azir'], redPicks: [' Azir '], winnerSide: 'blue' }],
        current: { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] }
      });
    });
    await page.goto('about:blank');
    await page.goto(origin + '/' + badWsHash);
    await page.waitForSelector('#ws-warroom.active');

    // C) Empty G1 hash rejected cleanly; compatible swapped Azir/Ahri partial G2 accepted with warnings in UI, Tab 3, HTML & JSON
    const [bId, rId] = await page.locator('#teamASelect option').evaluateAll((els) => els.slice(0, 2).map((e) => e.value));
    const { emptyG1Hash, partialSwapHash } = await page.evaluate(async ([tA, tB]) => {
      const { encodeDraftHash } = await import('./src/engines/share-state.js');
      const cur = { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] };
      const empty = { mode: 'hard', bestOf: 5, blueTeamId: tA, redTeamId: tB, gameNumber: 2, completedGames: [{ gameNumber: 1, blueTeamId: tA, redTeamId: tB, blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'blue' }], current: cur };
      const part = { mode: 'hard', bestOf: 5, blueTeamId: tB, redTeamId: tA, gameNumber: 2, completedGames: [{ gameNumber: 1, blueTeamId: tA, redTeamId: tB, blueBans: [], redBans: [], bluePicks: ['Azir'], redPicks: ['Ahri'], winnerSide: 'blue' }], current: cur };
      return { emptyG1Hash: encodeDraftHash(empty), partialSwapHash: encodeDraftHash(part) };
    }, [bId, rId]);
    await page.goto('about:blank');
    await page.goto(origin + '/' + emptyG1Hash);
    await page.waitForSelector('#ws-warroom.active');
    await page.goto('about:blank');
    await page.goto(origin + '/' + partialSwapHash);
    await page.waitForSelector('#ws-draft.active');
    assert.equal(await page.isHidden('#partialHistoryBanner'), false, 'Partial Azir/Ahri history must display warning banner');
    assert.match(await page.innerText('#partialHistoryBanner'), /Partial history.*incomplete for simulation/i);
    await page.click('[data-ws=stress]');
    await page.waitForFunction(() => document.querySelector('#mcCancelBtn').disabled);
    assert.match(await page.innerText('#mcDisclaimerBanner'), /Partial history/i);
    await page.click('[data-ws=grid]');
    const partDl = page.waitForEvent('download');
    await page.click('#exportHtmlBtn');
    const partHtml = fs.readFileSync(await (await partDl).path(), 'utf8');
    assert.ok(partHtml.includes('Partial 2/10p · 0/10b') && partHtml.includes('incomplete for simulation'));
    const partJsonDl = page.waitForEvent('download');
    await page.click('#exportJsonBtn');
    const partJson = JSON.parse(fs.readFileSync(await (await partJsonDl).path(), 'utf8'));
    assert.equal(partJson.history_completeness.is_partial_history, true);

    // D) Cancel running 10k simulation when switching dataset (metadata CSV import clears stale KPIs!)
    await page.goto('about:blank');
    await page.goto(origin + '/');
    await page.click('[data-ws=stress]');
    await page.selectOption('#mcIterations', '10000');
    await page.click('#runMcBtn');
    await page.waitForFunction(() => !document.querySelector('#mcCancelBtn').disabled);
    await page.click('[data-ws=grid]');
    assert.equal(await page.evaluate(() => document.querySelector('#mcCancelBtn').disabled), true, 'Leaving Tab 3 cancels active simulation');
    await page.setInputFiles('#gridFileInput', [
      csv('games.csv', 'title,series_id,session,game_id,session_valid,team1_id,team2_id,team1_name,team2_name,team1_side,team2_side,winner_team_id\nlol,0001,1,02,true,01,02,Maple,Cedar,blue,red,01\n'),
      csv('rosters.csv', 'title,series_id,session,game_id,team_id,player_id,player_name,character_name\nlol,0001,1,02,01,0001,P1,Ahri\nlol,0001,1,02,02,0002,P2,Azir\n')
    ]);
    await page.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('METADATA'));
    await page.click('[data-ws=stress]');
    assert.match(await page.innerText('#mcDisclaimerBanner'), /withheld/i);
    assert.equal(await page.innerText('#mcKpis'), '');
    await page.click('#backToDemoBtn');
    await page.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('SYNTHETIC DEMO'));
    await page.waitForFunction(() => document.querySelector('#mcCancelBtn').disabled);

    // E) Sensitivity decision-check freshness: half-life, undo, swap, mode, opponent, and dataset switch never recycle stale results
    await page.click('[data-ws=draft]');
    await page.click('#resetSeriesBtn');
    await page.click('#coachModeBtn');
    await page.waitForSelector('#coachOverlay.open');
    const sensBase = await page.innerText('#coachSensitivityLine');
    assert.match(sensBase, /Decision check \(/);
    // Commit -> undo must restore identical base line without stale step text
    await page.click('#coachCommitBtn');
    const sensAfterCommit = await page.innerText('#coachSensitivityLine');
    await page.click('#coachUndoBtn');
    assert.equal(await page.innerText('#coachSensitivityLine'), sensBase, 'Undo must restore exact decision-check summary');
    assert.notEqual(sensAfterCommit, sensBase);
    await page.keyboard.press('Escape');
    // Side swap changes perspective (must recompute cleanly)
    await page.click('#swapSidesBtn');
    await page.click('#coachModeBtn');
    const sensSwap = await page.innerText('#coachSensitivityLine');
    assert.ok(sensSwap.includes('Decision check ('));
    await page.keyboard.press('Escape');
    // Mode change (Hard -> Ironman) changes G5 rule inside details
    await page.selectOption('#fearlessModeSelect', 'ironman');
    await page.click('#coachModeBtn');
    await page.locator('#coachSensitivityLine').click();
    assert.match(await page.innerText('#coachSensDetails'), /IRONMAN/);
    await page.keyboard.press('Escape');
    // Half-life change (30 -> 7) + opponent change refresh cleanly
    await page.selectOption('#halfLifeSelect', '7');
    await page.click('#coachModeBtn');
    await page.locator('#coachSensitivityLine').click();
    assert.match(await page.innerText('#coachSensDetails'), /Sample uncertainty:/);
    await page.keyboard.press('Escape');
    // Switching opponent team refreshes decision check
    const oppOpts = await page.locator('#teamBSelect option').evaluateAll((els) => els.map((e) => e.value));
    const curB = await page.inputValue('#teamBSelect');
    const curA = await page.inputValue('#teamASelect');
    const nextB = oppOpts.find((v) => v !== curB && v !== curA);
    if (nextB) {
      await page.selectOption('#teamBSelect', nextB);
      await page.click('#coachModeBtn');
      assert.match(await page.innerText('#coachSensitivityLine'), /Decision check \(/);
      await page.keyboard.press('Escape');
    }
    // Switching to metadata-only dataset with no winner must show 0g decided match sample (never recycle demo 4g!)
    await page.click('[data-ws=grid]');
    await page.setInputFiles('#gridFileInput', [
      csv('games.csv', 'title,series_id,session,game_id,session_valid,team1_id,team2_id,team1_name,team2_name,team1_side,team2_side,winner_team_id\nlol,0001,1,02,true,01,02,Maple,Cedar,blue,red,\n'),
      csv('rosters.csv', 'title,series_id,session,game_id,team_id,player_id,player_name,character_name\nlol,0001,1,02,01,0001,P1,Ahri\nlol,0001,1,02,02,0002,P2,Azir\n')
    ]);
    await page.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('METADATA'));
    await page.click('[data-ws=draft]');
    await page.click('#coachModeBtn');
    await page.locator('#coachSensitivityLine').click();
    assert.match(await page.innerText('#coachSensDetails'), /0g decided match sample/i);
    await page.keyboard.press('Escape');

    // F) Ironman G4 exhausted catalog UI (0 legal champs left) must NEVER claim Draft complete + mobile 390px a11y
    await page.click('#backToDemoBtn');
    await page.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('SYNTHETIC DEMO'));
    const exhHash = await page.evaluate(async () => {
      const { CHAMPIONS } = await import('./src/data/champions.js');
      const { createDraftSeries, applyDraftAction, lockGameAndAdvance } = await import('./src/engines/fearless-engine.js');
      const { encodeDraftHash } = await import('./src/engines/share-state.js');
      const teams = [...document.querySelectorAll('#teamASelect option')].map((o) => o.value);
      const s = createDraftSeries({ mode: 'ironman', bestOf: 5, blueTeamId: teams[0], redTeamId: teams[1] });
      for (let g = 0; g < 3; g++) {
        for (let i = 0; i < 20; i++) applyDraftAction(s, CHAMPIONS.find((c) => applyDraftAction(structuredClone(s), c.id).ok).id);
        lockGameAndAdvance(s, g % 2 === 0 ? 'blue' : 'red');
      }
      // Consume the last 4 legal champions in G4 -> stepIdx 4, 0 legal remaining!
      for (let i = 0; i < 4; i++) {
        const next = CHAMPIONS.find((c) => applyDraftAction(structuredClone(s), c.id).ok);
        if (!next) break;
        applyDraftAction(s, next.id);
      }
      return encodeDraftHash(s);
    });
    await page.goto('about:blank');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin + '/' + exhHash);
    await page.waitForSelector('#ws-draft.active');
    assert.match(await page.innerText('#draftRecs'), /Draft is NOT complete/i);
    assert.doesNotMatch(await page.innerText('#draftRecs'), /Draft complete — select/i);
    assert.equal(await page.isDisabled('#autoStepBtn'), true, 'Auto-Step must disable when 0 legal champs remain');
    assert.equal(await page.isDisabled('#lockGameBtn'), true, 'Record result must stay disabled when draft exhausted');
    assert.equal(await page.getAttribute('#draftTurnLabel', 'aria-live'), 'polite');
    const exhOv = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(exhOv <= 1, `Exhausted G4 mobile 390px overflow=${exhOv}`);
    await page.click('#coachModeBtn');
    await page.waitForSelector('#coachOverlay.open');
    assert.match(await page.innerText('#coachTopRecs'), /Draft is NOT complete/i);
    assert.match(await page.innerText('#coachFootSummary'), /Cannot finish G4: 0\/16 legal left/i);
    const coachExhOv = await page.evaluate(() => document.querySelector('#coachOverlay').scrollWidth - document.querySelector('#coachOverlay').clientWidth);
    assert.ok(coachExhOv <= 1, `Exhausted G4 Coach 390px overflow=${coachExhOv}`);
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1366, height: 840 });

    // Also verify G4 RED RB1 explicitly discloses 1-ply heuristic #1 vs 3-ply beam #1 divergence in Draft Room AND Coach Mode!
    await page.click('[data-ws=warroom]');
    await page.click('#gameFourDemo');
    await page.waitForSelector('#coachOverlay.open');
    await page.keyboard.press('Escape');
    await page.click('#autoStepBtn'); // G4 BB1 Corki -> now RB1 (Red ban)
    assert.match(await page.innerText('#draftTurnLabel'), /RB1/);
    assert.match(await page.innerText('#lookaheadMetaNote'), /1-ply heuristic #1:.*differs from 3-ply beam #1:/i);
    assert.match(await page.innerText('#altCompareBox'), /1-ply threat ranker/i);
    await page.click('#coachModeBtn');
    await page.waitForSelector('#coachOverlay.open');
    assert.match(await page.innerText('#coachCompare12'), /Algo note: 1-ply heuristic #1:.*differs from 3-ply beam #1:/i);
    await page.keyboard.press('Escape');

    // Verify parseMcSeed ('0' preserved, '' falls back to 2026, '42.9' truncates to 42) and #fearlessModeSelect itself clears stale lastMc
    await page.click('[data-ws=draft]');
    await page.click('#resetSeriesBtn');
    await page.click('[data-ws=stress]');
    await page.fill('#mcSeedInput', '0');
    await page.click('#runMcBtn');
    await page.waitForFunction(() => document.querySelector('#mcDisclaimerBanner').textContent.includes('Seed 0'));
    await page.fill('#mcSeedInput', '');
    await page.click('#runMcBtn');
    await page.waitForFunction(() => document.querySelector('#mcDisclaimerBanner').textContent.includes('Seed 2026'));
    await page.fill('#mcSeedInput', '42.9');
    await page.click('#runMcBtn');
    await page.waitForFunction(() => document.querySelector('#mcDisclaimerBanner').textContent.includes('Seed 42'));
    await page.click('[data-ws=draft]');
    await page.selectOption('#fearlessModeSelect', 'soft');
    await page.click('[data-ws=grid]');
    const dlSoftP = page.waitForEvent('download');
    await page.click('#exportHtmlBtn');
    const softHtml = fs.readFileSync(await (await dlSoftP).path(), 'utf8');
    assert.match(softHtml, /Series Draft Advantage \(SOFT Bo5\): <strong>N\/A<\/strong>/, 'Mode switch must clear stale lastMc and use active format label');
    assert.match(softHtml, /id="mcScopeBanner"[\s\S]*Series Draft Advantage is N\/A for both C9D and CVG: Hard Bo5 Monte Carlo simulator does not apply to SOFT Bo5\./);

    // G) 12 format x mode combos x both sides (normal + swap) after visiting War Room + JSON parity + print visibility
    // Explicitly select C9D vs CVG so this section does not depend on any prior test's team selection.
    const pickTeamsByTag = async (tagA, tagB) => {
      const pair = await page.evaluate(([a, b]) => {
        const opts = [...document.querySelectorAll('#teamASelect option')].map((o) => ({ v: o.value, t: o.textContent }));
        return {
          a: opts.find((o) => o.t.includes(a))?.v || '',
          b: opts.find((o) => o.t.includes(b))?.v || ''
        };
      }, [tagA, tagB]);
      assert.ok(pair.a && pair.b, `Expected teams ${tagA} / ${tagB}`);
      await page.selectOption('#teamASelect', pair.a);
      await page.selectOption('#teamBSelect', pair.b);
      return pair;
    };
    await pickTeamsByTag('C9D', 'CVG');
    const combosChecked = [];
    for (const bestOf of ['1', '3', '5']) {
      for (const mode of ['standard', 'soft', 'hard', 'ironman']) {
        await page.click('[data-ws=draft]');
        await page.click('#resetSeriesBtn');
        await page.selectOption('#bestOfSelect', bestOf);
        await page.selectOption('#fearlessModeSelect', mode);
        if ((combosChecked.length % 2) === 1) await page.click('#swapSidesBtn');
        await page.click('[data-ws=warroom]');
        const heroTxt = await page.innerText('#heroKpis');
        assert.match(heroTxt, /Est\. Draft Adv\. \(Hard Bo5 MC\)/i);
        const isHardBo5 = mode === 'hard' && bestOf === '5';
        if (!isHardBo5) assert.ok(heroTxt.includes(`separate from ${mode.toUpperCase()} Bo${bestOf}`), `War Room KPI missing scope for ${mode} Bo${bestOf}`);
        await page.click('[data-ws=grid]');
        const [dlH] = await Promise.all([
          page.waitForEvent('download').then(async (d) => fs.readFileSync(await d.path(), 'utf8')),
          page.click('#exportHtmlBtn')
        ]);
        assert.ok(dlH.includes(`Mode: <strong>${mode.toUpperCase()}</strong> · Bo${bestOf}`));
        assert.ok(dlH.includes('id="mcScopeBanner"'));
        assert.ok(!dlH.includes('Estimated Draft Advantage (Bo5):'));
        if (!isHardBo5) {
          assert.equal((dlH.match(new RegExp(`Series Draft Advantage \\(${mode.toUpperCase()} Bo${bestOf}\\): <strong>N/A</strong>`, 'g')) || []).length, 2, `Both cards must show N/A for ${mode} Bo${bestOf}`);
          assert.ok(!dlH.includes('Estimated Draft Advantage (Hard Bo5 MC):'), `Export HTML must NOT label Hard Bo5 MC on ${mode} Bo${bestOf}`);
        } else {
          assert.equal((dlH.match(/Estimated Draft Advantage \(Hard Bo5 MC\): <strong>\d+(\.\d+)?%<\/strong>/g) || []).length, 2);
        }
        const dlJsonP = page.waitForEvent('download');
        await page.click('#exportJsonBtn');
        const jObj = JSON.parse(fs.readFileSync(await (await dlJsonP).path(), 'utf8'));
        assert.equal(jObj.mode, mode);
        assert.equal(jObj.best_of, Number(bestOf));
        combosChecked.push(`${mode}-Bo${bestOf}`);
      }
    }
    assert.equal(combosChecked.length, 12);

    // Check print-media visibility of shared #mcScopeBanner inside a fresh tab
    const printPage = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    await printPage.setContent(softHtml);
    await printPage.emulateMedia({ media: 'print' });
    const printScopeVis = await printPage.evaluate(() => {
      const el = document.querySelector('#mcScopeBanner');
      const cs = el ? getComputedStyle(el) : null;
      return Boolean(el && cs && cs.display !== 'none' && cs.visibility !== 'hidden' && el.textContent.includes('C9D') && el.textContent.includes('CVG') && el.textContent.includes('SOFT · Bo5'));
    });
    assert.equal(printScopeVis, true, 'Shared #mcScopeBanner must remain visible in print media for both teams');
    await printPage.close();

    // H) Keyboard-only + mobile 390px Coach Mode flow: focus trap, background shortcut guard, Escape stack, note recovery & commit focus
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click('[data-ws=draft]');
    await page.click('#resetSeriesBtn');
    await page.selectOption('#bestOfSelect', '5');
    await page.selectOption('#fearlessModeSelect', 'hard');
    await page.focus('#coachModeBtn');
    await page.keyboard.press('c');
    await page.waitForSelector('#coachOverlay.open');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'exitCoachBtn', 'Coach Mode must focus Exit button on open');

    // Shift+Tab from first focusable wraps to last inside #coachOverlay; Tab from last wraps to first
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.querySelector('#coachOverlay').contains(document.activeElement)), true, 'Shift+Tab must stay trapped inside Coach Mode');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'exitCoachBtn', 'Tab from last focusable must wrap back to first inside Coach Mode');

    // Background shortcuts 1, 6, s must NOT switch workspace or swap sides while Coach Mode is open
    const blueBefore = await page.innerText('#coachOurTeam');
    await page.keyboard.press('1');
    await page.keyboard.press('6');
    await page.keyboard.press('s');
    assert.equal(await page.evaluate(() => document.querySelector('#ws-draft').classList.contains('active')), true, 'Hotkeys 1/6 must not switch background workspace');
    assert.equal(await page.innerText('#coachOurTeam'), blueBefore, 'Hotkey s must not swap sides behind Coach Mode');

    // Type note, open Ctrl+K palette on top, Escape closes ONLY palette (Coach Mode stays open!)
    await page.fill('#coachOverrideNote', 'Keep Azir open?');
    await page.keyboard.press('Control+k');
    await page.waitForSelector('#cmdModal.open');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.querySelector('#cmdModal').classList.contains('open')), false);
    assert.equal(await page.evaluate(() => document.querySelector('#coachOverlay').classList.contains('open')), true, 'Escape must close only topmost palette modal');

    // Second Escape closes Coach Mode, restores focus to #coachModeBtn, and reopening recovers uncommitted note!
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.querySelector('#coachOverlay').classList.contains('open')), false);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'coachModeBtn', 'Escape must restore focus to opener');
    await page.keyboard.press('c');
    await page.waitForSelector('#coachOverlay.open');
    assert.equal(await page.inputValue('#coachOverrideNote'), 'Keep Azir open?', 'Uncommitted note must survive cancel/reopen');

    // Commit #1 via keyboard Enter on .coach-rec-card -> clears note & keeps focus INSIDE #coachOverlay
    const coachMobOv = await page.evaluate(() => document.querySelector('#coachOverlay').scrollWidth - document.querySelector('#coachOverlay').clientWidth);
    assert.ok(coachMobOv <= 1, `Coach Mode mobile 390px overflow=${coachMobOv}`);
    await page.focus('#coachTopRecs .coach-rec-card');
    await page.keyboard.press('Enter');
    assert.equal(await page.inputValue('#coachOverrideNote'), '', 'Committed note must clear');
    assert.equal(await page.evaluate(() => document.querySelector('#coachOverlay').contains(document.activeElement)), true, 'Focus must stay inside Coach Mode after Enter commit');
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1366, height: 840 });

    // I) In-flight import cancellation, dataset switch, late Worker result, supersede race, persistence & privacy (zero network)
    const raceCtx = await browser.newContext({ viewport: { width: 1366, height: 840 } });
    const racePage = await raceCtx.newPage();
    const raceErrors = [];
    const raceExtReqs = [];
    racePage.on('pageerror', (e) => raceErrors.push(e.message));
    await racePage.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      raceExtReqs.push(url);
      return route.abort();
    });
    await racePage.addInitScript(() => {
      const NativeWorker = window.Worker;
      window.Worker = function WrappedWorker(scriptUrl, opts) {
        const w = new NativeWorker(scriptUrl, opts);
        if (!String(scriptUrl).includes('grid-worker')) return w;
        const listeners = new Set();
        const origAdd = w.addEventListener.bind(w);
        const origRem = w.removeEventListener.bind(w);
        const origPost = w.postMessage.bind(w);
        const origTerm = w.terminate.bind(w);
        let pendingTimer = null;
        w.addEventListener = (type, fn, o) => {
          if (type === 'message') listeners.add(fn);
          return origAdd(type, fn, o);
        };
        w.removeEventListener = (type, fn, o) => {
          if (type === 'message') listeners.delete(fn);
          return origRem(type, fn, o);
        };
        w.postMessage = (msg) => {
          const txt = String(msg?.payload?.text || '');
          if (txt.includes('SLOW_IMPORT')) {
            // Simulate a slow Worker whose reply STILL fires late even after cancel/terminate!
            const snap = { id: msg.id, teamA: txt.includes('LateTeamA') ? 'LateTeamA' : txt.includes('OldSupA') ? 'OldSupA' : 'SlowA', teamB: txt.includes('LateTeamB') ? 'LateTeamB' : txt.includes('OldSupB') ? 'OldSupB' : 'SlowB' };
            pendingTimer = setTimeout(() => {
              const fakeRes = {
                ok: true, sessionsCount: 1, multiSessionDetected: false, totalEnvelopes: 1, totalEvents: 1,
                duplicateEnvelopes: 0, invalidEnvelopes: 0, invalidEnvelopeReasons: {},
                ambiguousEvents: 0, ambiguousDraftActions: 0, ambiguousTimelineEvents: 0, ambiguousEventReasons: {},
                orphanedEvents: 0, orphanedDraftActions: 0, orphanedTimelineEvents: 0,
                truncatedLines: 0, outOfOrderCount: 0, sequenceGaps: 0, missingTimestamps: 0,
                substitutionsCount: 0, substitutions: [], rollbacksDetected: 0, rolledBackGameIds: [],
                invalidSessionsFiltered: 0, unknownSessionsFiltered: 0, rollbackSamples: [],
                validGames: [{ gameKey: 'lol:s:1:1', seriesId: 's', session: 1, gameId: '1', gameNumber: 1, finished: true, mapBounds: null,
                  teams: [
                    { id: snap.teamA, name: snap.teamA, side: 'blue', score: 1, won: true, players: [{ id: 'p1', name: 'P1', champion: 'Azir', kills: 1, deaths: 0, assists: 0 }] },
                    { id: snap.teamB, name: snap.teamB, side: 'red', score: 0, won: false, players: [{ id: 'p2', name: 'P2', champion: 'Ahri', kills: 0, deaths: 1, assists: 0 }] }
                  ], draftActions: [], timelineEvents: [] }]
              };
              for (const fn of [...listeners]) {
                try { fn({ data: { id: snap.id, ok: true, result: fakeRes } }); } catch {}
              }
            }, 400);
            return;
          }
          return origPost(msg);
        };
        w.terminate = () => {
          void pendingTimer; // Intentionally do NOT clear timer to verify stale-import epoch guard!
          return origTerm();
        };
        return w;
      };
    });
    const mkFeedJsonl = (tA, tB, tag = '') => JSON.stringify({
      id: `f-${tA}`, seriesId: `s-${tA}`, sequenceNumber: 1, occurredAt: '2026-01-01T00:00:00Z',
      events: [{ type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{
        id: 1, sequenceNumber: 1, finished: true, note: tag,
        teams: [
          { id: tA, name: tA, side: 'blue', won: true, players: [{ id: 'p1', name: 'P1', character: { name: 'Azir' } }] },
          { id: tB, name: tB, side: 'red', won: false, players: [{ id: 'p2', name: 'P2', character: { name: 'Ahri' } }] }
        ]
      }] } }]
    });
    const dropGridFile = (name, content, mime = 'application/jsonl') => racePage.setInputFiles('#gridFileInput', {
      name, mimeType: mime, buffer: Buffer.from(content, 'utf8')
    });

    await racePage.goto(origin);
    await racePage.waitForSelector('#dataSourcePill');
    await racePage.click('[data-ws=grid]');

    // Case 1: Cancel during slow .jsonl Worker import -> late result ignored, demo preserved
    await dropGridFile('slow-a.jsonl', mkFeedJsonl('SlowA', 'SlowB', 'SLOW_IMPORT'));
    await racePage.waitForFunction(() => !document.querySelector('#zstCancelBtn').disabled);
    await racePage.click('#zstCancelBtn');
    await racePage.waitForTimeout(550);
    assert.match(await racePage.innerText('#dataSourcePill'), /SYNTHETIC DEMO/);
    assert.match(await racePage.innerText('#gridAuditReport'), /Import cancelled/i);
    assert.doesNotMatch(await racePage.innerText('#teamASelect'), /SlowA/);

    // Case 2: Load METADATA ONLY CSV -> start slow import -> click #backToDemoBtn mid-flight -> late result ignored
    const csvMeta = 'title,series_id,session,game_id,game_number,patch,session_valid,team1_id,team1_name,team1_side,team2_id,team2_name,team2_side,winner_team_id\nlol,m1,1,g1,1,15.1,true,maple,Maple,blue,cedar,Cedar,red,maple\n';
    await dropGridFile('games.csv', csvMeta, 'text/csv');
    await racePage.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('METADATA ONLY'));
    await dropGridFile('late-switch.jsonl', mkFeedJsonl('LateTeamA', 'LateTeamB', 'SLOW_IMPORT'));
    await racePage.waitForFunction(() => !document.querySelector('#zstCancelBtn').disabled);
    await racePage.click('#backToDemoBtn');
    await racePage.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('SYNTHETIC DEMO'));
    await racePage.waitForTimeout(550);
    assert.match(await racePage.innerText('#dataSourcePill'), /SYNTHETIC DEMO/);
    assert.doesNotMatch(await racePage.innerText('#teamASelect'), /LateTeamA/);
    assert.match(await racePage.innerText('#gridAuditReport'), /Cancelled in-flight import/i);

    // Case 3: Supersede slow Import A with fast Import B -> late Import A ignored, Import B wins
    await dropGridFile('slow-old.jsonl', mkFeedJsonl('OldSupA', 'OldSupB', 'SLOW_IMPORT'));
    await racePage.waitForFunction(() => !document.querySelector('#zstCancelBtn').disabled);
    await dropGridFile('fast-new.jsonl', mkFeedJsonl('NewSupA', 'NewSupB', 'FAST'));
    await racePage.waitForFunction(() => document.querySelector('#teamASelect').textContent.includes('NewSupA'));
    await racePage.waitForTimeout(550);
    assert.match(await racePage.innerText('#teamASelect'), /NewSupA/);
    assert.doesNotMatch(await racePage.innerText('#teamASelect'), /OldSupA/);
    assert.doesNotMatch(await racePage.innerText('#gridAuditReport'), /OldSupA/);

    // Case 4: Zero persistence & privacy leakage across all cancelled/superseded/active protected imports
    const raceLs = await racePage.evaluate(() => ({
      vault: localStorage.getItem('nexusforge_saved_series_v1') || '',
      notes: localStorage.getItem('nexusforge_rift_notes_v1') || '',
      byok: localStorage.getItem('nexusforge_byok_v1') || '',
      hash: location.hash
    }));
    for (const secret of ['SlowA', 'SlowB', 'Maple', 'Cedar', 'LateTeamA', 'OldSupA', 'NewSupA']) {
      assert.equal(raceLs.vault.includes(secret), false, `Protected ${secret} leaked into Vault`);
      assert.equal(raceLs.notes.includes(secret), false, `Protected ${secret} leaked into Rift notes`);
      assert.equal(raceLs.byok.includes(secret), false, `Protected ${secret} leaked into BYOK storage`);
    }
    assert.equal(raceLs.hash.startsWith('#draft='), false, 'Protected import must keep #draft= cleared');
    assert.deepEqual(raceErrors, [], `Race page errors: ${JSON.stringify(raceErrors)}`);
    await raceCtx.close();

    // J) Contextual Macro -> Replay -> Draft round-trip (keyboard-only, mobile 390px, all 81 games, dataset switch clears banner & multi-session same gameId)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click('[data-ws=draft]');
    await page.click('#resetSeriesBtn');
    // Explicitly select C9D vs SLN (never depend on prior test's team selection!)
    await pickTeamsByTag('C9D', 'SLN');
    await page.click('#autoStepBtn');
    await page.fill('#coachNoteInput', 'Check early bot prio');
    const stepBeforeTrace = await page.innerText('#draftTurnLabel');
    await page.click('[data-ws=warroom]');
    const replayCount = await page.evaluate(() => document.querySelectorAll('#replayGameSelect option').length);
    assert.equal(replayCount, 81, 'Replay selector must expose all 81 games without 40-game truncation');
    const traceBtns = page.locator('#exploitList [data-trace-idx]');
    assert.ok((await traceBtns.count()) >= 1, 'Expected at least one contextual Inspect evidence button in War Room');
    await traceBtns.first().focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('#ws-rift.active');
    await page.waitForSelector('#replayEvidenceBanner #returnToDraftFromEvidenceBtn');
    const bannerTxt = await page.innerText('#replayEvidenceBanner');
    assert.match(bannerTxt, /does not establish causality/i);
    assert.match(bannerTxt, /\d+\/\d+ timed events/i);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'returnToDraftFromEvidenceBtn', 'Focus must land on Return to draft button');
    const riftTraceOv = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(riftTraceOv <= 1, `Evidence Replay mobile 390px overflow=${riftTraceOv}`);
    await page.keyboard.press('Enter'); // Return to draft
    await page.waitForSelector('#ws-draft.active');
    assert.equal(await page.innerText('#draftTurnLabel'), stepBeforeTrace, 'Draft step must remain intact after evidence round-trip');
    assert.equal(await page.inputValue('#coachNoteInput'), 'Check early bot prio', 'Uncommitted draft note must survive evidence round-trip');

    // Dataset switch must clear stale evidence banner & multi-session same gameId='1' must show ses.1 / ses.2 cleanly
    await page.click('[data-ws=warroom]');
    await page.locator('#exploitList [data-trace-idx]').first().click();
    await page.waitForSelector('#replayEvidenceBanner #returnToDraftFromEvidenceBtn');
    await page.click('[data-ws=grid]');
    const multiSesJsonl = [
      JSON.stringify({ id: 'ms1', seriesId: 'MS', sequenceNumber: 1, occurredAt: '2026-01-01T00:00:00Z', events: [
        { type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{ id: 1, sequenceNumber: 1, finished: true, teams: [
          { id: 'SesA', name: 'SesA', side: 'blue', won: true, players: [{ id: 'p1', name: 'P1', character: { name: 'Azir' } }] },
          { id: 'SesB', name: 'SesB', side: 'red', won: false, players: [{ id: 'p2', name: 'P2', character: { name: 'Ahri' } }] }
        ] }] } }
      ]}),
      JSON.stringify({ id: 'ms2', seriesId: 'MS', sequenceNumber: 1, occurredAt: '2026-01-01T01:00:00Z', events: [
        { type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{ id: 1, sequenceNumber: 1, finished: true, teams: [
          { id: 'SesA', name: 'SesA', side: 'red', won: false, players: [{ id: 'p1', name: 'P1', character: { name: 'Orianna' } }] },
          { id: 'SesB', name: 'SesB', side: 'blue', won: true, players: [{ id: 'p2', name: 'P2', character: { name: 'Corki' } }] }
        ] }] } }
      ]})
    ].join('\n');
    await page.setInputFiles('#gridFileInput', { name: 'multi-ses.jsonl', mimeType: 'application/jsonl', buffer: Buffer.from(multiSesJsonl, 'utf8') });
    await page.waitForFunction(() => document.querySelector('#teamASelect').textContent.includes('SesA'));
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#replayEvidenceBanner')).display), 'none', 'Dataset switch must clear stale evidence banner');
    const msOpts = await page.innerText('#replayGameSelect');
    assert.ok(msOpts.includes('ses.1') && msOpts.includes('ses.2'), 'Same gameId across sessions must label ses.1 and ses.2 distinctly');
    await page.click('#backToDemoBtn');
    await page.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('SYNTHETIC DEMO'));
    await page.setViewportSize({ width: 1366, height: 840 });

    // K) Replay #40 / #41 (33 events) / #81 (last) + active replay switch to eventless METADATA ONLY + cross-session note isolation + keyboard
    await page.click('[data-ws=rift]');
    for (const [idx, expectedEvtDenom] of [[39, '34'], [40, '33'], [80, '27']]) {
      await page.selectOption('#replayGameSelect', String(idx));
      assert.equal(await page.inputValue('#replayGameSelect'), String(idx));
      const evtPill = await page.innerText('#evtCountPill');
      assert.ok(evtPill.endsWith(`/ ${expectedEvtDenom} events`), `Game #${idx + 1} expected ${expectedEvtDenom} events, got ${evtPill}`);
      assert.equal(await page.isDisabled('#replayPlayBtn'), false);
    }
    // Pin a VOD note on Game #41 (index 40) via dialog, verify it stays on #41 and NOT on #40 or #81!
    await page.selectOption('#replayGameSelect', '40');
    const noteKey41 = await page.evaluate(() => document.querySelector('#replayGameSelect').selectedOptions[0]?.dataset.gameKey || '');
    assert.ok(noteKey41.includes(':g-41'), `Expected canonical gameKey for #41, got ${noteKey41}`);
    const onDialog = async (d) => { await d.accept('G41 timing marker'); };
    page.once('dialog', onDialog);
    await page.click('#riftCanvas');
    assert.match(await page.innerText('#riftNotesList'), /G41 timing marker/);
    await page.selectOption('#replayGameSelect', '39');
    assert.doesNotMatch(await page.innerText('#riftNotesList'), /G41 timing marker/, 'Note on #41 must NOT bleed onto #40');
    await page.selectOption('#replayGameSelect', '40');
    assert.match(await page.innerText('#riftNotesList'), /G41 timing marker/);

    // Start active playback on #41, switch dataset to eventless METADATA ONLY -> playback stops, controls disable, N/A shown, notes disabled!
    await page.click('#replayPlayBtn');
    assert.match(await page.innerText('#replayPlayBtn'), /Pause/);
    await page.click('[data-ws=grid]');
    const metaNoEvt = 'title,series_id,session,game_id,game_number,patch,session_valid,team1_id,team1_name,team1_side,team2_id,team2_name,team2_side,winner_team_id\nlol,noevt,1,g-41,1,15.1,true,maple,Maple,blue,cedar,Cedar,red,maple\n';
    await page.setInputFiles('#gridFileInput', { name: 'games.csv', mimeType: 'text/csv', buffer: Buffer.from(metaNoEvt, 'utf8') });
    await page.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('METADATA ONLY'));
    await page.click('[data-ws=rift]');
    assert.match(await page.innerText('#replayPlayBtn'), /Play/, 'Dataset switch must stop active replay playback');
    assert.equal(await page.isDisabled('#replayPlayBtn'), true, 'Eventless game must disable Play button');
    assert.equal(await page.isDisabled('#replaySlider'), true, 'Eventless game must disable timeline slider');
    assert.equal(await page.innerText('#replayClock'), 'N/A');
    assert.match(await page.innerText('#evtCountPill'), /N\/A/);
    assert.match(await page.innerText('#riftNotesList'), /Local notes disabled for protected data/i);
    assert.doesNotMatch(await page.innerText('#riftNotesList'), /G41 timing marker/, 'Demo note must NEVER appear inside protected game even with same gameId g-41');
    await page.click('#backToDemoBtn');
    await page.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('SYNTHETIC DEMO'));

    // L) Independent CAX evidence check: First Drake vs post-30m TEMPO_CLIFF (no bogus 04:55/05:40 jump!) + CVG absent signals
    await pickTeamsByTag('C9D', 'CAX');
    await page.click('[data-ws=draft]');
    await page.click('#resetSeriesBtn');
    await page.click('#autoStepBtn');
    await page.fill('#coachNoteInput', 'CAX late-game check');
    const caxStepBefore = await page.innerText('#draftTurnLabel');
    await page.click('[data-ws=warroom]');
    const caxTraceBtns = page.locator('#exploitList [data-trace-idx]');
    assert.equal(await caxTraceBtns.count(), 2, 'Expected BOT_TEMPO and TEMPO_CLIFF evidence buttons for CAX');

    const caxCardTxt = await page.innerText('#exploitList');
    assert.match(caxCardTxt, /30\/30 timed events/);
    assert.match(caxCardTxt, /40\/40 timed events/);
    assert.doesNotMatch(caxCardTxt, /\bcov \d+\/\d+\b/i, 'Card must label timed events explicitly instead of bare cov');
    // First button: First Drake (exact g-4, opponent BLUE @05:40, window 04:55)
    await caxTraceBtns.nth(0).focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('#ws-rift.active');
    const caxBanner0 = await page.innerText('#replayEvidenceBanner');
    assert.match(caxBanner0, /Gives up First Drake frequently/i);
    assert.match(caxBanner0, /lol:900101:1:g-4/);
    assert.match(caxBanner0, /First Drake \(opponent\) \[BLUE\] @05:40 \(window start 04:55\)/);
    assert.match(caxBanner0, /30\/30 timed events · n=29 games/);
    assert.equal(await page.inputValue('#replaySlider'), '295');
    await page.keyboard.press('Enter'); // Return to draft
    await page.waitForSelector('#ws-draft.active');
    assert.equal(await page.inputValue('#coachNoteInput'), 'CAX late-game check');

    // Second button: post-30m late-game weakness -> MUST NOT open g-4 @05:40 / 04:55!
    await page.click('[data-ws=warroom]');
    await caxTraceBtns.nth(1).focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('#ws-rift.active');
    const caxBanner1 = await page.innerText('#replayEvidenceBanner');
    assert.match(caxBanner1, /Struggles in post-30 min late games/i);
    assert.doesNotMatch(caxBanner1, /lol:900101:1:g-4|04:55|05:40/, 'post-30m TEMPO_CLIFF must never jump to early 05:40 Drake window');
    assert.match(caxBanner1, /lol:900105:1:g-17/);
    assert.match(caxBanner1, /RED · LOSS · dur 35:30/);
    assert.match(caxBanner1, /Late-game objective \(>=30m illustration\) \[RED\] @30:27 \(window start 29:42\)/);
    assert.match(caxBanner1, /Cohorts: <30m 5\/9 \(56%\) vs >=30m 8\/20 \(40%\)/);
    assert.match(caxBanner1, /40\/40 timed events · n=9\/20 games/);
    assert.match(caxBanner1, /does not establish causality/i);
    assert.equal(await page.inputValue('#replaySlider'), '1782');
    await page.keyboard.press('Enter'); // Return to draft
    await page.waitForSelector('#ws-draft.active');
    assert.equal(await page.innerText('#draftTurnLabel'), caxStepBefore);
    assert.equal(await page.inputValue('#coachNoteInput'), 'CAX late-game check');

    // Absent signals by default: reset draft cleanly, then select CVG and confirm zero forced exploits
    await page.click('#resetSeriesBtn');
    await pickTeamsByTag('C9D', 'CVG');
    await page.click('[data-ws=warroom]');
    assert.match(await page.innerText('#exploitList'), /No statistically supported exploits surfaced/i);
    assert.equal(await page.locator('#exploitList [data-trace-idx]').count(), 0);

    // M) 201 synthetic games with 0 findings on Beta: pagination (<=100 options), manual #101/#201/#1,
    //    repeated gameId across ses.1/ses.2/ses.3, note isolation, off-page contextual evidence jump & protected 201-game JSONL
    const p201Ctx = await browser.newContext({ viewport: { width: 1366, height: 840 } });
    const p201 = await p201Ctx.newPage();
    const p201Errs = [];
    p201.on('pageerror', (e) => p201Errs.push(`pageerror: ${e.message}`));
    p201.on('response', (r) => {
      if (r.url().startsWith(origin) && r.status() >= 400) p201Errs.push(`HTTP ${r.status()} ${r.url()}`);
    });
    await p201.route('**/*', (route) => {
      const url = route.request().url();
      if (url.includes('/src/data/synthetic-league.js')) {
        const body = `
          export function buildSyntheticDataset() {
            const teams = [
              { id: 't1', tag: 'ALP', name: 'Alpha', region: 'LCS', roster: [
                { role: 'TOP', name: 'T1', mains: ['Renekton', 'Jax'] },
                { role: 'JGL', name: 'J1', mains: ['Vi', 'Maokai'] },
                { role: 'MID', name: 'M1', mains: ['Azir', 'Orianna'] },
                { role: 'ADC', name: 'A1', mains: ['Varus', 'Jinx'] },
                { role: 'SUP', name: 'S1', mains: ['Rell', 'Braum'] }
              ] },
              { id: 't2', tag: 'BET', name: 'Beta Zero', region: 'LCS', roster: [
                { role: 'TOP', name: 'T2', mains: ['KSante', 'Rumble'] },
                { role: 'JGL', name: 'J2', mains: ['Sejuani', 'XinZhao'] },
                { role: 'MID', name: 'M2', mains: ['Ahri', 'Corki'] },
                { role: 'ADC', name: 'A2', mains: ['Ezreal', 'Ashe'] },
                { role: 'SUP', name: 'S2', mains: ['Nautilus', 'Karma'] }
              ] },
              { id: 't3', tag: 'GAM', name: 'Gamma Offpage', region: 'LCS', roster: [
                { role: 'TOP', name: 'T3', mains: ['Ornn', 'Gnar'] },
                { role: 'JGL', name: 'J3', mains: ['LeeSin', 'Viego'] },
                { role: 'MID', name: 'M3', mains: ['Sylas', 'Taliyah'] },
                { role: 'ADC', name: 'A3', mains: ['KaiSa', 'Xayah'] },
                { role: 'SUP', name: 'S3', mains: ['Leona', 'Rakan'] }
              ] }
            ];
            const games = [];
            for (let i = 0; i < 201; i++) {
              const idx = i + 1;
              const isOff = idx === 201;
              const session = idx === 1 ? 1 : idx === 101 ? 2 : idx === 201 ? 3 : 1;
              const gameId = (idx === 1 || idx === 101 || idx === 201) ? '1' : 'g-' + idx;
              const seriesId = (idx === 1 || idx === 101 || idx === 201) ? 'S1' : 'S-' + (1000 + Math.floor(i / 2));
              let blueId = i % 2 === 0 ? 't1' : 't2';
              let redId = i % 2 === 0 ? 't2' : 't1';
              let winnerSide = (Math.floor(i / 2) % 2 === 0) ? 'blue' : 'red';
              if (idx >= 191 && idx <= 199) {
                const k = idx - 191;
                blueId = k < 5 ? 't3' : 't1';
                redId = k < 5 ? 't1' : 't3';
                winnerSide = k < 5 ? 'blue' : 'red';
              }
              if (isOff) { blueId = 't1'; redId = 't3'; winnerSide = 'blue'; }
              const poolRot = ['Renekton', 'Jax', 'KSante', 'Rumble', 'Ornn', 'Gnar', 'Aatrox', 'Camille', 'Fiora', 'Sion'];
              const bluePick = poolRot[i % poolRot.length];
              const redPick = poolRot[(i + 5) % poolRot.length];
              const ageDays = isOff ? 99 : Math.max(1, 50 - Math.floor(i / 5));
              games.push({
                gameKey: 'lol:' + seriesId + ':' + session + ':' + gameId,
                seriesId, session, gameId, gameNumber: (i % 3) + 1, valid: true, sessionValid: true,
                patch: '26.2', ageDays,
                blueTeamId: blueId, redTeamId: redId,
                blueTeamName: teams.find((t) => t.id === blueId).name,
                redTeamName: teams.find((t) => t.id === redId).name,
                winnerSide, winnerTeamId: winnerSide === 'blue' ? blueId : redId,
                durationSec: 1800, gd15: 0,
                blueBans: [], redBans: [],
                bluePicks: [{ role: 'TOP', champId: bluePick }],
                redPicks: [{ role: 'TOP', champId: redPick }],
                events: [{ type: 'player-killed-player', side: 'blue', sec: 180 + (idx % 300), clock: '03:00', x: 7500, y: 7500, detail: 'Kill #' + idx }]
              });
            }
            // Gamma: 5B wins (100%), 4R losses (g-196..198 + #201 oldest ageDays=99) & 1R win (g-199) => 20% R!
            for (const g of games) {
              if (g.gameId === 'g-196' || g.gameId === 'g-197' || g.gameId === 'g-198') { g.winnerSide = 'blue'; g.winnerTeamId = g.blueTeamId; }
            }
            return { source: 'synthetic-demo', protectedData: false, teams, series: [], games };
          }
          export const SYNTHETIC_TEAMS = [];
        `;
        return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body });
      }
      if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      return route.abort();
    });
    await p201.goto(origin + '/');
    await p201.waitForSelector('#dataSourcePill');
    // Confirm Beta has 0 alerts / 0 trace buttons
    await p201.click('[data-ws=warroom]');
    assert.match(await p201.innerText('#exploitList'), /No statistically supported exploits surfaced/i);
    assert.equal(await p201.locator('#exploitList [data-trace-idx]').count(), 0);

    // Go to Replay: Page 1/3 (#1..#100 of 201), strictly 100 <option>s, honest title (no false "contextual evidence trace" claim!)
    await p201.click('[data-ws=rift]');
    assert.equal(await p201.locator('#replayGameSelect option').count(), 100, 'DOM must stay capped at 100 options on Page 1');
    assert.doesNotMatch(await p201.getAttribute('#replayGameSelect', 'title'), /contextual evidence trace/i);
    assert.match(await p201.innerText('#replayPageStatus'), /Page 1\/3 \(#1–#100 of 201\)/);
    assert.equal(await p201.isDisabled('#replayPrevPageBtn'), true);
    assert.equal(await p201.isDisabled('#replayNextPageBtn'), false);
    assert.equal(await p201.evaluate(() => document.querySelector('#replayGameSelect').selectedOptions[0]?.dataset.gameKey), 'lol:S1:1:1');
    assert.match(await p201.evaluate(() => document.querySelector('#replayGameSelect').selectedOptions[0]?.textContent || ''), /ses\.1/);

    // Pin VOD note on #1 (ses.1)
    p201.once('dialog', (d) => d.accept('Note on #1 ses1'));
    await p201.click('#riftCanvas');
    assert.match(await p201.innerText('#riftNotesList'), /Note on #1 ses1/);

    // Jump manually by keyboard Enter to #101 (ses.2) even with 0 exploits!
    await p201.fill('#replayJumpInput', '101');
    await p201.press('#replayJumpInput', 'Enter');
    assert.equal(await p201.locator('#replayGameSelect option').count(), 100);
    assert.match(await p201.innerText('#replayPageStatus'), /Page 2\/3 \(#101–#200 of 201\)/);
    assert.equal(await p201.evaluate(() => document.querySelector('#replayGameSelect').selectedOptions[0]?.dataset.gameKey), 'lol:S1:2:1');
    assert.match(await p201.evaluate(() => document.querySelector('#replayGameSelect').selectedOptions[0]?.textContent || ''), /ses\.2/);
    assert.doesNotMatch(await p201.innerText('#riftNotesList'), /Note on #1 ses1/, '#1 note must not bleed onto #101');
    p201.once('dialog', (d) => d.accept('Note on #101 ses2'));
    await p201.click('#riftCanvas');
    assert.match(await p201.innerText('#riftNotesList'), /Note on #101 ses2/);

    // Click Next -> reaches Page 3/3 (#201..#201 of 201), only 1 <option> in DOM, ses.3!
    await p201.click('#replayNextPageBtn');
    assert.equal(await p201.locator('#replayGameSelect option').count(), 1);
    assert.match(await p201.innerText('#replayPageStatus'), /Page 3\/3 \(#201–#201 of 201\)/);
    assert.equal(await p201.isDisabled('#replayNextPageBtn'), true);
    assert.equal(await p201.evaluate(() => document.querySelector('#replayGameSelect').selectedOptions[0]?.dataset.gameKey), 'lol:S1:3:1');
    assert.match(await p201.evaluate(() => document.querySelector('#replayGameSelect').selectedOptions[0]?.textContent || ''), /ses\.3/);
    assert.doesNotMatch(await p201.innerText('#riftNotesList'), /Note on #101 ses2/);
    p201.once('dialog', (d) => d.accept('Note on #201 ses3'));
    await p201.click('#riftCanvas');
    assert.match(await p201.innerText('#riftNotesList'), /Note on #201 ses3/);

    // Invalid jump values must NOT mutate active game or notes
    await p201.fill('#replayJumpInput', '202');
    await p201.press('#replayJumpInput', 'Enter');
    assert.match(await p201.innerText('#replayPageStatus'), /Out of range/i);
    assert.equal(await p201.evaluate(() => document.querySelector('#replayGameSelect').selectedOptions[0]?.dataset.gameKey), 'lol:S1:3:1');
    await p201.fill('#replayJumpInput', '0');
    await p201.click('#replayJumpBtn');
    assert.match(await p201.innerText('#replayPageStatus'), /Out of range/i);
    assert.equal(await p201.evaluate(() => document.querySelector('#replayGameSelect').selectedOptions[0]?.dataset.gameKey), 'lol:S1:3:1');

    // Return manually to #1 -> verifies #1 note intact and #101/#201 notes isolated
    await p201.fill('#replayJumpInput', '1');
    await p201.press('#replayJumpInput', 'Enter');
    assert.match(await p201.innerText('#replayPageStatus'), /Page 1\/3 \(#1–#100 of 201\)/);
    assert.equal(await p201.evaluate(() => document.querySelector('#replayGameSelect').selectedOptions[0]?.dataset.gameKey), 'lol:S1:1:1');
    assert.match(await p201.innerText('#riftNotesList'), /Note on #1 ses1/);
    assert.doesNotMatch(await p201.innerText('#riftNotesList'), /Note on #101|Note on #201/);

    // Off-page contextual evidence jump from Page 1 (#1) to Gamma's SIDE_GAP match #201 (Page 3, lol:S1:3:1)!
    await p201.selectOption('#teamBSelect', 't3');
    await p201.click('[data-ws=warroom]');
    const gamTraceBtn = p201.locator('#exploitList [data-trace-idx]').first();
    assert.equal(await p201.locator('#exploitList [data-trace-idx]').count(), 1, 'Expected SIDE_GAP trace button for Gamma');
    await gamTraceBtn.focus();
    await p201.keyboard.press('Enter');
    await p201.waitForSelector('#ws-rift.active');
    assert.equal(await p201.locator('#replayGameSelect option').count(), 1);
    assert.match(await p201.innerText('#replayPageStatus'), /Page 3\/3 \(#201–#201 of 201\)/);
    assert.equal(await p201.evaluate(() => document.querySelector('#replayGameSelect').selectedOptions[0]?.dataset.gameKey), 'lol:S1:3:1');
    const gamBanner = await p201.innerText('#replayEvidenceBanner');
    assert.match(gamBanner, /lol:S1:3:1/);
    assert.match(gamBanner, /RED · LOSS/);
    assert.match(gamBanner, /Cohorts: B 5\/5 \(100%\) vs R 1\/5 \(20%\)/);
    assert.match(gamBanner, /no single objective timestamp/i);
    assert.match(await p201.innerText('#riftNotesList'), /Note on #201 ses3/);
    assert.doesNotMatch(await p201.innerText('#riftNotesList'), /Note on #1 ses1|Note on #101 ses2/);

    // Prev twice back to #101 then #1 verifies banner clears & notes remain strictly isolated
    await p201.click('#replayPrevPageBtn');
    assert.equal(await p201.evaluate(() => getComputedStyle(document.querySelector('#replayEvidenceBanner')).display), 'none');
    assert.equal(await p201.evaluate(() => document.querySelector('#replayGameSelect').selectedOptions[0]?.dataset.gameKey), 'lol:S1:2:1');
    assert.match(await p201.innerText('#riftNotesList'), /Note on #101 ses2/);
    await p201.click('#replayPrevPageBtn');
    assert.equal(await p201.evaluate(() => document.querySelector('#replayGameSelect').selectedOptions[0]?.dataset.gameKey), 'lol:S1:1:1');
    assert.match(await p201.innerText('#riftNotesList'), /Note on #1 ses1/);

    // Mobile 390x844 pagination layout -> 0px horizontal overflow
    await p201.setViewportSize({ width: 390, height: 844 });
    const mobPagerOv = await p201.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(mobPagerOv <= 1, `201-game Replay pager mobile 390px overflow=${mobPagerOv}`);

    // Real 201-game protected GRID JSONL import -> pagination still works & notes stay disabled
    await p201.setViewportSize({ width: 1366, height: 840 });
    await p201.click('[data-ws=grid]');
    const grid201Lines = Array.from({ length: 201 }, (_, i) => JSON.stringify({
      id: `p-${i + 1}`, seriesId: `PS-${i + 1}`, sequenceNumber: 1, occurredAt: '2026-01-01T00:00:00Z',
      events: [{ type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{
        id: 1, sequenceNumber: 1, finished: true,
        teams: [
          { id: 'GA', name: 'GridA', side: 'blue', won: true, players: [{ id: 'pa', name: 'PA', character: { name: 'Azir' } }] },
          { id: 'GB', name: 'GridB', side: 'red', won: false, players: [{ id: 'pb', name: 'PB', character: { name: 'Ahri' } }] }
        ]
      }] } }]
    })).join('\n');
    await p201.setInputFiles('#gridFileInput', { name: 'grid-201.jsonl', mimeType: 'application/jsonl', buffer: Buffer.from(grid201Lines, 'utf8') });
    await p201.waitForFunction(() => document.querySelector('#teamASelect').textContent.includes('GridA'));
    await p201.click('[data-ws=rift]');
    assert.equal(await p201.locator('#replayGameSelect option').count(), 100);
    await p201.fill('#replayJumpInput', '201');
    await p201.press('#replayJumpInput', 'Enter');
    assert.equal(await p201.locator('#replayGameSelect option').count(), 1);
    assert.match(await p201.innerText('#replayPageStatus'), /Page 3\/3 \(#201–#201 of 201\)/);
    assert.match(await p201.innerText('#riftNotesList'), /Local notes disabled for protected data/i);
    assert.deepEqual(p201Errs, [], `p201 errors: ${JSON.stringify(p201Errs)}`);
    await p201Ctx.close();

    // N) practiceBackup note + pending winner restoration, practice isolation, both exits (#leaveDemo & #gameFourDemo),
    //    cancel/confirm team switch, and dataset switch
    await page.click('[data-ws=draft]');
    await page.click('#resetSeriesBtn');
    await pickTeamsByTag('C9D', 'CVG');
    await page.click('#autoStepBtn');
    const origStepN = await page.innerText('#draftTurnLabel');
    await page.fill('#coachNoteInput', 'QA keep');
    await page.click('#coachModeBtn');
    await page.waitForSelector('#coachOverlay.open');
    await page.fill('#coachOverrideNote', 'OV keep');
    await page.keyboard.press('Escape');

    // Exit 1: Draft -> War Room -> gameFourDemo -> verify empty in practice -> type noise -> Escape -> #leaveDemo
    await page.click('[data-ws=warroom]');
    await page.click('#gameFourDemo');
    await page.waitForSelector('#coachOverlay.open');
    assert.equal(await page.inputValue('#coachOverrideNote'), '', 'Original override note must NOT bleed into practice');
    assert.equal(await page.inputValue('#coachNoteInput'), '', 'Original draft note must NOT bleed into practice');
    await page.fill('#coachOverrideNote', 'Practice override noise');
    await page.keyboard.press('Escape');
    await page.fill('#coachNoteInput', 'Practice draft noise');
    await page.click('#leaveDemo');
    assert.equal(await page.innerText('#draftTurnLabel'), origStepN);
    assert.equal(await page.inputValue('#coachNoteInput'), 'QA keep', '#leaveDemo must restore draft note');
    assert.equal(await page.inputValue('#coachOverrideNote'), 'OV keep', '#leaveDemo must restore override note');

    // Exit 2: War Room #gameFourDemo ("Restore previous draft") + Cancel team-switch confirmation preserves backup & notes
    await page.click('[data-ws=warroom]');
    await page.click('#gameFourDemo');
    await page.waitForSelector('#coachOverlay.open');
    await page.fill('#coachOverrideNote', 'Practice noise 2');
    await page.keyboard.press('Escape');
    const prevTeamB = await page.inputValue('#teamBSelect');
    const otherTeamB = await page.evaluate((cur) => [...document.querySelectorAll('#teamBSelect option')].find((o) => o.value !== cur && o.value !== document.querySelector('#teamASelect').value)?.value || '', prevTeamB);
    assert.ok(otherTeamB);
    page.once('dialog', (d) => d.dismiss());
    await page.selectOption('#teamBSelect', otherTeamB);
    assert.equal(await page.inputValue('#teamBSelect'), prevTeamB, 'Dismissing confirm must revert team selection');
    assert.equal(await page.isHidden('#leaveDemo'), false, 'Dismissing confirm must preserve active practice mode');
    await page.click('[data-ws=warroom]');
    assert.match(await page.innerText('#gameFourDemo'), /Restore previous draft/i);
    await page.click('#gameFourDemo');
    await page.waitForSelector('#ws-draft.active');
    assert.equal(await page.innerText('#draftTurnLabel'), origStepN);
    assert.equal(await page.inputValue('#coachNoteInput'), 'QA keep', 'Restore previous draft must restore draft note');
    assert.equal(await page.inputValue('#coachOverrideNote'), 'OV keep', 'Restore previous draft must restore override note');

    // Confirm team switch discards practiceBackup and clears notes
    await page.click('[data-ws=warroom]');
    await page.click('#gameFourDemo');
    await page.waitForSelector('#coachOverlay.open');
    await page.keyboard.press('Escape');
    page.once('dialog', (d) => d.accept());
    await page.selectOption('#teamBSelect', otherTeamB);
    assert.equal(await page.isHidden('#leaveDemo'), true, 'Confirmed team switch must clear practiceBackup');
    assert.equal(await page.inputValue('#coachNoteInput'), '', 'Confirmed team switch must clear draft note');
    assert.equal(await page.inputValue('#coachOverrideNote'), '', 'Confirmed team switch must clear override note');

    // Dataset switch discards practiceBackup and clears notes (zero bleed back on #backToDemoBtn)
    await page.click('#resetSeriesBtn');
    await pickTeamsByTag('C9D', 'CVG');
    await page.click('#autoStepBtn');
    await page.fill('#coachNoteInput', 'Dataset note');
    await page.click('[data-ws=warroom]');
    await page.click('#gameFourDemo');
    await page.waitForSelector('#coachOverlay.open');
    await page.keyboard.press('Escape');
    await page.click('[data-ws=grid]');
    await page.setInputFiles('#gridFileInput', [
      csv('games.csv', 'title,series_id,session,game_id,session_valid,team1_id,team2_id,team1_name,team2_name,team1_side,team2_side,winner_team_id\nlol,0009,1,01,true,01,02,Maple,Cedar,blue,red,01\n'),
      csv('rosters.csv', 'title,series_id,session,game_id,team_id,player_id,player_name,character_name\nlol,0009,1,01,01,0001,P1,Ahri\nlol,0009,1,01,02,0002,P2,Azir\n')
    ]);
    await page.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('METADATA'));
    assert.equal(await page.isHidden('#leaveDemo'), true);
    assert.equal(await page.inputValue('#coachNoteInput'), '');
    assert.equal(await page.inputValue('#coachOverrideNote'), '');
    await page.click('#backToDemoBtn');
    await page.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('SYNTHETIC DEMO'));
    assert.equal(await page.inputValue('#coachNoteInput'), '', 'Returning to demo after dataset switch must not restore discarded note');

    // Pending #gameWinner preservation (20 actions, winner='blue' NOT yet locked) + #resetSeriesBtn clear
    await page.click('[data-ws=draft]');
    await page.click('#resetSeriesBtn');
    await pickTeamsByTag('C9D', 'CVG');
    for (let i = 0; i < 20; i++) await page.click('#autoStepBtn');
    await page.selectOption('#gameWinner', 'blue');
    await page.fill('#coachNoteInput', 'Pending win note');
    assert.equal(await page.isDisabled('#lockGameBtn'), false);
    await page.click('[data-ws=warroom]');
    await page.click('#gameFourDemo');
    await page.waitForSelector('#coachOverlay.open');
    await page.keyboard.press('Escape');
    assert.equal(await page.isHidden('#gameWinner'), true, 'Pending winner select must stay hidden inside G4 practice');
    assert.equal(await page.inputValue('#gameWinner'), '', 'Pending winner must be cleared inside practice');
    await page.click('#leaveDemo');
    assert.equal(await page.isHidden('#gameWinner'), false);
    assert.equal(await page.inputValue('#gameWinner'), 'blue', '#leaveDemo must restore pending winner');
    assert.equal(await page.isDisabled('#lockGameBtn'), false, '#lockGameBtn must stay enabled for restored pending winner');
    assert.equal(await page.inputValue('#coachNoteInput'), 'Pending win note');
    await page.click('#resetSeriesBtn');
    assert.equal(await page.inputValue('#gameWinner'), '');
    assert.equal(await page.isDisabled('#lockGameBtn'), true);
    assert.equal(await page.inputValue('#coachNoteInput'), '');

    // O) Stage 45 (multi-session ses.2 vs ses.10 UI & HTML report) + Stage 47 (MC Worker cancel, dataset switch & late reply rejection)
    const mcCtx = await browser.newContext({ viewport: { width: 1366, height: 840 }, acceptDownloads: true });
    const mcPage = await mcCtx.newPage();
    const mcErrors = [];
    mcPage.on('pageerror', (e) => mcErrors.push(`pageerror: ${e.message}`));
    mcPage.on('response', (r) => {
      if (r.url().startsWith(origin) && r.status() >= 400) mcErrors.push(`HTTP ${r.status()} ${r.url()}`);
    });
    await mcPage.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      return route.abort();
    });
    await mcPage.addInitScript(() => {
      const NativeWorker = window.Worker;
      window.Worker = function WrappedMcWorker(scriptUrl, opts) {
        const w = new NativeWorker(scriptUrl, opts);
        if (!String(scriptUrl).includes('simulation-worker')) return w;
        const listeners = new Set();
        const origAdd = w.addEventListener.bind(w);
        const origRem = w.removeEventListener.bind(w);
        const origPost = w.postMessage.bind(w);
        const origTerm = w.terminate.bind(w);
        const mkFakeMc = (seed, pctA, iters, payload) => ({
          iterations: iters, seed, elapsedMs: 12,
          modelType: 'MOCK_TEST_MODEL',
          disclaimer: 'Experimental simulation',
          alreadyDecided: false,
          samplingSePct: 1.0,
          startWinsA: payload?.startWinsA ?? 0,
          startWinsB: payload?.startWinsB ?? 0,
          initialLockedCount: Array.isArray(payload?.initialLocked) ? payload.initialLocked.length : 0,
          calibrated: false,
          teamA: { id: payload?.teamA?.id || 'tA', seriesWinPct: pctA, roles: [] },
          teamB: { id: payload?.teamB?.id || 'tB', seriesWinPct: 100 - pctA, roles: [] },
          winProbCurveA: [50, pctA],
          outcomeCounts: { '3-0': 10, '3-1': 10, '3-2': 10, '2-3': 10, '1-3': 10, '0-3': 10 },
          reachProbPct: [100, 100, 100, 70, 35],
          poisonPills: [],
          integrity: { duplicatePicks: 0, bannedPicks: 0, lockedViolations: 0, exhaustedSlots: 0 }
        });
        w.addEventListener = (t, fn, o) => { if (t === 'message') listeners.add(fn); return origAdd(t, fn, o); };
        w.removeEventListener = (t, fn, o) => { if (t === 'message') listeners.delete(fn); return origRem(t, fn, o); };
        w.postMessage = (msg) => {
          if (msg?.type === 'simulate') {
            const { id, payload } = msg;
            const seed = Number(payload?.seed);
            const iters = Number(payload?.iterations || 2000);
            if (seed === 999 || seed === 111) {
              // Slow run that STILL delivers a late `done` message even after terminate()!
              const pct = seed === 999 ? 99 : 91;
              setTimeout(() => {
                for (const fn of [...listeners]) {
                  try { fn({ data: { id, type: 'progress', progress: { pct: 40 } } }); } catch {}
                }
              }, 20);
              setTimeout(() => {
                for (const fn of [...listeners]) {
                  try { fn({ data: { id, type: 'done', result: mkFakeMc(seed, pct, iters, payload) } }); } catch {}
                }
              }, 450);
              return;
            }
            if (seed === 222) {
              setTimeout(() => {
                for (const fn of [...listeners]) {
                  try { fn({ data: { id, type: 'done', result: mkFakeMc(222, 49, iters, payload) } }); } catch {}
                }
              }, 60);
              return;
            }
            if (seed === 555) {
              setTimeout(() => {
                for (const fn of [...listeners]) {
                  try { fn({ data: { id, type: 'done', result: mkFakeMc(555, 52, iters, payload) } }); } catch {}
                }
              }, 20);
              return;
            }
          }
          return origPost(msg);
        };
        w.terminate = () => origTerm(); // Keep timers alive deliberately to test epoch/datasetVersion guards!
        return w;
      };
    });

    await mcPage.goto(origin + '/');
    await mcPage.waitForSelector('#dataSourcePill');
    const exportHtmlViaGrid = async (targetPage) => {
      await targetPage.click('[data-ws=grid]');
      await targetPage.waitForSelector('#ws-grid.active');
      assert.equal(await targetPage.locator('#exportHtmlBtn').isVisible(), true, '#exportHtmlBtn must be visible before clicking');
      assert.equal(await targetPage.locator('#exportHtmlBtn').isEnabled(), true, '#exportHtmlBtn must be enabled before clicking');
      const [html] = await Promise.all([
        targetPage.waitForEvent('download').then(async (d) => fs.readFileSync(await d.path(), 'utf8')),
        targetPage.click('#exportHtmlBtn')
      ]);
      return html;
    };

    // Stage 49 check: 0-0 fresh Bo5 baseline vs G4 2-1 active state across UI + Worker + HTML export
    await mcPage.click('[data-ws=warroom]');
    assert.match(await mcPage.innerText('#heroKpis'), /from 0–0 · 0 locked \(fresh Bo5 baseline\)/);
    await mcPage.click('[data-ws=stress]');
    await mcPage.waitForFunction(() => document.querySelector('#mcCancelBtn').disabled && document.querySelector('#mcDisclaimerBanner').textContent.includes('from 0–0'));
    assert.match(await mcPage.innerText('#mcDisclaimerBanner'), /Fresh Hard Fearless Bo5 baseline from 0–0 · 0 locked.*calibrated: false/);
    const html00Live = await exportHtmlViaGrid(mcPage);
    assert.match(html00Live, /from 0–0 · SE ±.*0 locked · fresh Bo5 baseline · calibrated: false, uncalibrated heuristic/);
    await mcPage.click('[data-ws=warroom]');
    await mcPage.click('#gameFourDemo');
    await mcPage.waitForSelector('#coachOverlay.open');
    await mcPage.keyboard.press('Escape');
    await mcPage.click('[data-ws=warroom]');
    assert.match(await mcPage.innerText('#heroKpis'), /from 2–1 · 30 locked \(active G4 state\)/);
    await mcPage.click('[data-ws=stress]');
    await mcPage.waitForFunction(() => document.querySelector('#mcCancelBtn').disabled && document.querySelector('#mcDisclaimerBanner').textContent.includes('Active G4 state'));
    assert.match(await mcPage.innerText('#mcDisclaimerBanner'), /Active G4 state from 2–1 · 30 locked.*calibrated: false/);
    const html21Live = await exportHtmlViaGrid(mcPage);
    assert.match(html21Live, /from 2–1 · SE ±.*30 locked · active G4 state · conditional G4–G5 · calibrated: false, uncalibrated heuristic/);
    await mcPage.click('[data-ws=draft]');
    await mcPage.click('#leaveDemo');

    // Stage 47.1: Cancel during slow MC (seed 999 -> late 99% reply must be rejected; prior auto-run 2026 stays intact!)
    await mcPage.click('[data-ws=stress]');
    await mcPage.waitForFunction(() => document.querySelector('#mcCancelBtn').disabled && document.querySelector('#mcKpis').textContent.includes('%'));
    const beforeCancelKpis = await mcPage.innerText('#mcKpis');
    await mcPage.fill('#mcSeedInput', '999');
    await mcPage.click('#runMcBtn');
    await mcPage.waitForFunction(() => document.querySelector('#mcProgressPct').textContent === '40%');
    await mcPage.click('#mcCancelBtn');
    await mcPage.waitForTimeout(550);
    assert.equal(await mcPage.innerText('#mcProgressPct'), 'Cancelled');
    assert.equal(await mcPage.innerText('#mcKpis'), beforeCancelKpis, 'Late cancelled 99% MC reply must never overwrite #mcKpis');
    assert.doesNotMatch(await mcPage.innerText('#mcKpis'), /99%/);
    assert.equal(await mcPage.isDisabled('#mcCancelBtn'), true);

    // Stage 47.2: Fast MC (52%), start slow MC (99%), switch to METADATA ONLY CSV mid-flight -> clears ALL MC DOM & export = N/A
    await mcPage.fill('#mcSeedInput', '555');
    await mcPage.click('#runMcBtn');
    await mcPage.waitForFunction(() => document.querySelector('#mcKpis').textContent.includes('52%'));
    await mcPage.fill('#mcSeedInput', '999');
    await mcPage.click('#runMcBtn');
    await mcPage.waitForFunction(() => document.querySelector('#mcProgressPct').textContent === '40%');
    await mcPage.click('[data-ws=grid]');
    await mcPage.setInputFiles('#gridFileInput', [
      csv('games.csv', 'title,series_id,session,game_id,session_valid,team1_id,team2_id,team1_name,team2_name,team1_side,team2_side,winner_team_id\nlol,0001,1,01,true,01,02,Maple,Cedar,blue,red,01\n'),
      csv('rosters.csv', 'title,series_id,session,game_id,team_id,player_id,player_name,character_name\nlol,0001,1,01,01,p1,P1,Ahri\nlol,0001,1,01,02,p2,P2,Azir\n')
    ]);
    await mcPage.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('METADATA'));
    await mcPage.waitForTimeout(550);
    const metaMcHtml = await exportHtmlViaGrid(mcPage);
    assert.ok(!metaMcHtml.includes('99%') && !metaMcHtml.includes('52%'), 'Stale MC percentages must never leak into export after dataset switch');
    assert.match(metaMcHtml, /Series Draft Advantage \(HARD Bo5\): <strong>N\/A<\/strong>/);
    await mcPage.click('[data-ws=stress]');
    assert.equal(await mcPage.innerText('#mcKpis'), '');
    assert.match(await mcPage.innerText('#mcDisclaimerBanner'), /withheld/i);

    // Stage 47.3: Start slow MC (99%) on Demo, switch to valid-pool JSONL -> late 99% rejected & export N/A
    await mcPage.click('#backToDemoBtn');
    await mcPage.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('SYNTHETIC DEMO'));
    await mcPage.click('[data-ws=stress]');
    await mcPage.fill('#mcSeedInput', '999');
    await mcPage.click('#runMcBtn');
    await mcPage.waitForFunction(() => document.querySelector('#mcProgressPct').textContent === '40%');
    await mcPage.click('[data-ws=grid]');
    const newPoolJsonl = JSON.stringify({
      id: 'np1', seriesId: 'NP', sequenceNumber: 1, occurredAt: '2026-01-01T00:00:00Z',
      events: [{ type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{
        id: 1, sequenceNumber: 1, finished: true,
        teams: [
          { id: 'NewMcA', name: 'NewMcA', side: 'blue', won: true, players: [{ id: 'p1', name: 'P1', character: { name: 'Azir' } }] },
          { id: 'NewMcB', name: 'NewMcB', side: 'red', won: false, players: [{ id: 'p2', name: 'P2', character: { name: 'Ahri' } }] }
        ]
      }] } }]
    });
    await mcPage.setInputFiles('#gridFileInput', { name: 'new-mc.jsonl', mimeType: 'application/jsonl', buffer: Buffer.from(newPoolJsonl, 'utf8') });
    await mcPage.waitForFunction(() => document.querySelector('#teamASelect').textContent.includes('NewMcA'));
    await mcPage.waitForTimeout(550);
    const npHtml = await exportHtmlViaGrid(mcPage);
    assert.ok(!npHtml.includes('99%'));
    assert.match(npHtml, /Series Draft Advantage \(HARD Bo5\): <strong>N\/A<\/strong>/);

    // Stage 47.4: Supersede slow Run 1 (seed 111 -> 91%) with fast Run 2 (seed 222 -> 49%)
    await mcPage.click('#backToDemoBtn');
    await mcPage.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('SYNTHETIC DEMO'));
    await mcPage.click('[data-ws=stress]');
    await mcPage.fill('#mcSeedInput', '111');
    await mcPage.click('#runMcBtn');
    await mcPage.waitForFunction(() => document.querySelector('#mcProgressPct').textContent === '40%');
    await mcPage.fill('#mcSeedInput', '222');
    await mcPage.click('#runMcBtn');
    await mcPage.waitForFunction(() => document.querySelector('#mcKpis').textContent.includes('49%'));
    await mcPage.waitForTimeout(550);
    assert.match(await mcPage.innerText('#mcKpis'), /49%/);
    assert.doesNotMatch(await mcPage.innerText('#mcKpis'), /91%/);
    assert.match(await mcPage.innerText('#mcDisclaimerBanner'), /Seed 222/);

    // Stage 48: Same-dataset rival switch (CVG -> CAX) & side swap during active MC (late 99% reply must NEVER show or export!)
    await mcPage.fill('#mcSeedInput', '999');
    await mcPage.click('#runMcBtn');
    await mcPage.waitForFunction(() => document.querySelector('#mcProgressPct').textContent === '40%');
    // Switch opponent WITHOUT changing dataset: C9D vs CVG -> C9D vs CAX!
    const caxVal = await mcPage.evaluate(() => [...document.querySelectorAll('#teamBSelect option')].find((o) => o.textContent.includes('CAX'))?.value || '');
    assert.ok(caxVal);
    await mcPage.fill('#mcSeedInput', '222'); // new run for CAX returns 49% fast
    await mcPage.selectOption('#teamBSelect', caxVal);
    await mcPage.waitForFunction(() => document.querySelector('#mcKpis').textContent.includes('CAX') && document.querySelector('#mcKpis').textContent.includes('49%'));
    await mcPage.waitForTimeout(550); // past late 99% reply from C9D vs CVG!
    const caxKpis = await mcPage.innerText('#mcKpis');
    assert.match(caxKpis, /CAX/);
    assert.doesNotMatch(caxKpis, /CVG|99%/, 'Old pair (CVG) late 99% MC reply must never appear after rival switch');
    const caxExportHtml = await exportHtmlViaGrid(mcPage);
    assert.ok(!caxExportHtml.includes('99%'), 'Export must never include old pair late 99% MC');
    assert.ok(caxExportHtml.includes('C9D') && caxExportHtml.includes('CAX') && caxExportHtml.includes('49%'));

    // Stage 48b: Side swap (C9D/CAX -> CAX/C9D) cancels active MC & rejects late 99% reply
    await mcPage.click('[data-ws=stress]');
    await mcPage.fill('#mcSeedInput', '999');
    await mcPage.click('#runMcBtn');
    await mcPage.waitForFunction(() => document.querySelector('#mcProgressPct').textContent === '40%');
    await mcPage.click('[data-ws=draft]');
    await mcPage.click('#swapSidesBtn');
    await mcPage.waitForTimeout(550);
    const swapExportHtml = await exportHtmlViaGrid(mcPage);
    assert.ok(!swapExportHtml.includes('99%'), 'Late pre-swap 99% MC must never leak into post-swap export');
    assert.match(swapExportHtml, /CAX BLUE vs C9D RED/);

    // Stage 45 UI + HTML report: multi-session ses.10 (first in file!) vs ses.2 (second!) with repeated G1 + invalid session excluded
    await mcPage.click('[data-ws=grid]');
    const ms10Jsonl = [
      JSON.stringify({ id: 'm10', seriesId: 'MS10', sequenceNumber: 1, occurredAt: '2026-01-01T00:00:00Z', events: [
        { type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{ id: 1, sequenceNumber: 1, finished: true, teams: [
          { id: 'MA', name: 'MultiA', side: 'blue', won: true, players: [{ id: 'p1', name: 'P1', character: { name: 'Azir' } }] },
          { id: 'MB', name: 'MultiB', side: 'red', won: false, players: [{ id: 'p2', name: 'P2', character: { name: 'Ahri' } }] }
        ] }] } },
        { type: 'player-completed-slayMountainDrake', occurredAt: '2026-01-01T00:05:00Z', actor: { state: { teamId: 'MA' } } }
      ]}),
      JSON.stringify({ id: 'm2', seriesId: 'MS10', sequenceNumber: 1, occurredAt: '2026-01-01T01:00:00Z', events: [
        { type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{ id: 1, sequenceNumber: 1, finished: true, teams: [
          { id: 'MA', name: 'MultiA', side: 'red', won: false, players: [{ id: 'p1', name: 'P1', character: { name: 'Orianna' } }] },
          { id: 'MB', name: 'MultiB', side: 'blue', won: true, players: [{ id: 'p2', name: 'P2', character: { name: 'Corki' } }] }
        ] }] } },
        { type: 'player-completed-slayBaron', occurredAt: '2026-01-01T01:22:00Z', actor: { state: { teamId: 'MB' } } }
      ]})
    ].join('\n');
    await mcPage.setInputFiles('#gridFileInput', { name: 'ms10.jsonl', mimeType: 'application/jsonl', buffer: Buffer.from(ms10Jsonl, 'utf8') });
    await mcPage.waitForFunction(() => document.querySelector('#teamASelect').textContent.includes('MultiA'));
    await mcPage.click('[data-ws=rift]');
    const rollupTxt = await mcPage.innerText('#seriesPreObjSummary');
    assert.match(rollupTxt, /sessions \[1, 2\]/i);
    assert.match(rollupTxt, /G1\(ses\.1:.*G1\(ses\.2:/);
    await mcPage.click('[data-ws=grid]');
    const msHtml = await Promise.all([
      mcPage.waitForEvent('download').then(async (d) => fs.readFileSync(await d.path(), 'utf8')),
      mcPage.click('#exportHtmlBtn')
    ]).then(([h]) => h);
    const i1 = msHtml.indexOf('lol:MS10:1:1');
    const i2 = msHtml.indexOf('lol:MS10:2:1');
    assert.ok(i1 > 0 && i2 > i1, 'HTML report must render canonical multi-session keys in deterministic session order');

    assert.deepEqual(mcErrors, [], `mcPage errors: ${JSON.stringify(mcErrors)}`);
    await mcCtx.close();

    assert.deepEqual(errors, [], `Errors: ${JSON.stringify(errors)}`);
    console.log(`PASS coach-e2e.cjs (root=${root}): compare/auto-distinct/no-mutation, pre-obj Jump/pause/Space-guard/details, HTML export demo+protected N/A, Vault reload/corrupt/override/95%CI, 3x6 responsive 0 overflow, 0 errors`);
  } finally {
    await browser.close();
    server.close();
  }
})();
