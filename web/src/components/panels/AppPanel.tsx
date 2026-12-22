// A pinned artifact app as a workspace tab. It is the same sandboxed, no-network frame as in chat;
// window.kano reaches this page only, which keeps the app's saved state on the server and, when the
// owner allows it, sends a message to the app's agent and returns the agent's answer.
import { useCallback, useRef } from 'react';
import { AppWindow } from 'lucide-react';
import type { Agent, PinnedApp } from '@shared/types';
import { api, ApiError } from '../../lib/api';
import { useAppBridge } from '../../lib/appBridge';
import { ago } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { Badge, ConfirmButton, Empty, Notice, Spinner, Toggle } from '../ui';

const DONE = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sends the app's message and waits (up to ten minutes) for the agent's final answer. */
async function askAgent(appId: string, text: string): Promise<string> {
  const { runId } = await api.post<{ runId: string }>(`/pinned-apps/${appId}/ask`, { text });
  const until = Date.now() + 10 * 60_000;
  let missed = 0;
  while (Date.now() < until) {
    await sleep(1500);
    let r: { status: string; output?: string; error?: string };
    // The agent works on while the connection is briefly gone.
    try { r = await api.get(`/pinned-apps/${appId}/ask/${runId}`); missed = 0; }
    catch (e) { if (e instanceof ApiError && e.status === 0 && ++missed <= 5) continue; throw e; }
    if (DONE.has(r.status)) {
      if (r.status === 'completed') return r.output ?? '';
      throw new Error(r.error || `The agent's turn ${r.status}.`);
    }
  }
  throw new Error('The agent did not answer within ten minutes.');
}

export function AppPanel({ agent, appId, tabId }: { agent: Agent; appId: string; tabId: string }) {
  const app = useLoad(() => api.get<PinnedApp>(`/pinned-apps/${appId}`), [appId], ['apps']);
  const frame = useRef<HTMLIFrameElement>(null);
  const act = useAction();
  const handler = useCallback(async (op: string, args: Record<string, unknown>) => {
    const key = String(args.key ?? '');
    if (op === 'state.get') return (await api.get<{ value: unknown }>(`/pinned-apps/${appId}/state${key ? `?key=${encodeURIComponent(key)}` : ''}`)).value;
    if (op === 'state.set') { await api.put(`/pinned-apps/${appId}/state`, { key, value: args.value ?? null }); return null; }
    if (op === 'ask') return await askAgent(appId, String(args.text ?? ''));
    throw new Error('Unknown call.');
  }, [appId]);
  useAppBridge(frame, handler);
  const a = app.data;

  const gone = !!app.error && /not found/i.test(app.error);
  if (gone || (!a && app.error)) {
    return <div className="panel"><Empty icon={<AppWindow size={28} />} title="This app is no longer pinned">It was unpinned, so its saved state is gone. The artifact is still in the chat it came from.</Empty></div>;
  }
  if (!a) return <div className="panel"><div className="ov-empty"><Spinner size={13} /> Opening app…</div></div>;
  const setAllow = (allowAsk: boolean) => act.run(async () => { app.setData(await api.patch<PinnedApp>(`/pinned-apps/${a.id}`, { allowAsk })); });
  const unpin = () => act.run(async () => {
    await api.del(`/pinned-apps/${a.id}`).catch((e) => { if (!(e instanceof ApiError && e.status === 404)) throw e; });
    useStore.getState().closeTab(agent.id, tabId);
  });

  return (
    <div className="panel app-panel">
      <div className="panel__head app-panel__head">
        <div className="app-panel__title">
          <div className="panel__title">{a.title}</div>
          <div className="app-panel__meta">Version {a.version} · updated {ago(a.updatedAt)}{a.stateBytes > 2 ? ` · ${Math.ceil(a.stateBytes / 1024)} KB saved` : ''}</div>
        </div>
        <ConfirmButton confirm="Unpin and erase its data" busy={act.busy} onConfirm={() => void unpin()}>Unpin</ConfirmButton>
      </div>
      <div className="app-panel__perm">
        <Toggle checked={a.allowAsk} onChange={(v) => void setAllow(v)} label={`Let this app message ${agent.name}`} disabled={act.busy} />
        <span>
          <span className="app-panel__perm-title">Can message {agent.name}</span>
          <span className="app-panel__perm-sub">{a.allowAsk ? `Its messages start turns in its own chat, with ${agent.name}'s usual permissions.` : 'Off: the app can only keep its own data. It never has network access.'}</span>
        </span>
        {a.allowAsk && <Badge tone="warn">On</Badge>}
      </div>
      {app.error && !gone && <Notice tone="error">{app.error}</Notice>}
      {/* A new version (the agent revised it) reloads the frame; toggling permission does not. */}
      <iframe ref={frame} key={a.version} className="app-panel__frame" title={a.title} sandbox="allow-scripts" src={`/api/frames/app/${a.id}?v=${a.version}`} />
    </div>
  );
}
