/**
 * Reproducible headless Chrome validation journeys (first pass vs same-context repeat).
 * NOTE: `page.route()` disables HTTP caching in Chromium, so repeats inside the same
 * BrowserContext are labeled SAME_CONTEXT_REPEAT (NOT warm HTTP cache).
 * Measures headless machine timings, actions, errors & responsive geometry ONLY —
 * NOT human coaching efficiency, accuracy, or decision time savings.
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

const DDRAGON_PREFIX = 'https://ddragon.leagueoflegends.com/';

async function attachStrictMonitoring(page, origin) {
  const errors = [];
  const consoleErrors = [];
  const abortedDdragonUrls = new Set();
  let ignoredDdragonAborts = 0;

  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
  });
  page.on('requestfailed', (req) => {
    const url = req.url();
    const failureText = req.failure()?.errorText || 'unknown';
    if (url.startsWith(origin)) {
      errors.push(`local requestfailed (${failureText}): ${url}`);
    } else if (abortedDdragonUrls.has(url)) {
      ignoredDdragonAborts++;
    } else {
      errors.push(`external requestfailed (${failureText}): ${url}`);
    }
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    const locUrl = m.location()?.url || '';
    const isDeliberateDdragon =
      abortedDdragonUrls.has(locUrl) &&
      /Failed to load resource.*(ERR_BLOCKED_BY_CLIENT|ERR_FAILED)/i.test(text);
    if (isDeliberateDdragon) return;
    consoleErrors.push(locUrl ? `${text} [${locUrl}]` : text);
  });

  await page.route('**/*', (r) => {
    const url = r.request().url();
    if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:') || url === 'about:blank') {
      return r.continue();
    }
    if (url.startsWith(DDRAGON_PREFIX)) {
      abortedDdragonUrls.add(url);
      return r.abort('blockedbyclient');
    }
    errors.push(`unexpected external request: ${url}`);
    return r.abort('blockedbyclient');
  });

  return {
    errors,
    consoleErrors,
    getIgnoredDdragonAborts: () => ignoredDdragonAborts,
    abortedDdragonUrls
  };
}

/**
 * Self-check proving our strict listener actually catches controlled local 404 and local ERR_FAILED
 * instead of silently swallowing them.
 */
async function verifyLocalFailureDetection(browser, origin) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const mon = await attachStrictMonitoring(page, origin);
  await page.route(origin + '/__probe_abort.js', (r) => r.abort('failed'));
  await page.goto(origin + '/');
  await page.evaluate(async () => {
    await fetch('/__probe_404.js').catch(() => {});
    await fetch('/__probe_abort.js').catch(() => {});
  });
  const caught404 = mon.errors.some((e) => e.includes('HTTP 404') && e.includes('__probe_404.js'));
  const caughtAbort = mon.errors.some((e) => e.includes('local requestfailed') && e.includes('ERR_FAILED') && e.includes('__probe_abort.js'));
  const caughtConsoleAbort = mon.consoleErrors.some((e) => e.includes('__probe_abort.js') || e.includes('ERR_FAILED'));
  const caughtConsole404 = mon.consoleErrors.some((e) => e.includes('404') || e.includes('__probe_404.js'));
  assert.equal(caught404, true, `Monitor failed to capture controlled local HTTP 404: ${JSON.stringify(mon.errors)}`);
  assert.equal(caughtAbort, true, `Monitor failed to capture controlled local ERR_FAILED: ${JSON.stringify(mon.errors)}`);
  assert.equal(caughtConsoleAbort || caughtConsole404, true, `Monitor failed to preserve local console error: ${JSON.stringify(mon.consoleErrors)}`);
  await ctx.close();
}

