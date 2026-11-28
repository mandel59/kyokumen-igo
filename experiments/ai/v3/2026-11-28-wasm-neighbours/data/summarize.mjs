// Run with node summarize.mjs raw.json [raw2.json ...]. Writes the summary to stdout.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {basename} from 'node:path';

const variants = ['dense', 'sparse', 'packed'];
const boards = ['sphere3','sphere4','sphere5','torus7','torus9','torus11','plane7','plane9','plane11'];
const heads = ['policy', 'wdl', 'score', 'ownership'];

function quantile(values, fraction) {
  assert.ok(values.length && values.every(Number.isFinite));
  return [...values].sort((a,b) => a-b)[Math.ceil(values.length*fraction)-1];
}

function summarize(path) {
  const {rows, parity, micro, browser, cpu} = JSON.parse(readFileSync(path));
  const stats = {};
  assert.equal(rows.length, 243);
  assert.equal(parity.length, 36);
  assert.equal(micro.length, 24);

  for (const v of variants) {
    const sample = rows.filter(row => row.v === v);
    const boardMs = {};
    for (const tag of boards) {
      const board = sample.filter(row => row.tag === tag);
      const positions = new Set(board.map(row => row.ply));
      assert.equal(positions.size, 3);
      for (const ply of positions) {
        const repeats = board.filter(row => row.ply === ply);
        assert.deepEqual(repeats.map(row => row.repeat).sort(), [0, 1, 2]);
        for (const row of repeats) {
          assert.equal(row.visits, 64);
          assert.equal(row.stop, 'visits');
          assert.ok(row.ms > 0 && Number.isFinite(row.ms));
          const baseline = rows.find(ref => ref.v === 'dense' && ref.tag === tag && ref.ply === ply && ref.repeat === row.repeat);
          assert.equal(row.match, baseline.move === row.move);
        }
      }
      boardMs[tag] = quantile(board.map(row => row.ms), .5);
    }
    const medianMs = quantile(sample.map(row => row.ms), .5);
    const p95Ms = quantile(sample.map(row => row.ms), .95);
    const mismatches = sample.filter(row => !row.match);
    stats[v] = {turns:sample.length, medianMs, p95Ms, boardMs, moveDisagreements:mismatches.length,
      positionsWithDifferentMove:[...new Set(mismatches.map(row => row.tag + '@' + row.ply))],
      maxVisitPolicyError:Math.max(...sample.map(row => row.policyError))};
    if (v === 'dense') continue;

    const maxError = Object.fromEntries(heads.map(head => [head,0]));
    for (const tag of boards) {
      for (const count of [1,8]) {
        const items = parity.filter(row => row.v === v && row.tag === tag && row.count === count);
        assert.equal(items.length, 1);
        for (const head of heads) {
          const value = items[0].errors[head];
          assert.ok(Number.isFinite(value) && value >= 0);
          maxError[head] = Math.max(maxError[head], value);
        }
      }
    }
    const baseline = stats.dense;
    const boardRatio = Object.fromEntries(boards.map(tag => [tag, boardMs[tag]/baseline.boardMs[tag]]));
    const criteria = {
      moves:mismatches.length === 0,
      outputs:Math.max(...Object.values(maxError)) <= 2e-4,
      median:medianMs <= baseline.medianMs*.90,
      p95:p95Ms <= baseline.p95Ms*1.03,
      eachBoard:Object.values(boardRatio).every(r => r <= 1.05)
    };
    Object.assign(stats[v], {maxError, boardRatio, criteria, passes:Object.values(criteria).every(Boolean)});
  }
  const microMedianMs = {};
  for (const tag of ['sphere5','torus7','plane11']) {
    for (const count of [1,8]) {
      const values = {};
      for (const name of ['identity','adj','linear','full']) {
        const samples = micro.filter(r => r.tag === tag && r.count === count && r.name === name);
        assert.equal(samples.length, 1);
        assert.equal(samples[0].ms.length, 3);
        values[name] = quantile(samples[0].ms, .5);
      }
      microMedianMs[tag+'-batch'+count] = values;
    }
  }
  return {source:basename(path), browser, cpu, stats, microMedianMs};
}

assert.ok(process.argv.length > 2, 'supply at least one raw results file');
console.log(JSON.stringify(process.argv.slice(2).map(summarize), null, 2));
