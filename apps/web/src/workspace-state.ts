import type { SessionProjection } from '../../../packages/client/src/session-stream';
import type { Reader } from './files';
import type { Conversation } from './model';
import type { ComposerNode, ComposerRef } from './composer/composer-document';
export type Preview = Omit<Reader, 'raw'> & { raw?: boolean; body: string; reply?: boolean };
export type WorkspaceState = {
  page: string;
  view: SessionProjection | null;
  draft: string;
  references: ComposerRef[];
  nodes?: ComposerNode[] | null;
  sessions: Conversation[];
  reader?: Preview | null;
  drawer: boolean;
  panel: boolean;
};
