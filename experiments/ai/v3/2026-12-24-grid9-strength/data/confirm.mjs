import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {measure} from '../../2026-11-28-all-board-continuation/data/assessment.mjs';
import {plan as base} from '../../2026-11-28-all-board-continuation/data/common.mjs';
import {prior,opening,read,storeResult} from '../../2026-11-28-unified-board-student/data/common.mjs';

const plan=read(new URL('../plan.json',import.meta.url)),out=process.argv[2];
for(const key of ['gateSeed','bootstrapSeed','komi'])assert.equal(plan[key],base[key]);
assert.equal(plan.visits,base.student);
const model={model:join(plan.student,'student'),hash:plan.hash};
for(const [boardName,hash] of Object.entries(plan.opponents)){
 const root=join(out,boardName),training=join(prior,boardName);
 const excluded=new Set(read(join(plan.student,boardName,'gate.json')).openings);
 for(const stage of ['screen','confirm']){
  const file=join(training,stage+'.json');
  if(fs.existsSync(file))for(const key of read(file).openings)excluded.add(key);
 }
 for(let i=0;i<40;i++)excluded.add(opening(read(join(training,'games',i+'.json')).moves));
 // Pin the original opponent even if the application routes change.
 const source=boardName==='torus9'?'dist/models/v3':'dist/models/v3/plane';
 const local=join(root,'opponent');
 const manifest=JSON.parse(execFileSync('git',['show',plan.base+':'+source+'/manifest.json']));
 assert.equal(hash,manifest.sha256);
 fs.mkdirSync(local,{recursive:true});
 for(const key of ['modelRoutes','boardModelRoutes','weightPack'])delete manifest[key];
 storeResult(join(local,'manifest.json'),manifest);
 for(const name of [manifest.model,manifest.compact.model])fs.copyFileSync(join(source,name),join(local,name));
 const {stats,openings}=await measure({model,opponent:{model:local,hash},root,boardName,stage:plan.stage,pairs:plan.pairs,excluded});
 assert.equal(stats.games,2*plan.pairs);assert.equal(stats.capped,0);
 const scores=stats.boards[0].pairScores;
 const wins=scores.filter(x=>x===1).length,losses=scores.filter(x=>x===0).length,n=wins+losses;
 let term=2**-n,p=0;
 for(let i=0;i<=n;i++){if(i>=wins)p+=term;term*=(n-i)/(i+1);}
 const accepted=stats.pairedBootstrap.interval95[0]>.5&&p<=.025;
 const chunks=Array.from({length:plan.pairs/base.pairsPerChunk},(_,i)=>{
  const file=join(root,'matches',plan.stage,i+'.json.gz');
  return JSON.stringify(JSON.parse(gunzipSync(fs.readFileSync(file))));
 });
 fs.writeFileSync(join(root,'matches.jsonl.gz'),gzipSync(chunks.join('\n')+'\n',{level:9}));
 storeResult(join(root,'summary.json'),{candidate:model.hash,opponent:hash,stats,openings,sweeps:{wins,losses,p},accepted});
 console.log(boardName,stats.wins,stats.losses,stats.pairedBootstrap.interval95,p,accepted);
}
