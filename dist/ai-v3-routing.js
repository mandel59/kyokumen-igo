import {AI_BOARDS} from './ai-position.js';

// An exact board override takes precedence over its topology route.
export function v3ModelRoute(manifestURL,manifest,kind,size){
 if(!['plane','sphere','torus'].includes(kind))throw new Error('Invalid v3 board kind');
 const base=new URL(manifestURL),routes=manifest.modelRoutes??{};
 if(typeof routes!=='object'||Array.isArray(routes)||Object.keys(routes).some(k=>!['plane','sphere','torus'].includes(k)))throw new Error('Invalid v3 model routes');
 const boards=manifest.boardModelRoutes??{};
 if(typeof boards!=='object'||Array.isArray(boards)||Object.keys(boards).some(key=>!AI_BOARDS.some(([k,n])=>k+n===key)))throw new Error('Invalid v3 board routes');
 const route=boards[kind+size]??routes[kind];
 if(!route)return{manifestURL:base,manifest,expectedModelSha256:manifest.sha256};
 if(!route||typeof route.manifest!=='string'||!/^[a-zA-Z0-9._/-]+\.json$/.test(route.manifest)||!/^[a-f0-9]{64}$/.test(route.sha256))throw new Error('Invalid v3 child manifest');
 const url=new URL(route.manifest,base),directory=new URL('.',base);
 if(url.origin!==base.origin||!url.pathname.startsWith(directory.pathname))throw new Error('v3 model route leaves its directory');
 return{manifestURL:url,manifest:undefined,expectedModelSha256:route.sha256};
}
export async function createV3ModelRouter(options,createPlayer){
 const manifestURL=new URL(options.manifestURL),manifest=options.manifest;
 let active=null,disposed=false,generation=0,disposal=null;
 const cancelled=()=>new Error('v3 cancelled');
 async function retire(state){
  if(!state)return;
  if(!state.retirement)state.retirement=(async()=>{
   const player=await state.promise.catch(()=>null);player?.cancel();
   await state.inflight?.catch(()=>{});
   await player?.dispose();state.player=null;state.inflight=null;
  })();
  return state.retirement;
 }
 function select(kind,size,speculative=false){
  if(disposed)throw cancelled();
  const route=v3ModelRoute(manifestURL,manifest,kind,size),key=route.manifestURL.href;
  if(active?.key===key)return active;
  const previous=active,state={key,route,speculative,player:null,inflight:null,retirement:null,promise:null};
  active=state;
  state.promise=(async()=>{
   await retire(previous);
   if(disposed||active!==state)throw cancelled();
   const player=await createPlayer({...options,...route,modelRoutes:undefined,discoverModels:false,fpu:options.fpu??manifest.search?.fpu??0});
   state.player=player;return player;
  })();
  state.promise.catch(()=>{});return state;
 }
 const initial=select(options.initialKind??'torus',options.initialSize);await initial.promise;
 return{
  get backend(){return active?.player?.backend??'v3-loading';},
  async prepareBoard(kind,size){
   if(disposed||active?.inflight)return;
   const request=++generation,state=select(kind,size,true);
   try{
    const player=await state.promise;
    if(!disposed&&request===generation&&active===state)player.prepareBoard?.(kind,size);
   }catch{
    // Mandatory selection on the next turn can retry a failed speculative load.
    if(active===state&&!state.player&&!state.inflight)active=null;
   }
  },
  async chooseMove(position,budget={}){
   if(disposed)throw cancelled();
   const request=++generation;active?.player?.cancel();
   let state=select(position.kind,position.size);
   const previous=state.inflight;
   const task=(async()=>{
    await previous?.catch(()=>{});
    const player=await state.promise.catch(error=>{
     if(disposed||request!==generation||active!==state)throw cancelled();
     if(!state.speculative)throw error;
     // A turn that arrived during a failed hint gets one mandatory load attempt.
     active=null;state=select(position.kind,position.size);state.inflight=task;
     return state.promise;
    });
    if(disposed||request!==generation||active!==state)throw cancelled();
    const result=await player.chooseMove(position,budget);
    if(disposed||request!==generation||active!==state)throw cancelled();
    return{...result,modelSha256:state.route.expectedModelSha256};
   })();
   state.inflight=task;
   try{return await task;}finally{if(state.inflight===task)state.inflight=null;}
  },
  cancel(){generation++;active?.player?.cancel();},
  async dispose(){
   if(disposal)return disposal;disposed=true;generation++;
   const old=active;active=null;old?.player?.cancel();disposal=retire(old);return disposal;
  }
 };
}
