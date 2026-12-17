import type { Store } from '../packages/host/src/store.ts';

// Host pages by sequence. 长任务的最终报告和用量可能在后续页。
export function* benchmarkEvents(store: Pick<Store, 'events'>, id: string) {
  let cursor = 0;
  while (true) {
    const page = store.events(id, cursor);
    if (!page.length) return;
    for (const event of page) {
      if (event.seq <= cursor) throw Error('INVALID_EVENT_CURSOR');
      cursor = event.seq;
      yield event;
    }
  }
}
