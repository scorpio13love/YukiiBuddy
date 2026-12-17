import { useState, useEffect } from 'react';
import {api} from './api';
type Stats = {
  backups: number;
  backupBytes: number;
  database: number;
  reusable: number;
  changes: number;
  imports: number;
  importBytes: number;
  media: number;
  mediaBytes: number;
};
const size = (bytes: number) =>
  bytes < 1024
    ? bytes + ' B'
    : bytes < 1048576
      ? (bytes / 1024).toFixed(1) + ' KB'
      : (bytes / 1048576).toFixed(1) + ' MB';
export function Storage() {
  const [stats, set] = useState<Stats>(),
    [message, report] = useState(''),
    [busy, wait] = useState(false);
  async function refresh() {
    try {
      set(await api<Stats>('/sessions/storage'));
    } catch {
      report('无法读取存储信息。');
    }
  }
  useEffect(() => {
    void refresh();
    const dialog = document.querySelector<HTMLDialogElement>('#modal');
    const clear = () => dialog?.querySelector('form')?.reset();
    dialog?.addEventListener('close', clear);
    return () => dialog?.removeEventListener('close', clear);
  }, []);
  async function run(action: 'compact' | 'backup', password?: string) {
    wait(true);
    report('');
    try {
      const r = await fetch('/api/sessions/storage', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, password }),
      });
      const result: {error?:string;removed?:number;name?:string;files?:number;skipped?:number} = await r.json();
      if (!r.ok) {
        report(
          result.error === 'STORAGE_BUSY'
            ? '请等运行中或待确认的任务结束后重试。'
            : '操作失败，请检查磁盘空间和权限。',
        );
        return;
      }
      report(
        action === 'compact'
          ? '已合并 ' + result.removed + ' 条重复设置事件。'
          : '已加密保存到数据目录下的 backups/' +
              result.name +
              '。工作区文件 ' +
              result.files +
              ' 个，跳过 ' +
              result.skipped +
              ' 项。',
      );
      await refresh();
    } catch {
      report('连接中断，请先检查本机备份目录。');
    } finally {
      wait(false);
    }
  }
  return (
    <div className="storage">
      {stats && (
        <>
          <strong>本机数据库 · {size(stats.database)}</strong>
          <p>
            导入资料 {stats.imports} 项 · {size(stats.importBytes)}
            <br />
            连接器附件 {stats.media} 个 · {size(stats.mediaBytes)}
          </p>
          <p className="muted">
            以上两项已计入数据库。可复用空间 {size(stats.reusable)}，不含工作区和备份文件。
          </p>
          <button disabled={busy} className="secondary" onClick={() => run('compact')}>
            压缩设置事件（{stats.changes}）
          </button>
          <p className="muted">保留最新设置、对话和目标历史。释放的空间供数据库复用。</p>
        </>
      )}
      <hr />
      <strong>加密备份{stats && ' · ' + stats.backups + ' 份 · ' + size(stats.backupBytes)}</strong>
      <p className="muted">
        包含会话、记忆、资料、附件和本机会话文件。跳过外部项目、常见密钥文件和链接。正文仍可能含敏感信息，请妥善保管密码。恢复需在新目录运行本地恢复脚本。
      </p>
      <form
        className="edit-form"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const data = new FormData(form);
          const password = String(data.get('password'));
          if (password !== data.get('repeat')) {
            report('两次输入的密码不同。');
            return;
          }
          form.reset();
          void run('backup', password);
        }}
      >
        <fieldset disabled={busy}>
          {['password', 'repeat'].map((name, i) => (
            <label key={name}>
              {i ? '再次输入密码' : '备份密码（至少 12 位，无法找回）'}
              <input
                type="password"
                autoComplete="new-password"
                name={name}
                minLength={12}
                maxLength={256}
                required
              />
            </label>
          ))}
        </fieldset>
        <button className="primary" disabled={busy}>
          创建加密备份
        </button>
      </form>
      <p role="status">{busy ? '正在处理…' : message}</p>
    </div>
  );
}
