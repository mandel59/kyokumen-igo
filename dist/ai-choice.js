// Which AI plays is the viewer's choice on this device, saved apart from any game.
export const AI_CHOICE_KEY='surface-go:ai:v1';
export const AI_CHOICES=['v2','v3'];
export const DEFAULT_AI='v2';

export function normalizeAIChoice(data){
  return typeof data?.ai==='string'&&AI_CHOICES.includes(data.ai)?data.ai:DEFAULT_AI;
}

export function loadAIChoice(storage){
  try{
    storage??=window.localStorage;
    const raw=storage.getItem(AI_CHOICE_KEY);
    return normalizeAIChoice(raw===null?null:JSON.parse(raw));
  }catch{
    return DEFAULT_AI;
  }
}

export function saveAIChoice(ai,storage){
  try{
    storage??=window.localStorage;
    storage.setItem(AI_CHOICE_KEY,JSON.stringify({ai:normalizeAIChoice({ai})}));
    return true;
  }catch{
    return false;
  }
}

const SEARCH_KEY='surface-go:search:v1';
const VISITS=[0,8,16,32,64,128,256,512,1024,4096];
const TIMES=[0,100,200,300,500,1000,3000,10000];
export function searchSettings(value){
 const visits=VISITS.includes(value?.visits)?value.visits:64;
 let time=TIMES.includes(value?.time)?value.time:0;
 if(!visits&&!time)time=300;
 const depth=[1,2,3,4].includes(value?.depth)?value.depth:4;
 return {visits,time,depth};
}
export function loadSearchSettings(){
 try{return searchSettings(JSON.parse(window.localStorage.getItem(SEARCH_KEY)));}catch{return searchSettings();}
}
export function saveSearchSettings(settings){
 try{window.localStorage.setItem(SEARCH_KEY,JSON.stringify(searchSettings(settings)));}catch{}
}
