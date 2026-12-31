/**
 * Stages 55–57 Headless Chrome E2E Suite (local synthetic fixtures only, zero outbound calls):
 *  - Stage 55: #whatIfBanner & #altCompareBox preview parity for BAN vs PICK, Blue & Red,
 *              flex reassignment & ROLE_CONFLICT before confirming, after commit & after undo.
 *  - Stage 56: Final pick (BP5) single open role gap (SUP): recommends compatible SUP,
 *              warns incompatibility + offers legal alternative with evidence, NEVER prohibits manual commit.
 *  - Stage 57: HTML & JSON exports reflect committed decision (NOT open/cancelled preview),
 *              notes & sides after swap, Vault save -> reset -> load -> repeat export.
 */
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

async function downloadText(page, selector) {
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.click(selector)
  ]);
  const p = await dl.path();
  return fs.readFileSync(p, 'utf8');
}

async function uploadGridFiles(page, files, expectedSubstring) {
  const prevSeq = await page.evaluate(() => Number(document.getElementById('gridAuditReport')?.dataset.importSeq || '0'));
  await page.setInputFiles('#gridFileInput', files);
  await page.waitForFunction(
    (seq) => {
      const el = document.getElementById('gridAuditReport');
      return el && el.dataset.importState === 'done' && Number(el.dataset.importSeq || '0') > seq;
    },
    prevSeq
  );
  if (expectedSubstring) {
    const txt = await page.innerText('#gridAuditReport');
    assert.ok(txt.includes(expectedSubstring), `Expected #gridAuditReport to include "${expectedSubstring}", got: ${txt}`);
  }
}

async function shiftClickChamp(page, champId) {
  await page.locator(`#champSearch`).fill('');
  const tile = page.locator(`.champ-tile[data-champ="${champId}"]`);
  await tile.waitFor({ state: 'visible' });
  await tile.click({ modifiers: ['Shift'] });
}

