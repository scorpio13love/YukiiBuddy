import { appendChange } from './changes.ts';
import type { Store } from './store.ts';

type Task = {
  id: string;
  sessionId: string;
  source: string;
  prompt: string;
  rule: string;
  nextAt: number | null;
  status: 'active' | 'paused' | 'cancelled' | 'done';
  revision: number;
  lastRun: string | null;
};
function invalid(): never {
  throw Error('INVALID_SCHEDULE');
}

function advance(rule: string, due: number, now: number) {
  if (rule === 'once') return null;
  if (rule.startsWith('interval:')) {
    const period = Number(rule.slice(9));
    return due + (Math.floor((now - due) / period) + 1) * period;
  }
  const date = new Date(now),
    time = new Date(due);
  date.setHours(time.getHours(), time.getMinutes(), 0, 0);
  while (
    date.getTime() <= now ||
    (rule === 'weekday' && [0, 6].includes(date.getDay())) ||
    (rule.startsWith('week:') && date.getDay() !== Number(rule.slice(5)))
  )
    date.setDate(date.getDate() + 1);
  return date.getTime();
}

function numberOf(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  if (!/^(?:[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])$/.test(value)) invalid();
  const digit = (s: string) => (s === '两' ? 2 : '零一二三四五六七八九'.indexOf(s));
  const [a, b] = value.split('十');
  return b === undefined ? digit(a) : (a ? digit(a) : 1) * 10 + digit(b);
}

export function parseSchedule(source: string, now = Date.now()) {
  if (typeof source !== 'string' || source.length > 4096) invalid();
  const line = source.trim().replace(/^(?:请)?(?:帮我)?(?:在)?\s*/, '');
  const relative = /^(每隔|每)?\s*([\d一二两三四五六七八九十]+)\s*(分钟|小时)(后)?/.exec(line);
  let rule = 'once',
    nextAt: number,
    rest: string;
  if (relative) {
    const [, repeat, n, unit, after] = relative;
    const ms = numberOf(n) * (unit === '分钟' ? 60000 : 3600000);
    if (!!repeat === !!after || ms < 60000 || ms > 365 * 86400000) invalid();
    if (repeat) rule = 'interval:' + ms;
    nextAt = now + ms;
    rest = line.slice(relative[0].length);
  } else {
    const match =
      /^(今天|明天|后天|每天|每个?工作日|每周[一二三四五六日天])?\s*(上午|早上|下午|晚上|中午)?\s*([\d一二两三四五六七八九十]{1,3})(?:[:：](\d{2})|点(?:(半)|(\d{1,2})分?)?)/.exec(
        line,
      );
    if (!match) invalid();
    const [, day, period, h, m, half, min] = match;
    let hour = numberOf(h);
    const minute = half ? 30 : Number(m ?? min ?? 0);
    if (hour > 23 || minute > 59 || (period && (!hour || hour > 12))) invalid();
    if (period) hour = (hour % 12) + (['下午', '晚上', '中午'].includes(period) ? 12 : 0);
    const date = new Date(now);
    date.setDate(date.getDate() + (day === '明天' ? 1 : day === '后天' ? 2 : 0));
    date.setHours(hour, minute, 0, 0);
    if (date.getHours() !== hour) invalid();
    if (day === '每天') rule = 'daily';
    if (day?.includes('工作日')) rule = 'weekday';
    if (day?.startsWith('每周')) rule = 'week:' + ('日一二三四五六天'.indexOf(day[2]) % 7);
    if (!day && date.getTime() <= now) date.setDate(date.getDate() + 1);
    nextAt = rule === 'once' ? date.getTime() : advance(rule, date.getTime(), now)!;
    rest = line.slice(match[0].length);
  }
  const prompt = rest.replace(/^[\s，,、：:]+/, '');
  if (nextAt <= now || !prompt || /^(?:\/|\d+分|每周|每天|每隔|今天|明天|后天)/.test(prompt)) invalid();
  return { prompt, rule, nextAt };
}

export function schedules(store: Store) {
  const db = store.db;
  db.exec(`CREATE TABLE IF NOT EXISTS schedules(id TEXT PRIMARY KEY,sessionId TEXT,source TEXT,prompt TEXT,rule TEXT,nextAt INTEGER,status TEXT,revision INTEGER DEFAULT 1,lastRun TEXT);
    CREATE INDEX IF NOT EXISTS schedules_due ON schedules(status,nextAt)`);
  const get = (id: string) => db.prepare('SELECT * FROM schedules WHERE id=?').get(id) as Task | undefined;
  const notify = (sessionId: string) => appendChange(db, { type: 'schedule.changed', sessionId });
  return {
    list: () => db.prepare("SELECT * FROM schedules WHERE status!='cancelled' ORDER BY rowid DESC").all(),
    add(sessionId: string, id: string, source: string, now = Date.now()) {
      return store.transaction(() => {
        if (!store.sessionExists(sessionId) || typeof id !== 'string' || !/^[-a-f0-9]{36}$/.test(id))
          invalid();
        const prior = get(id);
        if (prior) {
          if (prior.source !== source || prior.sessionId !== sessionId) invalid();
          return prior;
        }
        const { prompt, rule, nextAt } = parseSchedule(source, now);
        db.prepare(
          "INSERT INTO schedules(id,sessionId,source,prompt,rule,nextAt,status) VALUES(?,?,?,?,?,?,'active')",
        ).run(id, sessionId, source, prompt, rule, nextAt);
        notify(sessionId);
        return get(id);
      });
    },
    change(id: string, revision: number, status: string, now = Date.now(), expectedSession?: string) {
      return store.transaction(() => {
        const t = get(id);
        if (
          !t || (expectedSession !== undefined && t.sessionId !== expectedSession) ||
          t.revision !== revision ||
          t.status === 'cancelled' ||
          !(
            status === 'cancelled' ||
            (status === 'paused' && t.status === 'active') ||
            (status === 'active' && t.status === 'paused')
          )
        )
          invalid();
        let next = t.nextAt;
        if (status === 'active' && next !== null && next <= now) next = advance(t.rule, next, now) ?? now;
        db.prepare('UPDATE schedules SET status=?,nextAt=?,revision=revision+1 WHERE id=?').run(
          status,
          status === 'cancelled' ? null : next,
          id,
        );
        notify(t.sessionId);
        return get(id);
      });
    },
    tick(now = Date.now()) {
      for (const row of db.prepare("SELECT id FROM schedules WHERE status='active' AND nextAt<=?").all(now)) {
        try {
          store.transaction(() => {
            const t = get(String(row.id));
            if (!t || t.status !== 'active' || t.nextAt === null || t.nextAt > now) return;
            if (
              store.goal(t.sessionId)?.status === 'active' ||
              db
                .prepare(
                  "SELECT 1 FROM runs WHERE session_id=? AND status IN ('queued','running','waiting_approval','cancelling')",
                )
                .get(t.sessionId)
            )
              return;
            const run = store.enqueueScheduled(t.sessionId, t.prompt, `schedule:${t.id}:${t.nextAt}`);
            const next = advance(t.rule, t.nextAt, now);
            db.prepare('UPDATE schedules SET lastRun=?,nextAt=?,status=?,revision=revision+1 WHERE id=?').run(
              run,
              next,
              next ? 'active' : 'done',
              t.id,
            );
            notify(t.sessionId);
          });
        } catch {
          console.warn('Scheduled turn deferred');
        }
      }
    },
  };
}
