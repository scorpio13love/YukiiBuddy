// A local functional check for an empty validation workspace. No provider call.
import assert from 'node:assert/strict';
const port = Number(process.env.WEB_PORT || 4341);
const base = new URL('http://127.0.0.1:' + port);
const page = await fetch(base);
assert.equal(page.status, 200);
assert.match(await page.text(), /YukiiBuddy/i);
const endpoint = new URL('/api/sessions', base);
const created = await fetch(endpoint, {
  method: 'POST', headers: {'Content-Type': 'application/json', Origin: base.origin}, body: '{}'
});
assert.equal(created.status, 201);
const {sessionId} = await created.json();
assert.ok(sessionId);
const rows = await (await fetch(endpoint)).json();
assert.ok(rows.some(row => row.id === sessionId));
console.log('Gateway UI and session creation verified.');
