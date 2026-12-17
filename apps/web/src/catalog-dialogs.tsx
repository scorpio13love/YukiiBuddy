import { useState } from 'react';
import { publisherName, type Capability, type Results } from './cards';
import { Action } from './controls';

export function MaterialPreview({
  body,
  notice,
  onAction,
}: {
  body?: string;
  notice?: string;
  onAction?: (action: 'reference' | 'edit') => void;
}) {
  return (
    <>
      {notice && <p className={body === undefined ? '' : 'muted'}>{notice}</p>}
      {body !== undefined && <p className="summary-text">{body}</p>}
      {onAction && (
        <>
          <button type="button" className="primary" onClick={() => onAction('reference')}>
            引用到消息
          </button>
          <button type="button" className="secondary" onClick={() => onAction('edit')}>
            编辑或管理
          </button>
        </>
      )}
    </>
  );
}

export function InstallStatus({ item }: { item: Capability }) {
  return (
    <p role="status" data-install={item.id + '@' + item.version}>
      正在获取能力与依赖…
    </p>
  );
}

export function CapabilityDetail({
  item,
  trust,
  cachedAt,
  onExample,
}: Pick<Results, 'trust' | 'cachedAt'> & {
  item: Capability;
  onExample: (prompt: string) => void;
}) {
  const key = encodeURIComponent(item.id) + '@' + item.version;
  const blocked = !!cachedAt || trust === 'untrusted';
  const workbench = item.kind === 'workbench';
  const status = cachedAt
    ? '离线浏览，联网后可安装与收藏'
    : trust === 'untrusted'
      ? '未配置可信公钥，不能安装'
      : trust === 'signed'
        ? '发布签名已验证'
        : '本机目录';
  const origin =
    item.source === 'repository'
      ? '来自能力目录'
      : item.source === 'bundled'
        ? '随应用提供'
        : '本机管理员导入';
  return (
    <>
      <span className="detail-badge">
        {item.category} · {publisherName(item.publisher)}
      </span>
      <p className="muted">
        版本 {item.version} · {status}
      </p>
      <p className="detail-intro">{item.outcome}</p>
      <h3>适合谁</h3>
      <p>{item.audience}</p>
      <h3>可以这样说</h3>
      <div className="example-list">
        {item.examples.length ? (
          item.examples.map((example, index) => (
            <button
              type="button"
              className="example-prompt"
              key={index}
              data-action={'eco:example:' + index}
              onClick={(e) => {
                e.stopPropagation();
                onExample(example);
              }}
            >
              {example}
            </button>
          ))
        ) : (
          <p>直接描述你想完成的工作。</p>
        )}
      </div>
      <h3>包含的能力</h3>
      <p>
        {item.dependencies.map((d) => d.title + (d.version ? ' v' + d.version : '')).join('、') || item.title}
      </p>
      <h3>使用范围</h3>
      <p>{item.permissions.join('；')}</p>
      <small>
        版本 {item.version} · {origin}。添加不会自动连接任何账号。
      </small>
      <div className="detail-actions">
        <button type="button" className="secondary" data-action={'eco:collect:' + key} disabled={blocked}>
          {item.added ? '从我的列表移除' : '添加到我的' + (workbench ? '工作台' : '技能')}
        </button>
        {item.scriptUnavailable ? (
          <p>当前电脑不支持脚本隔离。</p>
        ) : item.availability === 'incomplete' ? (
          <p className="error">配套能力不完整，请恢复所需版本后再使用。</p>
        ) : item.availability === 'conflict' ? (
          <p className="error">这台电脑上的同名版本与目录内容不同，暂不能选用。请联系维护者处理版本冲突。</p>
        ) : item.availability === 'not_installed' ? (
          <button type="button" className="primary" data-action={'eco:install:' + key} disabled={blocked}>
            添加到这台电脑
          </button>
        ) : (
          <Action id={'eco:use:' + key} style="primary">
            {workbench ? '用此工作台新建对话' : '在消息中使用'}
          </Action>
        )}
      </div>
    </>
  );
}

type Release = Pick<Capability, 'id' | 'version' | 'title'>;
export type Versions = {
  items: (Release & { blockers: string[] })[];
  removed: Release[];
  config: { revision: number; packages: Pick<Release, 'id' | 'version'>[] };
};
export function VersionList({
  data,
  onChange,
}: {
  data: Versions;
  onChange: (verb: 'use' | 'remove' | 'restore', item: Release) => void;
}) {
  return (
    <>
      <p className="muted">切换仅影响之后发送的消息。旧版本会保留，随时可以切换回来。</p>
      <div data-version-error="" role="alert" />
      {data.items.map((p, i) => {
        const selected = data.config.packages.some((x) => x.id === p.id && x.version === p.version);
        const key = p.id + '@' + p.version;
        return (
          <article key={key} className="catalog-card">
            <h3>
              {p.title} <small>{p.version}</small>
            </h3>
            <p>
              {selected ? '当前对话已选用 · ' : ''}
              {p.blockers.join('；') || '未被使用，可以卸载。'}
            </p>
            <button
              className="secondary"
              data-version-use={i}
              data-version-key={'use:' + key}
              disabled={selected}
              onClick={() => onChange('use', p)}
            >
              {selected ? '当前版本' : '当前对话使用此版本'}
            </button>{' '}
            <button
              className="secondary"
              data-version-remove={i}
              data-version-key={'remove:' + key}
              disabled={!!p.blockers.length}
              onClick={() => onChange('remove', p)}
            >
              卸载此版本
            </button>
          </article>
        );
      })}
      {data.removed.length > 0 && <h3>已卸载，可恢复</h3>}
      {data.removed.map((p, i) => (
        <p key={p.id + '@' + p.version}>
          {p.title} · {p.version}{' '}
          <button
            className="secondary"
            data-version-restore={i}
            data-version-key={'restore:' + p.id + '@' + p.version}
            onClick={() => onChange('restore', p)}
          >
            恢复
          </button>
        </p>
      ))}
    </>
  );
}

export type InstalledSummary = Pick<Capability, 'id' | 'version'> &
  Partial<Pick<Capability, 'title' | 'description'>>;
export function SessionCapabilities({
  selected,
  installed,
  onRemove,
}: {
  selected: Versions['config']['packages'];
  installed: InstalledSummary[];
  onRemove: (index: number) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <>
      <p>这些能力用于后续消息。移除不会卸载，也不会改变已开始或排队中的轮次。</p>
      <div className="memory-list">
        {!selected.length && <p>没有额外选用的能力，仍可正常聊天。</p>}
        {selected.map((ref, index) => {
          const item = installed.find((p) => p.id === ref.id && p.version === ref.version);
          return (
            <article key={ref.id + '@' + ref.version} data-capability={ref.id + '@' + ref.version}>
              <b>{item?.title ?? ref.id}</b>
              <small> · {ref.version}</small>
              <p>{item ? item.description || '已安装，可用于当前对话。' : '这项能力在本机暂不可用。'}</p>
              <button
                type="button"
                className="secondary"
                data-remove-capability={index}
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onRemove(index);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                从会话移除
              </button>
            </article>
          );
        })}
      </div>
      <small>其他页面的变更会自动同步到这里。</small>
    </>
  );
}
