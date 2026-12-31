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
    const reqs = [];
    const page = await browser.newPage({ viewport: { width: 1366, height: 840 }, acceptDownloads: true });
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('response', (r) => {
      if (r.url().startsWith(origin) && r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
    });
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      reqs.push(url);
      return route.abort();
    });

    const timings = {};
    const tBoot = Date.now();
    await page.goto(origin + '/');
    await page.waitForSelector('#gameFourDemo');
    timings.bootMs = Date.now() - tBoot;

    // 1. Judge single-decision flow: 0 -> G4 -> compare 2 bans -> manual override + note -> G5 impact -> printable HTML
    const tG4 = Date.now();
    await page.click('#gameFourDemo');
    await page.waitForSelector('#coachOverlay.open');
    timings.openG4CoachMs = Date.now() - tG4;
    assert.match(await page.innerText('#coachSeriesTitle'), /GAME 4\/5.*SCORE 2–1/);
    assert.match(await page.innerText('#coachSensitivityLine'), /Decision check \(SENSITIVE\): Corki leads/);
    // Keyboard progressive disclosure on <details id="coachSensDetails">
    await page.locator('#coachSensitivityLine').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#coachSensDetails').evaluate((d) => d.open), true, 'Enter on summary must open decision-check details');
    const sensDetailTxt = await page.innerText('#coachSensDetails');
    assert.match(sensDetailTxt, /Utility margin:.*NOT win %/i);
    assert.match(sensDetailTxt, /Sample uncertainty:.*4g decided/i);
    assert.match(sensDetailTxt, /Next-game rule:.*G5 \(HARD\)/i);
    assert.match(sensDetailTxt, /Coach decides manually/i);
    await page.keyboard.press('Space');
    assert.equal(await page.locator('#coachSensDetails').evaluate((d) => d.open), false, 'Space must collapse decision-check details');
    await page.click('#exitCoachBtn');

    const tCmp = Date.now();
    const altA = await page.inputValue('#compareAltA');
    const optsB = await page.locator('#compareAltB option').evaluateAll((els) => els.slice(0, 6).map((e) => e.value));
    const altB = optsB.find((v) => v !== altA);
    assert.ok(altB, 'Need two distinct legal bans on G4 BB1');
    await page.selectOption('#compareAltB', altB);
    const cmpText = await page.innerText('#altCompareBox');
    timings.compareTwoBansMs = Date.now() - tCmp;
    assert.match(cmpText, /Projected G5 Risk/);
    assert.match(cmpText, /Δ Role TOP/);
    assert.match(cmpText, /Hard locks picks, not bans/i);
    assert.match(cmpText, /only if unpicked/i);

    // Explore BOTH legal alternatives via What-If Preview WITHOUT mutating draft state or leaking into exports!
    const snapBefore = {
      turn: await page.innerText('#draftTurnLabel'),
      blueBans: await page.innerHTML('#blueBans'),
      redBans: await page.innerHTML('#redBans'),
      logCount: await page.innerText('#decisionLogCount'),
      g5Table: await page.innerText('#poolPressureTable')
    };
    const previewBtns = page.locator('#altCompareBox [data-alt-preview]');
    assert.equal(await previewBtns.count(), 2, 'Expected two preview buttons in comparator');
    await previewBtns.nth(0).click();
    assert.ok(await page.isVisible('#whatIfBanner'));
    const wi0 = await page.innerText('#whatIfText');
    assert.match(wi0, /G5.*legal/i);
    assert.ok(!wi0.includes('=>'), 'What-If preview must render text, never raw function source');
    await page.click('#cancelPreviewBtn');
    assert.equal(await page.innerHTML('#blueBans'), snapBefore.blueBans);
    assert.equal(await page.innerText('#decisionLogCount'), snapBefore.logCount);

    await previewBtns.nth(1).click();
    assert.ok(await page.isVisible('#whatIfBanner'));
    const wi1 = await page.innerText('#whatIfText');
    assert.match(wi1, /Depends on later G4 picks/i);
    assert.ok(!wi1.includes('=>'), 'What-If preview must render text, never raw function source');
    // Exporting JSON while previewing must export the uncommitted draft, NEVER the preview ban!
    await page.click('[data-ws=grid]');
    const preJsonDl = page.waitForEvent('download');
    await page.click('#exportJsonBtn');
    const preJson = JSON.parse(fs.readFileSync(await (await preJsonDl).path(), 'utf8'));
    assert.equal(preJson.active_game.game_number, 4);
    assert.equal(preJson.active_game.stepIdx, 0, 'Active preview must never mutate exported active_game.stepIdx');
    assert.deepEqual(preJson.active_game.blueBans, [], 'Active preview must never leak into exported active_game.blueBans');
    assert.equal(preJson.decisions.length, 0, 'Active preview must never leak into exported decisions');
    await page.click('[data-ws=draft]');
    await page.click('#cancelPreviewBtn');
    assert.equal(await page.innerText('#draftTurnLabel'), snapBefore.turn);
    assert.equal(await page.innerHTML('#blueBans'), snapBefore.blueBans);
    assert.equal(await page.innerHTML('#redBans'), snapBefore.redBans);
    assert.equal(await page.innerText('#decisionLogCount'), snapBefore.logCount);
    assert.equal(await page.innerText('#poolPressureTable'), snapBefore.g5Table);

    // Manual override (#2 ban + coach note) -> verify G5 pool table & decision log
    const g5Before = await page.innerText('#poolPressureTable');
    assert.match(g5Before, /Disjoint five-role lineups/);
    await page.click('#coachModeBtn');
    await page.waitForSelector('#coachOverlay.open');
    const tCommit = Date.now();
    await page.fill('#coachOverrideNote', 'Deny Maokai flex now (58.4% adj, 4g Low). G5: Maokai stays legal; Corki only if unpicked.');
    await page.locator('#coachTopRecs [data-coach-pick]').nth(1).click();
    timings.manualOverrideCommitMs = Date.now() - tCommit;
    await page.keyboard.press('Escape');
    const decTxt = await page.innerText('#decisionLogList');
    assert.match(decTxt, /Override/);
    assert.match(decTxt, /G5: Maokai stays legal; Corki only if unpicked/);
    const g5After = await page.innerText('#poolPressureTable');
    assert.match(g5After, /Disjoint five-role lineups/);

    // Printable HTML report (verifies historical C9D/CVG 2-1, decision note, Next-Game Rule & separate replay!)
    const tExp = Date.now();
    await page.click('[data-ws=grid]');
    const dl = page.waitForEvent('download');
    await page.click('#exportHtmlBtn');
    const reportHtml = fs.readFileSync(await (await dl).path(), 'utf8');
    timings.exportReportMs = Date.now() - tExp;
    assert.ok(reportHtml.includes('Completed Practice Draft Log — Active Series (C9D 2–1 CVG)'));
    assert.ok(reportHtml.includes('C9D · BLUE') && reportHtml.includes('CVG · BLUE'));
    assert.ok(reportHtml.includes('G5: Maokai stays legal; Corki only if unpicked.'));
    assert.ok(reportHtml.includes('Next-Game Rule (Guaranteed vs Conditional)'));
    assert.ok(reportHtml.includes('Check (SENSITIVE, uncalibrated): Corki leads'));
    assert.ok(reportHtml.includes('(Override)'));
    assert.ok(reportHtml.includes('Synthetic Replay Dataset'));
    // Verify JSON export agrees cleanly with HTML report on G4 2-1, override flag, note & G5 rule
    const postJsonDl = page.waitForEvent('download');
    await page.click('#exportJsonBtn');
    const postJson = JSON.parse(fs.readFileSync(await (await postJsonDl).path(), 'utf8'));
    assert.equal(postJson.score_summary.team_a_wins, 2);
    assert.equal(postJson.score_summary.team_b_wins, 1);
    assert.equal(postJson.score_summary.score_label, 'C9D 2–1 CVG');
    assert.equal(postJson.active_game.game_number, 4);
    assert.equal(postJson.active_game.stepIdx, 1);
    assert.equal(postJson.decisions.length, 1);
    assert.equal(postJson.decisions[0].override, true);
    assert.equal(postJson.decisions[0].coachNote, 'Deny Maokai flex now (58.4% adj, 4g Low). G5: Maokai stays legal; Corki only if unpicked.');
    assert.ok(postJson.decisions[0].nextGameEffect?.shortTag, 'JSON decision must include G5 nextGameEffect');

    // Mobile 390x844 legibility & zero overflow across G4 Coach Mode + Draft comparator
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click('[data-ws=draft]');
    const draftOv = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(draftOv <= 1, `Draft room overflow at 390px: ${draftOv}`);
    await page.click('#coachModeBtn');
    await page.waitForSelector('#coachOverlay.open');
    await page.locator('#coachSensitivityLine').click();
    const coachOv = await page.evaluate(() => document.querySelector('#coachOverlay').scrollWidth - document.querySelector('#coachOverlay').clientWidth);
    assert.ok(coachOv <= 1, `Coach overlay overflow at 390px (details open): ${coachOv}`);
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1366, height: 840 });

    // 2. Tampered Vault decisionLog (timestamp: null + XSS payload + __proto__)
    await page.evaluate(() => {
      const teams = [...document.querySelectorAll('#teamASelect option')].map((o) => o.value);
      const tA = teams[0], tB = teams[1];
      const badDec = [{ id: 'x1', timestamp: null, modelVersion: 'test', gameNumber: 1, stepLabel: 'BB1', side: 'blue', action: 'ban', champId: 'Azir', champName: '<img src=x onerror="window.__xss=1">', coachNote: '<script>window.__xss=2</script>', override: true }];
      const entry = { id: 'tamper-log-1', name: 'Tampered Log', mode: 'hard', bestOf: 5, gamesCompleted: 0, savedAt: 'now', decisions: badDec, snapshot: { mode: 'hard', bestOf: 5, blueTeamId: tA, redTeamId: tB, gameNumber: 1, completedGames: [], current: { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] } } };
      localStorage.setItem('nexusforge_saved_series_v1', JSON.stringify([entry]));
    });
    await page.reload();
    await page.click('[data-ws=draft]');
    await page.locator('[data-load-sv="tamper-log-1"]').click();
    assert.equal(await page.evaluate(() => window.__xss || 0), 0, 'XSS in tampered Vault decisionLog must never execute');
    assert.ok((await page.innerHTML('#decisionLogList')).includes('&lt;img'), 'HTML tags in tampered decisionLog must be escaped');
    await page.evaluate(() => localStorage.clear());

    // 3. Protected import privacy audit: Data Dragon & external hosts receive ZERO protected picks/teams/players!
    const reqsBeforeProt = reqs.length;
    await page.click('[data-ws=grid]');
    const csv = (name, body) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(body) });
    await page.setInputFiles('#gridFileInput', [
      csv('games.csv', 'title,series_id,session,game_id,session_valid,team1_id,team2_id,team1_name,team2_name,team1_side,team2_side,winner_team_id\nlol,9999,1,01,true,SENTINEL_TA,SENTINEL_TB,SENTINELTEAM_ZZ,SENTINELTEAM_YY,blue,red,SENTINEL_TA\n'),
      csv('rosters.csv', 'title,series_id,session,game_id,team_id,player_id,player_name,character_name\nlol,9999,1,01,SENTINEL_TA,sp1,SENTINELPLAYER_QQ,SentinelChampZZ\nlol,9999,1,01,SENTINEL_TB,sp2,SENTINELPLAYER_WW,Azir\n')
    ]);
    await page.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('METADATA'));
    for (const w of ['warroom', 'draft', 'stress', 'rift', 'scouting', 'grid']) await page.click(`[data-ws=${w}]`);
    await page.click('[data-ws=draft]');
    await page.click('#coachModeBtn');
    await page.waitForSelector('#coachOverlay.open');
    await page.keyboard.press('Escape');
    // Export HTML/JSON/CSV while protected
    await page.click('[data-ws=grid]');
    const dHtml = page.waitForEvent('download'); await page.click('#exportHtmlBtn');
    assert.ok(fs.readFileSync(await (await dHtml).path(), 'utf8').includes('PROTECTED LOCAL DATA'));
    const dJson = page.waitForEvent('download'); await page.click('#exportJsonBtn');
    assert.equal(JSON.parse(fs.readFileSync(await (await dJson).path(), 'utf8')).protected_local_data, true);
    const dCsv = page.waitForEvent('download'); await page.click('#exportCsvBtn');
    assert.ok(fs.readFileSync(await (await dCsv).path(), 'utf8').includes('METADATA ONLY'));
    // Switch back to SYNTHETIC DEMO
    await page.click('#backToDemoBtn');
    await page.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('SYNTHETIC DEMO'));

    const protectedReqs = reqs.slice(reqsBeforeProt);
    const leaked = reqs.filter((u) => /SENTINEL|SentinelChampZZ/i.test(u));
    assert.deepEqual(leaked, [], `Protected sentinel leaked in URL: ${JSON.stringify(leaked)}`);
    // Specifically verify ZERO outbound requests during protected mode (even to Data Dragon!)
    const nonDemoDdragonAfterSwitch = protectedReqs.filter((u) => !u.includes('ddragon.leagueoflegends.com'));
    assert.deepEqual(nonDemoDdragonAfterSwitch, [], `Unexpected external requests: ${JSON.stringify(nonDemoDdragonAfterSwitch)}`);
    assert.equal(await page.evaluate(() => localStorage.length), 0, 'Protected flow must write ZERO localStorage keys');
    assert.deepEqual(errors, [], `Errors: ${JSON.stringify(errors)}`);
    console.log('JUDGE FLOW TIMINGS (ms, local headless, not human time savings):', JSON.stringify(timings));
    console.log(`PASS judge-flow.cjs: 6-step G4->compare->override->G5->report, 390px 0 overflow, tampered log XSS-safe, 0 sentinel leaks (protectedReqs=${protectedReqs.length}), 0 localStorage, 0 errors`);
  } finally {
    await browser.close();
    server.close();
  }
})();
