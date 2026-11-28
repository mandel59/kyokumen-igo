import {createTopology} from './engine.js';

const matrices=new Map();

function expectedMatrix(board) {
 const {kind,size,points}=board;
 const key=kind+size;
 if (!matrices.has(key)) {
  const matrix=new Float32Array(points*points);
  createTopology(kind,size).neighbors.forEach((neighbours,p)=>{
   for (const q of neighbours) matrix[p*points+q]=1/neighbours.length;
  });
  matrices.set(key,matrix);
 }
 return matrices.get(key);
}

function fullMask(mask,batch,points) {
 for (let b=0;b<batch;b++) {
  const start=b*points;
  for (let i=start;i<start+points-1;i++) if (mask[i]!==1) return false;
  if (mask[start+points-1]!==0) return false;
 }
 return true;
}

// A routed model may cover several board sizes. At most one extra ONNX
// session is resident; the generic model can search throughout a switch.
export function createFixedBoardRunner(manifest,open) {
 const boards=new Map();
 function register(descriptor,kind,size,points) {
  if (descriptor?.model!==kind+size+'.onnx' || descriptor.sourceSha256!==manifest.sha256 ||
      !/^[a-f0-9]{64}$/.test(descriptor.sha256)) return;
  if (descriptor.compactSha256!==undefined &&
      (!/^[a-f0-9]{64}$/.test(descriptor.compactSha256) || descriptor.compactSha256!==manifest.compact?.sha256)) return;
  boards.set(points,{kind,size,points,descriptor,disabled:false});
 }
 register(manifest.sphere5,'sphere',5,153);
 for (const size of [9,11]) {
  const grid=manifest['grid'+size];
  if (grid?.kind==='plane'||grid?.kind==='torus') register(grid,grid.kind,size,size*size+1);
 }
 if (!boards.size) return null;

 let state,source,matched,closing=Promise.resolve();
 function retire() {
  if (state) {
   const previous=state;
   state=undefined;
   previous.controller.abort();
   closing=previous.ready.then(()=>previous.session?.release());
  }
  return closing;
 }
 function begin(board) {
  const prior=retire();
  const controller=new AbortController();
  const next={board,controller,session:null};
  next.ready=(async()=>{
   try {
    await prior;
    if (!controller.signal.aborted) next.session=await open(board.descriptor,controller.signal);
   } catch {if (!controller.signal.aborted) board.disabled=true;}
  })();
  state=next;
 }
 return {
  prepare(kind,size) {
   for (const board of boards.values()) {
    if (board.kind===kind && board.size===size && !board.disabled && state?.board!==board) begin(board);
   }
  },
  async run({x,adjacency,mask,global_features},keys) {
   const points=x.dims[1];
   const board=boards.get(points);
   if (!board || board.disabled) return;
   if (source!==adjacency.data) {
    source=adjacency.data;
    matched=source.length===points*points && expectedMatrix(board).every((weight,i)=>weight===source[i]);
   }
   if (!matched || !fullMask(mask.data,x.dims[0],points)) return;
   if (state?.board!==board) begin(board);
   if (state.session) {
    try {return await state.session.run({x,global_features},keys);}
    catch {board.disabled=true;await retire();}
   }
  },
  dispose:retire
 };
}
