import assert from 'node:assert/strict';
import {join} from 'node:path';
import {measure,opening} from './assessment.mjs';
import {read,plan,incumbent,checkModel,storeResult} from './common.mjs';

const [out,stage]=process.argv.slice(2);
assert.ok(['low-budget','replication'].includes(stage));
const cfg=read(new URL(stage+'-plan.json',import.meta.url));
const {round,arm,visits,gateSeed}=cfg,root=join(out,'r'+round);
const dir=join(root,arm),model={model:dir,weights:join(dir,'weights.pt'),hash:read(join(dir,'manifest.json')).sha256};
const opponent=incumbent(out,1);checkModel(model);checkModel(opponent);
if(cfg.model)assert.equal(model.hash,cfg.model);
const excluded=new Set(read(join(root,'decision.json')).usedOpenings);
if(stage==='replication')for(const key of read(join(root,'low-budget.json')).openings)excluded.add(key);
for(let w=1;w<=round;w++)for(let i=0;i<plan.games;i++)excluded.add(opening(read(join(out,'r'+w,'games',i+'.json'))));
const result=await measure({model,opponent,root,arm,stage,start:0,end:cfg.chunks,round,excluded,visits,gateSeed});
const stats=result.stats,pairs=stats.boards[0].pairScores;
assert.equal(stats.games,2*cfg.chunks*plan.gatePairsPerChunk);
let decisive=0,sweeps=0;
for(const s of pairs)if(s===1||s===0){decisive++;sweeps+=s;}
// Under equal strength, each decisive (2-0 or 0-2) opening pair is equally likely to favour either side.
let mass=2**(-decisive),tail=0;
for(let k=0;k<=decisive;k++){
  if(k>=sweeps)tail+=mass;
  mass*= (decisive-k)/(k+1);
}
const passed=stats.capped===0&&stats.pairedBootstrap.interval95[0]>.5&&tail<=cfg.alpha;
storeResult(join(root,stage+'.json'),{visits,model,opponent,stats,decisive,sweeps,oneSidedP:tail,passed,openings:result.openings});
console.log(stage,'W/L',stats.wins,stats.losses,'interval',stats.pairedBootstrap?.interval95,'p',tail,'passed',passed);
