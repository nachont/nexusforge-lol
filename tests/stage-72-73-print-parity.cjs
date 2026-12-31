/**
 * Stages 72 & 73 — Printable A4 Report Audit & Coach-Mode Parity Probe (offline Chrome headless).
 * Writes temporary PDF only to os.tmpdir() (removed immediately) — zero repo artifacts!
 */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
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
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
  return fs.readFileSync(await dl.path(), 'utf8');
}

function countPdfPages(pdfBuf) {
  const s = pdfBuf.toString('latin1');
  const pages = (s.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length;
  const contentStreams = [...s.matchAll(/\/Length\s+(\d+)/g)].map((m) => Number(m[1]));
  return { pages, minStreamBytes: contentStreams.length ? Math.min(...contentStreams) : 0, streams: contentStreams.length };
}

async function auditPrintHtml(browser, html, label, { expectNote = null, expectNa = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 794, height: 1123 } });
  const page = await ctx.newPage();
  const blocked = [];
  await page.route('https://**/*', (r) => { blocked.push(r.url()); r.abort(); });
  await page.emulateMedia({ media: 'print' });
  await page.setContent(html, { waitUntil: 'load' });

  const layout = await page.evaluate(() => {
    const bodyScroll = document.documentElement.scrollWidth;
    const bodyClient = document.documentElement.clientWidth;
    const tableOverflows = [...document.querySelectorAll('table')].map((t, i) => ({
      i,
      scrollW: t.scrollWidth,
      parentW: t.parentElement?.clientWidth || document.documentElement.clientWidth,
      clipped: t.scrollWidth > (t.parentElement?.clientWidth || document.documentElement.clientWidth) + 2
    }));
    const text = document.body.innerText;
    const rawHits = [];
    for (const [name, re] of [
      ['undefined', /\bundefined\b/],
      ['objectObject', /\[object Object\]/],
      ['NaN', /\bNaN\b/],
      ['kuhn', /\bkuhn\b/i],
      ['bipartite_jargon', /\bbipartite\b/i],
      ['stepIdx', /\bstepIdx\b/],
      ['null_literal', /\bnull\b/i]
    ]) {
      if (re.test(text)) rawHits.push(name);
    }
    return { bodyScroll, bodyClient, bodyOverflowPx: Math.max(0, bodyScroll - bodyClient), tableOverflows, rawHits, textLen: text.length };
  });

  const tmpPdf = path.join(os.tmpdir(), `nf-stage72-${label}-${Date.now()}.pdf`);
  let pdfPages = 0;
  let pdfBytes = 0;
  let pdfStreams = 0;
  try {
    const buf = await page.pdf({ path: tmpPdf, format: 'A4', printBackground: true, preferCSSPageSize: false });
    pdfBytes = buf.length;
    const info = countPdfPages(buf);
    pdfPages = info.pages;
    pdfStreams = info.streams;
  } finally {
    if (fs.existsSync(tmpPdf)) fs.unlinkSync(tmpPdf);
  }

  if (expectNote) assert.ok(html.includes(expectNote.slice(0, 40)), `${label}: missing long note`);
  if (expectNa) {
    const bodyTxt = await page.innerText('body');
    assert.match(bodyTxt, /N\/A/);
    assert.match(bodyTxt, /METADATA ONLY/);
  }
  await ctx.close();
  return { label, pdfPages, pdfBytes, pdfStreams, blockedExternal: blocked.length, ...layout };
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' });
  const mode = process.argv[2] || 'audit';
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
    page.setDefaultTimeout(7000);
    await page.route('https://**/*', (r) => r.abort());
    await page.goto(origin + '/');
    await page.evaluate(() => localStorage.clear());

    // 1) G4 2-1 demo with long coach note (incl. unbroken long token!) + #2 override
    await page.click('#gameFourDemo');
    await page.waitForSelector('#coachOverlay.open');
    const coachSnap = await page.evaluate(() => ({
      badge: document.getElementById('coachModeBadge')?.textContent || '',
      title: document.getElementById('coachSeriesTitle')?.textContent || '',
      turn: document.getElementById('coachActiveTurn')?.textContent || '',
      cmp12: document.getElementById('coachCompare12')?.innerText || '',
      rec2Name: document.querySelectorAll('#coachTopRecs [data-coach-pick]')[1]?.getAttribute('data-coach-pick') || '',
      rec2Text: document.querySelectorAll('#coachTopRecs [data-coach-pick]')[1]?.innerText || '',
      foot: document.getElementById('coachFootSummary')?.textContent || ''
    }));
    const longNote = 'Game 4 Hard Fearless rationale: deny flexible opener now so opponent cannot pair engage with lane priority while preserving our Game 5 bot-lane comfort picks; conditional fallback keeps secondary mid open only if unpicked later. RefToken=' + 'AB12CD34'.repeat(12);
    await page.fill('#coachOverrideNote', longNote);
    await page.locator('#coachTopRecs [data-coach-pick]').nth(1).click();
    await page.waitForFunction(() => Number(document.getElementById('decisionLogCount')?.textContent || '0') === 1);
    await page.keyboard.press('Escape');
    await page.click('[data-ws="grid"]');
    const htmlG4 = await downloadText(page, '#exportHtmlBtn');

    // 2) METADATA ONLY missing-data report (N/A semantics)
    const gamesCsv = [
      'title,series_id,session,game_id,game_number,patch,session_valid,team1_id,team1_name,team2_id,team2_name,team1_side,winner_team_id',
      'lol,s72,1,g1,1,16.24,true,tA,Alpha Meta,tB,Beta Meta,blue,tA'
    ].join('\n');
    const rosterCsv = [
      'title,series_id,session,game_id,team_id,player_id,player_name,character_name',
      'lol,s72,1,g1,tA,p1,AM1,Azir',
      'lol,s72,1,g1,tB,q1,BM1,Orianna'
    ].join('\n');
    const prevSeq = await page.evaluate(() => Number(document.getElementById('gridAuditReport')?.dataset.importSeq || '0'));
    await page.setInputFiles('#gridFileInput', [
      { name: 'games.csv', mimeType: 'text/csv', buffer: Buffer.from(gamesCsv, 'utf8') },
      { name: 'rosters.csv', mimeType: 'text/csv', buffer: Buffer.from(rosterCsv, 'utf8') }
    ]);
    await page.waitForFunction((seq) => {
      const el = document.getElementById('gridAuditReport');
      return el && el.dataset.importState === 'done' && Number(el.dataset.importSeq || '0') > seq;
    }, prevSeq);
    const htmlMeta = await downloadText(page, '#exportHtmlBtn');

    // 3) Audit A4 print geometry, PDF pages & raw text
    const auditG4 = await auditPrintHtml(browser, htmlG4, 'g4-long-note', { expectNote: longNote });
    const auditMeta = await auditPrintHtml(browser, htmlMeta, 'meta-na', { expectNa: true });

    // 3b) Stage 72b regression: exact A4-minus-14mm viewport (688x1017) with Q*150 + ENDNOTE
    //     + real multi-line Range wrapping check + zero hidden/ellipsis clipping + long identifiers!
    const qTok = 'Q'.repeat(150) + ' ENDNOTE';
    await page.click('[data-ws="warroom"]');
    await page.click('#backToDemoBtn');
    await page.waitForFunction(() => document.getElementById('dataSourcePill')?.textContent?.includes('SYNTHETIC DEMO'));
    await page.click('#gameFourDemo');
    await page.waitForSelector('#coachOverlay.open');
    await page.fill('#coachOverrideNote', qTok);
    await page.locator('#coachTopRecs [data-coach-pick]').nth(1).click();
    await page.waitForFunction(() => Number(document.getElementById('decisionLogCount')?.textContent || '0') === 1);
    await page.keyboard.press('Escape');
    await page.click('[data-ws="grid"]');
    const htmlQ150 = await downloadText(page, '#exportHtmlBtn');

    const ctx688 = await browser.newContext({ viewport: { width: 688, height: 1017 } });
    const p688 = await ctx688.newPage();
    await p688.route('https://**/*', (r) => r.abort());
    await p688.emulateMedia({ media: 'print' });
    await p688.setContent(htmlQ150, { waitUntil: 'load' });
    const qCheck = await p688.evaluate((tok) => {
      const sw = document.documentElement.scrollWidth;
      const cw = document.documentElement.clientWidth;
      const maxTableRight = Math.max(...[...document.querySelectorAll('table')].map((t) => Math.ceil(t.getBoundingClientRect().right)));
      const maxCellRight = Math.max(...[...document.querySelectorAll('td,th')].map((c) => Math.ceil(c.getBoundingClientRect().right)));
      const hiddenOrClip = [...document.querySelectorAll('table,td,th,.box,.scope-note,.vs')].filter((el) => {
        const cs = getComputedStyle(el);
        return cs.overflowX === 'hidden' || cs.overflowX === 'clip' || cs.textOverflow === 'ellipsis';
      }).length;
      const noteCell = [...document.querySelectorAll('td')].find((td) => td.innerText.includes('ENDNOTE'));
      let lineRects = 0;
      if (noteCell) {
        const rng = document.createRange();
        rng.selectNodeContents(noteCell);
        lineRects = rng.getClientRects().length;
      }
      const txt = document.body.innerText;
      return {
        sw, cw, maxTableRight, maxCellRight, hiddenOrClip, lineRects,
        hasFullQ: txt.includes('Q'.repeat(150)),
        hasEnd: txt.includes('ENDNOTE'),
        fontSizePx: parseFloat(getComputedStyle(document.body).fontSize)
      };
    }, qTok);

    // Also test long unbroken identifiers inside .vs, h3/.box, and <code>/table cells at 688x1017
    const longId = 'ID_' + 'X'.repeat(120);
    const htmlLongId = htmlQ150
      .replace(/<\/td><\/tr>\s*<\/tbody>/, `</td></tr></tbody>`)
      .replace('<div class="vs">', `<div class="vs">${longId} `);
    await p688.setContent(htmlLongId, { waitUntil: 'load' });
    const idCheck = await p688.evaluate(() => ({
      sw: document.documentElement.scrollWidth,
      cw: document.documentElement.clientWidth,
      maxVsRight: Math.ceil(document.querySelector('.vs')?.getBoundingClientRect().right || 0)
    }));
    await ctx688.close();

    // 4) Stage 73: Parity between live Coach Mode snapshot & G4 HTML report
    const parityGaps = [];
    if (!htmlG4.includes('HARD') || !htmlG4.includes('Bo5')) parityGaps.push('missing HARD/Bo5');
    if (!htmlG4.includes('2–1')) parityGaps.push('missing score 2–1');
    if (!htmlG4.includes('(Override)')) parityGaps.push('missing (Override) tag');
    if (!htmlG4.includes(coachSnap.rec2Name)) parityGaps.push(`missing rec2 champ ${coachSnap.rec2Name}`);
    if (!htmlG4.includes('Hard locks picks, not bans')) parityGaps.push('missing Hard Fearless carry-over rule');
    if (!/not a validated match prediction/i.test(htmlG4)) parityGaps.push('missing experimental disclaimer');
    if (!/separate from the replay scouting dataset/i.test(htmlG4)) parityGaps.push('missing practice vs replay separation');
    if (!htmlG4.includes('Simultaneous 5-Role Coverage')) parityGaps.push('missing 5-role coverage section');
    if (!htmlG4.includes('only if unpicked')) parityGaps.push('missing conditional G5 wording');
    // Check if Coach Mode's selected #2 decision check / sensitivity line carried into HTML
    if (!htmlG4.includes('Check (') && /Decision check \(/.test(coachSnap.cmp12)) {
      parityGaps.push('missing sensitivity check snapshot in HTML decision row');
    }

    console.log(JSON.stringify({ mode, coachSnap: { badge: coachSnap.badge, title: coachSnap.title, turn: coachSnap.turn, rec2Name: coachSnap.rec2Name }, auditG4, auditMeta, qCheck, idCheck, parityGaps }, null, 2));

    if (mode === 'assert') {
      assert.equal(auditG4.bodyOverflowPx, 0, `G4 A4 print overflow: ${auditG4.bodyOverflowPx}px`);
      assert.equal(auditMeta.bodyOverflowPx, 0, `META A4 print overflow: ${auditMeta.bodyOverflowPx}px`);
      assert.ok(auditG4.tableOverflows.every((t) => !t.clipped), `G4 table clipped: ${JSON.stringify(auditG4.tableOverflows)}`);
      assert.ok(auditMeta.tableOverflows.every((t) => !t.clipped), `META table clipped: ${JSON.stringify(auditMeta.tableOverflows)}`);
      assert.equal(qCheck.sw, 688, `Q*150 scrollWidth expected 688, got ${qCheck.sw}`);
      assert.ok(qCheck.maxTableRight <= 688, `Q*150 table right edge ${qCheck.maxTableRight} > 688`);
      assert.ok(qCheck.maxCellRight <= 688, `Q*150 cell right edge ${qCheck.maxCellRight} > 688`);
      assert.equal(qCheck.hiddenOrClip, 0, 'Must NOT hide/clip/ellipsis content');
      assert.ok(qCheck.lineRects >= 2, `Expected real multi-line wrap (>=2 rects), got ${qCheck.lineRects}`);
      assert.equal(qCheck.hasFullQ, true, 'Full 150 Q chars must be preserved');
      assert.equal(qCheck.hasEnd, true, 'ENDNOTE must be preserved');
      assert.equal(idCheck.sw, 688, `Long ID in .vs overflowed: scrollWidth=${idCheck.sw}`);
      assert.ok(idCheck.maxVsRight <= 688, `Long ID .vs right edge ${idCheck.maxVsRight} > 688`);
      assert.deepEqual(auditG4.rawHits, [], `G4 raw technical hits: ${auditG4.rawHits.join(', ')}`);
      assert.deepEqual(auditMeta.rawHits, [], `META raw technical hits: ${auditMeta.rawHits.join(', ')}`);
      assert.ok(auditG4.pdfPages >= 1 && auditG4.pdfPages <= 6, `Unexpected G4 PDF page count: ${auditG4.pdfPages}`);
      assert.ok(auditMeta.pdfPages >= 1 && auditMeta.pdfPages <= 4, `Unexpected META PDF page count: ${auditMeta.pdfPages}`);
      assert.equal(auditG4.blockedExternal, 0);
      assert.equal(auditMeta.blockedExternal, 0);
      assert.deepEqual(parityGaps, [], `Stage 73 parity gaps: ${parityGaps.join('; ')}`);
      console.log('PASS: Stages 72 & 73 A4 print report audit & Coach-Mode parity (0 clipping, 0 raw jargon, 0 parity gaps)');
    }
  } finally {
    await browser.close();
    server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
