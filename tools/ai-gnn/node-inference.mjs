import {createWeightPack} from '../../dist/ai-v3-pack.js';
import * as ort from 'onnxruntime-node';
import {compactBoardInputs,expandBoardOutput,hasCompactModel} from '../../dist/ai-v3-compact.js';
import {readFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,join,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {v3ModelRoute} from '../../dist/ai-v3-routing.js';
import {validateManifest} from '../../dist/ai-v3-inference.js';
export async function createNodeInference(directory,{kind,size,ignoreRouting=false,threads=4}={}){
 if(!Number.isInteger(threads)||threads<1)throw Error('Expected a positive ONNX thread count');
 directory=resolve(directory);const manifest=JSON.parse(readFileSync(join(directory,'manifest.json'),'utf8'));
 validateManifest(manifest);
 if((manifest.modelRoutes||manifest.boardModelRoutes)&&!ignoreRouting){
  if(!kind)throw new Error('Routed model requires an explicit board kind');
  const route=v3ModelRoute(pathToFileURL(join(directory,'manifest.json')),manifest,kind,size);
  const inference=await createNodeInference(dirname(fileURLToPath(route.manifestURL)),{ignoreRouting:true,threads});
  if(inference.manifest.sha256!==route.expectedModelSha256){await inference.dispose();throw new Error('Routed child checksum mismatch');}
  return inference;
 }
 let materialize;
 if(manifest.weightPack){
  const indexPath=resolve(directory,manifest.weightPack);
  materialize=await createWeightPack(JSON.parse(readFileSync(indexPath)),file=>readFileSync(join(dirname(indexPath),file)));
 }
 const load=model=>materialize?materialize(manifest.sha256,model):readFileSync(join(directory,model));
 const bytes=await load(manifest.model);
 if(createHash('sha256').update(bytes).digest('hex')!==manifest.sha256)throw new Error('v3 model checksum mismatch');
 const compact=hasCompactModel(manifest)&&(Boolean(materialize)||existsSync(join(directory,manifest.compact.model)));
 let sessionBytes=bytes;
 if(compact){
  sessionBytes=await load(manifest.compact.model);
  if(createHash('sha256').update(sessionBytes).digest('hex')!==manifest.compact.sha256)throw Error('Compact model checksum mismatch');
 }
 const session=await ort.InferenceSession.create(sessionBytes,{executionProviders:['cpu'],intraOpNumThreads:threads});
 const cache={};
 return {manifest,compact,async evaluate(request,adjacency,{auxiliary=false}={}){
  const n=request.count,input=compact?compactBoardInputs(request,adjacency,cache):{...request,adjacency,points:160};
  const p=input.points;
  const feeds={x:new ort.Tensor('float32',input.x,[n,p,32]),adjacency:new ort.Tensor('float32',input.adjacency,[1,p,p]),
   mask:new ort.Tensor('float32',input.mask,[n,p,1]),global_features:new ort.Tensor('float32',input.global_features,[n,8])};
  let outputs;
  try{
   outputs=await session.run(feeds,auxiliary?['policy','wdl','score','ownership']:['policy','wdl']);
   return Object.fromEntries(Object.entries(outputs).map(([key,t])=>[key,expandBoardOutput(key,t.data,n,p)]));
  }finally{for(const t of Object.values(outputs??{}))t.dispose();for(const t of Object.values(feeds))t.dispose();}
 },async dispose(){await session.release();}};
}
