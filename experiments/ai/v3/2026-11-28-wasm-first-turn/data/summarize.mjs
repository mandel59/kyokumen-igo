import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';

const plan = JSON.parse(readFileSync(new URL('../plan.json', import.meta.url)));
const [edgePath, firefoxPath, output] = process.argv.slice(2);
assert.ok(edgePath && firefoxPath && output, 'Pass edge.json firefox.json output.json');
const round = n => Math.round(n * 10) / 10;
function median(values) {
  assert.equal(values.length, 8);
  assert.ok(values.every(Number.isFinite));
  const sorted = [...values].sort((a, b) => a - b);
  return round((sorted[3] + sorted[4]) / 2);
}
const summary = {};
for (const [engine, path] of Object.entries({edge: edgePath, firefox: firefoxPath})) {
  const data = JSON.parse(readFileSync(resolve(path)));
  assert.equal(data.engine, engine);
  assert.equal(data.rows.length, plan.cases.length * plan.variants.length * 8);
  const cases = {};
  for (const scenario of plan.cases) {
    const rows = data.rows.filter(row => row.scenario === scenario);
    const timed = scenario.endsWith('deadline');
    const target = scenario === 'torus9-idle' ? '/torus9.onnx' : '/plane9.onnx';
    for (let rep = 0; rep < 8; rep++) {
      const pair = plan.variants.map(variant => {
        const match = rows.filter(row => row.variant === variant && row.rep === rep);
        assert.equal(match.length, 1);
        return match[0];
      });
      for (const turn of ['first', 'second']) {
        for (const row of pair) {
          assert.equal(row[turn].stop, timed ? 'time' : 'visits');
          assert.ok(row[turn].visits > 0 && row[turn].ms > 0);
          if (!timed) assert.equal(row[turn].visits, 64);
        }
        if (!timed) assert.equal(pair[0][turn].move, pair[1][turn].move);
      }
    }
    const variants = {};
    for (const variant of plan.variants) {
      const sample = rows.filter(row => row.variant === variant);
      const metric = fn => median(sample.map(fn));
      variants[variant] = {
        readyMs: metric(r => r.readyMs), launchToFirstMs: metric(r => r.launchToFirst),
        firstMs: metric(r => r.first.ms), firstMaxMs: round(Math.max(...sample.map(r => r.first.ms))),
        secondMs: metric(r => r.second.ms),
        firstVisits: metric(r => r.first.visits), secondVisits: metric(r => r.second.visits),
        earlyTargetFetches: sample.filter(r => r.loads.some(f => f.path.endsWith(target) && f.ms < r.firstAt)).length,
        curveWeightFetches: sample.filter(r => r.loads.some(f => f.path === 'models/v3/compact.onnx')).length
      };
    }
    cases[scenario] = {variants, firstReductionPct: round(100 * (1 - variants['board-hint'].firstMs / variants.lazy.firstMs))};
  }
  summary[engine] = {browser: data.browser, cpu: data.cpu.trim(), cases,
    meetsAdoptionCriterion: cases['plane9-idle'].firstReductionPct >= 10};
}
writeFileSync(output, JSON.stringify(summary, null, 2) + '\n');
