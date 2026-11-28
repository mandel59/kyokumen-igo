// Fix the new model identity, then run its pilot and the same independent decision.
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
const [studyFile, modelPath, pilotPath, output, jobs='3']=process.argv.slice(2);
assert.ok(Number.isInteger(Number(jobs)) && Number(jobs)>=1 && Number(jobs)<=16);
assert.ok(output,'Pass study JSON, model directory, pilot directory and independent output directory');
const read=file=>JSON.parse(fs.readFileSync(file));
const study=read(studyFile),plan=read(study.evaluationReference);
assert.equal(plan.baseline.sha256,study.baseModel);
assert.equal(plan.baseline.path,study.baseline);
for (const seed of [...plan.boards.map(name=>study.pilotSeeds[name]),study.independentFirstSeed]) {
  assert.ok(Number.isSafeInteger(seed) && seed>0 && seed<=0xffffffff);
}
plan.base=study.base;
plan.variants=study.variants;
plan.candidate={path:modelPath,sha256:read(join(modelPath,'manifest.json')).sha256};
assert.notEqual(plan.candidate.sha256,plan.baseline.sha256);
plan.pilot=pilotPath;
plan.independent.firstSeed=study.independentFirstSeed;
fs.mkdirSync(pilotPath,{recursive:true});
const planFile=join(pilotPath,'evaluation.json');
if(fs.existsSync(planFile))assert.deepEqual(read(planFile),plan);
else fs.writeFileSync(planFile,JSON.stringify(plan,null,2)+'\n',{flag:'wx'});
const execute=promisify(execFile);
async function runPilot(name) {
  const dest=join(pilotPath,name+'.json'),seed=study.pilotSeeds[name];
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
}
// Bound CPU usage for the pilot and confirmation alike.
for(let i=0;i<plan.boards.length;i+=Number(jobs)) {
  await Promise.all(plan.boards.slice(i,i+Number(jobs)).map(runPilot));
}
const child=spawn(process.execPath,['tools/ai-gnn/evaluate-candidate.mjs',planFile,output,jobs],{stdio:'inherit'});
const code=await new Promise((ok,fail)=>{child.once('error',fail); child.once('exit',ok);});
assert.equal(code,0);
