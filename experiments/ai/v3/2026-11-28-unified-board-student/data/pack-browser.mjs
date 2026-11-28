import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {plan,storeResult} from './common.mjs';
const require=createRequire(new URL('../../../../../tools/ai-gnn/package.json',import.meta.url));
const {chromium}=require('playwright-core');
const [out]=process.argv.slice(2),pack=join(out,'pack');
const files=new Set(fs.readdirSync(pack));
const server=createServer((req,res)=>{
 const path=new URL(req.url,'http://localhost').pathname.slice(1);
 if(!path){res.setHeader('Content-Type','text/html');res.end('<title>Weight verification</title>');return;}
 if(path==='unpack.mjs'){res.setHeader('Content-Type','text/javascript');res.end(fs.readFileSync(new URL('unpack.mjs',import.meta.url)));return;}
 if(!files.has(path)){res.writeHead(404);res.end();return;}
 res.setHeader('Cache-Control','no-store');res.end(fs.readFileSync(join(pack,path)));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.EDGE_PATH??'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
 const page=await browser.newPage();await page.goto('http://127.0.0.1:'+server.address().port+'/');
 const results=await page.evaluate(async boards=>{
  const {createWeightPack}=await import('/unpack.mjs'),results=[];
  for(const board of boards)for(const format of ['weights.f32','model.onnx','compact.onnx']){
   let bytes=0;
   const read=async name=>{const response=await fetch('/'+name);if(!response.ok)throw Error(name);const data=new Uint8Array(await response.arrayBuffer());bytes+=data.length;return data;};
   const start=performance.now(),index=JSON.parse(new TextDecoder().decode(await read('index.json')));
   const unpack=await createWeightPack(index,read),data=await unpack(board,format);
   const ms=performance.now()-start;
   results.push({board,format,bytes,ms,outputBytes:data.length});
  }
  return results;
 },plan.boards);
 assert.equal(results.length,27);
 const report=join(out,'pack-browser.json');
 if(fs.existsSync(report)){
  const stable=rows=>rows.map(({ms,...rest})=>rest);
  assert.deepEqual(stable(results),stable(JSON.parse(fs.readFileSync(report)).results));
 }else storeResult(report,{browser:browser.version(),condition:'separate decoder and fresh localhost fetch for every board/format',results});
 console.log('Edge reconstructed 27 pinned outputs, cold request bytes',Math.min(...results.map(r=>r.bytes)),Math.max(...results.map(r=>r.bytes)));
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
