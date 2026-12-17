export type { Block, Run } from '../../../packages/client/src/session-stream';
export type Conversation = {
  revision: number;
  id: string;
  title: string;
  pinned: boolean;
  archived: boolean;
  status: string;
};
export type Navigation = {
  active: string;
  menu: string | null;
  archive: boolean;
  query: string;
  rows: Conversation[];
};
export type Formatters = {
  revisePlan?: (id:string, markdown:string)=>Promise<void>;
  sessionId: string;
  article: (text: string) => string;
  mode: string;
  modeLabels: Record<string, string>;
};
export type Workspace = {
  page: string;
  drawer: boolean;
  panel: boolean;
  title: string;
  permissions: Record<string, string>;
  catalog?: import('./catalog').CatalogView;
};
