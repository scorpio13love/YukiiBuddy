import {test} from 'node:test';
import assert from 'node:assert/strict';
import {materialIdentity,materialVersion,staleMaterials} from '../apps/web/src/composer/library-selection.ts';
const ref=(source:string,revision:string,scope='user')=>({kind:'document',source,revision,scope,title:source});
test('live refresh preserves selected snapshots and distinguishes updated and deleted materials',()=>{
 const a=ref('brief','v1'),b=ref('notes','v1'),c=ref('stable','v1');
 const selected=new Map([a,b,c].map(r=>[materialVersion(r),r]));
 const stale=staleMaterials(selected,[{ref:ref('brief','v2')},{ref:c}]);
 assert.equal(stale.get(materialVersion(a)),'已更新，请重新选择');
 assert.equal(stale.get(materialVersion(b)),'已删除');
 assert.equal(stale.has(materialVersion(c)),false);
 assert.equal(selected.get(materialVersion(a)),a);
 selected.delete(materialVersion(a));selected.delete(materialVersion(b));
 const replacement=ref('brief','v2');selected.set(materialVersion(replacement),replacement);
 assert.equal(staleMaterials(selected,[{ref:replacement},{ref:c}]).size,0);
});
test('same title in different scopes cannot satisfy a selected revision',()=>{
 const user=ref('brief','v1'),session=ref('brief','v1','session');
 assert.notEqual(materialIdentity(user),materialIdentity(session));
 assert.equal(staleMaterials(new Map([[materialVersion(user),user]]),[{ref:session}]).size,1);
 assert.equal(materialIdentity(user),materialIdentity(ref('brief','v2')));
});
