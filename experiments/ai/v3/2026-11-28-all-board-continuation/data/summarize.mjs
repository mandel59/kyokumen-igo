import assert from 'node:assert/strict';
import {join} from 'node:path';
import {plan,boardSpec,read,storeResult} from './common.mjs';
const [out]=process.argv.slice(2),boards={},models={};
let games=0,trainPositions=0,validationPositions=0;
function brief(stats){
  return {games:stats.games,completed:stats.completed,wins:stats.wins,draws:stats.draws,losses:stats.losses,
    capped:stats.capped,rate:stats.scoreRate,interval95:stats.pairedBootstrap?.interval95??null};
}
for(const board of plan.boards){
  const dir=join(out,board),{group,parent}=boardSpec(board);
  const audit=read(join(dir,'data-audit.json')),split=read(join(dir,'split.json')),screen=read(join(dir,'screen.json'));
  const m=read(join(out,'models',group,'candidate','manifest.json'));
  const confirm=screen.advance?read(join(dir,'confirm.json')):null;
  assert.equal(screen.model,m.sha256);assert.equal(screen.opponent,m.baseModel);
  assert.equal(m.baseModel,parent.model);assert.equal(screen.stats.games,2*plan.screenPairs);
  if(confirm){assert.equal(confirm.model,m.sha256);assert.equal(confirm.stats.games,2*plan.confirmPairs);}
  const key='board/'+board,initial=m.initialValidationGroups[key],trained=m.validationGroups[key];
  const freshGroups=split.validationGames.map(id=>'game/'+board+'/'+id);
  const mean=(groups,metric)=>freshGroups.reduce((sum,key)=>sum+groups[key][metric],0)/freshGroups.length;
  const freshValidation=Object.fromEntries(['policyKL','policyTop1','wdlBrier'].map(metric=>[metric,
    [mean(m.initialValidationGroups,metric),mean(m.validationGroups,metric)]]));
  const record={freshValidation,...audit,trainGames:split.trainGames.length,validationGames:split.validationGames.length,group,
    validation:{positions:trained.positions,policyKL:[initial.policyKL,trained.policyKL],wdlBrier:[initial.wdlBrier,trained.wdlBrier]},
    parent:parent.model,candidate:m.sha256,screen:brief(screen.stats),confirmation:confirm?brief(confirm.stats):null,
    oneSidedP:confirm?.oneSidedP??null,qualified:confirm?.passed??false};
  models[board]={hash:record.qualified?m.sha256:parent.model,
    weights:record.qualified?join(out,'models',group,'candidate','weights.pt').replaceAll('\\','/'):parent.parent+'/weights.pt',
    evidence:board+'/'+(confirm?'confirm':'screen')+'.json'};
  boards[board]=record;games+=audit.games;trainPositions+=audit.trainPositions;validationPositions+=audit.validationPositions;
}
storeResult(join(out,'qualified.json'),{visits:plan.student,boards:models});
storeResult(join(out,'summary.json'),{base:plan.base,games,trainPositions,validationPositions,boards});
