import type { Preferences, Pairing } from './device-dialog';
import type { State as ProviderState } from './providers';

interface DesktopBridge {
  onDictation?(listener:(data:{id:string;status?:string;text?:string;error?:string;ended?:boolean})=>void):()=>void;
  computer(action: 'dictate' | 'dictate-stop', sid:string, key:string):Promise<boolean>;
  models(action: string, provider?: string, value?: string): Promise<ProviderState>;
  gatewayOrigin?():Promise<string>;
  gateway?(port: number | string, token?: string): Promise<boolean | 'denied' | 'missing'>;
  copyText(text: string): Promise<boolean>;
  theme(value?: string): Promise<string>;
  computer(action: 'arm', sid: string, key: string): Promise<boolean | string>;
  computer(action: 'preview' | 'takeover' | 'stop' | 'reusable', sid: string, key: string): Promise<boolean>;
  computer(action: string, sid: string, key: string): Promise<Preferences | false>;
  devices(action: string, sid: string, key?: string): Promise<Pairing | false>;
  settings(name: string): Promise<boolean>;
  browser(sid: string): Promise<boolean>;
  open(sid: string, revision: number, path: string): Promise<boolean>;
}
declare global {
  interface Window {
    buddyDesktop?: DesktopBridge;
  }
}
