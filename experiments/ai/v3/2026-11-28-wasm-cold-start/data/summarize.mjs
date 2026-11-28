import assert from 'node:assert/strict';
import fs from 'node:fs';
const [edge, firefox, output] = process.argv.slice(2);
const plan = JSON.parse(fs.readFileSync(new URL('../plan.json', import.meta.url)));
const summary = {};
const round = n => Math.round(10 * n) / 10;
function median(values) {
  assert.equal(values.length, 8);
  assert.ok(values.every(n => Number.isFinite(n) && n > 0));
  const sorted = [...values].sort((a,b) => a - b);
  return (sorted[3] + sorted[4]) / 2;
}
for (const [engine, file] of Object.entries({edge, firefox})) {
  const {rows, checks, browser, cpu} = JSON.parse(fs.readFileSync(file));
  assert.equal(rows.length, 8 * plan.cases.length * plan.variants.length);
  for (const [key, expected] of Object.entries({v2:'wasm','fail-init':'wasm','fail-switch':'v3-wasm'})) {
    const row = checks[key];
    assert.equal(row.readyBackend, expected);
    assert.equal(row.first.backend, expected);
    assert.equal(row.second.backend, 'wasm');
    assert.equal(row.requests.filter(n => n === 'ai-engine.wasm').length, 1);
  }
  const cases = [];
  for (const {delayMs} of plan.cases) {
    const samples = rows.filter(row => row.delayMs === delayMs);
    for (let rep = 0; rep < 8; rep++) {
      const pair = plan.variants.map(v => {
        const match = samples.filter(row => row.rep === rep && row.variant === v);
        assert.equal(match.length, 1);
        return match[0];
      });
      for (const row of pair) {
        assert.equal(row.readyBackend, 'v3-wasm');
        assert.equal(row.requests.filter(n => n === 'ai-engine.wasm').length, row.variant === 'serial' ? 1 : 0);
        assert.equal(row.requests.filter(n => n.endsWith('threaded.wasm.gz')).length, 1);
      }
      for (const turn of ['first','second']) {
        assert.equal(pair[0][turn].move, pair[1][turn].move);
        assert.match(pair[0][turn].model, /^[a-f0-9]{64}$/);
        assert.equal(pair[0][turn].model, pair[1][turn].model);
        for (const row of pair) {
          assert.equal(row[turn].backend, 'v3-wasm');
          assert.equal(row[turn].visits, 64);
        }
      }
    }
    const metrics = {};
    for (const variant of plan.variants) {
      const sample = samples.filter(r => r.variant === variant);
      metrics[variant] = {readyMs:median(sample.map(r => r.readyMs)),
        firstMs:median(sample.map(r => r.firstMs)), secondMs:median(sample.map(r => r.second.ms))};
    }
    const reduction = 100 * (1 - metrics.overlap.firstMs / metrics.serial.firstMs);
    for (const value of Object.values(metrics)) for (const key of Object.keys(value)) value[key] = round(value[key]);
    cases.push({delayMs, metrics, firstReductionPct:round(reduction), passed:reduction >= (delayMs === 0 ? -5 : 5)});
  }
  summary[engine] = {browser, cpu, cases, passed:cases.every(c => c.passed)};
}
fs.writeFileSync(output, JSON.stringify(summary, null, 2) + '\n');
