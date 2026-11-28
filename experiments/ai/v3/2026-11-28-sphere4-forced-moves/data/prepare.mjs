import fs from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {createRandom} from '../../../../../tools/ai-gnn/selfplay-policy.mjs';
import {plan,read,storeResult,apply,restore,seedFor,player,topology} from './common.mjs';

const [group,dir,indexArg]=process.argv.slice(2);
fs.mkdirSync(dir,{recursive:true});
if(group==='archive'){
  const games=read(join(plan.archive,'games.json')).filter(g=>g.validation);
  const wide=read(join(plan.archive,'wide.json'));
  const roots=[0,1,2,3].flatMap(i=>read(join(plan.archive,'diagnostics-'+i+'.json')))
    .filter(r=>r.validation&&!r.certified&&r.shallowMove!==r.deepMove);
  const action=m=>m===160?-1:m;
  const sources=games.map(g=>{
    const id=g.spec.gameId,komi=g.spec.komi;
    const positions=roots.filter(r=>r.game===id).map(r=>{
      const w=wide.find(w=>w.game===id&&w.ply===r.ply);
      assert.equal(w.shallow,r.shallowMove);assert.equal(w.deep,r.deepMove);
      return {ply:r.ply,phase:r.phase,low:action(r.shallowMove),deep:action(r.deepMove),wide:w.certified?null:action(w.wide)};
    });
    return {id,komi,moves:g.moves,positions};
  });
  assert.equal(sources.length,4);
  assert.equal(sources.reduce((n,s)=>n+s.positions.length,0),33);
  storeResult(join(dir,'archive.json'),sources);
}else{
  assert.equal(group,'fresh');
  const i=Number(indexArg),seed=plan.freshSeeds[i];assert.ok(seed);
  const random=createRandom(seed),moves=[],game=restore(plan.freshKomi,[]);
  for(let j=0;j<plan.openingMoves;j++){
    const legal=Array.from(game.board.keys()).filter(m=>game.analyze(m).ok);
    const m=legal[Math.floor(random()*legal.length)];apply(game,m);moves.push(m);
  }
  const ai=await player();
  try{
    while(!game.ended){
      assert.ok(moves.length<20*topology.vertices.length);
      const {move}=await ai.move(game,seedFor('origin',seed,moves.length),plan.shallow);
      apply(game,move);moves.push(move);
    }
    const probes=[],positions=[];
    for(let phase=0;phase<3;phase++){
      const plies=moves.map((_,ply)=>ply).filter(p=>p>=plan.openingMoves&&Math.floor(3*p/moves.length)===phase);
      const count=Math.min(plies.length,plan.probeEachThird);
      const tested=[];
      for(let k=0;k<count;k++){
        const ply=plies[Math.floor((k+.5)*plies.length/count)];
        const state=restore(plan.freshKomi,moves.slice(0,ply)),s=seedFor('probe',seed,ply);
        const a=await ai.move(state,s,plan.shallow),b=await ai.move(state,s,plan.deep);
        const probe={ply,phase,low:a.move,deep:b.move,certified:a.certified||b.certified};
        probes.push(probe);
        if(!probe.certified&&a.move!==b.move)tested.push({index:k,probe});
      }
      tested.sort((a,b)=>Math.abs(a.index-(count-1)/2)-Math.abs(b.index-(count-1)/2)||a.index-b.index);
      if(tested.length){
        const {ply,low,deep}=tested[0].probe;
        const state=restore(plan.freshKomi,moves.slice(0,ply));
        const wide=await ai.move(state,seedFor('probe',seed,ply),plan.deep,'puct');
        positions.push({ply,phase,low,deep,wide:wide.certified?null:wide.move});
      }
    }
    storeResult(join(dir,'fresh-'+i+'.json'),{id:'fresh-'+seed,komi:plan.freshKomi,moves,probes,positions});
  }finally{await ai.dispose();}
}
