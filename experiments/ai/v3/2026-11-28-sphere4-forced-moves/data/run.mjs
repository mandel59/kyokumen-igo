import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {plan} from './common.mjs';
const run=promisify(execFile);
const [step,out,jobsArg='6']=process.argv.slice(2),jobs=Number(jobsArg);
assert.ok(Number.isInteger(jobs)&&jobs>=1&&jobs<=16);
const here=fileURLToPath(new URL('.',import.meta.url)),sources=join(out,'sources');
async function workers(tasks,fn){
  let next=0,error;
  async function work(){
    while(!error&&next<tasks.length){
      const task=tasks[next++];
      try{await fn(task);}catch(e){error=e;}
    }
  }
  await Promise.all(Array.from({length:Math.min(tasks.length,jobs)},work));
  if(error)throw error;
}
const execute=(script,...args)=>run(process.execPath,[join(here,script),...args]);
if(step==='prepare'){
  await execute('prepare.mjs','archive',sources);
  await workers(plan.freshSeeds.map((_,i)=>i),async i=>{
    const dest=join(sources,'fresh-'+i+'.json');
    if(!fs.existsSync(dest))await execute('prepare.mjs','fresh',sources,String(i));
    console.log('Prepared new source game',i);
  });
}else{
  assert.ok(['archive','fresh','sampled','schedule'].includes(step));
  await workers(Array.from({length:plan.shards},(_,i)=>i),async i=>{
    if(step==='schedule')await execute('schedule.mjs',out,String(i));
    else await execute('rollout.mjs',step,out,String(i));
    console.log(step,'completed shard',i);
  });
  if(step==='schedule')await execute('schedule.mjs',out,'assess');
}
