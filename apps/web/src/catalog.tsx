import { Cards, type Results } from './cards';
import { memo } from 'react';
import { Action, Icon } from './controls';

export type CatalogView = {
  scope: string;
  filter: string;
  query: string;
  distribution: string;
  results: Results;
};

export const Catalog = memo(function Catalog({
  page,
  title,
  view,
}: {
  page: string;
  title: string;
  view: CatalogView;
}) {
  const library = page === 'library',
    workbench = page === 'workbench';
  const label = workbench ? '工作台' : '技能';
  const tab = (name: string, action: string, selected = false) => (
    <Action
      id={'eco:' + action}
      icon={
        action === 'versions'
          ? 'history'
          : action === 'filter:connectors'
            ? 'plug'
            : action === 'filter:all'
              ? 'discover'
              : action === 'scope:session'
                ? 'book'
                : 'folder'
      }
      style={selected ? 'selected' : ''}
    >
      {name}
    </Action>
  );
  return (
    <section className="ecosystem">
      <div className="eco-heading">
        <div>
          <h1>
            <Icon name={library ? 'library' : workbench ? 'workbench' : 'skills'} />
            {title}
          </h1>
          <p>
            {library
              ? '管理对话中可引用的资料和偏好。'
              : workbench
                ? '选择工作场景，带入常用技能和资料。'
                : '查找技能，或连接已在使用的服务。'}
          </p>
        </div>
        {!library && (
          <Action id="eco:versions" icon="history" style="secondary">
            本机版本
          </Action>
        )}
        {library && (
          <>
            <Action icon="memory" id="memory-candidates" style="secondary">
              记忆建议
            </Action>
            <Action icon="plus" id="memory" style="secondary">
              添加文字
            </Action>
          </>
        )}
      </div>
      <div className="catalog-bar">
        <div className="catalog-tabs">
          {library ? (
            <>
              {tab('我的资料', 'scope:user', view.scope === 'user')}
              {tab('当前对话', 'scope:session', view.scope === 'session')}
            </>
          ) : (
            <>
              {tab('发现' + label, 'filter:all', view.filter === 'all')}

              {tab('我的' + label, 'filter:mine', view.filter === 'mine')}
              {!workbench && tab('连接器', 'filter:connectors', view.filter === 'connectors')}
            </>
          )}
        </div>
        <div className="eco-toolbar">
          <label className="catalog-search">
            <Icon name="search" />
            <input
              id="eco-search"
              type="search"
              aria-label={'搜索' + title}
              placeholder={library ? '搜索名称或内容' : workbench ? '搜索工作场景' : '搜索你想做的事'}
              defaultValue={view.query}
            />
          </label>
        </div>
      </div>
      <div id="eco-results">
        <Cards view={view.results} />
      </div>
    </section>
  );
});
