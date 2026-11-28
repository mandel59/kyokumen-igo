// Reproduce the screen operating characteristics exactly under the stated pair model.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const plan = JSON.parse(fs.readFileSync(new URL('../plan.json', import.meta.url)));
const previous = JSON.parse(fs.readFileSync(plan.pilot + '/summary.json'));
const split = previous.matches.boards.flatMap(b=>b.pairScores).filter(x=>x===0.5).length / 24;
assert.equal(split, 0.625);
assert.equal(plan.screen.pairsPerBoard,8);
assert.equal(plan.boards.length,3);
function convolve(a,b) {
  const out = new Array(a.length + b.length - 1).fill(0);
  a.forEach((x,i)=>b.forEach((y,j)=>{out[i+j]+=x*y;}));
  return out;
}
const factorial=[1];
for(let n=1;n<=8;n++) factorial.push(n*factorial[n-1]);
const outcomes=[];
for(let wins=0;wins<=8;wins++) {
  for(let ties=0;ties<=8-wins;ties++) {
    const losses=8-wins-ties, points=2*wins+ties;
    const empirical=[losses/8,ties/8,wins/8];
    let bootstrap=[1];
    for(let j=0;j<8;j++) bootstrap=convolve(bootstrap,empirical);
    const ways=factorial[8]/(factorial[wins]*factorial[ties]*factorial[losses]);
    outcomes.push({wins,ties,losses,points,bootstrap,ways});
  }
}
function screenProbabilities(rate) {
  const pWin=rate-split/2, pLoss=1-split-pWin;
  const mass=o=>o.ways*pWin**o.wins*split**o.ties*pLoss**o.losses;
  let old=0,screen=0;
  for(const a of outcomes) for(const b of outcomes) {
    const ab=convolve(a.bootstrap,b.bootstrap);
    let running=0; const cdf=ab.map(x=>running+=x);
    for(const c of outcomes) {
      const weight=mass(a)*mass(b)*mass(c);
      const min=Math.min(a.points,b.points,c.points)/16;
      if(min>=plan.screen.minBoard && (a.points+b.points+c.points)/48>=plan.screen.minOverall) screen+=weight;
      if(min<0.5) continue;
      // Strictly positive lower improvement iff the bootstrap tail at 50% is below 2.5%.
      const atHalf=c.bootstrap.reduce((p,q,i)=>p+q*cdf[24-i],0);
      if(atHalf<0.025) old+=weight;
    }
  }
  return {old,screen};
}
function approximateConfirmation(rate) {
  // Normal approximation to the final stratified percentile bound, for sizing only.
  let seed=57823;
  const uniform=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const n=plan.independent.pairsPerBoard, interim=plan.independent.interimPairs;
  const trials=30000;
  let carries=0, passes=0;
  for(let i=0;i<trials;i++) {
    const sums=[0,0,0];let squares=0;
    for(let j=1;j<=n;j++) {
      for(let k=0;k<sums.length;k++) {
        const u=uniform();
        const value=u<rate-split/2?1:u<rate+split/2?0.5:0;
        sums[k]+=value;squares+=value*value;
      }
      const total=sums[0]+sums[1]+sums[2];
      if(j===interim) {
        if(total/(3*j)<plan.independent.minInterim) break;
        carries++;
      }
      if(j===n) {
        const se=Math.sqrt((squares-sums.reduce((s,x)=>s+x*x/n,0))/(9*n*(n-1)));
        if(total/(3*n)-1.96*se>0.5 && Math.min(...sums)/n>=plan.independent.minBoard) passes++;
      }
    }
  }
  return {trials,reachFull:carries/trials,approximatePass:passes/trials};
}
const results=[0.50,0.55,0.60].map(rate=>({rate,...screenProbabilities(rate),...approximateConfirmation(rate)}));
fs.writeFileSync(process.argv[2], JSON.stringify({split,results},null,2)+'\n');
