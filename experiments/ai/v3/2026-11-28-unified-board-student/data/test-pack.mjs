import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {createWeightPack} from './unpack.mjs';
import {plan,specialist,read,storeResult} from './common.mjs';
const [out]=process.argv.slice(2),p=join(out,'pack'),index=read(join(p,'index.json'));
const unpack=await createWeightPack(index,name=>fs.readFileSync(join(p,name)));
const verified={};
for(const board of plan.boards){
 const s=specialist(board);assert.equal(index.boards[board],s.hash);
 for(const kind of ['weights.f32','model.onnx','compact.onnx']){
  assert.deepEqual(Buffer.from(await unpack(board,kind)),fs.readFileSync(join(s.model,kind)));
 }
 verified[board]=s.hash;
}
storeResult(join(out,'pack-verification.json'),{verified,formats:['weights.f32','model.onnx','compact.onnx']});
console.log('27 byte-identical outputs on nine boards');
