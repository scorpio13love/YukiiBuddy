import { useState } from 'react';
import { ScanText, Quote, X } from 'lucide-react';
import { api } from './api';
import { useSession } from './session-store';

export function ScanTextPanel({
  path,
  version,
  page,
  quote,
}: {
  path: string;
  version: string;
  page?: number;
  quote: (text: string) => void;
}) {
  const { id, permissionRevision } = useSession();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  async function scan() {
    setBusy(true);
    setError('');
    const params = new URLSearchParams({
      preview: '1',
      ocr: '1',
      path,
      version,
      revision: String(permissionRevision),
    });
    if (page) params.set('page', String(page));
    try {
      const { text } = await api<{ text: string }>('/sessions/' + id + '/files?' + params);
      if (!text) setError('没有识别到文字，请检查页面是否清晰。');
      setResult(text);
    } catch {
      setError('识别失败，请重新打开文件或检查本地识别组件。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="scan-text">
      {result ? (
        <>
          <div>
            <strong>识别结果{page && ' · 第 ' + page + ' 页'}</strong>
            <button onClick={() => quote((page ? '第 ' + page + ' 页 · ' : '') + '文字识别\n' + result)}>
              <Quote />
              引用到对话
            </button>
            <button aria-label="关闭识别结果" onClick={() => setResult('')}>
              <X />
            </button>
          </div>
          <pre>{result}</pre>
        </>
      ) : (
        <button disabled={busy} onClick={scan}>
          <ScanText />
          {busy ? '本机识别中…' : '识别文字'}
        </button>
      )}
      {error && <small role="alert">{error}</small>}
    </section>
  );
}
