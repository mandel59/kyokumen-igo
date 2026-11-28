import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {plan} from './common.mjs';

const [out,python,mode='all']=process.argv.slice(2);
assert.ok(out&&python&&['all','after-collection'].includes(mode));
const script=name=>fileURLToPath(new URL(name,import.meta.url));
function run(cmd,args){
  return new Promise((resolve,reject)=>{
    const child=spawn(cmd,args,{stdio:'inherit'});
    child.once('error',reject);
    child.once('exit',code=>code===0?resolve():reject(new Error(cmd+' exited '+code)));
  });
}
if(mode==='all')await run(process.execPath,[script('collect.mjs'),out]);
for(const board of plan.boards)await run(process.execPath,[script('audit.mjs'),out,board]);
for(const group of Object.keys(plan.groups)){
  await run(python,['-B',script('train.py'),out,group]);
  await run(process.execPath,['tools/ai-gnn/test-onnx.mjs',join(out,'models',group,'candidate')]);
}
for(const stage of ['screen','confirm'])await run(process.execPath,[script('gate.mjs'),out,stage]);
await run(process.execPath,[script('summarize.mjs'),out]);
