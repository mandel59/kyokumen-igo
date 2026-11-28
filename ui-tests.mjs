import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chooseMove as legacyChooseMove} from './tools/ai-tuner/legacy-v1.mjs';
const html=readFileSync(new URL('./dist/index.html',import.meta.url),'utf8'),css=readFileSync(new URL('./dist/style.css',import.meta.url),'utf8');const validIds=new Set([...html.matchAll(/id="([^"]+)"/g)].map(m=>m[1]));
let painted=null,paintCount=0;
const noop=()=>{};const context=new Proxy({createImageData:(width,height)=>({width,height,data:new Uint8ClampedArray(width*height*4)}),putImageData:image=>{painted=image;paintCount++;},createRadialGradient:()=>({addColorStop:noop})},{get:(o,k)=>k in o?o[k]:noop,set:(o,k,v)=>(o[k]=v,true)});
const viewport={width:Number(process.env.UI_WIDTH||360),height:Number(process.env.UI_HEIGHT||640)};const landscape=viewport.width>viewport.height&&viewport.height<540;const boardWidth=viewport.width-(landscape?218:20);const boardHeight=viewport.height-(landscape?132:285);
const elements=new Map();function el(id){assert.ok(validIds.has(id),'DOM ID exists: '+id);if(!elements.has(id)){const e={id,style:{},disabled:false,hidden:false,textContent:'',value:({boardKind:'sphere',opponent:'ai',humanColor:'1',size:'4',komi:'6.5'})[id]||'',selectedIndex:1,checked:false,events:{},classList:{toggle:noop},getContext:()=>context,getBoundingClientRect:()=>({width:boardWidth,height:boardHeight,left:0,top:0}),setAttribute:noop,setPointerCapture:noop,addEventListener(k,f){this.events[k]=f;},showModal(){this.open=true;},close(){this.open=false;},focus(){document.activeElement=this;}};Object.defineProperty(e,'innerHTML',{set(v){this.html=v;this.value=v.includes('value="7"')?'9':'4';}});elements.set(id,e);}return elements.get(id);}
globalThis.document={getElementById:el};const coarsePointer={matches:true};globalThis.window={devicePixelRatio:Number(process.env.UI_DPR||1),matchMedia:query=>query==='(pointer: coarse)'?coarsePointer:{matches:false}};globalThis.ResizeObserver=class{constructor(f){this.f=f}observe(){this.f()}};globalThis.confirm=()=>true;
await import('./dist/app.js');
assert.equal(el('moveCount').textContent,'0 手');assert.equal(el('topologyName').textContent,'球面盤');assert.equal(el('nodeCount').textContent,'98 INTERSECTIONS');
assert.doesNotMatch(el('status').textContent,/盤の裏側|黒から始め|両方の図から|展開図から/);
// Gesture words start from the primary pointer (touch here) and follow the pointer actually used.
const gestureWords=()=>[el('boardHint').textContent,el('rulesPlaceWord').textContent,el('rulesRotateWord').textContent,el('rulesRotateCaption').textContent];
assert.deepEqual(gestureWords(),['スワイプで回転 · タップで着手','タップ','スワイプ','スワイプで回転']);
window.onpointerdown({pointerType:'mouse'});
assert.deepEqual(gestureWords(),['ドラッグで回転 · クリックで着手','クリック','ドラッグ','ドラッグで回転']);
window.onpointerdown({pointerType:'pen'});assert.equal(el('boardHint').textContent,'スワイプで回転 · タップで着手','pen reads as touch');
coarsePointer.onchange({matches:false});assert.equal(el('boardHint').textContent,'ドラッグで回転 · クリックで着手','primary pointer change');
window.onpointerdown({});assert.equal(el('boardHint').textContent,'ドラッグで回転 · クリックで着手','events without a pointer type change nothing');
el('viewToggle').onclick();assert.equal(el('boardHint').textContent,'全 98 点 · クリックで着手');
el('inspect').checked=true;el('inspect').onchange();assert.equal(el('boardHint').textContent,'交点を選ぶと、隣接点が光ります');
el('map').events.keydown({key:'ArrowRight',preventDefault:noop});const pointHint=el('boardHint').textContent;
window.onpointerdown({pointerType:'touch'});assert.equal(el('boardHint').textContent,pointHint,'a contextual hint is not replaced');
el('inspect').checked=false;el('inspect').onchange();assert.equal(el('boardHint').textContent,'全 98 点 · タップで着手');
el('viewToggle').onclick();assert.equal(el('boardHint').textContent,'スワイプで回転 · タップで着手');

const expectedRatio=Math.min(Math.max(1.5,window.devicePixelRatio),3,Math.sqrt(3000000/(boardWidth*boardHeight)));
assert.equal(el('board').width,Math.round(boardWidth*expectedRatio));
assert.equal(el('board').height,Math.round(boardHeight*expectedRatio));
assert.ok(painted?.data.some((value,index)=>index%4===3&&value===255),'software framebuffer reaches canvas');
// Pointer input uses the rendered fragment/visible-intersection picker.
const {renderSurface}=await import('./dist/surface-renderer.js');
const {createTopology:makeTopology}=await import('./dist/engine.js');
const initialFrame=renderSurface({topology:makeTopology('sphere',4),board:new Int8Array(98),width:boardWidth,height:boardHeight});
const clickable=initialFrame.points.find(p=>p.visible&&initialFrame.pick(p.x,p.y)===p.i);
const pointer={currentTarget:el('board'),pointerId:1,clientX:clickable.x,clientY:clickable.y};
el('board').events.pointerdown(pointer);el('board').events.pointerup(pointer);
assert.equal(el('moveCount').textContent,'1 手');el('undo').onclick();
// Spherical global map: every original point has a clickable projected position.
const {sphereProjection}=await import('./dist/sphere-projection.js');
const {createTopology}=await import('./dist/engine.js');
assert.equal(el('viewToggle').hidden,false);assert.equal(el('viewToggle').textContent,'全球図');
el('viewToggle').onclick();assert.equal(el('mapSection').hidden,false);assert.equal(el('surfaceSection').hidden,true);
const layout=sphereProjection(createTopology('sphere',4),boardWidth,boardHeight);
el('inspect').checked=true;el('inspect').onchange();
const repeated=layout.points.find(p=>layout.points.filter(q=>q.i===p.i).length===2);
assert.ok(repeated,'equator points appear in both projections');
el('map').events.click({currentTarget:el('map'),clientX:repeated.x,clientY:repeated.y});
assert.match(el('boardHint').textContent,new RegExp('交点 '+(repeated.i+1)+' · 隣接'));
assert.doesNotMatch(el('boardHint').textContent,/裏側/);
el('inspect').checked=false;el('inspect').onchange();
el('map').events.click({currentTarget:el('map'),clientX:repeated.x,clientY:repeated.y});
assert.equal(el('moveCount').textContent,'1 手');
el('viewToggle').onclick();assert.equal(el('mapSection').hidden,true);assert.equal(el('moveCount').textContent,'1 手');
el('undo').onclick();assert.equal(el('moveCount').textContent,'0 手');
el('viewToggle').onclick();el('map').events.keydown({key:'ArrowRight',preventDefault:noop});el('map').events.keydown({key:'Enter',preventDefault:noop});
assert.equal(el('moveCount').textContent,'1 手');el('undo').onclick();el('viewToggle').onclick();
el('board').events.keydown({key:'Enter',preventDefault:noop});assert.equal(el('moveCount').textContent,'1 手');assert.equal(el('turnText').textContent,'AI が考えています');
await new Promise(r=>setTimeout(r,550));assert.equal(el('moveCount').textContent,'2 手');assert.equal(el('turnText').textContent,'あなたの番です');el('undo').onclick();assert.equal(el('moveCount').textContent,'0 手');
el('torusTab').onclick();assert.equal(el('topologyName').textContent,'トーラス盤');assert.equal(el('mapSection').hidden,true);assert.equal(el('viewToggle').hidden,false);el('viewToggle').onclick();assert.equal(el('mapSection').hidden,false);assert.equal(el('surfaceSection').hidden,true);el('map').events.keydown({key:'Enter',preventDefault:noop});await new Promise(r=>setTimeout(r,550));assert.equal(el('moveCount').textContent,'2 手');el('viewToggle').onclick();assert.equal(el('mapSection').hidden,true);assert.equal(el('surfaceSection').hidden,false);assert.equal(el('nodeCount').textContent,'81 INTERSECTIONS');
// After one pass the status names both sides: the game ends only if the other side passes too.
el('pass').onclick();assert.match(el('status').textContent,/^あなたがパスしました。AI もパスすると終局です。/);el('undo').onclick();assert.doesNotMatch(el('status').textContent,/パスしました/);
el('settingsOpen').onclick();assert.equal(el('settingsDialog').open,true);el('opponent').value='human';el('newGame').onclick();assert.equal(el('settingsDialog').open,false);el('pass').onclick();assert.match(el('status').textContent,/^黒がパスしました。白もパスすると終局です。/);el('pass').onclick();assert.match(el('status').textContent,/終局/);assert.equal(el('pass').disabled,true);el('undo').onclick();assert.equal(el('pass').disabled,false);
el('rulesOpen').onclick();assert.equal(el('rulesDialog').open,true);el('rulesClose').onclick();assert.equal(el('rulesDialog').open,false);
el('opponent').value='ai';el('humanColor').value='2';el('newGame').onclick();assert.equal(el('turnText').textContent,'AI が考えています');el('sphereTab').onclick();await new Promise(r=>setTimeout(r,550));assert.equal(el('moveCount').textContent,'1 手');assert.equal(el('turnText').textContent,'あなたの番です');
// Board-kind changes in the dialog are drafts until the new-game confirmation.
el('settingsOpen').onclick();
assert.equal(el('boardKind').value,'sphere');
el('boardKind').value='torus';el('boardKind').onchange();
assert.equal(el('size').value,'9');assert.equal(el('sizeDetail1').textContent,'9 × 9');
assert.equal(el('topologyName').textContent,'球面盤');
assert.equal(el('moveCount').textContent,'1 手');
el('settingsClose').onclick();
// The visible controls are segmented radio groups and a komi stepper writing into the same fields.
el('settingsOpen').onclick();
const choiceState=()=>['opponent_ai','opponent_human','humanColor_1','humanColor_2','boardKind_sphere','boardKind_torus','size_0','size_1','size_2'].filter(id=>el(id).checked).join();
assert.equal(choiceState(),'opponent_ai,humanColor_2,boardKind_sphere,size_1');
el('opponent_human').onchange();assert.equal(el('opponent').value,'human');assert.equal(el('humanColor_1').disabled,true,'own colour is moot for two players');
el('opponent_ai').onchange();assert.equal(el('humanColor_2').disabled,false);
el('humanColor_1').onchange();assert.equal(el('humanColor').value,'1');
el('size_2').onchange();assert.equal(el('size').value,'5');assert.equal(el('sizeDetail2').textContent,'152 交点');
el('boardKind_torus').onchange();assert.equal(el('boardKind').value,'torus');assert.equal(el('size').value,'11','large stays large on the other board');assert.equal(el('sizeDetail2').textContent,'11 × 11');
assert.equal(choiceState(),'opponent_ai,humanColor_1,boardKind_torus,size_2');
for(let i=0;i<25;i++)el('komiDown').onclick();
assert.equal(el('komi').value,'0');assert.equal(el('komiValue').textContent,'0 目');assert.equal(el('komiDown').disabled,true);assert.equal(el('komiUp').disabled,false);
el('komiUp').onclick();assert.equal(el('komi').value,'0.5');
for(let i=0;i<25;i++)el('komiUp').onclick();
assert.equal(el('komi').value,'9.5');assert.equal(el('komiUp').disabled,true);
// Closing discards the draft: the controls show the applied settings again.
el('settingsClose').onclick();el('settingsOpen').onclick();
assert.equal(choiceState(),'opponent_ai,humanColor_2,boardKind_sphere,size_1');assert.equal(el('komiValue').textContent,'6.5 目');
el('settingsClose').onclick();
el('settingsOpen').onclick();
assert.equal(el('boardKind').value,'sphere');
assert.equal(el('size').value,'4');
el('boardKind').value='torus';el('boardKind').onchange();
el('opponent').value='human';
globalThis.confirm=()=>false;
el('newGame').onclick();
assert.equal(el('topologyName').textContent,'球面盤');
assert.equal(el('settingsDialog').open,true);
globalThis.confirm=()=>true;
el('newGame').onclick();
assert.equal(el('topologyName').textContent,'トーラス盤');
assert.equal(el('nodeCount').textContent,'81 INTERSECTIONS');
assert.equal(el('moveCount').textContent,'0 手');
el('settingsOpen').onclick();
assert.equal(el('boardKind').value,'torus');
el('boardKind').value='sphere';el('boardKind').onchange();
el('settingsDialog').events.cancel();
assert.equal(el('boardKind').value,'torus');
assert.equal(el('size').value,'9');
// Drag frames coalesce, but pointerup flushes the final full-resolution camera.
const frames=[];globalThis.requestAnimationFrame=f=>{frames.push(f);};
const event={currentTarget:el('board'),pointerId:2,clientX:120,clientY:100};
el('board').events.pointerdown(event);
el('board').events.pointermove({...event,clientX:145,clientY:110});
el('board').events.pointermove({...event,clientX:170,clientY:120});
assert.equal(frames.length,1,'drag events coalesce into one scheduled frame');
frames.shift()();
assert.ok(el('board').width<Math.round(boardWidth*expectedRatio),'drag uses temporary low resolution');
el('board').events.pointermove({...event,clientX:180,clientY:125});
const beforeRelease=paintCount;
el('board').events.pointerup({...event,clientX:170,clientY:120});
assert.ok(paintCount>beforeRelease,'release flushes final frame without awaiting RAF');
assert.equal(el('board').width,Math.round(boardWidth*expectedRatio),'release restores high-DPI resolution');
const finalPixels=painted.data.slice(),afterRelease=paintCount;frames.shift()();
assert.deepEqual(painted.data,finalPixels,'queued frame cannot revert released camera');
assert.equal(paintCount,afterRelease,'queued frame after release does not upload an unchanged image');
const reusedImage=painted;
el('board').events.pointerleave();const beforeHover=paintCount;
el('board').events.pointermove({...event,clientX:-10,clientY:-10});
el('board').events.pointermove({...event,clientX:-11,clientY:-11});
assert.equal(frames.length,1,'hover events coalesce');frames.shift()();
assert.equal(paintCount,beforeHover,'moving over the same empty area does not upload the framebuffer');
el('board').events.keydown({key:'ArrowRight',preventDefault:noop});
assert.ok(paintCount>beforeHover,'changing the selected point repaints its highlight');
assert.strictEqual(painted,reusedImage,'highlight changes reuse the canvas ImageData');
el('inspect').onchange();
// Information dialog is read-only: repeated opens/dismissals leave board, view and settings alone.
assert.match(html,/<dialog id="aboutDialog" aria-labelledby="aboutTitle">/);
assert.match(html,/<button id="aboutOpen"[^>]*aria-haspopup="dialog"[^>]*aria-controls="aboutDialog"/);
assert.match(html,/<button id="aboutClose"[^>]*autofocus/);
assert.match(html,/<a href="https:\/\/github.com\/mandel59\/kyokumen-igo" target="_blank" rel="noopener noreferrer">/);
const infoState=()=>JSON.stringify(['moveCount','topologyName','turnText','status','komiLabel','boardHint'].map(id=>el(id).textContent).concat(['opponent','humanColor','boardKind','size','komi'].map(id=>el(id).value),el('mapSection').hidden,el('surfaceSection').hidden));
const beforeInfo=infoState(),beforeInfoPaints=paintCount,beforeInfoPixels=painted.data.slice();
for(const closeId of ['aboutClose','aboutDone','aboutClose']){
 el('aboutOpen').onclick();assert.equal(el('aboutDialog').open,true);
 el('aboutOpen').onclick();assert.equal(el('aboutDialog').open,true);
 el(closeId).onclick();assert.equal(el('aboutDialog').open,false);
 assert.equal(infoState(),beforeInfo);assert.equal(paintCount,beforeInfoPaints);assert.deepEqual(painted.data,beforeInfoPixels);
}
// Escape is native dialog behavior; no cancellation override blocks it.
assert.equal(el('aboutDialog').events.cancel,undefined);
el('aboutOpen').onclick();el('aboutDialog').close();el('aboutOpen').onclick();el('aboutDone').onclick();
assert.equal(infoState(),beforeInfo);
// The rule points are a list, the page explains what a shared record link contains, and it leads to the tutorial.
const aboutHTML=html.slice(html.indexOf('<dialog id="aboutDialog"'));
assert.deepEqual([...aboutHTML.slice(0,aboutHTML.indexOf('id="aboutPanel3"')).matchAll(/<dt>([^<]+)<\/dt>/g)].map(m=>m[1]),['石を置く','石を取る','打てない手','パス','終局','数え方','コミ']);
assert.match(aboutHTML,/棋譜のリンクには、盤・コミ・全手順/);
// Without Web Workers the AI loads on the page itself at startup, and the AI tab says so.
for(let wait=0;wait<100&&/読み込み中/.test(String(el('aiBackend').textContent));wait++)await new Promise(r=>setTimeout(r,20));
assert.equal(String(el('aiName').textContent),'Kyokugo AI v2');
assert.match(String(el('aiBackend').textContent),/^JavaScript.*Web Worker を使えないため/,'this device runs the JS version on the page');
// v3 needs a Worker, so without one it cannot be chosen.
assert.equal(el('aiChoice_v3').disabled,true);assert.equal(el('aiChoice_v2').disabled,false);assert.match(String(el('aiV3Note').textContent),/使えません/);
el('aiChoice_v3').checked=true;el('aiChoice_v3').onchange();
assert.equal(el('aiChoice_v2').checked,true,'the choice stays v2');assert.equal(String(el('aiName').textContent),'Kyokugo AI v2');
el('aboutOpen').onclick();el('aboutTutorial').onclick();
assert.equal(el('aboutDialog').open,false);assert.equal(el('rulesDialog').open,true);assert.match(el('rulesProgress').textContent,/^1 \/ 7/);
el('rulesClose').onclick();assert.equal(infoState(),beforeInfo);assert.equal(paintCount,beforeInfoPaints);
// Tutorial is seven one-idea pages, each with a figure, bounded navigation and a read-only live game.
assert.match(html,/<dialog id="rulesDialog" aria-labelledby="rulesTitle">/);
assert.doesNotMatch(html,/about-details/);
const tutorialHTML=html.slice(html.indexOf('<dialog id="rulesDialog"'),html.indexOf('<dialog id="aboutDialog"'));
assert.doesNotMatch(tutorialHTML,/スーパーコウ|正距方位|ニューラル|標準/);
assert.match(html.slice(html.indexOf('<dialog id="aboutDialog"')),/位置的スーパーコウ/);
const tutorialPages=[...tutorialHTML.matchAll(/<section id="rulesStep\d"[\s\S]*?<\/section>/g)].map(m=>m[0]);
assert.equal(tutorialPages.length,7);
for(const page of tutorialPages){
 assert.equal(page.match(/<svg class="tutorial-figure" viewBox="0 0 300 132" aria-hidden="true">/g)?.length,1,'one same-sized figure per page');
 assert.doesNotMatch(page,/\shidden[\s>]/,'pages are never removed from layout');
}
// Size stability: pages share one grid cell and inactive ones are inert and invisible, so paging cannot resize the dialog.
assert.match(css,/\.tutorial-step\{grid-area:1\/1/);
assert.match(css,/\.tutorial-step\[inert\]\{visibility:hidden\}/);
const checkPage=n=>{
 assert.match(el('rulesProgress').textContent,new RegExp('^'+(n+1)+' / 7 · '));
 for(let i=0;i<7;i++)assert.equal(el('rulesStep'+i).inert,i!==n);
 assert.deepEqual([...el('rulesDots').html.matchAll(/<i( class="current")?><\/i>/g)].map(m=>!!m[1]),[0,1,2,3,4,5,6].map(i=>i===n));
 assert.equal(el('rulesPrev').disabled,n===0);
 assert.equal(el('rulesDone').textContent,n===6?'盤に戻る':'次へ');
 assert.equal(el('rulesPages').scrollTop,0);
 assert.equal(infoState(),beforeInfo);assert.equal(paintCount,beforeInfoPaints);assert.deepEqual(painted.data,beforeInfoPixels);
};
el('rulesOpen').onclick();checkPage(0);el('rulesPrev').onclick();checkPage(0);
for(let i=1;i<7;i++){el('rulesPages').scrollTop=90;el('rulesDone').onclick();checkPage(i);}
el('rulesPrev').onclick();checkPage(5);el('rulesDone').onclick();checkPage(6);
el('rulesDone').onclick();assert.equal(el('rulesDialog').open,false);
el('rulesOpen').onclick();checkPage(0);el('rulesDone').onclick();checkPage(1);
// Returning to the first page moves focus off the button that becomes disabled.
document.activeElement=el('rulesPrev');el('rulesPrev').onclick();checkPage(0);assert.equal(document.activeElement,el('rulesDone'));
el('rulesClose').onclick();
el('rulesOpen').onclick();checkPage(0);
assert.equal(el('rulesDialog').events.cancel,undefined,'native Escape dismissal not blocked');
el('rulesDone').onclick();el('rulesDialog').close();el('rulesOpen').onclick();checkPage(0);el('rulesClose').onclick();
// A finished game is shared as a URL-fragment record; opening one is a read-only replay.
const {decodeRecord}=await import('./dist/record.js');
el('board').events.keydown({key:'Enter',preventDefault:noop});el('pass').onclick();el('pass').onclick();
assert.equal(el('pass').hidden,true);assert.equal(el('shareRecord').hidden,false);
let copied=null;Object.defineProperty(globalThis,'navigator',{value:{clipboard:{writeText:async text=>{copied=text;}}},configurable:true});
window.location={href:'https://example.test/igo/?x=1#old',pathname:'/igo/',search:'?x=1',hash:'#old'};
window.history={replaceState(state,title,url){window.location.hash='';window.location.href='https://example.test'+url;}};
await el('shareRecord').onclick();
assert.match(el('status').textContent,/^終局 · 面積方式/,'copying keeps the result line');assert.match(el('shareStatus').textContent,/コピーしました/);assert.match(el('shareRecord').textContent,/コピーしました/);
assert.match(copied,/^https:\/\/example\.test\/igo\/\?x=1#kifu=[A-Za-z0-9_-]+$/);
const sharedCode=copied.split('#kifu=')[1],sharedGame=decodeRecord(sharedCode).game;
assert.equal(sharedGame.moves,3);assert.equal(sharedGame.ended,true);
el('undo').onclick();assert.equal(el('shareRecord').hidden,true);assert.equal(el('pass').hidden,false);
const ownMoves=el('moveCount').textContent;
window.location.hash='#kifu='+sharedCode;window.onhashchange();
assert.equal(el('replayControls').hidden,false);assert.equal(el('gameActions').hidden,true);
assert.equal(el('moveCount').textContent,'3 / 3 手');assert.match(el('turnText').textContent,/^棋譜 · /);assert.match(el('status').textContent,/^終局/);
assert.equal(el('blackWho').textContent,'先手');assert.equal(el('whiteWho').textContent,'後手');
el('board').events.keydown({key:'Enter',preventDefault:noop});assert.equal(el('moveCount').textContent,'3 / 3 手','replay never places stones');
el('replayPrev').onclick();assert.equal(el('moveCount').textContent,'2 / 3 手');assert.equal(el('status').textContent,'2 手目 · 白がパス');
el('replaySlider').value='0';el('replaySlider').oninput();assert.equal(el('moveCount').textContent,'0 / 3 手');assert.equal(el('status').textContent,'対局開始');assert.equal(el('replayPrev').disabled,true);
el('replayNext').onclick();assert.equal(el('moveCount').textContent,'1 / 3 手');assert.equal(el('status').textContent,'1 手目 · 黒');assert.equal(el('replaySlider').value,1);
el('replayClose').onclick();
assert.equal(el('replayControls').hidden,true);assert.equal(el('gameActions').hidden,false);assert.equal(el('moveCount').textContent,ownMoves);
assert.equal(window.location.hash,'');
// A damaged link leaves the current game alone.
window.location.hash='#kifu=AAAA';window.onhashchange();
assert.equal(el('replayControls').hidden,true);assert.equal(el('moveCount').textContent,ownMoves);
assert.equal(el('status').textContent,'共有された棋譜を読み込めませんでした。');assert.equal(window.location.hash,'');
// A new game can be started straight from a record. The settings draft and the confirmation
// refer to the player's own game (a 9×9 torus with moves), not to the small sphere on screen.
const engine=await import('./dist/engine.js'),{encodeRecord}=await import('./dist/record.js');
const smallRecord=new engine.Game(engine.createTopology('sphere',3),.5);smallRecord.pass();smallRecord.pass();
const openSmallRecord=()=>{window.location.hash='#kifu='+encodeRecord(smallRecord,1);window.onhashchange();assert.equal(el('replayControls').hidden,false);assert.equal(el('topologyName').textContent,'球面盤');};
openSmallRecord();
el('settingsOpen').onclick();assert.equal(el('settingsDialog').open,true);
assert.equal(el('boardKind').value,'torus','draft starts from the own board, not the record');assert.equal(el('size').value,'9');
globalThis.confirm=()=>false;el('newGame').onclick();
assert.equal(el('replayControls').hidden,false,'declining keeps the record open');assert.equal(el('moveCount').textContent,'2 / 2 手');
globalThis.confirm=()=>true;el('newGame').onclick();
assert.equal(el('settingsDialog').open,false);assert.equal(el('replayControls').hidden,true);assert.equal(el('gameActions').hidden,false);
assert.equal(el('topologyName').textContent,'トーラス盤');assert.equal(el('moveCount').textContent,'0 手');assert.equal(window.location.hash,'');
// A record shows its board as a summary; the board tabs are hidden and do nothing.
openSmallRecord();
assert.equal(el('kindTabs').inert,true);assert.equal(el('sizeTabs').inert,true);assert.equal(el('boardSummary').hidden,false);assert.equal(el('boardSummary').textContent,'球面 · 小 · 56 交点');
globalThis.confirm=()=>{throw new Error('locked tabs must not ask');};
el('torusTab').onclick();el('sizeLarge').onclick();assert.equal(el('replayControls').hidden,false);assert.equal(el('topologyName').textContent,'球面盤');
el('replayClose').onclick();assert.equal(window.location.hash,'');
delete window.location;delete window.history;
// Before the first move, size tabs start a new game on the same shape; shape tabs keep the size on screen.
assert.equal(el('moveCount').textContent,'0 手');assert.equal(el('kindTabs').inert,false);assert.equal(el('boardSummary').hidden,true);
el('sizeSmall').onclick();el('torusTab').onclick();assert.equal(el('nodeCount').textContent,'49 INTERSECTIONS');
// The plane tab keeps the size; its whole-board view is the 俯瞰図, drawn from above.
el('planeTab').onclick();assert.equal(el('topologyName').textContent,'平面盤');assert.equal(el('nodeCount').textContent,'49 INTERSECTIONS');assert.equal(el('viewToggle').textContent,'俯瞰図');
el('viewToggle').onclick();assert.equal(el('mapSection').hidden,false);assert.equal(el('mapHint').textContent,'','the goban needs no hint');assert.equal(el('viewToggle').textContent,'立体盤');
el('viewToggle').onclick();assert.equal(el('surfaceSection').hidden,false);
el('torusTab').onclick();assert.equal(el('topologyName').textContent,'トーラス盤');assert.equal(el('nodeCount').textContent,'49 INTERSECTIONS');
// From the first move until the game ends, the tabs give way to the summary and a tap changes nothing.
el('board').events.keydown({key:'Enter',preventDefault:noop});assert.equal(el('moveCount').textContent,'1 手');
assert.equal(el('kindTabs').inert,true);assert.equal(el('sizeTabs').inert,true);assert.equal(el('boardSummary').textContent,'トーラス · 小 · 7 × 7');
el('sizeLarge').onclick();el('sphereTab').onclick();assert.equal(el('nodeCount').textContent,'49 INTERSECTIONS');assert.equal(el('moveCount').textContent,'1 手');
// Undoing back to the empty board makes the tabs available again.
globalThis.confirm=()=>true;
el('undo').onclick();assert.equal(el('moveCount').textContent,'0 手');assert.equal(el('kindTabs').inert,false);
el('sizeLarge').onclick();assert.equal(el('nodeCount').textContent,'121 INTERSECTIONS');assert.equal(el('moveCount').textContent,'0 手');
el('sphereTab').onclick();assert.equal(el('nodeCount').textContent,'152 INTERSECTIONS');assert.equal(el('topologyName').textContent,'球面盤');
el('sizeStandard').onclick();assert.equal(el('nodeCount').textContent,'98 INTERSECTIONS');
// After the game ends the tabs return, and leaving the finished game asks first.
const opponentBefore=el('opponent').value;el('settingsOpen').onclick();el('opponent').value='human';el('newGame').onclick();
el('board').events.keydown({key:'Enter',preventDefault:noop});el('pass').onclick();el('pass').onclick();assert.equal(el('kindTabs').inert,false);assert.equal(el('boardSummary').hidden,true);
let asked='';globalThis.confirm=text=>{asked=text;return false;};el('sizeLarge').onclick();assert.match(asked,/終局した対局は残りません/);assert.equal(el('nodeCount').textContent,'98 INTERSECTIONS','declined');
globalThis.confirm=()=>true;el('sizeLarge').onclick();assert.equal(el('nodeCount').textContent,'152 INTERSECTIONS');
el('settingsOpen').onclick();el('opponent').value=opponentBefore;el('size').value='4';el('newGame').onclick();
// Maps mark the hovered point and the つながり selection in the 3D board's marker style:
// every coloured ring sits on a dark outline ring of the same radius.
const {MARKER}=await import('./dist/surface-renderer.js'),rgb=([r,g,b])=>`rgb(${r},${g},${b})`;
const strokes=[],labels=[];let lastArc=null;
context.arc=(x,y,r)=>{lastArc={x,y,r};};context.stroke=()=>{strokes.push({...lastArc,style:context.strokeStyle});};context.fillText=text=>labels.push(text);
el('torusTab').onclick();el('viewToggle').onclick();assert.equal(el('mapSection').hidden,false);
const torusSide=Math.max(20,Math.min(boardWidth-60,boardHeight-48)),torusTarget=40,torusVertex=makeTopology('torus',9).vertices[torusTarget];
const torusAt={x:(boardWidth-torusSide)/2+torusVertex.i*torusSide/8,y:(boardHeight-torusSide)/2+torusVertex.j*torusSide/8};
strokes.length=0;el('map').events.pointermove({currentTarget:el('map'),clientX:torusAt.x+2,clientY:torusAt.y-1});
const ringsAt=(style,at)=>strokes.filter(s=>s.style===style&&(!at||Math.hypot(s.x-at.x,s.y-at.y)<1e-6));
assert.equal(ringsAt(rgb(MARKER.hover),torusAt).length,1,'hovered torus point is ringed');assert.equal(ringsAt(rgb(MARKER.outline),torusAt).length,1,'on a dark outline');
el('inspect').checked=true;el('inspect').onchange();strokes.length=0;labels.length=0;
el('map').events.click({currentTarget:el('map'),clientX:torusAt.x,clientY:torusAt.y});
assert.equal(ringsAt(rgb(MARKER.selected),torusAt).length,1,'selection in the selected colour');assert.equal(ringsAt(rgb(MARKER.neighbor)).length,4,'four neighbours');
assert.equal(ringsAt(rgb(MARKER.outline)).length,5,'each marker has an outline');assert.ok(!labels.includes(String(torusTarget+1)),'the map does not number the selection; the hint under the board does');
el('inspect').checked=false;el('inspect').onchange();el('map').events.pointerleave();el('viewToggle').onclick();
delete context.arc;delete context.stroke;delete context.fillText;
delete globalThis.requestAnimationFrame;
console.log(viewport.width+'x'+viewport.height+' canvas simulation: UI integration tests passed: required DOM IDs, shared board/map toggle, map AI moves, settings/help/about dialogs, read-only about reopen/dismissals, AI fallback, undo, pass/end, reset cancellation, white start, staged board-kind selection, close/Escape cancellation, confirmed topology switch.');

// Reuse a Worker across turns, transfer compact histories, and ignore cancelled replies.
{
 const {restoreAIPosition}=await import('./dist/ai-position.js');
 const instances=[],scheduled=new Map();
 const realTimeout=globalThis.setTimeout,realClearTimeout=globalThis.clearTimeout,realNow=Date.now;
 let now=0,nextTimer=0;
 Date.now=()=>now;
 globalThis.setTimeout=(f,delay=0)=>{const id=++nextTimer;scheduled.set(id,{f,due:now+delay});return id;};
 globalThis.clearTimeout=id=>scheduled.delete(id);
 const advance=ms=>{
  now+=ms;
  for(;;){
   const next=[...scheduled].filter(([,task])=>task.due<=now).sort((a,b)=>a[1].due-b[1].due)[0];
   if(!next)break;
   scheduled.delete(next[0]);next[1].f();
  }
 };
 globalThis.Worker=class {
  constructor(url){this.url=String(url);this.requests=[];this.terminated=false;instances.push(this);}
  postMessage(data,transfer){this.requests.push(structuredClone(data,{transfer}));}
  terminate(){this.terminated=true;}
 };
 const tick=async()=>advance(0);
 const reset=()=>{
  el('opponent').value='ai';el('humanColor').value='1';el('newGame').onclick();
  assert.equal(el('moveCount').textContent,'0 手');
 };
 const answer=(worker,request=worker.requests.at(-1),wait=true)=>{
  const game=restoreAIPosition(request.position);
  worker.onmessage({data:{id:request.id,move:legacyChooseMove(game,{random:()=>0}),backend:'wasm'}});
  if(wait)advance(400);
 };
 reset();el('pass').onclick();await tick();
 assert.equal(instances.length,1,'computation starts without waiting for the minimum turn time');
 const first=instances[0],request=first.requests[0],oldHandler=first.onmessage;
 assert.deepEqual([...request.position.moves],[-1]);assert.equal(request.game,undefined);
 advance(25);answer(first,request,false);
 assert.equal(el('moveCount').textContent,'1 手','fast reply waits for the minimum turn duration');
 assert.equal(el('turnText').textContent,'AI が考えています');assert.equal(el('pass').disabled,true);
 advance(374);assert.equal(el('moveCount').textContent,'1 手');
 advance(1);assert.equal(el('moveCount').textContent,'2 手');assert.equal(first.terminated,false);
 el('pass').onclick();await tick();assert.equal(instances.length,1,'same Worker serves the second turn');
 oldHandler({data:{id:request.id,move:0}});assert.equal(el('moveCount').textContent,'3 手','stale reply ignored');
 const pending=first.requests.at(-1),pendingHandler=first.onmessage;
 answer(first,pending,false);
 first.onmessage({data:{type:'info',backend:'wasm'}});
 assert.equal(String(el('aiBackend').textContent),'WebAssembly');assert.equal(String(el('aiName').textContent),'Kyokugo AI v2');
 first.onmessage({data:{type:'info',backend:'v3-webgpu'}});
 assert.equal(String(el('aiName').textContent),'Kyokugo AI v3（実験版）');assert.equal(String(el('aiBackend').textContent),'WebGPU');
 first.onmessage({data:{type:'info',backend:'wasm'}});
 const before=instances.length;
 el('undo').onclick();assert.equal(first.terminated,true);assert.equal(el('moveCount').textContent,'2 手');
 assert.equal(instances.length,before+1,'a stopped worker is replaced at once, so the AI stays loaded');assert.equal(instances.at(-1).terminated,false);
 assert.equal(String(el('aiBackend').textContent),'読み込み中…','the replacement reports again once loaded');
 instances.at(-1).onmessage({data:{type:'info',backend:'wasm'}});assert.equal(String(el('aiBackend').textContent),'WebAssembly');
 // Choosing the AI replaces the idle worker with one for the new choice.
 {
  const idle=instances.at(-1),count=instances.length;
  assert.equal(el('aiChoice_v2').checked,true);assert.equal(el('aiChoice_v3').disabled,false,'v3 is offered once Workers exist');assert.doesNotMatch(idle.url,/ai=v3/);assert.equal(el('aiNote').hidden,true);
  el('aiChoice_v3').checked=true;el('aiChoice_v3').onchange();
  assert.equal(idle.terminated,true);assert.equal(instances.length,count+1);assert.match(instances.at(-1).url,/ai=v3/);
  assert.equal(el('aiChoice_v2').checked,false);assert.equal(String(el('aiName').textContent),'Kyokugo AI v3（実験版）');assert.equal(String(el('aiBackend').textContent),'読み込み中…');
  instances.at(-1).onmessage({data:{type:'info',backend:'wasm'}});
  assert.equal(String(el('aiName').textContent),'Kyokugo AI v2');assert.equal(el('aiNote').hidden,false,'v3 failed to load, so v2 is named as the one playing');
  instances.at(-1).onmessage({data:{type:'info',backend:'v3-wasm'}});
  assert.equal(String(el('aiName').textContent),'Kyokugo AI v3（実験版）');assert.equal(el('aiNote').hidden,true);
  assert.equal(el('v3Limits').hidden,false);
  el('aiVisits').value='0';el('aiVisits').onchange();
  assert.equal(el('aiTime').value,'300','time-only has a finite deadline');
  el('aiTime').value='0';el('aiTime').onchange();
  assert.equal(el('aiVisits').value,'64','removing the only limit restores fixed visits');
  const v3Worker=instances.at(-1);
  el('pass').onclick();await tick();
  const v3Request=v3Worker.requests.at(-1);
  assert.equal(new URL(v3Worker.url).searchParams.get('board'),v3Request.position.kind+v3Request.position.size,'worker starts with the current AI board');
  assert.deepEqual(v3Request.searchPrefs,{visits:64,time:0,depth:4});
  const position=restoreAIPosition(v3Request.position);
  v3Worker.onmessage({data:{id:v3Request.id,move:legacyChooseMove(position,{random:()=>0}),backend:'v3-wasm'}});
  assert.equal(el('moveCount').textContent,'4 手','v3 displays the completed move immediately');
  el('undo').onclick();
  el('aiChoice_v2').checked=true;el('aiChoice_v2').onchange();
  assert.equal(v3Worker.terminated,true);assert.doesNotMatch(instances.at(-1).url,/ai=v3/);
  instances.at(-1).onmessage({data:{type:'info',backend:'wasm'}});
 }
 advance(500);pendingHandler({data:{id:pending.id,move:0}});
 assert.equal(el('moveCount').textContent,'2 手','undo cancels a reply that is already waiting to be applied');
 reset();el('pass').onclick();await tick();
 const failed=instances.at(-1);failed.onerror();await tick();advance(400);
 assert.equal(failed.terminated,true);assert.equal(el('moveCount').textContent,'2 手','Worker error falls back to JS');
 reset();el('pass').onclick();await tick();
 const cancelled=instances.at(-1),cancelledHandler=cancelled.onmessage,cancelledRequest=cancelled.requests.at(-1);
 answer(cancelled,cancelledRequest,false);
 reset();el('pass').onclick();await tick();
 const current=instances.at(-1);
 cancelled.onerror();cancelledHandler({data:{id:cancelledRequest.id,move:0}});
 advance(500);
 assert.equal(current.terminated,false,'old errors cannot terminate a newer Worker');
 assert.equal(el('moveCount').textContent,'1 手','new game cancels an already delayed reply');
 answer(current,current.requests.at(-1),false);
 assert.equal(el('moveCount').textContent,'2 手','slow replies are applied without adding another 400 ms');
 assert.equal(scheduled.size,0);
 reset();el('pass').onclick();await tick();
 const invalid=instances.at(-1);
 invalid.onmessage({data:{id:invalid.requests.at(-1).id,move:-17}});await tick();advance(400);
 assert.equal(invalid.terminated,true);assert.equal(el('moveCount').textContent,'2 手','JS rejects invalid Worker moves and falls back');
 reset();
 el('boardKind').value='torus';el('boardKind').onchange();el('size').value='9';el('newGame').onclick();
 el('aiChoice_v3').onchange();
 const switching=instances.at(-1);
 assert.equal(new URL(switching.url).searchParams.get('board'),'torus9');
 el('boardKind').value='plane';el('boardKind').onchange();el('size').value='9';el('newGame').onclick();
 assert.deepEqual(switching.requests,[{type:'prepare',board:'plane9'}],'prepare the new board while the human is to play');
 el('newGame').onclick();
 el('opponent').value='human';el('size').value='11';el('newGame').onclick();
 assert.equal(instances.at(-1),switching);
 assert.equal(switching.requests.length,1,'same board and human games do not send additional hints');
 el('aiChoice_v2').onchange();
 reset();delete globalThis.Worker;
 globalThis.setTimeout=realTimeout;globalThis.clearTimeout=realClearTimeout;Date.now=realNow;
 console.log('Persistent AI Worker UI tests passed: v2 minimum 400 ms, immediate v3 and slow replies, compact transfer, reuse, cancellation during delay, stale responses and error/illegal-move fallback.');
}

// Zero/integer komi can draw; draws survive sharing and are neutral in both live/replay headers.
{
 el('settingsOpen').onclick();el('opponent_human').onchange();
 for(let i=0;i<25;i++)el('komiDown').onclick();
 assert.equal(el('komiValue').textContent,'0 目');
 el('newGame').onclick();el('pass').onclick();el('pass').onclick();
 assert.equal(el('turnText').textContent,'引き分け');
 assert.equal(el('turnStone').hidden,true);
 assert.match(el('status').textContent,/黒 0 \/ 白 0/);
 window.location={href:'https://example.test/igo/',pathname:'/igo/',search:'',hash:''};
 window.history={replaceState(state,title,url){window.location.hash='';window.location.href='https://example.test'+url;}};
 await el('shareRecord').onclick();
 const drawCode=copied.split('#kifu=')[1],shared=decodeRecord(drawCode).game;
 assert.equal(shared.komi,0);assert.equal(shared.score().winner,0);
 const tied=new engine.Game(engine.createTopology('torus',7),1);
 for(const move of [0,24,1])tied.play(move);
 tied.pass();tied.pass();
 assert.equal(tied.score().winner,0);
 window.location.hash='#kifu='+encodeRecord(tied);window.onhashchange();
 assert.equal(el('turnText').textContent,'棋譜 · 引き分け');assert.equal(el('turnStone').hidden,true);
 assert.equal(el('komiLabel').textContent,'コミ 1 目');
 el('replayPrev').onclick();assert.equal(el('turnText').textContent,'棋譜 · 引き分け');
 el('replayClose').onclick();assert.equal(el('turnText').textContent,'引き分け');
 el('undo').onclick();assert.equal(el('turnStone').hidden,false);
 assert.notEqual(el('turnText').textContent,'引き分け');
 delete window.location;delete window.history;
 console.log('Draw UI passed: zero/integer komi, neutral result, share/replay and undo.');
}
// SNS card metadata points at the deployed origin and at images that ship in dist/.
{const meta=name=>new RegExp(`<meta (?:property|name)="${name}" content="([^"]+)"`).exec(html)?.[1];const origin='https://kyokugo.ryusei.dev/';
 assert.equal(meta('og:url'),origin);assert.equal(meta('twitter:card'),'summary_large_image');assert.equal(meta('og:description'),/<meta name="description" content="([^"]+)"/.exec(html)[1]);
 assert.ok(meta('og:image').startsWith(origin));const png=readFileSync(new URL('./dist/'+meta('og:image').slice(origin.length),import.meta.url));
 assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[Number(meta('og:image:width')),Number(meta('og:image:height'))],'og:image size matches its metadata');
 for(const [,href] of html.matchAll(/<link rel="(?:icon|apple-touch-icon)" href="([^"]+)"/g))assert.ok(readFileSync(new URL('./dist/'+href,import.meta.url)).length>0,href);
 console.log('SNS card metadata checks passed.');}

// Display settings: board marks and the counter apply at once, in the 3D board and the map, and never touch the game.
{
 const {MARKS}=await import('./dist/surface-renderer.js'),{DISPLAY_KEY}=await import('./dist/display.js');
 const store=new Map();window.localStorage={getItem:key=>store.has(key)?store.get(key):null,setItem:(key,value)=>{store.set(key,value);}};
 window.location={href:'https://example.test/igo/',pathname:'/igo/',search:'',hash:''};
 window.history={replaceState(state,title,url){window.location.hash='';window.location.href='https://example.test'+url;}};
 const shown=id=>String(el(id).textContent),has=color=>{const d=painted.data;for(let i=0;i<d.length;i+=4)if(d[i]===color[0]&&d[i+1]===color[1]&&d[i+2]===color[2]&&d[i+3]===255)return true;return false;};
 const open=game=>{window.location.hash='#kifu='+encodeRecord(game,0);window.onhashchange();assert.equal(el('replayControls').hidden,false);};
 // A white stone with one liberty left, on the point facing the viewer.
 const sphere=engine.createTopology('sphere',4),frontView=renderSurface({topology:sphere,board:new Int8Array(98),width:boardWidth,height:boardHeight});
 const front=frontView.points.filter(p=>p.visible&&sphere.neighbors[p.i].length===4).sort((a,b)=>b.z-a.z)[0].i,[a,b,c]=sphere.neighbors[front];
 const atariGame=new engine.Game(sphere,6.5);
 for(const move of [a,front,b,null,c,null,null,null])move===null?atariGame.pass():atariGame.play(move);
 assert.equal(atariGame.ended,true);open(atariGame);
 // Nothing is marked until asked for; the counter starts as the captured stones.
 const plain=painted.data.slice();
 assert.equal(el('counterCaption').textContent,'取った石');assert.deepEqual([shown('blackCount'),shown('whiteCount')],['0','0']);
 assert.equal(has(MARKS.atari),false);
 el('displayOpen').onclick();assert.equal(el('displayDialog').open,true);
 assert.deepEqual(['markAlive','markDead','markAtari','markTerritory'].map(id=>el(id).checked),[false,false,false,false]);assert.equal(el('counter_captures').checked,true);
 const gameState=()=>JSON.stringify([el('moveCount').textContent,el('turnText').textContent,el('status').textContent,el('komiLabel').textContent]);
 const before=gameState();
 el('markAtari').checked=true;el('markAtari').onchange();
 assert.equal(has(MARKS.atari),true,'atari ring is painted');assert.equal(has(MARKS.alive)||has(MARKS.dead),false,'only the chosen mark');
 assert.deepEqual(JSON.parse(store.get(DISPLAY_KEY)).marks,{alive:false,dead:false,atari:true,territory:false},'choice is saved');
 el('markDead').checked=true;el('markDead').onchange();el('markAlive').checked=true;el('markAlive').onchange();
 el('markAtari').checked=false;el('markAtari').onchange();assert.equal(has(MARKS.atari),false);
 el('markDead').checked=false;el('markDead').onchange();el('markAlive').checked=false;el('markAlive').onchange();
 assert.deepEqual(painted.data,plain,'turning every mark off restores the board exactly');assert.equal(gameState(),before,'the game is untouched');
 // The map draws the same marks.
 const squares=[];context.fillRect=()=>{squares.push(context.fillStyle);};context.arc=()=>{};
 el('viewToggle').onclick();el('markAtari').checked=true;el('markAtari').onchange();
 el('viewToggle').onclick();el('markAtari').checked=false;el('markAtari').onchange();
 // Territory: black owns the empty torus once its stone captures the last white one.
 const torusTopology=engine.createTopology('torus',7),at=(u,v)=>u*7+v,capture=new engine.Game(torusTopology,6.5);
 for(const move of [at(2,3),at(3,3),at(4,3),null,at(3,2),null,at(3,4),null,null])move===null?capture.pass():capture.play(move);
 assert.equal(capture.ended,true);open(capture);
 const counterPlan={captures:['1','0'],capturesAndPasses:['4','1'],stones:['4','0'],area:['49','0']},captions={captures:'取った石',capturesAndPasses:'取った石＋相手のパス',stones:'盤上の石',area:'盤上の石＋地'};
 for(const [counter,expected] of Object.entries(counterPlan)){
  el('counter_'+counter).checked=true;el('counter_'+counter).onchange();
  assert.deepEqual([shown('blackCount'),shown('whiteCount'),shown('counterCaption')],[...expected,captions[counter]],counter);
 }
 assert.equal(JSON.parse(store.get(DISPLAY_KEY)).counter,'area');
 // The counter follows replay steps and a new game.
 el('replaySlider').value='5';el('replaySlider').oninput();
 assert.deepEqual([shown('blackCount'),shown('whiteCount')],['3','1'],'area at step 5: three black stones, one white');
 el('replaySlider').value='9';el('replaySlider').oninput();assert.equal(shown('blackCount'),'49');
 squares.length=0;const flat=painted.data.slice();
 el('markTerritory').checked=true;el('markTerritory').onchange();
 assert.equal(has(MARKS.territory[1]),true,'black territory squares are painted');assert.notDeepEqual(painted.data,flat);
 el('viewToggle').onclick();assert.ok(squares.includes(rgb(MARKS.territory[1])),'map draws territory squares in the owner colour');assert.ok(squares.includes(rgb(MARKS.outline)));
 el('viewToggle').onclick();
 delete context.fillRect;delete context.arc;
 // A lone first stone owns nothing until the other side passes; then the whole board is shown as its territory.
 {const lone=new engine.Game(torusTopology,6.5);lone.play(0);lone.pass();lone.pass();open(lone);
  const step=n=>{el('replaySlider').value=String(n);el('replaySlider').oninput();};
  step(1);assert.equal(shown('blackCount'),'1');assert.equal(has(MARKS.territory[1]),false);
  step(2);assert.equal(shown('blackCount'),'49');assert.equal(has(MARKS.territory[1]),true);
  step(3);assert.equal(shown('blackCount'),'49');
  el('replayClose').onclick();open(capture);assert.equal(shown('blackCount'),'49');assert.equal(has(MARKS.territory[1]),true);}
 // Dialog dismissal changes nothing, and the choices come back from storage.
 el('displayDone').onclick();assert.equal(el('displayDialog').open,false);el('displayOpen').onclick();el('displayClose').onclick();
 assert.equal(el('counter_area').checked,true);assert.equal(el('markTerritory').checked,true);
 const {loadDisplay}=await import('./dist/display.js');assert.deepEqual(loadDisplay(window.localStorage),{marks:{alive:false,dead:false,atari:false,territory:true},counter:'area'});
 // Put the page back as the other tests expect.
 el('markTerritory').checked=false;el('markTerritory').onchange();el('counter_captures').checked=true;el('counter_captures').onchange();
 el('replayClose').onclick();delete window.location;delete window.history;delete window.localStorage;
 console.log('Display settings UI passed: marks and counters switch at once in the board and map, follow replay steps, leave the game untouched, and are saved.');
}

// The information dialog is split into tabs: one panel at a time, switched by click or arrow keys, never touching the game.
{
 const before=JSON.stringify(['moveCount','turnText','status'].map(id=>el(id).textContent));
 const state=()=>[0,1,2,3,4].map(i=>[el('aboutPanel'+i).inert,String(el('aboutTab'+i).tabIndex)].join(':')).join(' ');
 el('aboutOpen').onclick();
 // The stub has no HTML attributes, so the default tab is checked in the markup.
 assert.deepEqual([0,1,2,3,4].map(i=>(html.match(new RegExp('<section id="aboutPanel'+i+'"[^>]*>'))[0]).includes(' inert')),[false,true,true,true,true],'first tab shows by default');
 el('aboutTab0').onclick();assert.equal(state(),'false:0 true:-1 true:-1 true:-1 true:-1');
 el('aboutTab2').onclick();assert.equal(state(),'true:-1 true:-1 false:0 true:-1 true:-1');
 const key=(i,name)=>{let prevented=false;el('aboutTab'+i).onkeydown({key:name,preventDefault(){prevented=true;}});return prevented;};
 assert.equal(key(2,'ArrowRight'),true);assert.equal(state(),'true:-1 true:-1 true:-1 false:0 true:-1');assert.equal(document.activeElement,el('aboutTab3'));
 key(3,'ArrowRight');assert.equal(state(),'true:-1 true:-1 true:-1 true:-1 false:0');assert.equal(document.activeElement,el('aboutTab4'));
 key(4,'ArrowRight');assert.equal(state(),'false:0 true:-1 true:-1 true:-1 true:-1','arrows wrap around');
 key(0,'ArrowLeft');assert.equal(state(),'true:-1 true:-1 true:-1 true:-1 false:0');
 key(4,'Home');assert.equal(state(),'false:0 true:-1 true:-1 true:-1 true:-1');key(0,'End');assert.equal(state(),'true:-1 true:-1 true:-1 true:-1 false:0');
 assert.equal(key(4,'Tab'),false,'other keys are left alone');
 el('aboutTab1').onclick();assert.equal(el('aboutDialog').open,true);el('aboutDone').onclick();
 assert.equal(JSON.stringify(['moveCount','turnText','status'].map(id=>el(id).textContent)),before);
 el('aboutTab0').onclick();
 // Every panel is in the dialog, and exactly one tab per panel.
 const aboutHTML=html.slice(html.indexOf('<dialog id="aboutDialog"'),html.indexOf('</dialog>',html.indexOf('<dialog id="aboutDialog"')));
 assert.equal([...aboutHTML.matchAll(/role="tabpanel"/g)].length,5);assert.equal([...aboutHTML.matchAll(/role="tab"/g)].length,5);
 console.log('About tabs passed: one panel at a time, click and arrow/Home/End navigation, game untouched.');
}

// Display settings are split into two tabs, marks and counter; switching them changes no choice.
{
 const state=()=>[0,1].map(i=>[el('displayPanel'+i).inert,String(el('displayTab'+i).tabIndex)].join(':')).join(' ');
 const displayHTML=html.slice(html.indexOf('<dialog id="displayDialog"'),html.indexOf('</dialog>',html.indexOf('<dialog id="displayDialog"')));
 assert.equal([...displayHTML.matchAll(/role="tabpanel"/g)].length,2);assert.equal([...displayHTML.matchAll(/role="tab"/g)].length,2);
 assert.match(displayHTML.slice(displayHTML.indexOf('id="displayPanel0"'),displayHTML.indexOf('id="displayPanel1"')),/id="markAlive"[\s\S]*id="markTerritory"/,'marks are on the first tab');
 assert.match(displayHTML.slice(displayHTML.indexOf('id="displayPanel1"')),/id="counter_captures"[\s\S]*id="counter_area"/,'counters are on the second tab');
 el('displayOpen').onclick();el('displayTab0').onclick();assert.equal(state(),'false:0 true:-1');
 el('markAtari').checked=true;el('markAtari').onchange();
 el('displayTab1').onclick();assert.equal(state(),'true:-1 false:0');
 el('counter_stones').checked=true;el('counter_stones').onchange();
 let prevented=false;el('displayTab1').onkeydown({key:'ArrowRight',preventDefault(){prevented=true;}});assert.equal(prevented,true);assert.equal(state(),'false:0 true:-1','arrows wrap between the two tabs');
 el('displayDone').onclick();el('displayOpen').onclick();
 assert.equal(el('markAtari').checked,true);assert.equal(el('counter_stones').checked,true,'choices survive tab switches');
 el('markAtari').checked=false;el('markAtari').onchange();el('counter_captures').checked=true;el('counter_captures').onchange();el('displayDone').onclick();
 console.log('Display settings tabs passed: marks and counter on separate tabs, keyboard navigation, choices kept.');
}