async function runSuitePass(context, origin, label, viewport) {
  const page = await context.newPage();
  await page.setViewportSize(viewport);
  page.setDefaultTimeout(8000);
  const mon = await attachStrictMonitoring(page, origin);

  const journeys = {};
  const record = async (name, fn) => {
    const t0 = Date.now();
    const res = await fn();
    journeys[name] = { ms: Date.now() - t0, ...(res || {}) };
  };

  // Journey 1: scouting -> draft
  await record('scouting_to_draft', async () => {
    let actions = 0;
    await page.goto(origin + '/');
    await page.waitForSelector('#overviewBanTable');
    await page.selectOption('#halfLifeSelect', '7'); actions++;
    assert.match(await page.innerText('#overviewBanTable'), /\[\d+–\d+%\]/);
    await page.click('[data-ws=scouting]'); actions++;
    await page.fill('#poolFilter', 'Azir'); actions++;
    await page.click('[data-ws=draft]'); actions++;
    await page.click('#autoStepBtn'); actions++;
    assert.match(await page.innerText('#draftTurnLabel'), /RB1/);
    assert.equal(await page.innerText('#decisionLogCount'), '1');
    const ov = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(ov <= 1, `${label} ${viewport.width}px scouting_to_draft overflow=${ov}`);
    return { actions, overflowPx: Math.max(0, ov) };
  });

  // Journey 2: Bo5 behind 0-2 (Game 3 Hard Fearless, 20 locked, impossible 3-0/3-1 absent)
  await record('bo5_behind_0_2', async () => {
    let actions = 0;
    const hash02 = await page.evaluate(async () => {
      const { CHAMPIONS } = await import('./src/data/champions.js');
      const { createDraftSeries, applyDraftAction, lockGameAndAdvance } = await import('./src/engines/fearless-engine.js');
      const { swapSeriesSides } = await import('./src/engines/bo5-planner.js');
      const { encodeDraftHash } = await import('./src/engines/share-state.js');
      const teams = [...document.querySelectorAll('#teamASelect option')].map((o) => o.value);
      const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teams[0], redTeamId: teams[1] });
      for (let i = 0; i < 20; i++) applyDraftAction(s, CHAMPIONS.find((c) => applyDraftAction(structuredClone(s), c.id).ok).id);
      lockGameAndAdvance(s, 'red');
      swapSeriesSides(s);
      for (let i = 0; i < 20; i++) applyDraftAction(s, CHAMPIONS.find((c) => applyDraftAction(structuredClone(s), c.id).ok).id);
      lockGameAndAdvance(s, 'blue');
      swapSeriesSides(s);
      return encodeDraftHash(s);
    });
    await page.goto('about:blank'); actions++;
    await page.goto(origin + '/' + hash02); actions++;
    await page.waitForSelector('#ws-draft.active');
    assert.match(await page.innerText('#draftSubLabel'), /0–2/);
    assert.match(await page.innerText('#fearlessLockoutStrip'), /FEARLESS LOCKED \(20\)/);
    await page.click('[data-ws=warroom]'); actions++;
    assert.match(await page.innerText('#heroKpis'), /from 0–2 · 20 locked/);
    await page.click('[data-ws=stress]'); actions++;
    await page.waitForFunction(() => document.querySelector('#mcCancelBtn').disabled);
    const outcomeSvg = await page.locator('#mcOutcomeBox svg').evaluate((svg) => svg.textContent || '');
    assert.ok(outcomeSvg.includes('0-3'), `Expected 0-3 bar in outcome SVG, got: ${outcomeSvg}`);
    const mcBanner = await page.innerText('#mcDisclaimerBanner');
    assert.match(mcBanner, /From completed games only/);
    const mcDirect = await page.evaluate(async () => {
      const { buildSyntheticDataset } = await import('./src/data/synthetic-league.js');
      const { runFearlessMonteCarlo } = await import('./src/engines/monte-carlo.js');
      const ds = buildSyntheticDataset();
      const res = runFearlessMonteCarlo({ teamA: ds.teams[0], teamB: ds.teams[1], iterations: 500, startWinsA: 0, startWinsB: 2, seed: 2026 });
      return { o30: res.outcomeCounts['3-0'], o31: res.outcomeCounts['3-1'], reached: res.reachedCounts };
    });
    assert.equal(mcDirect.o30, 0);
    assert.equal(mcDirect.o31, 0);
    assert.deepEqual(mcDirect.reached.slice(0, 2), [0, 0]);
    return { actions, locked: 20 };
  });

  // Journey 3: Game 5 exhaustion (2-2, 40 champions locked)
  await record('g5_exhaustion', async () => {
    let actions = 0;
    const hash22 = await page.evaluate(async () => {
      const { CHAMPIONS } = await import('./src/data/champions.js');
      const { createDraftSeries, applyDraftAction, lockGameAndAdvance } = await import('./src/engines/fearless-engine.js');
      const { swapSeriesSides } = await import('./src/engines/bo5-planner.js');
      const { encodeDraftHash } = await import('./src/engines/share-state.js');
      const teams = [...document.querySelectorAll('#teamASelect option')].map((o) => o.value);
      const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: teams[0], redTeamId: teams[1] });
      const wins = ['blue', 'blue', 'red', 'red'];
      for (let g = 0; g < 4; g++) {
        if (g > 0) swapSeriesSides(s);
        for (let i = 0; i < 20; i++) applyDraftAction(s, CHAMPIONS.find((c) => applyDraftAction(structuredClone(s), c.id).ok).id);
        lockGameAndAdvance(s, wins[g]);
      }
      swapSeriesSides(s);
      return encodeDraftHash(s);
    });
    await page.goto('about:blank'); actions++;
    await page.goto(origin + '/' + hash22); actions++;
    await page.waitForSelector('#ws-draft.active');
    assert.match(await page.innerText('#draftSubLabel'), /2–2/);
    assert.match(await page.innerText('#fearlessLockoutStrip'), /FEARLESS LOCKED \(40\)/);
    assert.match(await page.innerText('#poolPressureTable'), /Disjoint five-role lineups/);
    await page.click('#coachModeBtn'); actions++;
    await page.waitForSelector('#coachOverlay.open');
    const coachOv = await page.evaluate(() => document.querySelector('#coachOverlay').scrollWidth - document.querySelector('#coachOverlay').clientWidth);
    assert.ok(coachOv <= 1, `${label} ${viewport.width}px g5 Coach overflow=${coachOv}`);
    assert.match(await page.innerText('#coachPoolSummary'), /Disjoint lineups/);
    await page.click('#coachCommitBtn'); actions++;
    assert.match(await page.innerText('#coachActiveTurn'), /RB1/);
    await page.keyboard.press('Escape'); actions++;
    return { actions, locked: 40, coachOverflowPx: Math.max(0, coachOv) };
  });

  // Journey 4: G4 compare / preview / manual override + note
  await record('compare_and_override', async () => {
    let actions = 0;
    await page.click('[data-ws=warroom]'); actions++;
    await page.click('#gameFourDemo'); actions++;
    await page.waitForSelector('#coachOverlay.open');
    assert.match(await page.innerText('#coachSensitivityLine'), /Decision check \(/);
    await page.keyboard.press('Escape'); actions++;
    const aVal = await page.inputValue('#compareAltA');
    const bOpts = await page.locator('#compareAltB option').evaluateAll((els) => els.slice(0, 6).map((e) => e.value));
    await page.selectOption('#compareAltB', bOpts.find((v) => v !== aVal)); actions++;
    await page.click('[data-alt-preview]'); actions++;
    assert.ok(await page.isVisible('#whatIfBanner'));
    await page.click('#cancelPreviewBtn'); actions++;
    await page.click('#coachModeBtn'); actions++;
    await page.waitForSelector('#coachOverlay.open');
    await page.fill('#coachOverrideNote', 'Deny Maokai flex now (58.4% adj, 4g Low). G5: Maokai stays legal; Corki only if unpicked.'); actions++;
    await page.locator('#coachTopRecs [data-coach-pick]').nth(1).focus();
    await page.keyboard.press('Enter'); actions++;
    await page.keyboard.press('Escape'); actions++;
    assert.match(await page.innerText('#decisionLogList'), /Override/);
    return { actions };
  });

  // Journey 5: Export printable War-Room HTML & draft JSON
  await record('report_export', async () => {
    let actions = 0;
    await page.click('[data-ws=grid]'); actions++;
    const dHtml = page.waitForEvent('download');
    await page.click('#exportHtmlBtn'); actions++;
    const html = fs.readFileSync(await (await dHtml).path(), 'utf8');
    assert.ok(html.includes('Completed Practice Draft Log — Active Series (C9D 2–1 CVG)'));
    assert.ok(html.includes('C9D · BLUE') && html.includes('CVG · BLUE'));
    assert.ok(html.includes('(Override)'));
    assert.ok(html.includes('Next-Game Rule (Guaranteed vs Conditional)'));
    assert.ok(html.includes('Pre-Objective 45s Event Windows'));
    assert.ok(html.includes('Synthetic Replay Dataset'));
    assert.doesNotMatch(html, /undefined|NaN|null%/);

    const dJson = page.waitForEvent('download');
    await page.click('#exportJsonBtn'); actions++;
    const json = JSON.parse(fs.readFileSync(await (await dJson).path(), 'utf8'));
    assert.equal(json.score_summary.team_a_wins, 2);
    assert.equal(json.score_summary.team_b_wins, 1);
    return { actions, htmlBytes: Buffer.byteLength(html), jsonBytes: Buffer.byteLength(JSON.stringify(json)) };
  });

  await page.close();
  assert.deepEqual(mon.errors, [], `${label} ${viewport.width}px errors: ${JSON.stringify(mon.errors)}`);
  assert.deepEqual(mon.consoleErrors, [], `${label} ${viewport.width}px console errors: ${JSON.stringify(mon.consoleErrors)}`);
  return {
    label,
    viewport: `${viewport.width}x${viewport.height}`,
    errors: mon.errors.length,
    consoleErrors: mon.consoleErrors.length,
    ignoredDdragonAborts: mon.getIgnoredDdragonAborts(),
    journeys
  };
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' });
  try {
    // Verify listener genuinely catches local HTTP 404 & local ERR_FAILED
    await verifyLocalFailureDetection(browser, origin);

    const viewports = [
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
      { width: 1366, height: 768 },
      { width: 1920, height: 1080 }
    ];
    const results = [];
    const sharedCtx = await browser.newContext({ acceptDownloads: true });
    results.push(await runSuitePass(sharedCtx, origin, 'FIRST_PASS', { width: 1366, height: 768 }));
    for (const vp of viewports) {
      results.push(await runSuitePass(sharedCtx, origin, 'SAME_CONTEXT_REPEAT', vp));
    }
    await sharedCtx.close();

    console.log('NOTE: page.route() disables HTTP cache in Chromium; SAME_CONTEXT_REPEAT reuses the BrowserContext without claiming warm HTTP cache.');
    console.log('NOTE: MACHINE TIMINGS ONLY (headless Chrome) — NOT human coaching efficiency or time savings.');
    console.log(JSON.stringify(results, null, 2));
    console.log('PASS validation-journeys.cjs: local-failure self-check OK, 5 journeys x (1 FIRST_PASS + 4 SAME_CONTEXT_REPEAT viewports), 0 errors, 0 overflow');
  } finally {
    await browser.close();
    server.close();
  }
})();
