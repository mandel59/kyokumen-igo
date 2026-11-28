import assert from 'node:assert/strict';
import {join} from 'node:path';
import {read,storeResult} from '../../2026-11-28-sphere4-forced-moves/data/common.mjs';
import {createRandom} from '../../../../../tools/ai-gnn/selfplay-policy.mjs';
import {plan} from './player.mjs';
const [out,summaryFile]=process.argv.slice(2);
const matches=read(join(out,'matches.json')),forks=read(join(out,'fork-summary.json')),probe=read(join(out,'probe.json'));
const avg=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
// Both arms faced the same opponent on the same openings. Preserve this pairing in resampling.
const arms=matches.arms;
function contrast(left,right){
  const a=arms[left].stats.boards[0].pairScores,b=arms[right].stats.boards[0].pairScores;
  assert.equal(a.length,plan.screen.pairs);assert.equal(a.length,b.length);
  const differences=a.map((x,i)=>x-b[i]),rng=createRandom(plan.bootstrapSeed);
  const samples=[];
  for(let i=0;i<10000;i++)samples.push(avg(differences.map(()=>differences[Math.floor(rng()*a.length)])));
  samples.sort((a,b)=>a-b);
  return {left,right,mean:avg(differences),interval95:[samples[249],samples[9749]]};
}
const pilot=Object.fromEntries(Object.entries(arms).map(([name,arm])=>[name,{wins:arm.stats.wins,losses:arm.stats.losses,
  draws:arm.stats.draws,interval95:arm.stats.pairedBootstrap.interval95,meanVisits:arm.usage.visits/arm.usage.turns,
  injectedTurns:arm.usage.injected}]));
const fullGames=Object.values(arms).reduce((n,arm)=>n+arm.stats.completed,0)+(matches.confirmation?.stats.completed??0);
assert.equal(fullGames,3*plan.screen.pairs*2+(matches.selected?plan.confirm.pairs*2:0));
assert.equal(probe.positions,12);assert.equal(probe.raw.length,plan.probe.visits.length*2*probe.positions*plan.probe.replicates);
assert.equal(forks.roots,33);
storeResult(summaryFile,{model:plan.model,wasm:plan.wasm,fullGames,pilot,selected:matches.selected,confirmation:matches.confirmation,
  qualifiesForFollowup:matches.qualifies,pilotContrasts:[contrast('deep-noise','deep'),contrast('deep-noise','noise')],forks,
  measured:{cpu:probe.cpu,threads:probe.threads,positions:probe.positions,stats:probe.stats}});
