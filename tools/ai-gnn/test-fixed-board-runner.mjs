import test from 'node:test';
import assert from 'node:assert/strict';
import {createTopology} from '../../dist/engine.js';
import {adjacencyFor} from '../../dist/ai-v3-inference.js';
import {compactBoardInputs} from '../../dist/ai-v3-compact.js';
import {createFixedBoardRunner} from '../../dist/ai-v3-fixed-board.js';

const sha='1'.repeat(64);
const descriptor=(kind,size)=>({kind,model:kind+size+'.onnx',sha256:sha,sourceSha256:sha});
function feedsFor(kind,size) {
 const topology=createTopology(kind,size);
 const mask=new Float32Array(160);
 mask.fill(1,0,topology.neighbors.length);
 const request={count:1,mask,x:new Float32Array(160*32),global_features:new Float32Array(8)};
 const compact=compactBoardInputs(request,adjacencyFor(topology),{});
 return {x:{dims:[1,compact.points,32]},mask:{data:compact.mask},adjacency:{data:compact.adjacency}};
}

test('equal-sized boards and partial masks cannot select the wrong weights',async()=>{
 const calls=[];
 const runner=createFixedBoardRunner({sha256:sha,grid11:descriptor('torus',11)},async model=>{
  calls.push(model.model);
  return {run:async()=>42,release:async()=>{}};
 });
 const plane=feedsFor('plane',11),torus=feedsFor('torus',11);
 const partial={...torus,mask:{data:torus.mask.data.slice()}};
 partial.mask.data[60]=0;
 assert.equal(await runner.run(plane,[]),undefined);
 assert.equal(await runner.run(partial,[]),undefined);
 assert.deepEqual(calls,[]);
 await runner.run(torus,[]);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(await runner.run(torus,[]),42);
 assert.equal(await runner.run(plane,[]),undefined);
 assert.deepEqual(calls,['torus11.onnx']);
 await runner.dispose();
});

test('preparation only opens the selected board once and never bypasses feed checks',async()=>{
 const calls=[];
 const runner=createFixedBoardRunner({sha256:sha,grid9:descriptor('plane',9)},async model=>{
  calls.push(model.model);
  return {run:async()=>9,release:async()=>{}};
 });
 runner.prepare('torus',9);runner.prepare('plane',7);
 assert.equal(calls.length,0);
 runner.prepare('plane',9);runner.prepare('plane',9);
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(calls,['plane9.onnx']);
 assert.equal(await runner.run(feedsFor('torus',9),[]),undefined);
 assert.equal(await runner.run(feedsFor('plane',9),[]),9);
 await runner.dispose();
});

test('an external-data graph requires its exact compact base, while standalone graphs still work',async()=>{
 const grid9={...descriptor('plane',9),compactSha256:sha};
 const open=async()=>({run:async()=>9,release:async()=>{}});
 assert.equal(createFixedBoardRunner({sha256:sha,grid9},open),null);
 assert.equal(createFixedBoardRunner({sha256:sha,grid9,compact:{sha256:'2'.repeat(64)}},open),null);
 const runner=createFixedBoardRunner({sha256:sha,grid9,compact:{sha256:sha}},open);
 const plane=feedsFor('plane',9);
 assert.equal(await runner.run(feedsFor('torus',9),[]),undefined);
 assert.equal(await runner.run(plane,[]),undefined);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(await runner.run(plane,[]),9);
 await runner.dispose();
 const standalone=createFixedBoardRunner({sha256:sha,grid11:descriptor('plane',11)},open);
 assert.ok(standalone);
 await standalone.dispose();
});

test('switching from a pending open retires it before another specialized session starts',async()=>{
 const started=[],released=[];
 let finish;
 const runner=createFixedBoardRunner({sha256:sha,sphere5:descriptor('sphere',5),grid11:descriptor('torus',11)},async(model,signal)=>{
  started.push({name:model.model,signal});
  if (model.model==='sphere5.onnx') await new Promise(resolve=>{finish=resolve;});
  return {run:async()=>model.model,release:async()=>{released.push(model.model);}};
 });
 const sphere=feedsFor('sphere',5),torus=feedsFor('torus',11);
 await runner.run(sphere,[]);
 assert.equal(await runner.run(torus,[]),undefined);
 assert.ok(started[0].signal.aborted);
 assert.equal(started.length,1);
 finish();
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(released,['sphere5.onnx']);
 assert.equal(await runner.run(torus,[]),'torus11.onnx');
 await runner.dispose();
 assert.deepEqual(released,['sphere5.onnx','torus11.onnx']);
});
