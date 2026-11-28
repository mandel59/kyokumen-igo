import * as ort from '/vendor/onnxruntime/ort.wasm.min.js';
import {createV3Search, runV3Search} from '/ai-v3-search.js';
import {createV3Inference, adjacencyFor} from '/ai-v3-inference.js';
import {createTopology} from '/engine.js';

const points = 153;
const batchWords = points * 64;

async function asset(name) {
  const response = await fetch('/trial/'+name);
  if (!response.ok) throw Error('Missing trial file '+name);
  return response.arrayBuffer();
}

async function splitSession(options) {
  const stages = JSON.parse(new TextDecoder().decode(await asset('stages.json')));
  const {instance} = await WebAssembly.instantiate(await asset('aggregate.wasm'));
  const {memory,scratch,aggregate} = instance.exports;
  const base = scratch();
  const input = new Float32Array(memory.buffer,base,8*batchWords);
  const output = new Float32Array(memory.buffer,base+input.byteLength,input.length);
  const indices = new Uint32Array(memory.buffer,base+2*input.byteLength,points*4);
  const weights = new Float32Array(memory.buffer,indices.byteOffset+indices.byteLength,indices.length);
  const sessions = [];
  let cached;
  function prepare(matrix) {
    if (cached === matrix) return;
    if (matrix.length !== points*points) throw Error('Expected sphere5 adjacency');
    indices.fill(0);
    weights.fill(0);
    for (let row=0;row<points;row++) {
      let slot=0;
      for (let col=0;col<points;col++) {
        const w=matrix[row*points+col];
        if (!w) continue;
        if (slot===4) throw Error('Unsupported degree');
        indices[row*4+slot]=col;
        weights[row*4+slot]=w;
        slot++;
      }
    }
    cached=matrix;
  }
  const release = () => Promise.all(sessions.map(session => session.release()));
  try {
    for (let i=0;i<stages.length;i++)
      sessions.push(await ort.InferenceSession.create(await asset('stage'+i+'.onnx'),options));
  } catch (e) { await release(); throw e; }
  return {release, async run({x,mask,global_features,adjacency},keys) {
    prepare(adjacency.data);
    const [batch,p] = x.dims;
    if (p!==points || batch<1 || batch>8) throw Error('Unsupported shape');
    const first = await sessions[0].run({x,mask});
    let h=first[stages[0][1][0]];
    try {
      for (let i=1;i<stages.length;i++) {
        input.set(h.data);
        aggregate(batch);
        const near=new ort.Tensor('float32',output.subarray(0,batch*batchWords),h.dims);
        const [inputs,outputs]=stages[i];
        let result;
        try {
          result=await sessions[i].run({[inputs[0]]:h,[inputs[1]]:near,mask,global_features},i===stages.length-1?keys:outputs);
        } finally { near.dispose(); }
        if (i===stages.length-1) return result;
        h.dispose();
        h=result[outputs[0]];
      }
    } finally { h.dispose(); }
  }};
}

async function candidate(variant) {
  const open = async (original, options) => {
    if (variant==='dense') return ort.InferenceSession.create(original,options);
    if (variant==='simd') return splitSession(options);
    const session=await ort.InferenceSession.create(await asset(variant+'.onnx'),options);
    return {release:()=>session.release(), run:({x,mask,global_features},keys)=>session.run(variant==='active'?{x,global_features}:{x,mask,global_features},keys)};
  };
  const manifest=await (await fetch('/models/v3/manifest.json')).json();
  delete manifest.sphere5; // Keep the reference on the original compact graph after integration.
  return createV3Inference({backend:'wasm',manifest,importRuntime:async()=>({...ort,InferenceSession:{create:open}})});
}

function errorBetween(a,b) {
  if (a.length!==b.length) throw Error('Different output shapes');
  let diff=0;
  for (let i=0;i<a.length;i++) diff=Math.max(diff,Math.abs(a[i]-b[i]));
  if (!Number.isFinite(diff)) throw Error('Nonfinite comparison');
  return diff;
}

async function study({moves,opening,active}) {
  const nets={},variants=active?['dense','active']:['dense','simd','tiles'], rows=[],parity=[];
  const search=await createV3Search();
  const adj=adjacencyFor(createTopology('sphere',5));
  const position=ply=>({kind:'sphere',size:5,komi:6.5,moves:Int32Array.from(moves.slice(0,ply))});
  try {
    for (const v of variants) nets[v]=await candidate(v);
    const leaves=[];
    for (let i=0;i<8;i++) {
      search.start(position(opening+i));
      leaves.push(search.collect(1));
      search.cancel();
    }
    for (const count of [1,4,8]) {
      const batch={count};
      for (const k of ['x','mask','global_features'])
        batch[k]=Float32Array.from(leaves.slice(0,count).flatMap(leaf=>Array.from(leaf[k])));
      const baseline=await nets.dense.evaluate(batch,adj,{auxiliary:true});
      for (const v of variants.slice(1)) {
        const result=await nets[v].evaluate(batch,adj,{auxiliary:true});
        parity.push({count,v,errors:Object.fromEntries(Object.keys(baseline).map(k=>[k,errorBetween(result[k],baseline[k])]))});
      }
    }
    for (const ply of [opening,Math.floor(moves.length/2),Math.floor(moves.length*.75)]) {
      const pos=position(ply);
      let reference;
      for (let rep=-1;rep<(active?8:6);rep++) {
        const order=active?(rep%2===1?[...variants].reverse():variants):rep<0?variants:[0,1,2].map(i=>variants[(3+rep+(rep<3?i:-i))%3]);
        for (const v of order) {
          const start=performance.now();
          search.start(pos,{seed:17,fpu:nets[v].manifest.search.fpu});
          const result=await runV3Search(search,nets[v],adj,{maxSimulations:64,start,yieldToWorker:true});
          search.cancel();
          const ms=performance.now()-start;
          if (result.simulations!==64 || result.stopReason!=='visits' || !nets[v].compact) throw Error('Invalid search or model fallback');
          if (rep<0 && v==='dense') reference=result;
          if (rep>=0) rows.push({ply,rep,v,ms,move:result.move,visits:result.simulations,match:result.move===reference.move,
            policyError:errorBetween(result.policy,reference.policy)});
        }
      }
    }
    return {rows,parity};
  } finally {
    search.dispose();
    for (const net of Object.values(nets)) await net.dispose();
  }
}
onmessage=async ({data})=>{
  try { postMessage({result:await study(data)}); }
  catch(e) { postMessage({error:e.stack??String(e)}); }
};
