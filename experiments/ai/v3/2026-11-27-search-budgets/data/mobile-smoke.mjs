// Exercise the deployed UI and real Worker under a touch/mobile Edge profile.
import {createServer} from 'node:http';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,extname,sep} from 'node:path';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const {chromium,devices}=createRequire(resolve('tools/ai-gnn/package.json'))('playwright-core');
const root=resolve('dist');
const types={'.mjs':'text/javascript','.js':'text/javascript','.json':'application/json','.html':'text/html; charset=utf-8','.wasm':'application/wasm','.css':'text/css'};
const server=createServer((req,res)=>{
 const name=new URL(req.url,'http://localhost').pathname;
 const path=resolve(root,'.'+(name==='/'?'/index.html':name));
 try{
  if(!path.startsWith(root+sep))throw Error();
  const bytes=readFileSync(path);res.setHeader('content-type',types[extname(path)]??'application/octet-stream');res.end(bytes);
 }catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try{
 browser=await chromium.launch({channel:'msedge',headless:true});
 const page=await browser.newPage({...devices['Pixel 7'],viewport:{width:360,height:640}});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 await page.addInitScript(()=>{
  window.turns=[];
  window.Worker=class extends Worker{
   constructor(...args){super(...args);this.addEventListener('message',({data})=>{if(data.searchStats)window.turns.push(data);});}
  };
 });
 await page.goto('http://127.0.0.1:'+server.address().port+'/?ai=v3');
 await page.locator('#aboutOpen').tap();await page.locator('#aboutTab3').tap();
 await page.waitForFunction(()=>document.querySelector('#aiBackend').textContent==='WebAssembly');
 await page.locator('#aiVisits').selectOption('16');await page.locator('#aiTime').selectOption('100');
 await page.locator('#aboutDone').tap();
 await page.locator('#board').press('Enter');
 await page.waitForFunction(()=>window.turns.length===1&&!document.querySelector('#pass').disabled);
 assert.equal(await page.evaluate(()=>window.turns[0].searchStats.requestedVisits),16);
 await page.locator('#undo').tap();
 await page.locator('#aboutOpen').tap();await page.locator('#aboutTab3').tap();
 await page.locator('#aiVisits').selectOption('0');await page.locator('#aboutDone').tap();
 await page.reload();
 await page.locator('#aboutOpen').tap();await page.locator('#aboutTab3').tap();
 assert.equal(await page.locator('#aiVisits').inputValue(),'0');
 assert.equal(await page.locator('#aiTime').inputValue(),'100');
 await page.locator('#aboutDone').tap();await page.locator('#board').press('Enter');
 await page.waitForFunction(()=>window.turns.length>=1&&!document.querySelector('#pass').disabled);
 for(let n=0;n<200&&await page.locator('#shareRecord').isHidden();n++){
  const before=await page.evaluate(()=>window.turns.length);
  await page.locator('#pass').tap();
  await page.waitForFunction(before=>!document.querySelector('#shareRecord').hidden||
   (window.turns.length>before&&!document.querySelector('#pass').disabled),before);
 }
 assert.equal(await page.locator('#shareRecord').isVisible(),true);
 const report={browser:browser.version(),profile:'Pixel 7 emulation, 360x640, desktop Edge',moves:await page.locator('#moveCount').textContent(),
  result:await page.locator('#status').textContent(),turns:await page.evaluate(()=>window.turns),errors};
 assert.ok(report.turns.every(r=>r.backend==='v3-wasm'&&r.searchStats.requestedVisits===null&&r.searchStats.budgetMs===100));
 await page.locator('#settingsOpen').tap();await page.locator('#newGame').tap();
 assert.equal(parseInt(await page.locator('#moveCount').textContent()),0);assert.deepEqual(errors,[]);
 writeFileSync(process.argv[2],JSON.stringify(report,null,2)+'\n');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
