import fs from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {createRandom} from '../../../../../tools/ai-gnn/selfplay-policy.mjs';
import {read,plan,restore,apply,topology,seedFor,storeResult,player} from './common.mjs';

const [cohort,out,shardArg]=process.argv.slice(2),shard=Number(shardArg);
assert.ok(Number.isInteger(shard)&&shard>=0&&shard<plan.shards);
assert.ok(['archive','fresh','sampled'].includes(cohort));
const sensitivity=cohort==='sampled'?read(new URL('sampling-plan.json',import.meta.url)):null;
const budgets=sensitivity?[sensitivity.visits]:plan.continuations;
const seeds=sensitivity?sensitivity.replicateSeeds:plan.replicateSeeds;
const dir=join(out,'sources');
const sources=cohort==='archive'?read(join(dir,'archive.json')):
  plan.freshSeeds.map((_,i)=>read(join(dir,'fresh-'+i+'.json')));
const roots=sources.flatMap(source=>source.positions.map(root=>({source,root})));
const path=join(out,cohort);fs.mkdirSync(path,{recursive:true});
const ai=await player();
try{
  for(const [index,{source,root}] of roots.entries()){
    if(index%plan.shards!==shard)continue;
    const dest=join(path,source.id+'-'+root.ply+'.json');
    const prefix=source.moves.slice(0,root.ply),mover=restore(source.komi,prefix).turn;
    assert.notEqual(root.low,root.deep);
    const config={cohort,id:source.id,komi:source.komi,mover,...root};
    if(fs.existsSync(dest)){assert.deepEqual(read(dest).config,config);continue;}
    const trials=[];
    for(const visits of budgets)for(const replicate of seeds){
      const branches={};
      for(const label of ['low','deep']){
        const g=restore(source.komi,prefix),moves=[root[label]];
        apply(g,root[label]);
        while(!g.ended){
          assert.ok(root.ply+moves.length<20*topology.vertices.length);
          // Same random stream for the two branches at the same distance from the fork.
          const seed=seedFor('finish',replicate,source.id,root.ply,moves.length);
          const sampling=sensitivity&&moves.length<=sensitivity.sampledPliesAfterFork
            ?{random:createRandom(seedFor('sample',seed)),temperature:sensitivity.temperature}:null;
          const {move}=await ai.move(g,seed,visits,'halving',sampling);
          apply(g,move);moves.push(move);
        }
        const score=g.score(),margin=(score.black-score.white)*(mover===1?1:-1);
        branches[label]={moves,points:score.winner===0?.5:Number(score.winner===mover),margin};
      }
      trials.push({visits,replicate,branches});
    }
    storeResult(dest,{config,trials});
  }
}finally{await ai.dispose();}
