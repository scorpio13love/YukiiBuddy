import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Check, Plus, ThumbsDown, ThumbsUp } from 'lucide-react';
import { modal } from './dialog';
import { toast } from './feedback';

type Vote = 'up' | 'down';
const Votes = createContext<Record<string, Vote>>({});
const endpoint = (sid: string) => '/api/sessions/' + sid + '/feedback';
const reasons = [
  ['solved', '解决了我的问题', '没有解决我的问题'],
  ['instructions', '遵循了我的指示', '没有遵循指示'],
  ['quality', '代码/输出质量好', '代码/输出有误'],
  ['speed', '快速高效', '耗时太长'],
  ['initiative', '有帮助的自主行为', '执行了多余操作'],
  ['other', '其他', '其他'],
];

export function FeedbackProvider({ sid, children }: { sid: string; children: ReactNode }) {
  const [votes, set] = useState<Record<string, Vote>>({});
  useEffect(() => {
    let request: AbortController | undefined;
    function refresh(event?: Event) {
      if (event && (event as CustomEvent).detail !== sid) return;
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      fetch(endpoint(sid), { signal }).then(async response => {
        if (!response.ok) return;
        const data = await response.json();
        if (!signal.aborted) set(data);
      }).catch(() => {}); // A failed status read must not interrupt chat.
    }
    refresh();
    window.addEventListener('feedback.changed', refresh);
    return () => {
      request?.abort();
      window.removeEventListener('feedback.changed', refresh);
    };
  }, [sid]);
  return <Votes.Provider value={votes}>{children}</Votes.Provider>;
}

export function FeedbackButtons({ sid, run }: { sid: string; run: string }) {
  const selected = useContext(Votes)[run];
  return <>{(['up', 'down'] as const).map(vote => {
    const Icon = vote === 'up' ? ThumbsUp : ThumbsDown;
    const label = vote === 'up' ? '有帮助' : '没有帮助';
    return <button key={vote} type="button" className="copy-message vote" title={label}
      aria-label={label} aria-pressed={selected === vote}
      onClick={() => modal('提交反馈', <FeedbackForm {...{sid,run,vote,selected}} />)}>
      <Icon fill={selected === vote ? 'currentColor' : 'none'} />
    </button>;
  })}</>;
}

function FeedbackForm({sid,run,vote,selected}: {sid:string;run:string;vote:Vote;selected?:Vote}) {
  const [tags, setTags] = useState<string[]>([]);
  const [detail, setDetail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function save(clear: boolean) {
    if (busy) return;
    setBusy(true);
    const form = document.querySelector('.reply-feedback');
    try {
      const response = await fetch(endpoint(sid), {
        method:'POST', headers:{'content-type':'application/json'},
        body:JSON.stringify(clear ? {run,vote:'clear'} : {run,vote,reasons:tags.join(','),detail}),
      });
      if (!response.ok) throw Error();
      window.dispatchEvent(new CustomEvent('feedback.changed',{detail:sid}));
      if (form?.isConnected) form.closest('dialog')?.close();
      toast(clear ? '已撤回反馈' : '感谢反馈，已保存到执行电脑');
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <form className="edit-form reply-feedback" onSubmit={e=>{e.preventDefault(); void save(false);}}>
    <div className="vote-tags" role="group" aria-label="反馈原因，可多选">
      {reasons.map(([id,positive,negative])=>{
        const active = tags.includes(id);
        const Icon = active ? Check : Plus;
        return <button key={id} type="button" aria-pressed={active} disabled={busy}
          onClick={()=>setTags(active ? tags.filter(t=>t!==id) : [...tags,id])}>
          <Icon size={14} />{vote === 'up' ? positive : negative}
        </button>;
      })}
    </div>
    <textarea rows={5} maxLength={2000} value={detail} onChange={e=>setDetail(e.target.value)}
      aria-label="反馈详情" placeholder="填写详情（选填）" />
    <span className="muted">反馈保存在执行电脑，不会发给模型。{selected && '再次提交会替换原反馈。'}</span>
    {error && <div role="alert">未能保存，请检查连接后重试。</div>}
    <div className="vote-footer">
      {selected && <button type="button" className="text-button" disabled={busy} onClick={()=>save(true)}>撤回反馈</button>}
      <button type="submit" className="primary" disabled={busy || (!tags.length && !detail.trim())}>提交</button>
    </div>
  </form>;
}
