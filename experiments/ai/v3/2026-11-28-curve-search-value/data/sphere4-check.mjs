import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Game, createTopology } from '../../../../../dist/engine.js';
import { matchStatistics } from '../../../../../tools/ai-gnn/match-statistics.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const read = p => JSON.parse(fs.readFileSync(p));
const sha = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const plan = read(join(here, 'sphere4-plan.json'));
const primary = read(join(here, '../plan.json')), protocol = read(primary.evaluationReference);
const [restored, output, pilot] = process.argv.slice(2);
assert.ok(restored && output && pilot);
fs.mkdirSync(restored, { recursive: true });
fs.mkdirSync(output, { recursive: true });
for (const name of ['model.onnx', 'manifest.json']) {
  const dest = join(restored, name);
  const bytes = name.endsWith('.json') ? gunzipSync(fs.readFileSync(join(plan.oldArchive, name + '.gz'))) : fs.readFileSync(join(plan.oldArchive, name));
  if (fs.existsSync(dest)) assert.ok(fs.readFileSync(dest).equals(bytes));
  else fs.writeFileSync(dest, bytes, { flag: 'wx' });
}
assert.equal(sha(join(restored, 'model.onnx')), plan.oldHash);
assert.equal(sha(join(primary.baseline, 'model.onnx')), primary.baseModel);
assert.equal(sha('dist/ai-v3.wasm'), protocol.wasmSha256);
const run = promisify(execFile);
const reports = await Promise.all(plan.seeds.map(async seed => {
  const path = join(output, seed + '.json');
  if (!fs.existsSync(path)) {
    const tmp = path + '.' + process.pid + '.partial';
    try {
      await run(process.execPath, ['tools/ai-gnn/match.mjs', '--player', 'offline', '--a', restored, '--b', primary.baseline,
        '--board', plan.board, '--pairs', String(plan.pairsPerSeed), '--seed', String(seed), '--simulations', String(plan.visits),
        '--a-fpu', String(plan.fpu), '--b-fpu', String(plan.fpu), '--onnx-threads', '1', '--output', tmp]);
      fs.linkSync(tmp, path);
    } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
  }
  const r = read(path);
  assert.equal(r.seed, seed);
  assert.equal(r.komi, 6.5);
  assert.equal(r.openingMoves, 4);
  assert.equal(r.onnxThreads, 1);
  assert.equal(r.playerMode, 'offline');
  for (const c of [r.aConfig,r.bConfig]) {
    assert.equal(c.visits, plan.visits);
    assert.equal(c.fpu, plan.fpu);
    assert.equal(c.tactics, 'safe');
    assert.equal(c.wasmSha256, protocol.wasmSha256);
  }
  assert.equal(r.boards.length, 1);
  return r.boards[0];
}));
const previous = JSON.parse(gunzipSync(fs.readFileSync(plan.priorMatch)));
const key = g => JSON.stringify(g.moves.slice(0, 4));
const seen = new Set([...previous.games, ...read(pilot).boards[0].games].map(key));
const aggregate = { kind: 'sphere', size: 4, games: [], pairScores: [] };
const topology = createTopology('sphere', 4);
for (const b of reports) {
  assert.equal(b.kind+b.size,plan.board);
  assert.equal(b.aModel,plan.oldHash);
  assert.equal(b.bModel,primary.baseModel);
  assert.equal(b.games.length,2*plan.pairsPerSeed);
  for(let pair=0;pair<plan.pairsPerSeed;pair++) {
    const games=b.games.slice(2*pair,2*pair+2);
    assert.deepEqual(games.map(g=>[g.pair,g.aColor]),[[pair,1],[pair,2]]);
    const opening=key(games[0]);
    assert.equal(opening,key(games[1]));
    assert.ok(!seen.has(opening),'Duplicate opening');
    seen.add(opening);
    for(const g of games) {
      const replay=new Game(topology,6.5);
      for(const m of g.moves) assert.ok((m===-1?replay.pass():replay.play(m)).ok);
      assert.equal(g.ended,replay.ended);
      const win=replay.score().winner;
      assert.equal(g.aScore,replay.ended?(win===0?.5:Number(win===g.aColor)):null);
      aggregate.games.push({...g,pair:aggregate.pairScores.length});
    }
    aggregate.pairScores.push(b.pairScores[pair]);
  }
}
const stats = matchStatistics({boards:[aggregate]}, {seed:plan.bootstrapSeed});
const summary = {stats, oldModelAdvances: !stats.capped && stats.pairedBootstrap.interval95[0]>.5};
const dest = join(output,'summary.json');
if(fs.existsSync(dest))assert.deepEqual(read(dest),summary);
else fs.writeFileSync(dest,JSON.stringify(summary,null,2)+'\n',{flag:'wx'});
console.log(stats.wins,stats.losses,stats.pairedBootstrap?.interval95,summary.oldModelAdvances);
