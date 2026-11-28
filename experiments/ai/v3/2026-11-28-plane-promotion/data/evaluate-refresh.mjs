// Fix the new model identity, then run its pilot and the same independent decision.
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs';
import {join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
const data=relative('.',fileURLToPath(new URL('.',import.meta.url)));
const [modelPath, pilotPath, output]=process.argv.slice(2);
assert.ok(output);
const read=file=>JSON.parse(fs.readFileSync(file));
const plan=read(join(data,'../plan.json')), refresh=read(join(data,'refresh-plan.json'));
plan.candidate={path:modelPath,sha256:read(join(modelPath,'manifest.json')).sha256};
assert.notEqual(plan.candidate.sha256,plan.baseline.sha256);
plan.pilot=pilotPath;
plan.independent.firstSeed=refresh.independentFirstSeed;
fs.mkdirSync(pilotPath,{recursive:true});
const planFile=join(pilotPath,'evaluation.json');
if(fs.existsSync(planFile))assert.deepEqual(read(planFile),plan);
else fs.writeFileSync(planFile,JSON.stringify(plan,null,2)+'\n',{flag:'wx'});
const execute=promisify(execFile);
await Promise.all(plan.boards.map(async name=>{
  const dest=join(pilotPath,name+'.json'),seed=refresh.pilotSeeds[name];
  if(!fs.existsSync(dest)) {
    const tmp=dest+'.'+randomUUID()+'.partial';
    try{
      await execute(process.execPath,['tools/ai-gnn/match.mjs','--player','offline','--onnx-threads','1',
        '--a',modelPath,'--b',plan.baseline.path,'--board',name,'--pairs',String(plan.screen.pairsPerBoard),
        '--seed',String(seed),'--a-fpu',String(plan.fpu),'--b-fpu',String(plan.fpu),
        '--simulations',String(plan.visits),'--output',tmp]);
      try{fs.linkSync(tmp,dest);}catch(e){if(e.code!=='EEXIST')throw e;}
    }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
  }
  assert.equal(read(dest).seed,seed);
}));
const child=spawn(process.execPath,['tools/ai-gnn/evaluate-candidate.mjs',planFile,output,'7'],{stdio:'inherit'});
const code=await new Promise((ok,fail)=>{child.once('error',fail); child.once('exit',ok);});
assert.equal(code,0);
