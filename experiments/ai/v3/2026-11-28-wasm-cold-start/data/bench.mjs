import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {cpus} from 'node:os';
import {extname, resolve, sep} from 'node:path';

const [engine, output] = process.argv.slice(2);
assert.ok(['edge', 'firefox'].includes(engine) && output && !fs.existsSync(output));
const plan = JSON.parse(fs.readFileSync(new URL('../plan.json', import.meta.url)));
const {chromium, _bidiFirefox} = createRequire(resolve('tools/ai-gnn/package.json'))('playwright-core');
const games = JSON.parse(fs.readFileSync('experiments/ai/v3/2026-11-27-search-budgets/data/deep-standard.json')).boards.find(b => b.kind === 'plane' && b.size === 9).games;
const roots = [0, 2].map(i => games[i].moves.slice(0, Math.floor(games[i].moves.length / 2)));
const dist = resolve('dist');
const old = new Map(['ai-worker.js','ai-v3.js','ai-v3-inference.js'].map(name =>
  [name, execFileSync('git', ['show', plan.base + ':dist/' + name])]));
const requests = new Map();
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  res.setHeader('Cache-Control', 'no-store');
  if (path === '/') return res.end('<title>Worker startup timing</title>');
  const [, run, variant, delay, ...parts] = path.split('/');
  const name = parts.join('/'), file = resolve(dist, name);
  if (!file.startsWith(dist + sep) || !['serial','overlap'].includes(variant)) return res.writeHead(404).end();
  requests.get(run)?.push(name);
  const serve = () => {
    if (name === 'seed.js') {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end("import './random.js';import './ai-worker.js';");
    }
    if (name === 'random.js') {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end('Math.random=()=>17/4294967296;');
    }
    if ((run === 'fail-init' && name === 'ai-v3.wasm') ||
        (run === 'fail-switch' && ['models/v3/compact.onnx','models/v3/model.onnx'].includes(name))) {
      return res.writeHead(503).end();
    }
    if (!fs.existsSync(file)) return res.writeHead(404).end();
    res.setHeader('Content-Type', ({'.js':'text/javascript','.wasm':'application/wasm','.json':'application/json'})[extname(file)] ?? 'application/octet-stream');
    res.end(variant === 'serial' && old.has(name) ? old.get(name) : fs.readFileSync(file));
  };
  if (Number(delay) && !['seed.js','random.js'].includes(name)) setTimeout(serve, Number(delay));
  else serve();
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
let browser;
try {
  browser = engine === 'edge' ? await chromium.launch({channel:'msedge', headless:true}) :
    await _bidiFirefox.launch({headless:true, executablePath:process.env.FIREFOX_RELEASE_PATH ?? 'C:/Program Files/Mozilla Firefox/firefox.exe'});
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port);
  async function sample(run, variant, delay, moves) {
    requests.set(run, []);
    const result = await page.evaluate(async ({run, variant, delay, moves}) => {
      const start = performance.now();
      const query = run === 'v2' ? '' : '?ai=v3&backend=wasm&board=plane9';
      const worker = new Worker('/' + [run,variant,delay,'seed.js'].join('/') + query, {type:'module'});
      let readyMs, readyBackend, pending;
      let reject;
      const failed = new Promise((_, fail) => {reject = fail;});
      const timer = setTimeout(() => reject(Error('Worker timed out: ' + run)), 20000);
      worker.onerror = e => reject(Error(e.message));
      worker.onmessage = ({data}) => {
        if (data.type === 'info') {
          readyMs = performance.now() - start;
          readyBackend = data.backend;
        } else if (data.error) reject(Error(data.error));
        else pending(data);
      };
      async function move(id, kind) {
        const sent = performance.now();
        const answer = new Promise(done => {pending = done;});
        worker.postMessage({id,position:{kind,size:9,komi:6.5,moves:Int32Array.from(kind === 'plane' ? moves : [])},
          searchPrefs:{visits:64,time:0,depth:1}});
        const r = await Promise.race([answer, failed]);
        return {ms:performance.now() - sent, backend:r.backend, visits:r.simulations, move:r.move, model:r.modelSha256};
      }
      try {
        const first = await move(1, 'plane'), firstMs = performance.now() - start;
        const second = await move(2, run === 'fail-switch' ? 'torus' : 'plane');
        return {readyMs,readyBackend,firstMs,first,second};
      } finally {clearTimeout(timer); worker.terminate();}
    }, {run, variant, delay, moves});
    return {...result, requests:requests.get(run)};
  }
  const checks = {};
  for (const run of ['v2','fail-init','fail-switch']) {
    const row = await sample(run, 'overlap', 0, roots[0]);
    assert.equal(row.readyBackend, run === 'fail-switch' ? 'v3-wasm' : 'wasm');
    assert.equal(row.first.backend, row.readyBackend);
    assert.equal(row.second.backend, 'wasm');
    assert.equal(row.requests.filter(name => name === 'ai-engine.wasm').length, 1);
    checks[run] = row;
  }
  const rows = [];
  for (let rep = 0; rep < 8; rep++) {
    for (const {delayMs} of rep % 2 ? [...plan.cases].reverse() : plan.cases) {
      const order = (Math.floor(rep / 2) + rep) % 2 ? [...plan.variants].reverse() : plan.variants;
      for (const variant of order) {
        const row = await sample([rep,delayMs,variant].join('-'), variant, delayMs, roots[rep % 2]);
        assert.equal(row.readyBackend, 'v3-wasm');
        for (const turn of [row.first, row.second]) {
          assert.equal(turn.backend, 'v3-wasm');
          assert.equal(turn.visits, 64);
        }
        assert.equal(row.requests.filter(n => n === 'ai-engine.wasm').length, variant === 'serial' ? 1 : 0);
        rows.push({rep,delayMs,variant,...row});
      }
    }
    console.log(engine, rep + 1);
  }
  fs.writeFileSync(output, JSON.stringify({engine,browser:browser.version(),cpu:cpus()[0].model.trim(),checks,rows}) + '\n', {flag:'wx'});
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(done => server.close(done));
}
