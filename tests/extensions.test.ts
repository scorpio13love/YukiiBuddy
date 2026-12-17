import test from 'node:test';
import assert from 'node:assert/strict';
import {parseManifest} from '../packages/capabilities/src/loader.ts';
import {resultBlock} from '../packages/capabilities/src/extensions.ts';
import {capabilityEntry} from '../apps/web/src/composer/composer-document.ts';

const command={name:'notes',title:'纪要',prompt:'整理会议纪要'};
const plugin={id:'notes',version:'1.0.0',kind:'plugin'};
const block={title:'要点',field:'items'};
test('declarative plugins work without a script, but cannot register arbitrary UI or reserved commands',()=>{
 const extensions={commands:[command],context:'仅供参考',panel:'会议'};
 assert.deepEqual(parseManifest({...plugin,extensions}).extensions,extensions);
 assert.equal(capabilityEntry({...plugin,extended:true,availability:'ready'}).disabled,false);
 for(const invalid of [{block},{commands:[command,command]},{commands:[{...command,name:'plan'}]},
  {context:'a'.repeat(1201)},{panel:'empty'},{html:'<script>'},{commands:[{...command,execute:'exec'}]}]){
  assert.throws(()=>parseManifest({...plugin,extensions:invalid}));
 }
 assert.throws(()=>parseManifest({...plugin,kind:'skill',extensions}));
});
test('result blocks only select bounded scalar values from an own field',()=>{
 assert.deepEqual(resultBlock(block,{items:[1,false,'hi'],hidden:'private'}),{title:'要点',lines:['1','false','hi']});
 for(const v of [null,{},Object.create({items:['x']}),{items:[{}]},{items:Array(101).fill('x')},{items:'a'.repeat(4001)}])
  assert.equal(resultBlock(block,v),undefined);
});
