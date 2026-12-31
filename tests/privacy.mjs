import assert from 'node:assert/strict';
import { generateCoachingBrief, isAllowedByokUrl } from '../src/engines/byok-coach.js';
import { streamZstJsonl } from '../src/engines/grid-zstd.js';
let calls = 0;
globalThis.fetch = async () => { calls++; throw Error('unexpected request'); };
Object.defineProperty(globalThis, 'localStorage', {configurable:true,value:{getItem:()=>JSON.stringify({baseUrl:'https://example.invalid',apiKey:'fixture',model:'test'})}});
for(const protectedData of [true, undefined, null]) {
  const team = {name:'Synthetic',tag:'S'}, metrics={avgGd15:null,baronConvPct:null};
  const result=await generateCoachingBrief({teamA:team,teamB:team,metricsA:metrics,metricsB:metrics,protectedData});
  assert.match(result.text,/N\/A/);
}
assert.equal(calls,0);
// Zstandard single-segment frame containing one raw block.
const data=new TextEncoder().encode('{"id":"001"}\n{"id":"002"}');
const file=new Blob([Uint8Array.of(40,181,47,253,32,data.length,1+8*data.length,0,0),data]);
const ids=[];
await streamZstJsonl(file,line=>ids.push(JSON.parse(line).id));
assert.deepEqual(ids,['001','002']);
await assert.rejects(streamZstJsonl(file,()=>{},{maxDecompressedBytes:5}),/limit/);
await assert.rejects(streamZstJsonl(file,()=>{},{signal:AbortSignal.abort()}),{name:'AbortError'});
console.log('PASS protected and unknown BYOK, offline Zstd, byte cap, abort');
import { parseGridMetaBundle } from '../src/engines/grid-parser.js';
const head='title,series_id,session,game_id,session_valid,team1_id,team2_id,winner_team_id\n';
const undecided='lol,01,1,07,true,a,b,\n';
const decided='lol,01,2,07,true,a,b,a\n';
assert.equal(parseGridMetaBundle({gamesCsv:head+undecided}).teams[0].winRate,null);
assert.equal(parseGridMetaBundle({gamesCsv:head+undecided+decided}).teams[0].winRate,100);
console.log('PASS missing winner excluded');

// Cycle 7: remote http:// BYOK rejected, maxLineBytes cap, CSV leading-space formula & HTML protected notice
import { exportScoutingCsv, exportWarRoomHtml, exportDraftJson } from '../src/engines/warroom-export.js';
Object.defineProperty(globalThis, 'localStorage', {configurable:true,value:{getItem:()=>JSON.stringify({baseUrl:'http://remote.example.invalid/v1',apiKey:'fixture',model:'test'})}});
const httpBrief = await generateCoachingBrief({teamA:{name:'A',tag:'A'},teamB:{name:'B',tag:'B'},metricsA:{avgGd15:null,baronConvPct:null},metricsB:{avgGd15:null,baronConvPct:null},protectedData:false});
assert.equal(calls, 0, 'Remote cleartext http:// BYOK must never send Authorization bearer token');
assert.equal(httpBrief.mode, 'deterministic');
assert.equal(httpBrief.blockedReason, 'insecure-url');
assert.equal(isAllowedByokUrl('https://user:pass@example.invalid/v1'), false);
assert.equal(isAllowedByokUrl('http://localhost:11434/v1'), true);
assert.equal(isAllowedByokUrl('https://api.example.invalid/v1'), true);
await assert.rejects(streamZstJsonl(file, ()=>{}, { maxLineBytes: 8 }), /line limit/);
await assert.rejects(streamZstJsonl(file, ()=>{}, { maxDecompressedBytes: 0 }), /positive/);
await assert.rejects(streamZstJsonl(file, ()=>{}, { maxLineBytes: -1 }), /positive/);
const mbData = new TextEncoder().encode('{"t":"ééééé"}'); // 13 UTF-16 chars, 18 UTF-8 bytes
const mbFile = new Blob([Uint8Array.of(40,181,47,253,32,mbData.length,1+8*mbData.length,0,0),mbData]);
await assert.rejects(streamZstJsonl(mbFile, ()=>{}, { maxLineBytes: 15 }), /line limit/);
const draftJsonProtected = JSON.parse(exportDraftJson({ mode: 'hard', bestOf: 5, blueTeamId: 'A', redTeamId: 'B', gameNumber: 1, completedGames: [], current: {} }, { name: 'A' }, { name: 'B' }, [], 'LOCAL GRID DATA'));
assert.equal(draftJsonProtected.protected_local_data, true);
assert.equal(draftJsonProtected.dataset_mode, 'LOCAL GRID DATA');
const csvWithPick = exportScoutingCsv('  =CMD()', { topPicks: [{ name: '\n+SUM(1)', role: 'MID', games: 1, winRate: 100, adjWinRate: 54.5, effectiveN: 1, confidence: 'Very Low', kda: 3, cspm: 8, bansAgainst: 0, flexScore: 5 }] });
assert.ok(csvWithPick.includes('"\'  =CMD()"'), `Expected leading-space formula neutralized: ${csvWithPick}`);
assert.ok(csvWithPick.includes('"\'\n+SUM(1)"'), `Expected leading-newline formula neutralized: ${csvWithPick}`);
const protHtml = exportWarRoomHtml({ teamA: { tag: 'A', name: 'A' }, teamB: { tag: 'B', name: 'B' }, metricsA: {}, metricsB: {}, mc: null, draftSeries: { mode: 'hard', bestOf: 5, completedGames: [] }, datasetMode: 'LOCAL GRID DATA' });
assert.ok(protHtml.includes('PROTECTED LOCAL DATA'), 'Protected HTML export must display local-only warning');
console.log('PASS cleartext/credentialed BYOK blocked, UTF-8 maxLineBytes + positive caps, draft JSON protected flag, CSV whitespace formula guard, protected HTML notice');
