/**
 * Stage 71 — PURE Keyboard Flow (ZERO page.focus(), ZERO page.click(), ZERO page.selectOption()).
 * Measures exact real Tab/Shift+Tab/Arrow/Enter/typing/Escape keystrokes from cold page load
 * through: Home -> Game 4 -> Compare #1 vs #2 -> Type Note (verifying NO shortcuts hijack typing!)
 * -> Confirm #2 Override -> Close Coach Mode -> Navigate to Export Tab -> Download HTML & JSON.
 * Tests BOTH Desktop (1366x768) AND Mobile (390x844).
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

async function runPureKeyboard(browser, origin, vp) {
  const label = `${vp.width}x${vp.height}`;
  const ctx = await browser.newContext({ viewport: vp, acceptDownloads: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.url().startsWith(origin) && r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
  });
  await page.route('https://**/*', (r) => r.abort());
  await page.goto(origin + '/');

  let keystrokes = 0;
  const press = async (key) => {
    keystrokes++;
    await page.keyboard.press(key);
  };
  const info = async () => page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return { id: 'BODY', tag: 'BODY', pick: '', ws: '' };
    return {
      id: el.id || '',
      tag: el.tagName,
      pick: el.getAttribute('data-coach-pick') || '',
      ws: el.getAttribute('data-ws') || ''
    };
  });

  // Tab linearly (NO page.focus / NO page.click) until reaching a target predicate
  const tabUntil = async (pred, maxTabs = 60, reverse = false) => {
    for (let i = 0; i < maxTabs; i++) {
      await press(reverse ? 'Shift+Tab' : 'Tab');
      const cur = await info();
      if (pred(cur)) return { steps: i + 1, cur };
    }
    throw new Error(`Could not reach target within ${maxTabs} ${reverse ? 'Shift+Tab' : 'Tab'} presses (last=${JSON.stringify(await info())})`);
  };

  const trace = [];
  const startFocus = await info();

  // 1) From cold BODY, Tab to #gameFourDemo and press Enter
  const rG4 = await tabUntil((c) => c.id === 'gameFourDemo', 40);
  trace.push({ step: 'reach_gameFourDemo', tabs: rG4.steps, totalKeys: keystrokes, focus: rG4.cur.id });
  await press('Enter');
  await page.waitForSelector('#coachOverlay.open');
  const focusAfterG4 = await info();
  trace.push({ step: 'coach_opened_from_g4', focus: focusAfterG4.id, totalKeys: keystrokes });
  assert.equal(focusAfterG4.id, 'exitCoachBtn');

  // 2) Confirm #1 vs #2 comparison is present, then Tab to #2 recommendation card and record focus
  const cmpText = await page.innerText('#coachCompare12');
  assert.match(cmpText, /Compare #1 vs #2 Before Deciding/i);
  const rRec2 = await tabUntil((c) => c.pick !== '', 20);
  const rec1Id = rRec2.cur.pick;
  const rRecSecond = await tabUntil((c) => c.pick !== '' && c.pick !== rec1Id, 10);
  trace.push({ step: 'reach_rec2', tabs: rRec2.steps + rRecSecond.steps, totalKeys: keystrokes, rec2: rRecSecond.cur.pick });

  // 3) Tab to #coachOverrideNote and type a sentence containing ALL shortcut keys (`c z k ? r / space`)!
  const rNote = await tabUntil((c) => c.id === 'coachOverrideNote', 20);
  const noteStr = 'czk? / keep flex safe';
  for (const ch of noteStr) {
    keystrokes++;
    await page.keyboard.type(ch);
  }
  assert.equal(await page.inputValue('#coachOverrideNote'), noteStr, 'Shortcuts must NOT hijack typing in note input');
  assert.equal(await page.evaluate(() => Boolean(document.getElementById('coachOverlay')?.classList.contains('open'))), true, 'Typing c/z/? must NOT close Coach Mode or open palette');
  assert.equal(await page.evaluate(() => Boolean(document.getElementById('cmdModal')?.classList.contains('open'))), false, 'Typing k must NOT open command palette');
  assert.equal(await page.evaluate(() => Boolean(document.getElementById('shortcutsModal')?.classList.contains('open'))), false, 'Typing ? must NOT open shortcuts modal');
  trace.push({ step: 'typed_note_safely', tabs: rNote.steps, totalKeys: keystrokes, focus: (await info()).id });

  // 4) Shift+Tab back to #2 card and commit via Enter
  const rBackRec2 = await tabUntil((c) => c.pick === rRecSecond.cur.pick, 20, true);
  await press('Enter');
  await page.waitForFunction(() => Number(document.getElementById('decisionLogCount')?.textContent || '0') === 1);
  const focusAfterCommit = await info();
  trace.push({ step: 'committed_rec2', shiftTabs: rBackRec2.steps, totalKeys: keystrokes, focusAfter: focusAfterCommit.id || focusAfterCommit.pick });
  assert.notEqual(focusAfterCommit.id, 'BODY', 'Focus must stay inside Coach Mode after commit');

  // 5) Escape closes Coach Mode -> focus lands visibly on #coachModeBtn (NOT hidden #gameFourDemo / BODY!)
  await press('Escape');
  await page.waitForFunction(() => !document.getElementById('coachOverlay')?.classList.contains('open'));
  const focusAfterEsc = await info();
  trace.push({ step: 'escaped_coach', focusAfter: focusAfterEsc.id, totalKeys: keystrokes });
  assert.equal(focusAfterEsc.id, 'coachModeBtn');

  // 6) Shift+Tab back to tablist (.nav-tab), use ArrowRight/End to open tab 6 (GRID Data Lab & Export)
  const rTab = await tabUntil((c) => c.ws !== '', 25, true);
  await press('End');
  await page.waitForFunction(() => document.getElementById('ws-grid')?.classList.contains('active'));
  const focusOnGridTab = await info();
  assert.equal(focusOnGridTab.id, 'tab-grid');
  trace.push({ step: 'reached_tab_grid', shiftTabs: rTab.steps, totalKeys: keystrokes, focus: focusOnGridTab.id });

  // 7) Tab to #exportHtmlBtn & #exportJsonBtn and press Enter to download
  const rHtml = await tabUntil((c) => c.id === 'exportHtmlBtn', 25);
  const [dlHtml] = await Promise.all([page.waitForEvent('download'), press('Enter')]);
  const htmlTxt = fs.readFileSync(await dlHtml.path(), 'utf8');
  assert.ok(htmlTxt.includes(noteStr), 'Exported HTML must preserve typed coach note');
  const rJson = await tabUntil((c) => c.id === 'exportJsonBtn', 5);
  const [dlJson] = await Promise.all([page.waitForEvent('download'), press('Enter')]);
  const jsonObj = JSON.parse(fs.readFileSync(await dlJson.path(), 'utf8'));
  assert.equal(jsonObj.decisions.length, 1);
  assert.equal(jsonObj.decisions[0].coachNote, noteStr);
  trace.push({ step: 'exported_html_json', tabs: rHtml.steps + rJson.steps, totalKeys: keystrokes });

  const ov = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await ctx.close();
  return { label, startFocus: startFocus.id, totalKeystrokes: keystrokes, overflowPx: ov, errors, trace };
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' });
  try {
    const desktop = await runPureKeyboard(browser, origin, { width: 1366, height: 768 });
    const mobile = await runPureKeyboard(browser, origin, { width: 390, height: 844 });
    console.log(JSON.stringify({ desktop, mobile }, null, 2));
    assert.equal(desktop.errors.length + mobile.errors.length, 0);
    assert.equal(desktop.overflowPx, 0);
    assert.equal(mobile.overflowPx, 0);
    console.log('PASS: Stage 71 pure-keyboard flow (ZERO page.focus/click, 1366x768 & 390x844, shortcuts safe, 0 overflow, 0 errors)');
  } finally {
    await browser.close();
    server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
