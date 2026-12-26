import assert from 'node:assert/strict';
import {CHAMPIONS} from '../src/data/champions.js';
import {createDraftSeries, applyDraftAction, lockGameAndAdvance, getLockedChampions, DRAFT_STEPS} from '../src/engines/fearless-engine.js';
import {swapSeriesSides, simulateFullBo5Script} from '../src/engines/bo5-planner.js';
import {buildSyntheticDataset} from '../src/data/synthetic-league.js';

function fill(s) {
  for (const _ of DRAFT_STEPS) assert.ok(CHAMPIONS.some(c=>applyDraftAction(s,c.id).ok));
}
const soft=createDraftSeries({mode:'soft'});
fill(soft);
const played=soft.current.bluePicks;
assert.ok(lockGameAndAdvance(soft,'red').ok);
swapSeriesSides(soft);
assert.deepEqual([...getLockedChampions(soft,'red')],played);
for (const bestOf of [1,3,5]) {
  const series=createDraftSeries({bestOf});
  const target=series.redTeamId;
  for(let i=0;i<=Math.floor(bestOf/2);i++){
    if(i) swapSeriesSides(series);
    fill(series);
    const original=structuredClone(series);
    assert.equal(lockGameAndAdvance(series).ok,false);
    assert.deepEqual(series,original);
    assert.ok(lockGameAndAdvance(series, series.redTeamId===target?'red':'blue').ok);
  }
  const closed=structuredClone(series);
  assert.equal(applyDraftAction(series,CHAMPIONS.at(-1).id).ok,false);
  assert.equal(lockGameAndAdvance(series,'blue').ok,false);
  assert.deepEqual(series,closed);
}
const [teamA,teamB]=buildSyntheticDataset().teams;
const script=simulateFullBo5Script({teamA,teamB});
assert.equal(script.completedGames.length,5);
assert.deepEqual(script.completedGames.map(g=>g[g.winnerSide+'TeamId']),[teamA.id,teamB.id,teamA.id,teamB.id,teamA.id]);
console.log('PASS side-aware locks, explicit results, Bo1/3/5 closure, legal 3–2 script');
