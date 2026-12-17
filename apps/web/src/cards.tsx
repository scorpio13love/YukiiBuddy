import { Action, Icon } from './controls';
const officeIcons: Record<string, 'document' | 'spreadsheet' | 'slides'> = {
  'office-docx': 'document',
  'office-xlsx': 'spreadsheet',
  'office-pptx': 'slides',
};

// Existing signed releases retain their original publisher metadata.
export function publisherName(name: string) {
  return name === 'Yukiibuddy 内置' ? 'YukiiBuddy 内置' : name;
}

export interface Capability {
  id: string;
  version: string;
  kind: string;
  title: string;
  category: string;
  publisher: string;
  description: string;
  audience: string;
  availability: string;
  added: boolean;
  panel?: string;
  commands?: { name: string; title: string; prompt: string }[];
  outcome: string;
  examples: string[];
  dependencies: { title: string; version?: string }[];
  permissions: string[];
  source: string;
  featured?: string;
  update?: boolean;
  scripted?: boolean;
  extended?: boolean;
  scriptUnavailable?: boolean;
}
export interface Connector {
  revision: number;
  id: string;
  title: string;
  description: string;
  local: boolean;
  enabled: boolean;
  credentialReady: boolean;
  oauth: boolean;
}
export interface Material {
  source: string;
  body: string;
  kind: string;
  revision: string;
}
export interface Results {
  trust?: 'signed' | 'local' | 'untrusted';
  account?: string;
  cachedAt?: number;
  distribution: string;
  total: number;
  items: Capability[];
  panels: Capability[];
  records: Material[];
  connectors: Connector[];
  page: string;
  scope: 'user' | 'session';
  filter: string;
  query: string;
  loading: boolean;
  error: string;
  offset: number;
  more: boolean;
  loadMore: boolean;
}
export function Cards({ view: v }: { view: Results }) {
  if (v.loading) return <p role="status">正在加载…</p>;
  if (v.error)
    return (
      <div className="eco-empty">
        <h2>暂时无法加载</h2>
        <p>{v.error}</p>
        <Action id={'page:' + v.page}>重新加载</Action>
      </div>
    );
  const match = (s: string) => s.toLowerCase().includes(v.query.toLowerCase());
  if (v.page === 'library') {
    const rows = v.records.map((m, i) => ({ m, i })).filter(({ m }) => match(m.source + ' ' + m.body));
    return (
      <>
        {!!(v.offset || v.more) && (
          <div className="catalog-tabs">
            {!!v.offset && <Action id="eco:prev">上一页</Action>}第 {v.offset / 24 + 1} 页
            {v.more && <Action id="eco:next">下一页</Action>}
          </div>
        )}
        {rows.length ? (
          <div className="library-grid">
            {rows.map(({ m, i }) => (
              <article className="resource-card" key={i}>
                <span className="resource-icon">
                  <Icon name={m.kind === 'memory' ? 'memory' : 'document'} />
                </span>
                <div>
                  <small>
                    {m.kind === 'memory' ? '已保存的偏好' : '文字资料'} ·{' '}
                    {v.scope === 'user' ? '跨对话可用' : '仅当前对话'}
                  </small>
                  <h2>{m.source}</h2>
                  <p>{m.body.slice(0, 220)}</p>
                </div>
                <Action icon="book" id={'eco:read:' + i}>
                  查看
                </Action>
                <Action icon="plus" id={'eco:reference:' + i} style="secondary">
                  引用到消息
                </Action>
              </article>
            ))}
          </div>
        ) : (
          <div className="eco-empty">
            <Icon name="library" />
            <h2>{v.query ? '没有找到相关内容' : '把常用资料放在这里'}</h2>
            {v.query ? (
              <p>换个关键词，或切换资料范围。</p>
            ) : (
              <>
                <p>产品背景、会议记录和写作偏好，都可以在对话里引用。</p>
                <Action icon="plus" id="memory" style="secondary">
                  添加第一份文字资料
                </Action>
              </>
            )}
          </div>
        )}
      </>
    );
  }
  if (v.filter === 'connectors') {
    const connectors = v.connectors.filter((c) => match(c.title + ' ' + c.description));
    return (
      <>
        <p className="muted">仅在当前对话启用，调用时遵循对话的工具权限。启用后仍需连接成功才能使用。</p>
        <div className="catalog-grid">
          {connectors.map((c) => (
            <article key={c.id} className="catalog-card">
              <span className="catalog-icon">
                <Icon name="plug" />
              </span>
              <h2>{c.title}</h2>
              <p>{c.description}</p>
              <small>
                {c.local ? '本机隔离服务 · ' : ''}
                {!c.credentialReady
                  ? c.local
                    ? '缺少服务文件或系统沙箱'
                    : c.oauth
                      ? '需登录后才能使用'
                      : '这台电脑尚未配置服务凭据'
                  : c.enabled
                    ? '已在当前对话启用'
                    : '可在当前对话启用'}
              </small>
              <div className="card-bottom">
                {c.local && !c.credentialReady ? null : c.oauth && !c.credentialReady ? (
                  <Action id={'oauth:login:' + c.id} style="primary">
                    登录并启用
                  </Action>
                ) : (
                  <Action id={'connector:' + c.id} style="secondary">
                    {c.enabled ? '停用' : '在此对话启用'}
                  </Action>
                )}
                {c.oauth && c.credentialReady && <Action id={'oauth:revoke:' + c.id}>撤销授权</Action>}
              </div>
            </article>
          ))}
        </div>
        {!connectors.length && (
          <div className="eco-empty">
            <Icon name="plug" />
            <h2>{v.query ? '没有找到匹配的连接器' : '还没有可用连接器'}</h2>
          </div>
        )}
      </>
    );
  }
  return (
    <>
      {(v.account || v.cachedAt || v.trust === 'untrusted') && (
        <p className="catalog-note">
          {v.account && <>收藏账号 · {v.account}　</>}
          {v.cachedAt
            ? '离线目录 · ' + new Date(v.cachedAt).toLocaleString() + ' · 仅可使用已安装的能力'
            : v.trust === 'untrusted'
              ? '未配置可信发布公钥，安装已停用。'
              : ''}
        </p>
      )}
      <div className="eco-section">
        <h2>{v.query ? '搜索结果' : v.filter === 'mine' ? '已添加' : '为你精选'}</h2>
        <small>{v.items.length} 项</small>
      </div>
      {v.panels.map((p) => (
        <section key={p.id} className="plugin-output">
          <strong>
            <Icon name="plugin" />
            {p.panel}
          </strong>
          {!p.commands?.some((c) => c.title === p.title) && <small>{p.title}</small>}
          <div>
            {(p.commands ?? []).map((c, i) => (
              <Action key={i} style="secondary" id={'eco:shortcut:' + p.id + '@' + p.version + ':' + i}>
                {c.title}
              </Action>
            ))}
          </div>
        </section>
      ))}
      <div className="catalog-grid">
        {v.items.map((p) => (
          <article key={p.id + '@' + p.version} className="catalog-card ecosystem-card">
            <div className="card-heading">
              <span className="catalog-icon" data-format={officeIcons[p.id]} data-kind={p.kind}>
                <Icon
                  name={
                    p.kind === 'workbench'
                      ? 'workbench'
                      : p.kind === 'bundle'
                        ? 'bundle'
                        : p.kind === 'plugin'
                          ? 'plugin'
                          : (officeIcons[p.id] ?? 'skill')
                  }
                />
              </span>
              <div>
                <h2>{p.title}</h2>
                <small>
                  {p.category} ·{' '}
                  {v.items.some((other) => other.title === p.title && other.version !== p.version) &&
                    'v' + p.version + ' · '}
                  {p.availability === 'incomplete'
                    ? '配套能力不完整'
                    : p.availability === 'conflict'
                      ? '本机版本有冲突'
                      : p.availability === 'not_installed'
                        ? p.added
                          ? '已收藏 · 尚未安装'
                          : '待添加到电脑'
                        : p.added
                          ? '已添加'
                          : '本机可用'}
                </small>
              </div>
            </div>
            {p.featured && (
              <small className="catalog-featured">
                <Icon name="skill" />
                {p.featured}
              </small>
            )}
            {p.update && <strong className="catalog-update">可更新至 {p.version}</strong>}
            <p>{p.description}</p>
            <div className="card-bottom">
              <small>{publisherName(p.publisher)}</small>
              <Action id={'eco:detail:' + encodeURIComponent(p.id) + '@' + p.version} style="secondary">
                了解与使用
              </Action>
            </div>
          </article>
        ))}
      </div>
      {v.loadMore && (
        <Action id="eco:more" style="secondary">
          加载更多
        </Action>
      )}
      {!v.items.length && !v.panels.length && (
        <div className="eco-empty">
          <Icon name="search" />
          <h2>{v.query ? '没有找到相关内容' : '这里还没有内容'}</h2>
        </div>
      )}
    </>
  );
}
