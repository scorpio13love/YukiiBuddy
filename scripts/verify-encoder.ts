import {Encoder} from '../packages/context/src/encoder.ts';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';

const encoder=new Encoder();
const signal=AbortSignal.timeout(30000);
try{
 const [original]=await encoder.encode(['出差坐过道'],signal);
 const pid=encoder.pid;
 assert.ok(pid);
 const [[same],[other]]=await Promise.all(['出差坐过道','下午喝绿茶'].map(q=>encoder.encode([q],signal)));
 assert.deepEqual(original,same);assert.notDeepEqual(other,same);
 assert.equal(encoder.pid,pid);
 process.kill(pid,'SIGKILL');
 await delay(200);
 const [restored]=await encoder.encode(['出差坐过道'],signal);
 assert.notEqual(encoder.pid,pid);assert.deepEqual(restored,original);
 console.log('reuse, isolation and restart passed');
}finally{encoder.close();}
