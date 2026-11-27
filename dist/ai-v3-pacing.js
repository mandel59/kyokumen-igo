// Calibrated for the combined 100 ms / 256-visit preset on the WASM backend.
export function createVisitPacer(){
 let previous,enabled=false;
 function continues(position){
  return previous && position.kind===previous.kind && position.size===previous.size &&
   position.komi===previous.komi && position.moves.length===previous.history.length+1 &&
   previous.history.every((move,i)=>move===position.moves[i]);
 }
 return {
  plan(position,{backend,maxSimulations,budgetMs}){
   enabled=backend==='wasm'&&maxSimulations===256&&budgetMs===100;
   if(!enabled){
    previous=undefined;
    return maxSimulations;
   }
   if(!continues(position))previous=undefined;
   const rate=previous?.rate;
   return rate===undefined?maxSimulations:Math.min(maxSimulations,Math.max(8,8*Math.round(rate*budgetMs*1.05/8)));
  },
  observe(position,result){
   if(!enabled)return;
   let rate=previous?.rate;
   if(result.batches>=3){
    const observed=result.simulations/Math.max(1,result.elapsedMs);
    rate=rate===undefined?observed:.7*rate+.3*observed;
   }
   previous={kind:position.kind,size:position.size,komi:position.komi,history:[...position.moves,result.move??-1],rate};
  }
 };
}
