import { useState, useLayoutEffect } from 'react';
import { flushSync } from 'react-dom';
import { Action } from './controls';

let revision = 0;
type DialogContent = { revision: number; title: string; body: React.ReactElement };
let display: ((content: DialogContent) => void) | undefined;
export function Dialog() {
  const [content, set] = useState<DialogContent>();
  useLayoutEffect(() => {
    display = set;
    return () => {
      display = undefined;
    };
  }, []);
  return (
    <dialog
      id="modal"
      aria-labelledby="modal-title"
      onClose={(event) => {
        if (!event.currentTarget.open) set(undefined);
      }}
    >
      {content && (
        <>
          <div className="modal-head">
            <h2 id="modal-title">{content.title}</h2>
            <Action id="dismiss" style="icon-button" label="关闭" icon="close" />
          </div>
          <div key={content.revision} className="modal-content">
            {content.body}
          </div>
        </>
      )}
    </dialog>
  );
}
export function modal(title: string, body: React.ReactElement) {
  const d = document.querySelector<HTMLDialogElement>('#modal')!;
  for (const name of Object.keys(d.dataset)) delete d.dataset[name];
  flushSync(() => display?.({ title, body, revision: ++revision }));
  d.showModal();
  return d;
}
