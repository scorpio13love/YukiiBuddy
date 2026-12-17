import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { mediaSink, type MediaSink } from './attachments.ts';
import { localTransport } from './stdio.ts';
import { contentTools } from './content.ts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import Ajv from 'ajv';
import { authorize } from '../../host/src/permissions.ts';
import { createHash } from 'node:crypto';
import { ToolError, type Tool } from '../../harness/src/index.ts';
import type { Store } from '../../host/src/store.ts';
import { loadConnectors, connectorRevision, type ConnectorConfig } from './config.ts';
export async function connectTools(
  config: ConnectorConfig,
  signal: AbortSignal,
  access?: (signal: AbortSignal) => Promise<string>,
  media?: MediaSink,
) {
  if (config.oauth && !access) throw new ToolError('MCP_CREDENTIAL_MISSING');
  const token = config.tokenEnv ? process.env[config.tokenEnv] : undefined;
  if (config.tokenEnv && !token) throw new ToolError('MCP_CREDENTIAL_MISSING');
  const client = new Client({ name: 'yukiibuddy', version: '0.1.0' }, { capabilities: {} });
  signal.throwIfAborted();
  const local = config.stdio ? localTransport(config.stdio) : undefined;
  const transport =
    local?.transport ??
    new StreamableHTTPClientTransport(new URL(config.url!), {
      requestInit: { redirect: 'error', headers: token ? { authorization: 'Bearer ' + token } : {} },
      fetch: async (url, init) => {
        const requestSignal = AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]);
        const headers = new Headers(init?.headers);
        if (config.oauth) {
          if (new URL(String(url)).href !== new URL(config.url).href)
            throw new ToolError('MCP_CONNECTION_REVOKED');
          headers.set('authorization', 'Bearer ' + (await access!(requestSignal)));
        }
        return fetch(url, { ...init, headers, redirect: 'error', signal: requestSignal });
      },
      reconnectionOptions: {
        maxRetries: 0,
        initialReconnectionDelay: 1000,
        maxReconnectionDelay: 1000,
        reconnectionDelayGrowFactor: 1,
      },
    });
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= client.close().finally(() => {
      signal.removeEventListener('abort', stop);
      local?.cleanup();
    }));
  const stop = () => {
    void close().catch(() => {});
  };
  if (local) signal.addEventListener('abort', stop, { once: true });
  try {
    let revision = 0,
      loaded = -1;
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      revision++;
    });
    await client.connect(transport, { signal, timeout: 10000 });
    async function discover() {
      const start = revision;
      const discovered: any[] = [],
        cursors = new Set<string>();
      let cursor: string | undefined;
      if (client.getServerCapabilities()?.tools)
        do {
          const page = await client.listTools(cursor ? { cursor } : {}, { signal, timeout: 10000 });
          discovered.push(...page.tools);
          cursor = page.nextCursor;
          if (
            discovered.length > 64 ||
            JSON.stringify(discovered).length > 64000 ||
            cursors.size >= 8 ||
            (cursor && cursors.has(cursor))
          )
            throw Error('MCP_TOOL_LIMIT');
          if (cursor) cursors.add(cursor);
        } while (cursor);
      const names = new Set(),
        ajv = new Ajv({ strict: false, validateFormats: false });
      const tools: (Tool & { remoteName: string; contentOnly?: true })[] = discovered.map((t) => {
        if (names.has(t.name) || JSON.stringify(t.inputSchema).length > 16000)
          throw Error('MCP_SCHEMA_INVALID');
        names.add(t.name);
        const validate = ajv.compile(t.inputSchema);
        return {
          remoteName: t.name,
          name: 'mcp_' + config.id + '_' + createHash('sha256').update(t.name).digest('hex').slice(0, 16),
          description: config.title + ' · ' + t.name + ' — ' + String(t.description ?? '').slice(0, 1500),
          parameters: t.inputSchema,
          validate: (v) => !!validate(v),
          execute: async (v, callSignal, context) => {
            try {
              if (revision !== start) throw new ToolError('TOOL_DEFINITION_CHANGED');
              const result = await client.callTool({ name: t.name, arguments: v }, undefined, {
                signal: callSignal,
                timeout: 9000,
              });
              if (result.isError) throw new ToolError('MCP_TOOL_ERROR');
              const attachments = media?.(result.content ?? [], callSignal, context?.callId) ?? [];
              return {
                ...(attachments.length ? { attachments } : {}),
                content: (result.content ?? []).map((c: any) =>
                  c.type === 'text'
                    ? { type: 'text', text: c.text }
                    : { type: c.type, inlineDataOmitted: true },
                ),
                ...(result.structuredContent ? { structuredContent: result.structuredContent } : {}),
              };
            } catch (e) {
              if (e instanceof ToolError) throw e;
              throw new ToolError('MCP_CALL_FAILED');
            }
          },
        };
      });
      tools.push(...contentTools(client, config, media));
      loaded = start;
      return tools;
    }
    const tools = await discover();
    return {
      tools,
      close,
      stale: () => revision !== loaded,
      refresh: async () => {
        if (revision === loaded) return false;
        const next = await discover();
        tools.splice(0, tools.length, ...next);
        return true;
      },
    };
  } catch (e) {
    await close().catch(() => {});
    throw new ToolError('MCP_CONNECTION_FAILED');
  }
}
export async function runtimeConnectors(
  store: Store,
  runId: string,
  session: string,
  signal: AbortSignal,
  configPath = process.env.YUKII_MCP_CONFIG,
) {
  const tools: Tool[] = [],
    closers: (() => Promise<void>)[] = [];
  const refreshers: (() => Promise<boolean>)[] = [];
  const configs = loadConnectors(configPath);
  try {
    for (const selected of store.runConnectors(runId)) {
      const config = configs.find((c) => c.id === selected.id),
        title = config?.title ?? selected.id;
      const allowed = () => {
        signal.throwIfAborted();
        store.assertRuntime();
        const current = store.connectors(session).find((c) => c.id === selected.id);
        if (
          store.status(runId) !== 'running' ||
          !current?.enabled ||
          current.revision !== selected.revision ||
          !config ||
          connectorRevision(config) !== selected.configHash ||
          !loadConnectors(configPath).some(
            (c) => c.id === config.id && connectorRevision(c) === selected.configHash,
          )
        )
          throw new ToolError('MCP_CONNECTION_REVOKED');
      };
      try {
        allowed();
        const connection = await connectTools(
          config!,
          signal,
          async (requestSignal) => {
            allowed();
            const port = Number(process.env.PORT ?? 4330);
            const r = await fetch('http://127.0.0.1:' + port + '/internal/connector-token', {
              method: 'POST',
              redirect: 'error',
              signal: requestSignal,
              headers: {
                authorization: 'Bearer ' + process.env.YUKII_HOST_TOKEN,
                'content-type': 'application/json',
              },
              body: JSON.stringify({
                sid: session,
                id: selected.id,
                revision: selected.revision,
                hash: selected.configHash,
              }),
            });
            if (!r.ok) throw new ToolError('MCP_CREDENTIAL_MISSING');
            const { access } = await r.json();
            allowed();
            return access;
          },
          mediaSink(store, session, runId, allowed),
        );
        closers.push(connection.close);
        let previous: Tool[] = [];
        function replace(entries: typeof connection.tools) {
          const retained = tools.filter((t) => !previous.includes(t));
          const all = [...retained, ...entries];
          if (
            entries.length &&
            (all.length > 64 ||
              JSON.stringify(
                all.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })),
              ).length > 64000)
          )
            throw Error('MCP_TOOL_BUDGET');
          previous = entries.map((tool) => ({
            ...tool,
            authorize: async (v, s, context) => {
              s.throwIfAborted();
              allowed();
              if (connection.stale()) throw new ToolError('TOOL_DEFINITION_CHANGED');
              authorize(
                store,
                runId,
                context,
                selected.id,
                config!.title + ' · ' + tool.remoteName,
                v,
                tool.contentOnly || !config!.readOnlyTools?.includes(tool.remoteName),
              );
            },
            execute: async (v, s, context) => {
              allowed();
              if (connection.stale()) throw new ToolError('TOOL_DEFINITION_CHANGED');
              return tool.execute(v, s, context);
            },
          }));
          tools.splice(0, tools.length, ...retained, ...previous);
        }
        replace(connection.tools);
        store.emit(runId, { type: 'connector.status', id: selected.id, title, ready: true });
        refreshers.push(async () => {
          if (!connection.stale()) return false;
          let ready = true;
          try {
            allowed();
            await connection.refresh();
            allowed();
            replace(connection.tools);
          } catch {
            signal.throwIfAborted();
            replace([]);
            ready = false;
          }
          store.emit(runId, {
            type: 'connector.changed',
            id: selected.id,
            title,
            ready,
            count: previous.length,
          });
          return true;
        });
      } catch {
        signal.throwIfAborted();
        store.emit(runId, { type: 'connector.status', id: selected.id, title, ready: false });
      }
    }
  } catch (e) {
    await Promise.allSettled(closers.map((close) => close()));
    throw e;
  }
  return {
    tools,
    refresh: async () => {
      let changed = false;
      for (const refresh of refreshers) if (await refresh()) changed = true;
      return changed;
    },
    close: async () => {
      await Promise.allSettled(closers.map((close) => close()));
    },
  };
}
