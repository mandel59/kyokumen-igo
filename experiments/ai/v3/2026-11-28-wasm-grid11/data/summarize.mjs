import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';

const variants=['dense','tiles','gather'],sources=[];
for (const kind of ['torus','plane']) for (const engine of ['edge','firefox']) for (const fixture of ['screen','holdout']) {
 const file=engine+'-'+kind+'-'+fixture+'.json';
 const data=JSON.parse(readFileSync(new URL(file,import.meta.url)));
 assert.deepEqual([data.engine,data.kind,data.fixture],[engine,kind,fixture]);
 assert.equal(data.rows.length,108);
 assert.equal(data.parity.length,6);
 const stats={},plies=[...new Set(data.rows.map(r=>r.ply))];
 assert.equal(plies.length,3);
 for (const v of variants) {
  const sample=data.rows.filter(r=>r.v===v);
  for (const ply of plies) for (let rep=0;rep<12;rep++) {
   const rows=sample.filter(r=>r.ply===ply&&r.rep===rep);
   assert.equal(rows.length,1);
   const r=rows[0],baseline=data.rows.find(b=>b.ply===ply&&b.rep===rep&&b.v==='dense');
   assert.equal(r.visits,64);
   assert.equal(r.match,r.move===baseline.move);
   assert.ok(Number.isFinite(r.ms)&&r.ms>0&&Number.isFinite(r.policyError));
  }
  const times=sample.map(r=>r.ms).sort((a,b)=>a-b);
  const medianMs=(times[17]+times[18])/2,p95Ms=times[34];
  const mismatches=sample.filter(r=>!r.match).length;
  stats[v]={medianMs,p95Ms,mismatches,maxPolicyError:Math.max(...sample.map(r=>r.policyError))};
  if(v==='dense') continue;
  const errors=[];
  for(const count of [1,4,8]) {
   const rows=data.parity.filter(r=>r.v===v&&r.count===count);
   assert.equal(rows.length,1);
   assert.deepEqual(Object.keys(rows[0].errors).sort(),['ownership','policy','score','wdl']);
   errors.push(...Object.values(rows[0].errors));
  }
  assert.ok(errors.every(e=>Number.isFinite(e)&&e>=0));
  const rawError=Math.max(...errors);
  const medianRatio=medianMs/stats.dense.medianMs,p95Ratio=p95Ms/stats.dense.p95Ms;
  Object.assign(stats[v],{rawError,medianRatio,p95Ratio,pass:!mismatches&&rawError<=.0002&&medianRatio<=.90&&p95Ratio<=1.03});
 }
 sources.push({file,engine,kind,fixture,browser:data.browser,plies,stats});
}
const selected={};
for(const kind of ['torus','plane']) {
 const runs=sources.filter(s=>s.kind===kind);
 const passing=variants.slice(1).filter(v=>runs.every(s=>s.stats[v].pass));
 const score=v=>runs.reduce((sum,s)=>sum+Math.log(s.stats[v].medianRatio),0)/runs.length;
 selected[kind]=passing.sort((a,b)=>score(a)-score(b))[0]??null;
}
const json=JSON.stringify({sources,selected},null,2)+'\n';
if(process.argv[2]) writeFileSync(process.argv[2],json,{flag:'wx'});else process.stdout.write(json);
