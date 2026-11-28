import {createVisitPacer} from './ai-v3-pacing.js';
import {createTopology} from './engine.js';
import {createV3Search,runV3Search} from './ai-v3-search.js';
import {createV3Inference,adjacencyFor,preloadWasmRuntime} from './ai-v3-inference.js';

// Shared across devices; calibrated on Pixel 8a against the 300ms target.
export const V3_DEFAULT_SIMULATIONS=64;

export async function createV3AI(options={}){
 if(options.discoverModels!==false){
  if(options.backend==='wasm')preloadWasmRuntime();
  const manifestURL=new URL(options.manifestURL??new URL('./models/v3/manifest.json',import.meta.url),import.meta.url);
  let manifest=options.manifest;
  if(!manifest){const response=await fetch(manifestURL,{cache:'no-cache'});if(!response.ok)throw new Error('v3 model manifest HTTP '+response.status);manifest=await response.json();}
  options={...options,manifestURL,manifest,discoverModels:false};
  if(manifest.modelRoutes||manifest.boardModelRoutes){
   const {createV3ModelRouter}=await import('./ai-v3-routing.js');
   return createV3ModelRouter(options,createV3AI);
  }
 }
 const search=await createV3Search(options);
 const adjacencies=new Map();
 function adjacencyForPosition(position){
  const key=position.kind+':'+position.size;
  if(!adjacencies.has(key))adjacencies.set(key,adjacencyFor(createTopology(position.kind,position.size)));
  return adjacencies.get(key);
 }
 let inference,configuredFpu=0;
 try{
  inference=await createV3Inference(options);
  configuredFpu=options.fpu??inference.manifest.search?.fpu??0;
  if(!Number.isInteger(configuredFpu)||configuredFpu<0||configuredFpu>2)throw new Error('Invalid v3 FPU configuration');
  // Compile kernels before the Worker accepts its first v3 turn.
  const warm={kind:'torus',size:7,komi:6.5,moves:new Int32Array()};
  search.start(warm,{fpu:configuredFpu});const leaves=search.collect(1);
  search.submit(leaves,await inference.evaluate(leaves,adjacencyForPosition(warm)));
  search.cancel();
 }catch(error){search.dispose();await inference?.dispose();throw error;}
 const pacer=options.adaptiveBudget===false?null:createVisitPacer();
 let cancelled=0,busy=false;
 return {
  get backend(){return 'v3-'+inference.backend;},
  prepareBoard(kind,size){if(!busy)inference.prepareBoard?.(kind,size);},
  async chooseMove(position,{seed=0,budgetMs,maxSimulations=budgetMs===undefined?V3_DEFAULT_SIMULATIONS:undefined}={}){
   if(busy)throw new Error('v3 search already running');
   busy=true;const generation=cancelled,start=performance.now();
   try{
    const visitLimit=pacer?pacer.plan(position,{backend:inference.backend,maxSimulations,budgetMs}):maxSimulations;
    search.start(position,{seed,fpu:configuredFpu});
    const result=await runV3Search(search,inference,adjacencyForPosition(position),{
     maxSimulations:visitLimit,budgetMs,start,yieldToWorker:true,stopOnForcedMove:true,
     checkCancelled(){if(generation!==cancelled)throw Error('v3 cancelled');}
    });
    pacer?.observe(position,result);
    return {...result,plannedVisits:visitLimit,backend:this.backend};
   }finally{search.cancel();busy=false;}
  },
  cancel(){cancelled++;search.cancel();},
  async dispose(){cancelled++;search.dispose();await inference.dispose();}
 };
}
