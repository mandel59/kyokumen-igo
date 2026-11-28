import * as ort from '/vendor/onnxruntime/ort.wasm.min.js';
import {createV3Search, runV3Search} from '/ai-v3-search.js';
import {createV3Inference, adjacencyFor} from '/ai-v3-inference.js';
import {createTopology} from '/engine.js';

async function candidate(kind,variant) {
  const manifestURL=new URL('/models/v3/'+(kind==='plane'?'plane/':'')+'manifest.json',location.origin);
  const manifest=await (await fetch(manifestURL)).json();
  delete manifest.sphere5;
  delete manifest.grid11;
  delete manifest.grid9;
  const open=async (original,options)=>{
    if (variant==='dense') return ort.InferenceSession.create(original,options);
    const response=await fetch('/trial/'+kind+'-'+variant+'.onnx');
    if (!response.ok) throw Error('Missing candidate');
    const session=await ort.InferenceSession.create(await response.arrayBuffer(),{...options,externalData:[{path:'compact.onnx',data:original}]});
    return {release:()=>session.release(),run:({x,global_features},keys)=>session.run({x,global_features},keys)};
  };
  return createV3Inference({backend:'wasm',manifestURL,manifest,importRuntime:async()=>({...ort,InferenceSession:{create:open}})});
}

function errorBetween(a,b) {
  if (a.length!==b.length) throw Error('Different output shapes');
  let diff=0;
  for (let i=0;i<a.length;i++) diff=Math.max(diff,Math.abs(a[i]-b[i]));
  if (!Number.isFinite(diff)) throw Error('Nonfinite comparison');
  return diff;
}

async function study({kind,moves,opening}) {
  const nets={},variants=['dense','tiles','gather'], rows=[],parity=[];
  const search=await createV3Search();
  const adj=adjacencyFor(createTopology(kind,9));
  const position=ply=>({kind,size:9,komi:6.5,moves:Int32Array.from(moves.slice(0,ply))});
  try {
    for (const v of variants) nets[v]=await candidate(kind,v);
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
      for (let rep=-1;rep<12;rep++) {
        const order=rep<0?variants:[0,1,2].map(i=>variants[(3+rep+(rep%6<3?i:-i))%3]);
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