async function commitChamp(page, champId) {
  await page.locator(`#champSearch`).fill('');
  const tile = page.locator(`.champ-tile[data-champ="${champId}"]`);
  await tile.waitFor({ state: 'visible' });
  await tile.click();
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' });
  try {
    const errors = [];
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
    page.setDefaultTimeout(10000);
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('requestfailed', (req) => {
      if (req.url().startsWith(origin)) errors.push(`local requestfailed: ${req.url()} (${req.failure()?.errorText || 'unknown'})`);
    });
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const loc = m.location()?.url || '';
      if (loc.includes('ddragon.leagueoflegends.com') && /ERR_FAILED/i.test(m.text())) return;
      errors.push(`console.error: ${m.text()} (${loc})`);
    });
    page.on('response', (r) => {
      if (r.url().startsWith(origin) && r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
    });
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      return route.abort();
    });

    await page.goto(origin + '/');
    await page.waitForSelector('[data-ws="draft"]');
    await page.click('[data-ws="draft"]');
    await page.waitForSelector('#champGrid .champ-tile');

    // === STAGE 55: BAN does NOT occupy a position (Blue & Red) ===
    await shiftClickChamp(page, 'Orianna');
    await page.waitForSelector('#whatIfBanner.open');
    const blueBanPrev = await page.innerText('#whatIfText');
    assert.match(blueBanPrev, /Ban \(no role slot occupied\)/);
    assert.doesNotMatch(blueBanPrev, /Position Conflict/i);
    assert.equal(await page.locator('#bluePicks .pick-slot.filled').count(), 0);
    await page.click('#cancelPreviewBtn');
    assert.equal(await page.locator('#whatIfBanner.open').count(), 0);

    // Commit Gnar, Renekton, Rumble, Jax, Kennen, Jayce (bans), Orianna (BP1), Syndra (RP1)
    for (const cid of ['Gnar', 'Renekton', 'Rumble', 'Jax', 'Kennen', 'Jayce']) await commitChamp(page, cid);
    // Red RB1 was checked via ban step below? Verify Red BAN preview parity explicitly on step 1 first after undo? Already good — also check on RB4 later!
    await commitChamp(page, 'Orianna'); // BP1
    await commitChamp(page, 'Syndra');  // RP1

    // Step 8 = RP2 (Red pick; Red holds Syndra [MID]) -> Preview conflicting Ahri (MID-only)!
    await shiftClickChamp(page, 'Ahri');
    await page.waitForSelector('#whatIfBanner.open');
    const redConfPrev = await page.innerText('#whatIfText');
    assert.match(redConfPrev, /Pick \(RED\)/);
    assert.match(redConfPrev, /Position Conflict/);
    assert.match(redConfPrev, /Alt:/);
    assert.match(redConfPrev, /Manual confirm still allowed/);
    assert.equal(await page.locator('#commitPreviewBtn').isDisabled(), false);
    // Cancel preview -> Ahri NOT in Red picks!
    await page.click('#cancelPreviewBtn');
    assert.doesNotMatch(await page.innerText('#redPicks'), /Ahri/);

    // Compare Ahri vs KaiSa in #altCompareBox on Red RP2
    await page.selectOption('#compareAltA', 'Ahri');
    await page.selectOption('#compareAltB', 'KaiSa');
    const altRedTxt = await page.innerText('#altCompareBox');
    assert.match(altRedTxt, /Position Conflict/);
    assert.match(altRedTxt, /Ahri creates a role-position conflict/);

    // Commit KaiSa on RP2, then test Blue BP2 (Orianna [MID]) flex preview (KSante) + commit + undo!
    await commitChamp(page, 'KaiSa');
    await shiftClickChamp(page, 'KSante');
    const blueFlexPrev = await page.innerText('#whatIfText');
    assert.match(blueFlexPrev, /Pick \(BLUE\)/);
    assert.match(blueFlexPrev, /5\/5 Legal/);
    await page.click('#commitPreviewBtn');
    assert.match(await page.innerText('#bluePicks'), /K'Sante|KSante/);
    await page.click('#undoDraftBtn');
    assert.doesNotMatch(await page.innerText('#bluePicks'), /K'Sante|KSante/);

    // Blue BP2 conflict preview Ahri -> cancel -> check RB4 ban does NOT occupy position
    await shiftClickChamp(page, 'Ahri');
    assert.match(await page.innerText('#whatIfText'), /Pick \(BLUE\).*Position Conflict/s);
    await page.click('#cancelPreviewBtn');
    assert.doesNotMatch(await page.innerText('#bluePicks'), /Ahri/);

    // Finish step 9..11 so we hit RB4 (step 12, Red BAN) and verify BAN preview does not fill a pick slot!
    await commitChamp(page, 'Vi');     // BP2
    await commitChamp(page, 'Aatrox'); // BP3
    await commitChamp(page, 'Xayah');  // RP3
    assert.match(await page.innerText('#draftTurnLabel'), /RED BAN \(RB4\)/);
    await shiftClickChamp(page, 'LeeSin');
    assert.match(await page.innerText('#whatIfText'), /Ban \(no role slot occupied\)/);
    assert.equal(await page.locator('#redPicks .pick-slot.filled').count(), 3);
    await page.click('#cancelPreviewBtn');
    console.log('PASS: Stage 55 Chrome (BAN vs PICK preview parity, Blue & Red, flex commit+undo, conflict comparator)');

    // === STAGE 56: Drive to BP5 (step 18) with ONLY SUP open for Blue ===
    // Reset cleanly for crisp single-gap scenario
    await page.click('#resetSeriesBtn');
    const seqToBp5 = [
      'Jax', 'Rumble', 'Renekton', 'Jayce', 'Kennen', 'Ambessa',
      'Gnar', 'Aatrox', 'XinZhao', 'Vi', 'Orianna', 'Ahri',
      'LeeSin', 'Viego', 'Jinx', 'Kalista', 'Xayah', 'KaiSa'
    ];
    for (const cid of seqToBp5) await commitChamp(page, cid);
    assert.match(await page.innerText('#draftTurnLabel'), /BLUE PICK \(BP5\)/);
    const bp5RecsTxt = await page.innerText('#draftRecs');
    assert.doesNotMatch(bp5RecsTxt.split('\n')[0] || '', /Position conflict/i);
    // Preview incompatible Syndra (MID-only) on BP5 -> warns, shows Alt with evidence/heuristic, NEVER prohibits!
    await shiftClickChamp(page, 'Syndra');
    const bp5ConfTxt = await page.innerText('#whatIfText');
    assert.match(bp5ConfTxt, /Pick \(BLUE\)/);
    assert.match(bp5ConfTxt, /Position Conflict/);
    assert.match(bp5ConfTxt, /Alt:\s*\S+/);
    assert.match(bp5ConfTxt, /Manual confirm still allowed/);
    assert.equal(await page.locator('#commitPreviewBtn').isDisabled(), false);
    // Commit incompatible Syndra manually -> proves coach is NOT prohibited!
    await page.click('#commitPreviewBtn');
    assert.match(await page.innerText('#bluePicks'), /Syndra/);
    assert.match(await page.innerText('#draftTurnLabel'), /RED PICK \(RP5\)/);
    // Undo back to BP5 and pick legal SUP (Alistar) + Rakan to finish G1
    await page.click('#undoDraftBtn');
    assert.doesNotMatch(await page.innerText('#bluePicks'), /Syndra/);
    await commitChamp(page, 'Alistar'); // BP5
    await commitChamp(page, 'Rakan');   // RP5
    console.log('PASS: Stage 56 Chrome (BP5 single open SUP slot, warning + alt, manual commit allowed & undo)');

    // === STAGE 57: Record G1 -> Swap Sides -> G2 commit + note -> preview & cancel -> Export HTML/JSON -> Vault restore -> repeat ===
    await page.selectOption('#gameWinner', 'blue');
    await page.click('#lockGameBtn');
    assert.match(await page.innerText('#draftTurnLabel'), /Game 2 \/ Bo5/);
    const origBlueTag = (await page.innerText('#blueHdrName')).split('·')[0].trim();
    const origRedTag = (await page.innerText('#redHdrName')).split('·')[0].trim();
    await page.click('#swapSidesBtn');
    const newBlueTag = (await page.innerText('#blueHdrName')).split('·')[0].trim();
    const newRedTag = (await page.innerText('#redHdrName')).split('·')[0].trim();
    assert.equal(newBlueTag, origRedTag, 'Blue header must swap to previous Red team');
    assert.equal(newRedTag, origBlueTag, 'Red header must swap to previous Blue team');

    await page.fill('#coachNoteInput', 'G2-swapped-final-ban-note');
    await commitChamp(page, 'Camille'); // G2 BB1 (newBlueTag)
    // Open preview of 'Kennen' on G2 RB1 WITHOUT committing
    const prevChamp = 'Kennen';
    await shiftClickChamp(page, prevChamp);
    await page.waitForSelector('#whatIfBanner.open');

    // Export HTML & JSON WHILE preview is open -> must NOT include preview champion in active_game/decisions!
    await page.click('[data-ws="grid"]');
    const jsonWhileOpen = JSON.parse(await downloadText(page, '#exportJsonBtn'));
    const htmlWhileOpen = await downloadText(page, '#exportHtmlBtn');
    assert.deepEqual(jsonWhileOpen.active_game.blueBans, ['Camille']);
    assert.equal(jsonWhileOpen.active_game.redBans.includes(prevChamp), false);
    assert.equal(jsonWhileOpen.decisions.some((d) => d.champId === prevChamp && d.gameNumber === 2), false);
    assert.equal(jsonWhileOpen.completed_games[0].blue_team_tag, origBlueTag);
    assert.equal(jsonWhileOpen.completed_games[0].winner_team_tag, origBlueTag);
    assert.equal(jsonWhileOpen.decisions.at(-1).coachNote, 'G2-swapped-final-ban-note');
    assert.ok(htmlWhileOpen.includes('G2-swapped-final-ban-note'));
    assert.ok(htmlWhileOpen.includes(`${origBlueTag} · BLUE`));
    assert.ok(!htmlWhileOpen.includes('G2 RB1'));

    // Cancel preview in Draft Room, save to Vault, reset, restore from Vault & repeat exports!
    await page.click('[data-ws="draft"]');
    await page.click('#cancelPreviewBtn');
    assert.equal(await page.locator('#whatIfBanner.open').count(), 0);
    await page.click('#saveSeriesBtn');
    await page.waitForSelector('[data-load-sv]');
    await page.click('#resetSeriesBtn');
    assert.equal(await page.locator('#decisionLogCount').innerText(), '0');
    await page.click('[data-load-sv]');
    assert.equal((await page.innerText('#blueHdrName')).split('·')[0].trim(), newBlueTag, 'Vault load must preserve swapped Blue side');
    assert.equal((await page.innerText('#redHdrName')).split('·')[0].trim(), newRedTag, 'Vault load must preserve swapped Red side');
    assert.match(await page.innerText('#decisionLogList'), /G2-swapped-final-ban-note/);

    await page.click('[data-ws="grid"]');
    const jsonAfterRestore = JSON.parse(await downloadText(page, '#exportJsonBtn'));
    const htmlAfterRestore = await downloadText(page, '#exportHtmlBtn');
    assert.equal(jsonAfterRestore.blue_team, jsonWhileOpen.blue_team);
    assert.equal(jsonAfterRestore.red_team, jsonWhileOpen.red_team);
    assert.deepEqual(jsonAfterRestore.active_game.blueBans, ['Camille']);
    assert.equal(jsonAfterRestore.active_game.redBans.includes(prevChamp), false);
    assert.equal(jsonAfterRestore.decisions.at(-1).coachNote, 'G2-swapped-final-ban-note');
    assert.ok(htmlAfterRestore.includes('G2-swapped-final-ban-note'));
    assert.ok(htmlAfterRestore.includes(`${origBlueTag} · BLUE`));
    assert.ok(!htmlAfterRestore.includes('G2 RB1'));
    console.log('PASS: Stage 57 Chrome (HTML/JSON ignore active & cancelled preview, preserve note + swap, Vault save/reset/load + repeat)');

    // === STAGE 58: Out-of-catalog import (Sion & MysteryChamp99) via synthetic meta CSV in Chrome ===
    const gamesCsv = [
      'title,series_id,session,game_id,game_number,patch,session_valid,team1_id,team1_name,team2_id,team2_name,team1_side,winner_team_id',
      'lol,s58,1,g1,1,16.24,true,tA,Alpha Syn,tB,Beta Syn,blue,tB'
    ].join('\n');
    const rosterCsv = [
      'title,series_id,session,game_id,team_id,player_id,player_name,character_name',
      'lol,s58,1,g1,tA,pa1,AlphaTop,Gnar',
      'lol,s58,1,g1,tB,pb1,BetaTop,Sion',
      'lol,s58,1,g1,tB,pb2,BetaMid,MysteryChamp99'
    ].join('\n');
    await uploadGridFiles(page, [
      { name: 'games.csv', mimeType: 'text/csv', buffer: Buffer.from(gamesCsv, 'utf8') },
      { name: 'rosters.csv', mimeType: 'text/csv', buffer: Buffer.from(rosterCsv, 'utf8') }
    ], 'METADATA ONLY');
    await page.click('[data-ws="warroom"]');
    const banTableTxt = await page.innerText('#overviewBanTable');
    assert.match(banTableTxt, /Sion/);
    assert.match(banTableTxt, /MysteryChamp99/);
    assert.match(banTableTxt, /outside-catalog/i);
    assert.match(banTableTxt, /N\/A/);
    await page.click('[data-ws="scouting"]');
    await page.selectOption('#dossierTeamSelect', 'tB');
    const poolTableTxt = await page.innerText('#champPoolTable');
    assert.match(poolTableTxt, /Sion/);
    assert.match(poolTableTxt, /MysteryChamp99/);
    assert.match(poolTableTxt, /outside-catalog/i);
    await page.click('[data-ws="draft"]');
    assert.equal(await page.locator('#partialCatalogBanner').isVisible(), true);
    const catBannerTxt = await page.innerText('#partialCatalogBanner');
    assert.match(catBannerTxt, /MysteryChamp99/);
    assert.match(catBannerTxt, /Sion/);
    assert.match(catBannerTxt, /NOT marked illegal or zero/i);
    await page.click('[data-ws="grid"]');
    const html58 = await downloadText(page, '#exportHtmlBtn');
    const json58 = JSON.parse(await downloadText(page, '#exportJsonBtn'));
    assert.ok(html58.includes('Partial Catalog Coverage'));
    assert.ok(html58.includes('Sion') && html58.includes('MysteryChamp99'));
    assert.ok(html58.includes('Outside catalog'));
    assert.equal(json58.catalog_coverage.has_partial_coverage, true);
    assert.deepEqual(json58.catalog_coverage.outside_catalog_ids, ['MysteryChamp99', 'Sion']);
    console.log('PASS: Stage 58 Chrome (out-of-catalog Sion + MysteryChamp99 preserved, N/A role, partial banner & HTML/JSON export)');

    // === STAGE 59: Browser role-provenance check (undocumented -> N/A vs explicit role -> preserved) ===
    assert.ok(html58.includes('Undocumented Match Roles'));
    await page.click('[data-ws="scouting"]');
    await page.selectOption('#dossierTeamSelect', 'tB');
    const plUnkTxt = await page.innerText('#playerTable');
    assert.match(plUnkTxt, /BetaTop\s+N\/A/);
    assert.match(plUnkTxt, /BetaMid\s+N\/A/);
    // Positive control: upload CSV with explicit role column in reversed order
    const rosterExplicitCsv = [
      'title,series_id,session,game_id,team_id,player_id,player_name,character_name,role',
      'lol,s58,1,g1,tB,pb2,BetaMid,Ahri,MIDDLE',
      'lol,s58,1,g1,tB,pb1,BetaTop,Sion,bot',
      'lol,s58,1,g1,tA,pa1,AlphaTop,Gnar,TOP'
    ].join('\n');
    await page.click('[data-ws="grid"]');
    await uploadGridFiles(page, [
      { name: 'games.csv', mimeType: 'text/csv', buffer: Buffer.from(gamesCsv, 'utf8') },
      { name: 'rosters.csv', mimeType: 'text/csv', buffer: Buffer.from(rosterExplicitCsv, 'utf8') }
    ], 'METADATA ONLY');
    await page.click('[data-ws="scouting"]');
    await page.selectOption('#dossierTeamSelect', 'tB');
    const plExpTxt = await page.innerText('#playerTable');
    assert.match(plExpTxt, /BetaMid\s+MID/);
    assert.match(plExpTxt, /BetaTop\s+ADC/);
    console.log('PASS: Stage 59 Chrome (undocumented roles show N/A; explicit reversed CSV roles preserved as MID/ADC)');

    // === STAGE 60: Browser side-provenance (unknown/unknown, blue/blue conflict, red-first elimination) ===
    const mkFeedLine = (teams) => [
      JSON.stringify({
        id: 'e1', seriesId: 's60', sequenceNumber: 1, occurredAt: '2026-12-01T12:00:00Z',
        events: [{
          type: 'grid-started-feed', includesFullState: true,
          seriesState: { title: { nameShortened: 'lol' }, valid: true, games: [{ id: 'g1', sequenceNumber: 1, teams }] }
        }]
      }),
      JSON.stringify({
        id: 'e2', seriesId: 's60', sequenceNumber: 2, occurredAt: '2026-12-01T12:30:00Z',
        events: [{ type: 'series-ended-game', includesFullState: false, seriesStateDelta: { games: [{ id: 'g1' }] } }]
      })
    ].join('\n');
    const unkJsonl = mkFeedLine([
      { id: 'tA', name: 'SideAlpha', side: 'unknown', won: true, players: [{ id: 'a1', name: 'AP1', character: { name: 'Ahri' } }] },
      { id: 'tB', name: 'SideBeta', side: 'unknown', won: false, players: [{ id: 'b1', name: 'BP1', character: { name: 'Orianna' } }] }
    ]);
    await page.click('[data-ws="grid"]');
    await uploadGridFiles(page, [{ name: 'unknown_sides.jsonl', mimeType: 'application/json', buffer: Buffer.from(unkJsonl, 'utf8') }], '1 unknown');
    await page.click('[data-ws="draft"]');
    assert.equal(await page.locator('#partialCatalogBanner').isVisible(), true);
    assert.match(await page.innerText('#partialCatalogBanner'), /Historical side unknown\/conflicting in 1 imported game\(s\)/);
    await page.click('[data-ws="rift"]');
    const selTxtUnk = await page.innerText('#replayGameSelect');
    assert.doesNotMatch(selTxtUnk, /\bnull\b/i);
    assert.match(selTxtUnk, /side N\/A/);
    await page.click('[data-ws="grid"]');
    const html60 = await downloadText(page, '#exportHtmlBtn');
    assert.ok(html60.includes('Unknown/Conflicting Historical Sides'));

    const dupJsonl = mkFeedLine([
      { id: 'tA', name: 'SideAlpha', side: 'blue', won: false, players: [{ id: 'a1', name: 'AP1', character: { name: 'Ahri' } }] },
      { id: 'tB', name: 'SideBeta', side: 'blue', won: true, players: [{ id: 'b1', name: 'BP1', character: { name: 'Orianna' } }] }
    ]);
    await uploadGridFiles(page, [{ name: 'dup_sides.jsonl', mimeType: 'application/json', buffer: Buffer.from(dupJsonl, 'utf8') }], '1 conflict');
    await page.click('[data-ws="rift"]');
    assert.match(await page.innerText('#replayGameSelect'), /side conflict/);

    const redElimJsonl = mkFeedLine([
      { id: 'tR', name: 'RedFirst', side: 'red', won: true, players: [{ id: 'r1', name: 'RP1', character: { name: 'Jinx' } }] },
      { id: 'tB', name: 'UnkSecond', side: 'unknown', won: false, players: [{ id: 'b1', name: 'BP1', character: { name: 'KaiSa' } }] }
    ]);
    await page.click('[data-ws="grid"]');
    await uploadGridFiles(page, [{ name: 'red_elim.jsonl', mimeType: 'application/json', buffer: Buffer.from(redElimJsonl, 'utf8') }], '1 inferred');
    await page.click('[data-ws="rift"]');
    assert.match(await page.innerText('#replayGameSelect'), /UnkSecond vs RedFirst \(inferred\)/);
    console.log('PASS: Stage 60 Chrome (unknown/unknown N/A, blue/blue conflict, red-first elimination & no null labels)');

    // === STAGE 62: Browser multi-game player role tie (FLEX MID:1 / TOP:1) independent of game order ===
    const g62Csv = [
      'title,series_id,session,game_id,game_number,patch,session_valid,team1_id,team1_name,team2_id,team2_name,team1_side,winner_team_id',
      'lol,62,1,2,2,16.24,true,tB,FlexBlue,tR,FlexRed,blue,tB',
      'lol,62,1,1,1,16.24,true,tB,FlexBlue,tR,FlexRed,blue,tB'
    ].join('\n');
    const r62Csv = [
      'title,series_id,session,game_id,team_id,player_id,player_name,character_name,role',
      'lol,62,1,2,tB,blue0,FlexB0,Syndra,MID',
      'lol,62,1,1,tB,blue0,FlexB0,Sion,TOP'
    ].join('\n');
    await page.click('[data-ws="grid"]');
    await uploadGridFiles(page, [
      { name: 'games.csv', mimeType: 'text/csv', buffer: Buffer.from(g62Csv, 'utf8') },
      { name: 'rosters.csv', mimeType: 'text/csv', buffer: Buffer.from(r62Csv, 'utf8') }
    ], '2 valid LoL games');
    await page.click('[data-ws="scouting"]');
    await page.selectOption('#dossierTeamSelect', 'tB');
    assert.match(await page.innerText('#playerTable'), /FlexB0\s+FLEX \(MID:1 \/ TOP:1\)/);
    console.log('PASS: Stage 62 Chrome (reversed G2 MID / G1 TOP displays FLEX (MID:1 / TOP:1))');

    // === STAGE 66: Opaque non-numeric ban-only ID privacy across UI/HTML/JSON/CSV/BYOK/hash/storage ===
    const OPAQUE_BAN = 'uuid-ban-only-chrome-77';
    const NAMED_BAN_ID = 'uuid-named-chrome-55';
    const s66Jsonl = [
      JSON.stringify({ id: 'b1', seriesId: 's66', sequenceNumber: 1, occurredAt: '2026-12-01T12:00:00Z', events: [{ type: 'grid-started-feed', includesFullState: false }] }),
      JSON.stringify({
        id: 'b2', seriesId: 's66', sequenceNumber: 2, occurredAt: '2026-12-01T12:05:00Z',
        events: [
          { type: 'team-banned-character', actor: { id: 'tB', state: { name: 'Beta66', game: { id: 'g66' } } }, target: { id: OPAQUE_BAN, state: {} } },
          { type: 'team-banned-character', actor: { id: 'tB', state: { name: 'Beta66', game: { id: 'g66' } } }, target: { id: NAMED_BAN_ID, state: { name: 'MysteryBan99' } } }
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
                { id: 'tA', name: 'Alpha66', side: 'blue', won: true, players: [{ id: 'p1', name: 'P1', role: 'MID', character: { id: 'cat-azir', name: 'Azir' } }] },
                { id: 'tB', name: 'Beta66', side: 'red', won: false, players: [{ id: 'q1', name: 'Q1', role: 'MID', character: { id: 'cat-ori', name: 'Orianna' } }] }
              ]
            }]
          }
        }]
      })
    ].join('\n');
    await page.evaluate(() => { localStorage.clear(); });
    await page.click('[data-ws="grid"]');
    await uploadGridFiles(page, [{ name: 'opaque_ban.jsonl', mimeType: 'application/json', buffer: Buffer.from(s66Jsonl, 'utf8') }], '1 valid game(s)');
    await page.click('[data-ws="draft"]');
    const banner66 = await page.innerText('#partialCatalogBanner');
    assert.ok(banner66.includes('MysteryBan99'), 'Positive control ban name must stay visible');
    assert.ok(banner66.includes('1 protected local ID(s)'), 'Opaque ban-only ID must be counted as protected local ID');
    assert.equal(banner66.includes(OPAQUE_BAN), false, 'Banner leaked opaque ban ID');
    assert.equal(banner66.includes(NAMED_BAN_ID), false, 'Banner leaked named ban characterId');
    assert.equal(await page.isDisabled('#saveSeriesBtn'), true, 'Save Vault must stay disabled on protected data');
    assert.equal(await page.evaluate(() => localStorage.length), 0, 'Protected import must write 0 localStorage entries');
    assert.equal(await page.evaluate(() => location.hash), '', 'Protected import must leave URL hash empty');
    await page.click('[data-ws="warroom"]');
    await page.click('#refreshCoachBtn');
    const briefTxt = await page.innerText('#coachBriefBody');
    assert.equal(briefTxt.includes(OPAQUE_BAN), false, 'Coach brief leaked opaque ban ID');
    assert.equal(briefTxt.includes(NAMED_BAN_ID), false, 'Coach brief leaked named ban ID');
    await page.click('[data-ws="grid"]');
    const html66 = await downloadText(page, '#exportHtmlBtn');
    const json66 = await downloadText(page, '#exportJsonBtn');
    const csv66 = await downloadText(page, '#exportCsvBtn');
    for (const secret of [OPAQUE_BAN, NAMED_BAN_ID, 'cat-azir', 'cat-ori']) {
      assert.equal(html66.includes(secret), false, `HTML leaked ${secret}`);
      assert.equal(json66.includes(secret), false, `JSON leaked ${secret}`);
      assert.equal(csv66.includes(secret), false, `CSV leaked ${secret}`);
    }
    assert.ok(html66.includes('MysteryBan99') && json66.includes('MysteryBan99'));
    // Explicit redaction counts: 3 total protected source IDs withheld (cat-azir, cat-ori, OPAQUE_BAN); 1 outside-catalog (OPAQUE_BAN)
    const j66 = JSON.parse(json66);
    assert.equal(j66.catalog_coverage.redacted_protected_id_count, 3);
    assert.equal(j66.catalog_coverage.redacted_outside_catalog_id_count, 1);
    assert.deepEqual(j66.catalog_coverage.outside_catalog_ids, ['MysteryBan99']);
    assert.equal(j66.catalog_coverage.has_partial_coverage, true);
    console.log('PASS: Stage 66 Chrome (opaque ban-only ID redacted in banner/brief/HTML/JSON/CSV, MysteryBan99 kept, 0 hash/storage)');

    // === STAGE 69: Azir/Orianna with opaque IDs and NO anon ban => NO false partial-catalog warning ===
    const s69Clean = [
      JSON.stringify({ id: 'c1', seriesId: 's69', sequenceNumber: 1, occurredAt: '2026-12-01T12:00:00Z', events: [{ type: 'grid-started-feed', includesFullState: false }] }),
      JSON.stringify({
        id: 'c2', seriesId: 's69', sequenceNumber: 2, occurredAt: '2026-12-01T12:30:00Z',
        events: [{
          type: 'series-ended-game', includesFullState: true,
          seriesState: {
            title: { nameShortened: 'lol' }, valid: true,
            games: [{
              id: 'g69', sequenceNumber: 1,
              teams: [
                { id: 'tA', name: 'Alpha69', side: 'blue', won: true, players: [{ id: 'p1', name: 'P1', role: 'MID', character: { id: 'cat-azir-69', name: 'Azir' } }] },
                { id: 'tB', name: 'Beta69', side: 'red', won: false, players: [{ id: 'q1', name: 'Q1', role: 'MID', character: { id: 'cat-ori-69', name: 'Orianna' } }] }
              ]
            }]
          }
        }]
      })
    ].join('\n');
    await page.click('[data-ws="grid"]');
    await uploadGridFiles(page, [{ name: 'curated_opaque.jsonl', mimeType: 'application/json', buffer: Buffer.from(s69Clean, 'utf8') }], '1 valid game(s)');
    await page.click('[data-ws="draft"]');
    assert.equal(await page.locator('#partialCatalogBanner').isVisible(), false, 'Known Azir/Orianna with opaque IDs must NOT trigger partial catalog banner');
    await page.click('[data-ws="grid"]');
    const html69 = await downloadText(page, '#exportHtmlBtn');
    const json69 = await downloadText(page, '#exportJsonBtn');
    const j69 = JSON.parse(json69);
    assert.equal(html69.includes('cat-azir-69'), false);
    assert.equal(html69.includes('cat-ori-69'), false);
    assert.equal(json69.includes('cat-azir-69'), false);
    assert.equal(json69.includes('cat-ori-69'), false);
    assert.equal(html69.includes('Partial Catalog Coverage'), false);
    assert.equal(j69.catalog_coverage.has_partial_coverage, false);
    assert.deepEqual(j69.catalog_coverage.outside_catalog_ids, []);
    assert.equal(j69.catalog_coverage.redacted_outside_catalog_id_count, 0);
    assert.equal(j69.catalog_coverage.redacted_protected_id_count, 2);
    console.log('PASS: Stage 69 Chrome (Azir/Orianna curated with opaque IDs: banner hidden, has_partial_coverage=false, 2 source IDs withheld)');

    assert.equal(errors.length, 0, `Unexpected browser errors: ${errors.join(' | ')}`);
    console.log('ALL STAGES 55–69 CHROME HEADLESS CHECKS PASSED');
  } finally {
    await browser.close();
    server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
