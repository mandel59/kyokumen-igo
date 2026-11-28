import test from 'node:test';
import assert from 'node:assert/strict';
import {createSphere5Runner} from '../../dist/ai-v3-sphere5.js';
import {adjacencyFor} from '../../dist/ai-v3-inference.js';
import {compactBoardInputs} from '../../dist/ai-v3-compact.js';
import {createTopology} from '../../dist/engine.js';

test('a pending sphere5 fetch neither delays evaluation nor prevents disposal',async()=>{
 const sha256='0'.repeat(64);
 const manifest={sha256,sphere5:{model:'sphere5.onnx',sourceSha256:sha256,sha256}};
 let signal;
 const runner=createSphere5Runner(manifest,(_descriptor,abortSignal)=>{
  signal=abortSignal;
  return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
 });
 const mask=new Float32Array(160);
 mask.fill(1,0,152);
 const input=compactBoardInputs({count:1,mask,x:new Float32Array(160*32),global_features:new Float32Array(8)},
  adjacencyFor(createTopology('sphere',5)),{});
 const feeds={x:{dims:[1,input.points,32]},mask:{data:input.mask},adjacency:{data:input.adjacency}};
 assert.equal(await runner.run(feeds,['policy','wdl']),undefined);
 assert.ok(signal && !signal.aborted);
 await runner.dispose();
 assert.equal(signal.aborted,true);
});
