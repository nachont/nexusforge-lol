const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const root=process.cwd();
const server=http.createServer((req,res)=>{
 const file=new URL(req.url,'http://localhost').pathname.slice(1)||'index.html';
 const type={'.js':'text/javascript','.css':'text/css','.html':'text/html'}[path.extname(file)];
 if(!type||!path.resolve(file).startsWith(root+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return}
 res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});fs.createReadStream(file).pipe(res);
});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+server.address().port;
 const b=await chromium.launch({channel:process.env.CI ? undefined : 'chrome'});
 try{
 const p=await b.newPage({viewport:{width:1366,height:840}});
 p.setDefaultTimeout(6000);
 const errors=[];
 p.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
 p.on('response',r=>{if(r.url().startsWith(origin)&&r.status()>=400)errors.push(r.url())});
 await p.route('https://**/*',r=>r.abort());
 const tab=w=>p.click('[data-ws='+w+']'),click=id=>p.click('#'+id),read=id=>p.innerText('#'+id);
 await p.goto(origin+'/tests/runner.html');
 await p.waitForFunction(()=>window.__testSummary);
 const result=await p.evaluate(()=>window.__testSummary);
 console.log(result);assert.equal(result.passed,result.total);assert.ok(result.total>=57);
 await p.goto(origin);
 await tab('draft');assert(await p.isHidden('#leaveDemo'));assert(await p.isHidden('#gameWinner'));await click('autoStepBtn');
 const board=await p.innerHTML('#blueBans'),log=await read('decisionLogCount');
 await tab('warroom');await click('gameFourDemo');
 await p.waitForSelector('#coachOverlay.open');
 assert.match(await read('coachSeriesTitle'),/4\/5.*2–1/);
 assert.match(await read('coachFootSummary'),/locked: 30/);
 await p.waitForFunction(()=>document.querySelector('#coachClockVal').textContent==='00:29');
 await click('exitCoachBtn');await click('leaveDemo');
 assert.equal(await p.innerHTML('#blueBans'),board);
 assert.equal(await read('decisionLogCount'),log);
 console.log('PASS Game 4 timer, lockouts, log and board restore');
 await tab('warroom');await click('gameFourDemo');await click('exitCoachBtn');
 for(let i=0;i<20;i++)await click('autoStepBtn');
 assert(await p.isDisabled('#lockGameBtn'));
 await p.selectOption('#gameWinner','blue');await click('lockGameBtn');
 assert.match(await read('draftSubLabel'),/3–1/);
 assert(await p.isDisabled('#autoStepBtn'));
 await tab('stress');await p.waitForFunction(()=>document.querySelector('#mcCancelBtn').disabled);
 assert.match(await read('mcDisclaimerBanner'),/Series complete/);
 await tab('draft');await click('leaveDemo');
 await tab('stress');await p.selectOption('#mcIterations','10000');await click('runMcBtn');
 await p.waitForFunction(()=>{const n=parseInt(document.querySelector('#mcProgressPct').textContent);return n>0&&n<100});
 await p.locator('#mcCancelBtn').evaluate(btn=>btn.click());
 assert.equal(await read('mcProgressPct'),'Cancelled');
 await click('runMcBtn');await p.waitForFunction(()=>document.querySelector('#mcCancelBtn').disabled);
 assert.match(await read('mcKpis'),/10[.,]?000/);
 console.log('PASS closed series, in-progress cancellation, rerun');
 const outbound=[];
 await p.route('https://**/*',r=>{outbound.push(r.request().url());return r.abort()});
 await tab('grid');
 const csv=(name,body)=>({name,mimeType:'text/csv',buffer:Buffer.from(body)});
 await p.setInputFiles('#gridFileInput',[
  csv('games.csv','title,series_id,session,game_id,session_valid,team1_id,team2_id,team1_name,team2_name,team1_side,team2_side,winner_team_id\nlol,0001,1,02,true,01,02,Maple,Cedar,blue,red,\n'),
  csv('rosters.csv','title,series_id,session,game_id,team_id,player_id,player_name,character_name\nlol,0001,1,02,01,0001,Test,Kaisa\nlol,0001,1,02,02,0002,Test2,Ahri\n')
 ]);
 await p.waitForFunction(()=>document.querySelector('#dataSourcePill').textContent.includes('METADATA'));
 assert(await p.isDisabled('#saveByokBtn'));
 await tab('draft');assert(await p.isDisabled('#shareDraftBtn'));assert(await p.isDisabled('#saveSeriesBtn'));
 await tab('warroom');assert(await p.isHidden('#gameFourDemo'));
 assert.match(await read('heroKpis'),/N\/A/);
 for (const w of ['warroom','scouting','rift','draft','stress','grid']){
   await tab(w);
   const text=await p.innerText('#ws-'+w);
   assert.doesNotMatch(text,/NaN|undefined|null%|N\/A%/,'bad value in '+w+' '+text.match(/.{0,22}(?:NaN|undefined|null%|N\/A%).{0,22}/)?.[0]);
 }
 assert.deepEqual(outbound,[]);
 assert.deepEqual(errors,[]);
 console.log('PASS protected import, no outbound calls, N/A on all six tabs');
 }finally{await b.close()}
})().finally(()=>server.close());
