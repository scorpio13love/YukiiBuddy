import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { connect } from 'node:http2';
import type { Store } from '../../packages/host/src/store.ts';
import { watchRuns } from './native.ts';

const alerts = {
  waiting_approval: '有操作等待你确认',
  completed: '任务已完成',
  failed: '任务未完成，请打开应用查看',
};
type Send = (token: string, body: string) => Promise<number>;
type Post = (origin: string, headers: Record<string, string>, body: string) => Promise<number>;

const post: Post = (origin, headers, body) =>
  new Promise((resolve, reject) => {
    const client = connect(origin);
    const fail = () => {
      client.destroy();
      reject(Error('PUSH_UNAVAILABLE'));
    };
    client.on('error', fail);
    client.setTimeout(10000, fail);
    const request = client.request(headers);
    request.on('error', fail);
    request.on('response', (response) => {
      resolve(Number(response[':status']));
      client.close();
    });
    request.resume();
    request.end(body);
  });

// The provider address is fixed. 私钥只在 Host 读取，未配置时不启用推送。
export function apns(env = process.env, transport: Post = post): Send | undefined {
  const {
    YUKII_APNS_TEAM: team,
    YUKII_APNS_KEY_ID: kid,
    YUKII_APNS_KEY_FILE: path,
    YUKII_APNS_ENV: mode,
  } = env;
  if (!team || !kid || !path || !['sandbox', 'production'].includes(mode ?? '')) return;
  const origin = mode === 'production' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com';
  let key;
  try {
    key = createPrivateKey(readFileSync(path));
    if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return;
  } catch {
    return;
  }
  const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString('base64url');
  let issued = 0,
    jwt = '';
  return async (token, body) => {
    const now = Math.floor(Date.now() / 1000);
    if (!jwt || now - issued >= 3000 || now < issued) {
      const input = encode({ alg: 'ES256', kid }) + '.' + encode({ iss: team, iat: now });
      jwt =
        input +
        '.' +
        sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      issued = now;
    }
    return transport(
      origin,
      {
        ':method': 'POST',
        ':path': '/3/device/' + token,
        authorization: 'bearer ' + jwt,
        'apns-topic': 'local.yukiibuddy.mobile',
        'apns-push-type': 'alert',
        'apns-expiration': '0',
      },
      body,
    );
  };
}

export function phonePush(store: Store, origin: string, send?: Send) {
  const db = store.db;
  db.exec(`CREATE TABLE IF NOT EXISTS phone_push(device TEXT PRIMARY KEY,token TEXT UNIQUE,after INTEGER);
    CREATE TRIGGER IF NOT EXISTS forget_push AFTER DELETE ON paired_devices
    BEGIN DELETE FROM phone_push WHERE device=OLD.id; END`);
  function register(device: string, token: unknown) {
    if (token === '') {
      db.prepare('DELETE FROM phone_push WHERE device=?').run(device);
      return 200;
    }
    if (typeof token !== 'string' || !/^(?:[a-f0-9]{2}){16,256}$/.test(token)) return 400;
    if (!send) return 503;
    if (db.prepare('SELECT 1 FROM phone_push WHERE device=? AND token=?').get(device, token)) return 200;
    db.prepare(
      `INSERT OR REPLACE INTO phone_push(device,token,after)
      SELECT ?,?,coalesce(max(rowid),0) FROM session_events`,
    ).run(device, token);
    return 200;
  }
  // Recheck both grants on dispatch. 额外会话的共享与根设备授权必须同时有效。
  const poll = watchRuns(store, (status, sid, event) => {
    if (!send) return;
    const body = JSON.stringify({
      aps: { alert: { title: 'YukiiBuddy', body: alerts[status as keyof typeof alerts] }, sound: 'default' },
    });
    const rows = db
      .prepare(
        `SELECT p.device,p.token FROM phone_push p
      JOIN paired_devices d ON d.id=p.device JOIN sessions s ON s.id=d.sid
      WHERE d.origin=? AND d.expires>? AND d.revision=s.permission_revision AND p.after<?
      AND (d.sid=? OR EXISTS(SELECT 1 FROM phone_sessions g JOIN sessions x ON x.id=g.sid
        WHERE g.device=d.id AND g.sid=? AND g.revision=x.permission_revision))`,
      )
      .all(origin, Date.now(), event, sid, sid);
    for (const row of rows) {
      void send(String(row.token), body)
        .then((code) => {
          if (code === 410)
            db.prepare('DELETE FROM phone_push WHERE device=? AND token=?').run(row.device, row.token);
        })
        .catch(() => {}); // Best effort. 推送失败不重放，也不影响 SSE。
    }
  });
  return { register, poll };
}
