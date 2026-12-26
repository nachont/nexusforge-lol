import assert from 'node:assert/strict';
import { generateCoachingBrief } from '../src/engines/byok-coach.js';
import { streamZstJsonl } from '../src/engines/grid-zstd.js';
let calls = 0;
globalThis.fetch = async () => { calls++; throw Error('unexpected request'); };
Object.defineProperty(globalThis, 'localStorage', {value:{getItem:()=>JSON.stringify({baseUrl:'https://example.invalid',apiKey:'fixture',model:'test'})}});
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
