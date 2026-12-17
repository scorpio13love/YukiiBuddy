import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mentionAt,replaceMention,filterMaterials} from '../apps/web/src/composer/material-picker.ts';
test('mention queries preserve text around the caret and ignore email addresses and selections',()=>{
 const text='整理 @会议 后续内容',m=mentionAt(text,6)!;
 assert.equal(m.query,'会议');assert.equal(replaceMention(text,m),'整理  后续内容');
 assert.equal(mentionAt('user@example.com',16),null);
 assert.equal(mentionAt('@会议',3,1),null);
 assert.equal(mentionAt('@会议\n正文',6),null);
 assert.equal(mentionAt('@',1)!.query,'');
 assert.equal(mentionAt('@'+ 'x'.repeat(65),66),null);
});
test('material filtering retains scope and revision and searches readable titles',()=>{
 const items=[{source:'会议记录',scope:'session',revision:'a'},{source:'会议记录',scope:'user',revision:'b'},{source:'RoadMap',scope:'user',revision:'c'}];
 assert.deepEqual(filterMaterials(items,'会议'),items.slice(0,2));
 assert.deepEqual(filterMaterials(items,'road'),[items[2]]);
 assert.equal(filterMaterials(Array.from({length:20},()=>items[0]),'').length,12);
});
