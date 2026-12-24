// Repack the five active networks, retaining the raw legacy plane fallback.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {gzipSync} from 'node:zlib';
import {join} from 'node:path';
import {createWeightPack} from '../../../../../dist/ai-v3-pack.js';

const read=p=>JSON.parse(fs.readFileSync(p));
const sha=b=>createHash('sha256').update(b).digest('hex');
const plan=read(new URL('../plan.json',import.meta.url));
const [results,out]=process.argv.slice(2);
const root='dist/models/v3',previous=join(plan.student,'pack'),student=join(plan.student,'student');
const index=read(join(previous,'index.json')),model=read(join(student,'manifest.json'));
assert.equal(model.sha256,plan.hash);
const base=fs.readFileSync(join(root,'weights.f32')),weights=fs.readFileSync(join(student,'weights.f32'));
assert.equal(sha(base),index.models[index.baseModel].weightsHash);
assert.equal(sha(weights),model.webgpu.sha256);
assert.equal(base.length,weights.length);
const planes=Buffer.alloc(base.length);
for(let i=0;i<base.length;i++)planes[(i%4)*(base.length/4)+Math.floor(i/4)]=base[i]^weights[i];
const packed=plan.hash.slice(0,16)+'.gz',delta=gzipSync(planes,{level:9});
const graphs=structuredClone(index.models[index.baseModel].graphs);
graphs['model.onnx'].hash=plan.hash;
graphs['compact.onnx'].hash=model.compact.sha256;
index.models[plan.hash]={packed,weightsHash:sha(weights),graphs};
for(const [board,opponent] of Object.entries(plan.opponents)){
 const result=read(join(results,board,'summary.json'));
 assert.equal(result.candidate,plan.hash);assert.equal(result.opponent,opponent);
 assert.equal(result.accepted,true);assert.equal(index.boards[board],opponent);
 index.boards[board]=plan.hash;
}
const active=new Set(Object.values(index.boards));
for(const hash in index.models)if(!active.has(hash))delete index.models[hash];
const bytes=Buffer.from(JSON.stringify(index)),name='pack-'+sha(bytes).slice(0,16);
const pack=join(out,name);
fs.mkdirSync(pack,{recursive:true});
for(const file of ['KataGo-NN-LICENSE.txt',...Object.values(index.templates).map(t=>t.file),
 ...Object.values(index.models).map(m=>m.packed).filter(f=>f!==packed)]){
 fs.copyFileSync(join(previous,file),join(pack,file));
}
fs.writeFileSync(join(pack,packed),delta);
fs.writeFileSync(join(pack,'index.json'),bytes);
const unpack=await createWeightPack(index,file=>fs.readFileSync(join(pack,file)));
for(const format of ['weights.f32','model.onnx','compact.onnx']){
 assert.deepEqual(Buffer.from(await unpack(plan.hash,format)),fs.readFileSync(join(student,format)));
}
function save(directory,manifest){
 const folder=join(out,directory);fs.mkdirSync(folder,{recursive:true});
 fs.writeFileSync(join(folder,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
}
const bundle=read(join(root,'manifest.json'));
bundle.weightPack=name+'/index.json';
bundle.packageParameters=active.size*model.parameters;
const legacyPlane=read(join(root,'plane','manifest.json'));
delete legacyPlane.weightPack;
save('plane',legacyPlane);
for(const directory of ['sphere4','curves-next','plane-next']){
 const manifest=read(join(root,directory,'manifest.json'));
 save(directory,{...manifest,weightPack:'../'+bundle.weightPack});
}
bundle.sourceComponents.grid9={
 archive:'experiments/ai/v3/2026-11-28-unified-board-student',prefix:'data/results/student/',
 sha256:plan.hash,weightsSha256:model.weightsSha256
};
const common={};
for(const k of ['architecture','featureVersion','points','channels','globals','hidden','blocks','parameters',
 'model','sha256','status','trainPositions','webgpu','search','compact'])common[k]=model[k];
// The fixed graphs have different adjacency operators, but the same external
// parameter layout. Route them separately so the topology guard still applies.
for(const board of Object.keys(plan.opponents)){
 const plane=board==='plane9',descriptor=plane?legacyPlane.grid9:bundle.grid9;
 const file=join(root,plane?'plane':'',descriptor.model);
 assert.equal(sha(fs.readFileSync(file)),descriptor.sha256);
 save(board,{...common,teacherProvenance:bundle.teacherProvenance,accepted:true,acceptedBoards:[board],
  acceptance:{study:'experiments/ai/v3/2026-12-24-grid9-strength',visits:plan.visits},
  weightPack:'../'+bundle.weightPack,grid9:{...descriptor,sourceSha256:plan.hash,compactSha256:model.compact.sha256}});
 fs.copyFileSync(file,join(out,board,descriptor.model));
 bundle.boardModelRoutes[board]={manifest:board+'/manifest.json',sha256:plan.hash};
}
save('',bundle);
console.log(name,active.size,delta.length);
