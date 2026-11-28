// node bench.mjs edge|firefox screen|holdout|active-screen|active-holdout fresh-output.json (repository root)
import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {cpus} from 'node:os';
import {resolve,extname,sep} from 'node:path';

const [engine,fixture,output]=process.argv.slice(2);
assert.ok(['edge','firefox'].includes(engine) && ['screen','holdout','active-screen','active-holdout','integration'].includes(fixture) && output && !existsSync(output));
const {chromium,_bidiFirefox}=createRequire(resolve('tools/ai-gnn/package.json'))('playwright-core');
const games=JSON.parse(readFileSync('experiments/ai/v3/2026-11-27-search-budgets/data/deep-standard.json'));
const board=games.boards.find(b=>b.kind==='sphere'&&b.size===5);
const fixtures={screen:[0,0],holdout:[2,4],'active-screen':[1,0],'active-holdout':[3,16],integration:[2,4]};
const [game,opening]=fixtures[fixture];
const moves=board.games[game].moves;
const worker=readFileSync(new URL(fixture==='integration'?'integration.js':'worker.js',import.meta.url));
const server=createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost').pathname;
  if (url==='/') return res.end('<title>Sphere5 benchmark</title>');
  if (url==='/worker.js') {res.setHeader('content-type','text/javascript');return res.end(worker);}
  const trial=url.startsWith('/trial/');
  const root=resolve(trial?'tools/ai-gnn/target/sphere5':'dist');
  const file=resolve(root,'.'+(trial?url.slice(6):url));
  if (!file.startsWith(root+sep)||!existsSync(file)) return res.writeHead(404).end();
  res.setHeader('content-type',({'.js':'text/javascript','.wasm':'application/wasm','.json':'application/json'})[extname(file)]??'application/octet-stream');
  res.end(readFileSync(file));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try {
  browser=engine==='edge'?await chromium.launch({channel:'msedge',headless:true}):
    await _bidiFirefox.launch({executablePath:process.env.FIREFOX_RELEASE_PATH??'C:/Program Files/Mozilla Firefox/firefox.exe',headless:true});
  const page=await browser.newPage();
  await page.goto('http://127.0.0.1:'+server.address().port);
  const result=await page.evaluate(input=>new Promise((resolve,reject)=>{
    const worker=new Worker('/worker.js',{type:'module'});
    worker.onmessage=({data})=>{worker.terminate();data.error?reject(Error(data.error)):resolve(data.result);};
    worker.onerror=e=>{worker.terminate();reject(Error(e.message));};
    worker.postMessage(input);
  }),{moves,opening,active:fixture.startsWith('active-')});
  writeFileSync(output,JSON.stringify({engine,fixture,browser:browser.version(),cpu:cpus()[0].model,...result})+'\n',{flag:'wx'});
} finally { await browser?.close();await new Promise(r=>server.close(r)); }
