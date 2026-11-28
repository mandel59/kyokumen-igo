import assert from 'node:assert/strict';
import fs from 'node:fs';
import {dirname,join} from 'node:path';
import {read,digest} from '../../2026-11-28-all-board-continuation/data/common.mjs';
export {read,digest,apply,exec,pool,saveBytes,seedFor,storeResult,boardSpec,opening,previousOpenings} from '../../2026-11-28-all-board-continuation/data/common.mjs';
export const plan=read(new URL('../plan.json',import.meta.url)),prior=join(plan.previous,'data','results');
export const qualified=read(join(prior,'qualified.json')).boards;
export function specialist(board){
 const {weights,hash}=qualified[board];
 let model=dirname(weights);
 if(!fs.existsSync(join(model,'manifest.json')))model=board.startsWith('plane')?'dist/models/v3/plane':'dist/models/v3';
 assert.equal(digest(fs.readFileSync(join(model,'model.onnx'))),hash);
 return {model,hash};
}
