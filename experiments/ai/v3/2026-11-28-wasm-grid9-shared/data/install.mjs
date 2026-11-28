// From the repository root, after build.py, pack_existing.py and the grid9 screen.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const {selected}=JSON.parse(readFileSync(new URL('summary.json',import.meta.url)));
for (const kind of ['torus','plane']) {
 const root='dist/models/v3'+(kind==='plane'?'/plane':'');
 const path=root+'/manifest.json';
 const manifest=JSON.parse(readFileSync(path));
 const compactSha256=digest(readFileSync(root+'/compact.onnx'));
 assert.equal(compactSha256,manifest.compact.sha256);
 function install(key,name,graph) {
  const bytes=readFileSync('tools/ai-gnn/target/grid9/'+graph+'.onnx');
  const descriptor={model:name+'.onnx',sourceSha256:manifest.sha256,compactSha256,sha256:digest(bytes)};
  if (key!=='sphere5') descriptor.kind=kind;
  writeFileSync(root+'/'+descriptor.model,bytes);
  manifest[key]=descriptor;
 }
 if(kind==='torus') install('sphere5','sphere5','sphere5');
 install('grid11',kind+'11',kind+'11');
 if(selected[kind]) install('grid9',kind+'9',kind+'-'+selected[kind]);
 writeFileSync(path,JSON.stringify(manifest,null,2)+'\n');
}
