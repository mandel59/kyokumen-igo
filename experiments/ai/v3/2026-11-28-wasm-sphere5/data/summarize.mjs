// node summarize.mjs [new-output.json]
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';

const sources=[];
for (const engine of ['edge','firefox']) for (const fixture of ['screen','holdout','active-screen','active-holdout']) {
  const name=engine+'-'+fixture+'.json';
  const data=JSON.parse(readFileSync(new URL(name,import.meta.url)));
  assert.equal(engine,data.engine);
  assert.equal(fixture,data.fixture);
  const stats={},active=fixture.startsWith('active-'),repeats=active?8:6;
  const plies=[...new Set(data.rows.map(r=>r.ply))];
  const variants=active?['dense','active']:['dense','simd','tiles'];
  assert.equal(plies.length,3);
  assert.equal(data.rows.length,3*repeats*variants.length);
  assert.equal(data.parity.length,3*(variants.length-1));
  for (const v of variants) {
    const rows=data.rows.filter(r=>r.v===v);
    for (const ply of plies) for (let rep=0;rep<repeats;rep++) {
      const matches=rows.filter(r=>r.ply===ply && r.rep===rep);
      assert.equal(matches.length,1);
      const row=matches[0];
      assert.equal(row.visits,64);
      assert.ok(row.ms>0 && Number.isFinite(row.ms) && Number.isFinite(row.policyError));
      const ref=data.rows.find(r=>r.v==='dense' && r.ply===ply && r.rep===rep);
      assert.equal(row.match,ref.move===row.move);
    }
    const times=rows.map(r=>r.ms).sort((a,b)=>a-b);
    const medianMs=(times[times.length/2-1]+times[times.length/2])/2;
    const p95Ms=times[Math.ceil(times.length*.95)-1];
    const mismatches=rows.filter(r=>!r.match).length;
    stats[v]={samples:times.length,medianMs,p95Ms,mismatches,policyError:Math.max(...rows.map(r=>r.policyError))};
    if (v==='dense') continue;
    let maxRawError=0;
    for (const count of [1,4,8]) {
      const entries=data.parity.filter(r=>r.count===count && r.v===v);
      assert.equal(entries.length,1);
      assert.deepEqual(Object.keys(entries[0].errors).sort(),['ownership','policy','score','wdl']);
      for (const e of Object.values(entries[0].errors)) {
        assert.ok(Number.isFinite(e)&&e>=0);
        maxRawError=Math.max(e,maxRawError);
      }
    }
    const medianRatio=medianMs/stats.dense.medianMs,p95Ratio=p95Ms/stats.dense.p95Ms;
    Object.assign(stats[v],{maxRawError,medianRatio,p95Ratio,pass:!mismatches&&maxRawError<=.0002&&medianRatio<=.90&&p95Ratio<=1.03});
  }
  sources.push({name,browser:data.browser,plies,stats});
}
const passed=Object.fromEntries(['simd','tiles','active'].map(v=>[v,sources.filter(s=>s.stats[v]).every(s=>s.stats[v].pass)]));
const json=JSON.stringify({sources,passed},null,2)+'\n';
if (process.argv[2]) writeFileSync(process.argv[2],json,{flag:'wx'}); else process.stdout.write(json);
