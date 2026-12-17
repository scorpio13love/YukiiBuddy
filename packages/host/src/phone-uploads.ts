import {PhoneImages} from './phone-images.ts';
import {imageModel} from '../../models/src/deepseek.ts';
import {currentModel} from '../../models/src/selection.ts';
import { createHash } from 'node:crypto';
import { ComposerSources } from './composer-sources.ts';
import { documentPattern, extractDocument } from './documents.ts';
import { recognize } from './visual-preview.ts';
import type { Store } from './store.ts';

type Part = { visualModel?:string; name:string; upload:string; offset:string; size:string; chunk:string; digest:string };
type Transfer = {
  probe?:string;
  sid:string; revision:number; id:string; name:string; digest:string;
  bytes:Buffer; received:number; expiry:NodeJS.Timeout;
};

// One bounded, sequential transfer per device. Never use a client name as a filesystem path.
export class PhoneUploads {
  readonly images = new PhoneImages();
  private active = new Map<string,Transfer>();

  cancel(device:string) {
    const transfer = this.active.get(device);
    if (transfer) clearTimeout(transfer.expiry);
    this.active.delete(device);
  }

  clear() {
    for (const device of this.active.keys()) this.cancel(device);
  }

  async accept(store:Store, device:string, sid:string, revision:number, part:Part, allowed:()=>boolean) {
    const { name, upload, chunk, digest } = part;
    const config=currentModel();
    const visual=!!part.visualModel && !documentPattern.test(name);
    if (visual && part.visualModel!==imageModel(config)) throw Error('IMAGE_UNAVAILABLE');
    const probe=visual?config!.visionId:undefined;
    const size = Number(part.size), offset = Number(part.offset);
    if (!allowed() || typeof name !== 'string' || name.length > 200 || /^[.]|[\\/:\x00-\x1f]/.test(name)
        || !(documentPattern.test(name) || /\.(png|jpe?g|heic|heif|webp|gif)$/i.test(name))
        || typeof upload !== 'string' || !/^[a-f0-9-]{36}$/.test(upload)
        || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)
        || !Number.isSafeInteger(size) || size < 1 || size > 8*1024*1024
        || typeof chunk !== 'string' || !chunk.length || chunk.length > 256*1024) throw Error('INVALID_UPLOAD');
    const bytes = Buffer.from(chunk,'base64');
    if (bytes.toString('base64') !== chunk || !Number.isSafeInteger(offset) || offset < 0 || offset+bytes.length > size)
      throw Error('INVALID_CHUNK');
    if (offset === 0) {
      const current = this.active.get(device);
      // A second request must not fan out into concurrent parsers on this device.
      if (current ? current.received === current.bytes.length : this.active.size >= 4) throw Error('UPLOAD_BUSY');
      this.cancel(device);
      const expiry = setTimeout(()=>this.cancel(device),60000).unref();
      this.active.set(device,{probe,sid,revision,id:upload,name,digest,bytes:Buffer.alloc(size),received:0,expiry});
    }
    const entry = this.active.get(device);
    if (!entry || entry.probe!==probe || entry.sid !== sid || entry.revision !== revision || entry.id !== upload || entry.name !== name
        || entry.digest !== digest || entry.bytes.length !== size || entry.received !== offset)
      throw Error('STALE_UPLOAD');
    entry.expiry.refresh();
    bytes.copy(entry.bytes,offset);
    entry.received += bytes.length;
    if (entry.received < size) return {received:entry.received};
    try {
      if (createHash('sha256').update(entry.bytes).digest('hex') !== digest) throw Error('INVALID_DIGEST');
      if (probe) {
        const jpeg=await recognize(entry.bytes,'jpeg');
        if (!jpeg.startsWith('/9j/')) throw Error('INVALID_IMAGE');
        if (!allowed() || this.active.get(device)!==entry || currentModel()?.visionId!==probe) throw Error('STALE_UPLOAD');
        return {received:size,attachment:{...this.images.add(sid,device,revision,name,jpeg,probe),visualModel:part.visualModel}};
      }
      const body = /\.pdf$/i.test(name) && process.platform==='darwin'
        ? await recognize(entry.bytes,'pdf')
        : documentPattern.test(name) ? await extractDocument(name,entry.bytes) : await recognize(entry.bytes);
      if (!allowed() || this.active.get(device) !== entry) throw Error('STALE_UPLOAD');
      if (!body.trim()) throw Error('NO_DOCUMENT_TEXT');
      const [attachment] = new ComposerSources(store).save(sid,[{type:'file',name,body}]);
      return {received:size,attachment};
    } finally {
      if (this.active.get(device) === entry) this.cancel(device);
    }
  }
}
