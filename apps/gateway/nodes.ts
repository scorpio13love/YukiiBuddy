import '../../packages/host/src/private-logs.cjs';
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {appendChange} from '../../packages/host/src/changes.ts';
import {nodeRegistry} from './execution-nodes.ts';

const origin=process.env.YUKII_MOBILE_ORIGIN;
const path=process.env.YUKII_DB??'.local/host.sqlite';
const [action,value]=process.argv.slice(2);
if(!origin || !existsSync(path))throw Error('DIRECT_GATEWAY_REQUIRED');
const db=new DatabaseSync(path);
try {
  db.exec('PRAGMA busy_timeout=3000');
  const registry=nodeRegistry(db,origin);
  if(action==='list') console.log(JSON.stringify(registry.list()));
  else if(action==='invite' && value && !process.stdout.isTTY) {
    // Pipe directly to the node. No terminal output or command-line secrets.
    process.stdout.write(JSON.stringify(registry.invite(value)));
  } else if(action==="bind" && value && process.argv[4]) {
    const sessionId=process.argv[4];
    const grants=process.argv.slice(5).map(flag=>{
      if(flag!=='--office-save'&&flag!=='--office-read'&&flag!=='--search'&&flag!=='--create'&&flag!=='--bash'&&flag!=='--browser'&&flag!=='--computer')throw Error('INVALID_NODE_GRANT');
      return flag.slice(2);
    });
    db.exec('BEGIN IMMEDIATE');
    const bound=db.prepare(`UPDATE sessions SET execution_node=?,execution_tools=?,permission=CASE WHEN permission='allow' THEN 'auto' ELSE permission END,
      permission_revision=permission_revision+1
      WHERE id=? AND execution_node IS NULL AND project_root IS NULL
      AND NOT EXISTS(SELECT 1 FROM runs WHERE session_id=sessions.id)
      AND EXISTS(SELECT 1 FROM execution_nodes WHERE id=? AND origin=? AND pending=0 AND workspace IS NOT NULL AND expires>?) RETURNING permission,permission_revision`)
      .get(value,JSON.stringify(grants),sessionId,value,origin,Date.now());
    if(!bound)throw Error('EMPTY_SESSION_AND_VALID_NODE_REQUIRED');
    const permission=bound.permission;
    if(permission!=='always'&&permission!=='auto')throw Error('INVALID_PERMISSION');
    appendChange(db,{type:'session.permission.changed',sessionId,permission,revision:Number(bound.permission_revision),projectName:null});
    appendChange(db,{type:'workspace.changed',sessionId});
    db.exec('COMMIT');
  } else if(action==='revoke' && value) {
    if(!registry.revoke(value))process.exitCode=1;
  } else {
    console.error('Usage: nodes.ts list | bind <node-id> <empty-session-id> [--search] [--office-read] [--office-save] [--create] [--bash] [--browser] [--computer] | revoke <id> | invite <name> (pipe to execution-node --pair)');
    process.exitCode=1;
  }
} finally { db.close(); }
