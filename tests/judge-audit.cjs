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
    const outbound = [];
    const page = await browser.newPage({ viewport: { width: 1366, height: 840 } });
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('response', (r) => {
      if (r.url().startsWith(origin) && r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
    });
    // Intercept and block EVERY non-origin request (even ddragon!)
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      outbound.push(url);
      return route.abort();
    });

    // 1. Clean-room judge load + fresh benchmark capture (zero external CDN traffic)
    await page.goto(origin + '/');
    const bench = await page.evaluate(() => window.__nexusforgeBench(15));
    console.log('JUDGE BENCH:', JSON.stringify(bench));
    assert.ok(bench.datasetInit.medianMs < 500);
    assert.ok(bench.lookaheadBeam.medianMs < 500);
    assert.ok(bench.mc2000MainThread.medianMs < 1000);

    // 2. Shared #draft= hash restore carrying completed Game 1 (Hard Fearless -> 10 locked picks)
    const [realBlueId, realRedId] = await page.locator('#teamASelect option').evaluateAll((els) => els.slice(0, 2).map((e) => e.value));
    const g1Hash = await page.evaluate(async ([bId, rId]) => {
      const { createDraftSeries, applyDraftAction, lockGameAndAdvance } = await import('./src/engines/fearless-engine.js');
      const { encodeDraftHash } = await import('./src/engines/share-state.js');
      const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: bId, redTeamId: rId });
      const seq = ['Kennen','Trundle','Camille','Nocturne','Nidalee','LeeSin','KSante','Rumble','Sejuani','Maokai','Azir','Orianna','Gwen','Ornn','Jayce','Aatrox','Varus','Jinx','Rell','Nautilus'];
      seq.forEach((c) => applyDraftAction(s, c));
      lockGameAndAdvance(s, 'blue');
      return encodeDraftHash(s);
    }, [realBlueId, realRedId]);
    await page.goto('about:blank');
    await page.goto(origin + '/' + g1Hash);
    await page.waitForSelector('#ws-draft.active');
    const lockTxt = await page.innerText('#fearlessLockoutStrip');
    assert.match(lockTxt, /FEARLESS LOCKED \(10\)/, 'Shared G2 hash must restore 10 locked picks');
    const azirDisabled = await page.locator('#champGrid .champ-tile[data-champ="Azir"]').evaluate((el) => el.classList.contains('disabled') && el.classList.contains('fearless-locked'));
    assert.equal(azirDisabled, true, 'Azir must be disabled & fearless-locked after restoring G2 hash');

    // Also confirm forged A/A hash is ignored cleanly!
    const badAaHash = await page.evaluate(async ([bId, rId]) => {
      const { createDraftSeries } = await import('./src/engines/fearless-engine.js');
      const { encodeDraftHash } = await import('./src/engines/share-state.js');
      const s = createDraftSeries({ mode: 'hard', bestOf: 5, blueTeamId: bId, redTeamId: rId });
      s.gameNumber = 2;
      s.completedGames = [{ gameNumber: 1, blueTeamId: bId, redTeamId: bId, blueBans: [], redBans: [], bluePicks: [], redPicks: [], winnerSide: 'blue' }];
      return encodeDraftHash(s);
    }, [realBlueId, realRedId]);
    await page.goto('about:blank');
    await page.goto(origin + '/' + badAaHash);
    await page.waitForSelector('#ws-warroom.active', { timeout: 5000 }); // Invalid hash ignored, stays on default warroom

    // 3. Zero vs N/A check on metadata CSV + zero localStorage persistence under protected mode
    await page.evaluate(() => localStorage.clear());
    await page.click('[data-ws=grid]');
    const csv = (name, body) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(body) });
    await page.setInputFiles('#gridFileInput', [
      csv('games.csv', 'title,series_id,session,game_id,session_valid,team1_id,team2_id,team1_name,team2_name,team1_side,team2_side,winner_team_id\nlol,0001,1,01,true,tA,tB,TeamZero,TeamOne,blue,red,tB\n'),
      csv('rosters.csv', 'title,series_id,session,game_id,team_id,player_id,player_name,character_name\nlol,0001,1,01,tA,p1,P1,Azir\nlol,0001,1,01,tB,p2,P2,Ahri\n')
    ]);
    await page.waitForFunction(() => document.querySelector('#dataSourcePill').textContent.includes('METADATA'));
    await page.click('[data-ws=warroom]');
    const kpiTxt = await page.innerText('#heroKpis');
    assert.match(kpiTxt, /0%/, 'Real 0/1 decided win rate MUST render as 0%, not N/A');
    assert.match(kpiTxt, /N\/A/, 'Missing event telemetry (GD@15/Baron) MUST render as N/A, not 0');
    assert.equal(await page.evaluate(() => localStorage.length), 0, 'Protected CSV import must write ZERO localStorage keys');

    // 4. Synthetic .jsonl.zst single-segment frame import (offline fzstd) + zero outbound calls
    const zstBuf = await page.evaluate(async () => {
      const payload = [
        JSON.stringify({ id: 'e1', seriesId: 's9', sequenceNumber: 1, occurredAt: '2026-06-01T10:00:00Z', events: [{ type: 'grid-started-feed', includesFullState: true, seriesState: { valid: true, games: [{ id: 'g1', sequenceNumber: 1, finished: true, teams: [{ id: 't1', name: 'BlueCo', side: 'blue', won: true, players: [{ id: 'p1', name: 'Mid', character: { name: 'Azir' } }] }, { id: 't2', name: 'RedCo', side: 'red', won: false, players: [{ id: 'p2', name: 'Mid2', character: { name: 'Ahri' } }] }] }] } }] }),
        JSON.stringify({ id: 'e2', seriesId: 's9', sequenceNumber: 2, occurredAt: '2026-06-01T10:05:00Z', events: [{ type: 'player-completed-slayMountainDrake', actor: { state: { name: 'Mid', side: 'blue', game: { position: { x: 9800, y: 4400 } } } }, seriesStateDelta: { games: [{ id: 'g1' }] } }] })
      ].join('\n');
      const data = new TextEncoder().encode(payload);
      // Use dynamic fzstd raw block limit: single-segment raw block header supports up to 2^21 bytes
      const len = data.length;
      const bh = 1 + 8 * len; // Last_Block=1, Block_Type=Raw(0), Block_Size=len
      const hdr = len < 256
        ? Uint8Array.of(40, 181, 47, 253, 32, len, bh & 0xff, (bh >> 8) & 0xff, (bh >> 16) & 0xff)
        : Uint8Array.of(40, 181, 47, 253, 96, (len - 256) & 0xff, ((len - 256) >> 8) & 0xff, bh & 0xff, (bh >> 8) & 0xff, (bh >> 16) & 0xff);
      return [...hdr, ...data];
    });
    const outBeforeImport = outbound.length;
    await page.click('[data-ws=grid]');
    await page.setInputFiles('#gridFileInput', [{ name: 'synthetic.jsonl.zst', mimeType: 'application/octet-stream', buffer: Buffer.from(zstBuf) }]);
    await page.waitForFunction(() => document.querySelector('#gridAuditReport').textContent.includes('Streamed') || document.querySelector('#gridAuditReport').textContent.includes('LOCAL GRID DATA'));
    assert.match(await page.innerText('#dataSourcePill'), /LOCAL GRID DATA/);
    assert.equal(outbound.length, outBeforeImport, 'Protected ZST import must attempt ZERO outbound requests');
    assert.equal(await page.evaluate(() => localStorage.length), 0, 'Protected ZST import must write ZERO localStorage keys');

    // 5. All-invalid JSONL keeps previous dataset active cleanly
    await page.setInputFiles('#gridFileInput', [{ name: 'invalid.jsonl', mimeType: 'text/plain', buffer: Buffer.from('{"id":"x1","sequenceNumber":1,"events":[{"type":"series-ended-game","includesFullState":true,"seriesState":{"valid":false,"games":[]}}]}\n') }]);
    await page.waitForFunction(() => document.querySelector('#gridAuditReport').textContent.includes('previous dataset kept active'));
    assert.match(await page.innerText('#dataSourcePill'), /LOCAL GRID DATA/);

    // Verify outbound requests: ONLY ddragon was attempted on boot (blocked cleanly by route guard); ZERO requests triggered by imports!
    const nonDdragon = outbound.filter((u) => !u.includes('ddragon.leagueoflegends.com'));
    assert.deepEqual(nonDdragon, [], `Unexpected non-DataDragon outbound requests: ${JSON.stringify(nonDdragon)}`);
    assert.deepEqual(errors, [], `Errors: ${JSON.stringify(errors)}`);
    console.log(`PASS judge-audit.cjs: zero-net bench, #draft= G2 locks & A/A rejection, 0% vs N/A, zero protected localStorage, offline ZST, invalid JSONL kept prior dataset, 0 non-DDragon requests (blocked=${outbound.length})`);
  } finally {
    await browser.close();
    server.close();
  }
})();
