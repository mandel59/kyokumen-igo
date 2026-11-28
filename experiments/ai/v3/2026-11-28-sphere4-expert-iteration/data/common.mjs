import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
export {restore,apply,topology,storeResult,seedFor} from '../../2026-11-28-sphere4-forced-moves/data/common.mjs';
export const read=p=>JSON.parse(fs.readFileSync(p));
export const plan=read(new URL('../plan.json',import.meta.url));
export const digest=b=>createHash('sha256').update(b).digest('hex');
export const exec=promisify(execFile);
export function incumbent(out,round){
  if(round===1)return {model:plan.baseline,weights:join(plan.parent,'weights.pt'),hash:plan.baseModel};
  return read(join(out,'r'+(round-1),'decision.json')).champion;
}
export function checkModel(m){
  assert.equal(digest(fs.readFileSync(join(m.model,'model.onnx'))),m.hash);
  assert.equal(read(join(m.model,'manifest.json')).sha256,m.hash);
}
export function saveBytes(file,bytes){
  if(fs.existsSync(file)){assert.equal(digest(fs.readFileSync(file)),digest(bytes));return;}
  const tmp=file+'.'+randomUUID()+'.partial';
  try{fs.writeFileSync(tmp,bytes,{flag:'wx'});try{fs.linkSync(tmp,file);}catch(e){if(e.code!=='EEXIST')throw e;assert.equal(digest(fs.readFileSync(file)),digest(bytes));}}
  finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
export async function pool(items,fn){
  let next=0,error;
  async function worker(){while(!error&&next<items.length){const item=items[next++];try{await fn(item);}catch(e){error=e;}}}
  await Promise.all(Array.from({length:Math.min(plan.jobs,items.length)},worker));
  if(error)throw error;
}
