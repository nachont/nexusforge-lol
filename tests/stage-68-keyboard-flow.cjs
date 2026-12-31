/**
 * Stage 68 — Full Coach Keyboard Flow Probe (Desktop 1366x768 & Mobile 390x844).
 * Purely keyboard-driven (focus, Arrow keys, Tab, Shift+Tab, Enter, Space, Escape)
 * from Opponent Scouting -> G4 decision -> Coach Note -> Vault Save -> Export -> Restore.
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

async function runViewport(browser, origin, vp) {
  const label = `${vp.width}x${vp.height}`;
  const ctx = await browser.newContext({ viewport: vp, acceptDownloads: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(7000);
  const errors = [];
  const findings = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.url().startsWith(origin) && r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
  });
  await page.route('https://**/*', (r) => r.abort());
  await page.goto(origin + '/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  const checkOverflow = async (step) => {
    const ov = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (ov > 0) findings.push(`overflow=${ov}px at ${step}`);
    return ov;
  };
  const activeInfo = async () => page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return { isBody: true, tag: 'BODY', id: '', role: '' };
    return {
      isBody: false,
      tag: el.tagName,
      id: el.id || '',
      cls: el.className?.toString?.() || '',
      role: el.getAttribute('role') || '',
      text: (el.textContent || '').trim().slice(0, 40)
    };
  });

  const ov0 = await checkOverflow('warroom');

  // 1. Check ARIA tablist ArrowRight navigation on .nav-tabs
  await page.focus('#tab-warroom');
  await page.keyboard.press('ArrowRight');
  const afterArrow = await activeInfo();
  if (afterArrow.id !== 'tab-draft') {
    findings.push(`tablist ArrowRight did not move to #tab-draft (got ${afterArrow.id || afterArrow.tag})`);
  }
  // Return to War-Room tab explicitly
  await page.focus('#tab-warroom');
  await page.keyboard.press('Enter');

  // 2. Opponent scouting selection via keyboard on #teamBSelect
  await page.focus('#teamBSelect');
  const oppBefore = await page.inputValue('#teamBSelect');
  const oppOpts = await page.locator('#teamBSelect option').evaluateAll((els) => els.map((e) => e.value));
  assert.ok(oppOpts.length >= 2, 'Need >=2 teams for scouting');
  await page.keyboard.press('ArrowDown');
  // Note: some browsers change select on ArrowDown without Enter; ensure valid scouting state
  const oppAfter = await page.inputValue('#teamBSelect');
  const oppText = await page.innerText('#overviewBanTable');
  assert.ok(oppText.length > 20, 'Opponent target bans table should populate');

  // 3. Jump to Game 4 · 2-1 · 30 locked via keyboard Enter on #gameFourDemo (auto-opens Coach Mode)
  await page.focus('#gameFourDemo');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('ws-draft')?.classList.contains('active'));
  const g4OpenedCoach = await page.evaluate(() => Boolean(document.getElementById('coachOverlay')?.classList.contains('open')));
  if (g4OpenedCoach) {
    // Check Esc return focus from #gameFourDemo -> must NOT land on hidden button or BODY!
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('coachOverlay')?.classList.contains('open'));
    const afterDemoEsc = await activeInfo();
    if (afterDemoEsc.isBody || afterDemoEsc.id === 'gameFourDemo') {
      findings.push(`Esc after #gameFourDemo left focus lost/hidden: ${JSON.stringify(afterDemoEsc)}`);
    }
  }
  const ovDraft = await checkOverflow('draft-g4');
  assert.match(await page.innerText('#draftTurnLabel'), /Game 4/);

  // 4. Open Coach Mode via keyboard on #coachModeBtn (Enter)
  await page.focus('#coachModeBtn');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#coachOverlay.open');
  const coachOpenFocus = await activeInfo();
  if (coachOpenFocus.isBody || coachOpenFocus.id !== 'exitCoachBtn') {
    findings.push(`Coach Mode open focus unexpected: ${JSON.stringify(coachOpenFocus)}`);
  }
  const ovCoach = await checkOverflow('coach-overlay');

  // Check confusing labels in Coach Mode text
  const coachText = await page.innerText('#coachOverlay');
  if (/\bU\s+\d/.test(coachText) || /\bAdv\s+\d+\s*\/\s*Exp\s+\d+/.test(coachText)) {
    findings.push('Confusing shorthand in Coach Mode (U / Adv / Exp)');
  }
  if (/\b\d+v\/-?\d+c\b|-?\d+v\/-?\d+c/.test(coachText)) {
    findings.push('Cryptic delta shorthand in Coach Mode (v/c)');
  }
  assert.doesNotMatch(coachText, /\bkuhn\b/i);
  assert.match(coachText, /Compare #1 vs #2 Before Deciding/i);

  // Test focus trap Tab & Shift+Tab stay inside #coachOverlay
  await page.focus('#exitCoachBtn');
  await page.keyboard.press('Tab');
  const afterTab = await page.evaluate(() => Boolean(document.getElementById('coachOverlay')?.contains(document.activeElement)));
  if (!afterTab) findings.push('Tab escaped #coachOverlay');
  await page.focus('#coachClockBtn');
  await page.keyboard.press('Shift+Tab');
  const afterShiftTab = await page.evaluate(() => Boolean(document.getElementById('coachOverlay')?.contains(document.activeElement)));
  if (!afterShiftTab) findings.push('Shift+Tab escaped #coachOverlay');

  // 5. Type coach note via keyboard & commit #2 override card via keyboard Enter
  const noteText = `Stage68 KB note ${label}`;
  await page.focus('#coachOverrideNote');
  await page.keyboard.type(noteText);
  const rec2 = page.locator('#coachTopRecs [data-coach-pick]').nth(1);
  const rec2Id = await rec2.getAttribute('data-coach-pick');
  await rec2.focus();
  // Check visible focus ring style on card
  const hasOutline = await rec2.evaluate((el) => {
    const cs = getComputedStyle(el);
    return cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 || cs.boxShadow !== 'none';
  });
  if (!hasOutline) findings.push('No visible focus indicator on .coach-rec-card');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => Number(document.getElementById('decisionLogCount')?.textContent || '0') === 1);
  const afterCommitFocus = await activeInfo();
  if (afterCommitFocus.isBody) findings.push('Focus lost to BODY after committing #2 card in Coach Mode');

  // 6. Close Coach Mode with Escape -> focus returns to #coachModeBtn
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('coachOverlay')?.classList.contains('open'));
  const afterEscFocus = await activeInfo();
  if (afterEscFocus.id !== 'coachModeBtn') {
    findings.push(`Esc did not return focus to #coachModeBtn (got ${JSON.stringify(afterEscFocus)})`);
  }
  assert.ok(rec2Id);

  // 7. Save G4 series to Vault via keyboard Enter on #saveSeriesBtn
  await page.focus('#saveSeriesBtn');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('#savedVaultList [data-load-sv]').length >= 1);

  // 8. Export HTML & JSON via keyboard Enter in tab 6 (#ws-grid)
  await page.focus('#tab-grid');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('ws-grid')?.classList.contains('active'));
  const ovGrid = await checkOverflow('grid');
  await page.focus('#exportHtmlBtn');
  const [dlHtml] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
  const htmlPath = await dlHtml.path();
  const htmlTxt = fs.readFileSync(htmlPath, 'utf8');
  assert.ok(htmlTxt.includes(noteText), 'Exported HTML must include Stage 68 coach note');
  await page.focus('#exportJsonBtn');
  const [dlJson] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
  const jsonPath = await dlJson.path();
  const jsonObj = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  assert.equal(jsonObj.decisions.length, 1);
  assert.equal(jsonObj.decisions[0].coachNote, noteText);

  // 9. Return to Draft Room, undo decision, then Restore from Vault via keyboard Enter & check focus!
  await page.focus('#tab-draft');
  await page.keyboard.press('Enter');
  await page.focus('#undoDraftBtn');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('decisionLogCount')?.textContent === '0');
  const loadBtn = page.locator('#savedVaultList [data-load-sv]').first();
  await loadBtn.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('decisionLogCount')?.textContent === '1');
  const afterRestoreFocus = await activeInfo();
  if (afterRestoreFocus.isBody) {
    findings.push('focus lost to BODY after keyboard Enter on Vault Load button');
  }
  const logHtml = await page.innerText('#decisionLogList');
  assert.ok(logHtml.includes(noteText), 'Restored Vault must recover coach note');

  await ctx.close();
  return { label, oppChanged: oppBefore !== oppAfter, ov: { warroom: ov0, draft: ovDraft, coach: ovCoach, grid: ovGrid }, errors, findings };
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' });
  try {
    const mode = process.argv[2] || 'audit';
    const desktop = await runViewport(browser, origin, { width: 1366, height: 768 });
    const mobile = await runViewport(browser, origin, { width: 390, height: 844 });
    console.log(JSON.stringify({ mode, desktop, mobile }, null, 2));
    assert.equal(desktop.errors.length + mobile.errors.length, 0, 'Unexpected browser errors');
    if (mode === 'assert') {
      assert.deepEqual(desktop.findings, [], `Desktop findings remain: ${desktop.findings.join('; ')}`);
      assert.deepEqual(mobile.findings, [], `Mobile findings remain: ${mobile.findings.join('; ')}`);
      console.log('PASS: Stage 68 full coach keyboard flow (desktop 1366x768 & mobile 390x844, 0 findings, 0 overflow, 0 errors)');
    }
  } finally {
    await browser.close();
    server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
