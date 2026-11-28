import {createTopology} from './engine.js';

const points=153; // 152 real points and the compact model's one padding row.
let expectedAdjacency;
function matchesSphere(matrix) {
 if (!expectedAdjacency) {
  expectedAdjacency=new Float32Array(points*points);
  createTopology('sphere',5).neighbors.forEach((neighbours,p)=>{
   for (const q of neighbours) expectedAdjacency[p*points+q]=1/neighbours.length;
  });
 }
 return matrix.length===expectedAdjacency.length && expectedAdjacency.every((value,i)=>value===matrix[i]);
}

// Only the specialized graph fixes topology and mask. Keep the normal session
// available while the extra weights load and when an input needs the general graph.
export function createSphere5Runner(manifest,open) {
 const descriptor=manifest.sphere5;
 if (descriptor?.model!=='sphere5.onnx' || descriptor.sourceSha256!==manifest.sha256 ||
     !/^[a-f0-9]{64}$/.test(descriptor.sha256)) return null;
 const controller=new AbortController();
 let source,matched=false,opening,session,disabled=false;
 return {
  async run({x,adjacency,mask,global_features},keys) {
   if (disabled || x.dims[1]!==points) return;
   if (source!==adjacency.data) {
    source=adjacency.data;
    matched=matchesSphere(source);
   }
   if (!matched) return;
   const values=mask.data;
   for (let b=0;b<x.dims[0];b++) {
    const start=b*points;
    for (let i=start;i<start+points-1;i++) if (values[i]!==1) return;
    if (values[start+points-1]!==0) return;
   }
   if (!opening) {
    opening=open(descriptor,controller.signal).then(ready=>{session=ready;},()=>{disabled=true;});
   }
   if (session) {
    try {return await session.run({x,global_features},keys);}
    catch {disabled=true;const failed=session;session=null;await failed.release();}
   }
  },
  async dispose() {controller.abort();await opening;await session?.release();}
 };
}
