import '../../packages/host/src/private-logs.cjs';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';

const [action, id, sid] = process.argv.slice(2);
const origin = process.env.YUKII_MOBILE_ORIGIN || process.env.YUKII_RELAY_URL;
const dbPath = process.env.YUKII_DB ?? '.local/host.sqlite';
if (!origin || !existsSync(dbPath)) {
  console.error('请在已启用手机连接的 Gateway 工作区运行。');
  process.exit(1);
}

// Only available to the host owner. No administrative route on the phone listener.
if(['workOn','workOff','previewOn','previewOff','transferOn'].includes(action)){
  const {Store}=await import('../../packages/host/src/store.ts');
  const {devices}=await import('../desktop/pairing.ts');
  const store=new Store(dbPath);
  try{
    const access=devices(store,origin);
    store.db.exec('BEGIN IMMEDIATE');
    const device=access.manage('list',sid).devices.find(row=>row.id===id);
    if(!device||(!device.shared&&device.sid!==sid)||!store.executionLabels(sid).has(sid))
      throw Error('INVALID_NODE_SESSION');
    if(['previewOn','transferOn'].includes(action)&&!device.work)throw Error('WORKSPACE_REQUIRED');
    // Re-enabling workspace must not overwrite existing approvals or model grants.
    if(action!=='workOn'||!device.work)access.manage(action,sid,id);
    store.db.exec('COMMIT');
    console.log('已更新该设备的节点会话权限。');
  }catch(error){
    if(store.db.isTransaction)store.db.exec('ROLLBACK');
    console.error(error instanceof Error&&error.message==='WORKSPACE_REQUIRED'
      ?'请先开启该会话的工作台。':'请检查设备、节点会话和共享状态。');
    process.exitCode=1;
  }finally{store.close();}
}else{
  const db = new DatabaseSync(dbPath, {readOnly:action !== 'revoke'});
  try {
    db.exec('PRAGMA busy_timeout=3000');
    if (action === 'list') {
      const rows = db.prepare(`SELECT id,name,expires FROM paired_devices
        WHERE origin=? AND expires>? ORDER BY expires DESC`).all(origin,Date.now());
      console.log(JSON.stringify(rows));
    } else if (action === 'revoke' && id) {
      // Existing deletion triggers clear conversation and workspace grants.
      const result = db.prepare('DELETE FROM paired_devices WHERE origin=? AND id=?').run(origin,id);
      if (!result.changes) {
        console.error('当前地址未找到该设备。');
        process.exitCode=1;
      } else console.log('已撤销设备。');
    } else {
      console.error('Usage: node apps/gateway/devices.ts list | revoke <device-id> | workOn|workOff|previewOn|previewOff|transferOn <device-id> <session-id>');
      process.exitCode=1;
    }
  } finally {
    db.close();
  }
}
