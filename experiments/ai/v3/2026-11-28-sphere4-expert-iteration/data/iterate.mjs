import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {plan,read,storeResult} from './common.mjs';
const [out,python]=process.argv.slice(2);
assert.ok(out&&python,'Usage: node iterate.mjs OUTPUT PYTHON');
const script=name=>fileURLToPath(new URL(name,import.meta.url));
function run(command,args){
  return new Promise((resolve,reject)=>{
    const child=spawn(command,args,{stdio:'inherit'});
    child.once('error',reject);
    child.once('exit',code=>code===0?resolve():reject(new Error(command+' exited '+code)));
  });
}
for(let w=1;w<=plan.rounds;w++){
  await run(process.execPath,[script('collect.mjs'),out,String(w)]);
  await run(process.execPath,[script('audit.mjs'),out,String(w)]);
  for(const arm of ['policy','joint']){
    await run(python,['-B',script('train.py'),out,String(w),arm]);
    await run(process.execPath,['tools/ai-gnn/test-onnx.mjs',join(out,'r'+w,arm)]);
  }
  await run(process.execPath,[script('gate.mjs'),out,String(w)]);
}
const last=read(join(out,'r'+plan.rounds,'decision.json'));
storeResult(join(out,'champion.json'),{board:plan.board,visits:plan.student,champion:last.champion,original:plan.baseModel});
