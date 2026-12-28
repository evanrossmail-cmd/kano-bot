import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { CircleAlert, WifiOff } from 'lucide-react';
import { Auth } from './Auth';
import { BrandMark } from './avatar/Avatar';
import { Conversation } from './components/Conversation';
import { ModalHost } from './components/modals/ModalHost';
import { Sidebar } from './components/Sidebar';
import { Button, Modal, Spinner } from './components/ui';
import { VoiceCallBar } from './components/VoiceCallBar';
import { ConvoPanel, WorkspacePanel, type PanelMode } from './components/Workspace';
import { api } from './lib/api';
import { startEvents } from './lib/events';
import { useNarrow } from './lib/hooks';
import { refreshWebPush, webPushSupported } from './lib/webPush';
import { chatById, useSelectedAgent, useStore, workspaceOf, type SettingsTab } from './store';
const Settings = lazy(() => import('./views/settings/Settings').then((m) => ({ default: m.Settings })));

const Brain = lazy(() => import('./views/Brain').then((m) => ({ default: m.Brain })));
const Experiments = lazy(() => import('./views/Experiments').then((m) => ({ default: m.Experiments })));
const Feed = lazy(() => import('./views/Feed').then((m) => ({ default: m.Feed })));
const Goals = lazy(() => import('./views/Goals').then((m) => ({ default: m.Goals })));
const Routines = lazy(() => import('./views/Routines').then((m) => ({ default: m.Routines })));
const ConnectReturn = lazy(() => import('./views/ConnectReturn').then((m) => ({ default: m.ConnectReturn })));
const Welcome = lazy(() => import('./views/Welcome').then((m) => ({ default: m.Welcome })));

export function App() {
  const phase = useStore((s) => s.phase);
  const init = useStore((s) => s.init);

  useEffect(() => { void init(); }, [init]);
  useEffect(() => {
    const out = () => useStore.setState({ phase: 'login' });
    window.addEventListener('kano:signed-out', out);
    return () => window.removeEventListener('kano:signed-out', out);
  }, []);
  useEffect(() => (phase === 'ready' ? startEvents() : undefined), [phase]);

  // Alerts that arrive while Kanto is closed: keep them tied to this sign-in, and open the right chat when one is tapped.
  useEffect(() => {
    if (phase !== 'ready' || !webPushSupported()) return;
    const refresh = () => void refreshWebPush().catch(() => {});
    refresh();
    const open = (id?: string | null, agentId?: string | null, chatId?: string | null) => {
      const st = useStore.getState();
      if (id) void api.post('/notifications/read', { ids: [id] }).catch(() => {});
      if (agentId && chatId) void st.openChat(agentId, chatId);
      else if (agentId) st.selectAgent(agentId);
    };
    const q = new URLSearchParams(location.search);
    if (q.has('notice')) {
      open(q.get('notice'), q.get('agent'), q.get('chat'));
      history.replaceState(null, '', '/');
    }
    const heard = (e: MessageEvent) => { if (e.data?.type === 'kano:open-notice') open(e.data.id, e.data.agentId, e.data.chatId); };
    const badge = (s: ReturnType<typeof useStore.getState>) => {
      const pending = new Set(s.approvals.map((a) => a.id));
      const count = pending.size + s.notifications.filter((n) => !n.read && !pending.has(String(n.metadata?.approvalId ?? ''))).length;
      void navigator.setAppBadge?.(count).catch(() => {});
    };
    badge(useStore.getState());
    const unwatch = useStore.subscribe((s, prev) => { if (s.notifications !== prev.notifications || s.approvals !== prev.approvals) badge(s); });
    navigator.serviceWorker.addEventListener('message', heard);
    window.addEventListener('kano:session-changed', refresh);
    return () => {
      unwatch();
      navigator.serviceWorker.removeEventListener('message', heard);
      window.removeEventListener('kano:session-changed', refresh);
    };
  }, [phase]);

  // Links back into the app: /?settings=<tab> opens that settings page, and ?signin=<result> reports how linking Google went.
  useEffect(() => {
    if (phase !== 'ready') return;
    const q = new URLSearchParams(location.search);
    const tab = q.get('settings');
    const signin = q.get('signin');
    if (!tab && !signin) return;
    const st = useStore.getState();
    if (tab) st.setView('settings', (tab === 'connections' ? 'apps' : tab) as SettingsTab); // older links say "connections"
    if (signin === 'linked') st.notify('Your Google account is linked. You can now sign in with it.');
    else if (signin) st.notify(SIGNIN_PROBLEM[signin] ?? SIGNIN_PROBLEM.failed, 'error');
    history.replaceState(null, '', '/');
  }, [phase]);

  // An app's sign-in window coming back: /?connect=<attempt>. Shown instead of the app, once signed in.
  const returning = new URLSearchParams(location.search).get('connect');

  if (phase === 'loading') return <div className="boot"><BrandMark size={44} /><Spinner /></div>;
  if (phase === 'unreachable') {
    return (
      <div className="boot">
        <BrandMark size={44} />
        <div className="boot__title">Kanto Bot is not answering</div>
        <div className="boot__text">The app on your Mac could not be reached. Check that the Mac is awake and Kanto Bot is running, then try again.</div>
        <Button variant="primary" onClick={() => { useStore.setState({ phase: 'loading' }); void init(); }}>Try again</Button>
      </div>
    );
  }
  if (phase === 'setup' || phase === 'login') return <Auth />;
  if (returning) return <Suspense fallback={<div className="boot"><BrandMark size={44} /><Spinner /></div>}><ConnectReturn attemptId={returning} /></Suspense>;
  return <Shell />;
}

/** What to say when a Google sign-in or link did not work. Shared with the sign-in screen. */
export const SIGNIN_PROBLEM: Record<string, string> = {
  'not-linked': 'That Google account is not linked to this Kanto Bot. Sign in with your passphrase; you can link a Google account under Settings → Account.',
  'not-signed-in': 'Linking was not finished: it has to be completed in the same browser, still signed in. Nothing was changed.',
  cancelled: 'Google sign-in was cancelled. Nothing was changed.',
  expired: 'That sign-in took too long or was started somewhere else. Please try again.',
  unverified: 'That Google account has not confirmed its email address, so it cannot be used.',
  unavailable: 'Signing in with Google is not set up on this Kanto Bot. Use your passphrase.',
  failed: 'Google sign-in did not complete. Nothing was changed. Use your passphrase, or try again.',
};

export function Shell({ phone = false }: { phone?: boolean }) {
  const small = useNarrow();
  const narrow = phone || small;
  // Between a phone and a wide window there is no room for three columns: the workspace slides over the conversation instead.
  const mainRef = useRef<HTMLDivElement>(null);
  const [isDrawer, setIsDrawer] = useState(true);
  const view = useStore((s) => s.view);
  const previousView = useRef<Exclude<typeof view, 'settings'>>('agent');
  useEffect(() => { if (view !== 'settings') previousView.current = view; }, [view]);
  const sheet = view === 'settings' && !narrow;
  const background = sheet ? previousView.current : view;
  useEffect(() => {
    if (!sheet) return;
    const covered = document.querySelectorAll<HTMLElement>('.app > .sidebar, .app > .main');
    covered.forEach(el => { el.inert = true; });
    return () => covered.forEach(el => { el.inert = false; });
  }, [sheet]);
  const mobileMain = useStore((s) => s.mobileMain);
  const connected = useStore((s) => s.connected);
  const pause = useStore((s) => s.pause);
  const handoff = useStore((s) => s.handoff);
  const dismissHandoff = useStore((s) => s.dismissHandoff);
  const toast = useStore((s) => s.toast);
  const testMode = useStore((s) => s.config?.testMode);
  const onboarding = useStore((s) => s.onboarding);
  const agent = useSelectedAgent();
  const convo = useStore((s) => chatById(s, s.convoId));
  const panelKey = convo ? convo.id : agent?.id ?? '';
  const panelOpen = useStore((s) => !!panelKey && workspaceOf(s, panelKey).open);
  const [presentKey, setPresentKey] = useState(panelOpen ? panelKey : null);
  const panelPresent = presentKey === panelKey;
  const previousFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (panelOpen) { previousFocus.current = document.activeElement as HTMLElement; setPresentKey(panelKey); return; }
    const panelEl = document.getElementById('workspace');
    if (panelEl) { panelEl.inert = true; if (panelEl.contains(document.activeElement)) previousFocus.current?.focus(); }
    const t = setTimeout(() => setPresentKey(null), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180);
    return () => { clearTimeout(t); if (panelEl) panelEl.inert = false; };
  }, [panelOpen, panelKey]);
  const back = narrow && !phone ? () => useStore.setState({ mobileMain: false }) : undefined;
  const showSidebar = !phone && (!narrow || !mobileMain);
  const showMain = phone || !narrow || mobileMain;
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const next = entry.contentRect.width < 900;
      setIsDrawer((prev) => (prev === next ? prev : next));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [showMain]);
  const mode: PanelMode = narrow ? 'full' : isDrawer ? 'drawer' : 'side';
  const panel = background === 'agent' && (panelOpen || panelPresent) && agent ? (convo ? <ConvoPanel chat={convo} mode={mode} /> : <WorkspacePanel key={agent.id} agent={agent} mode={mode} />) : null;

  // ⌘K / Ctrl+K: search, as in the Grokbot clone.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        const st = useStore.getState();
        if (st.onboarding) return;
        e.preventDefault();
        st.openModal(st.modal?.kind === 'search' ? null : { kind: 'search' });
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  const copyHandoff = () => {
    if (!handoff?.text) return;
    navigator.clipboard?.writeText(handoff.text)
      .then(() => useStore.getState().notify('Copied to clipboard'))
      .catch(() => useStore.getState().notify('Could not write clipboard', 'error'));
  };

  return (
    <div className={`app${narrow ? ' is-narrow' : ''}`}>
      {showSidebar && <Sidebar narrow={narrow} />}
      {showMain && (
        <div className="main" ref={mainRef}>
          {(pause.paused || !connected || testMode || handoff) && (
            <div className="banners">
              {testMode && <div className="banner is-test">Test mode: scripted model, isolated data, no real accounts connected.</div>}
              {!connected && <div className="banner is-warn"><WifiOff size={14} /> Reconnecting to Kanto Bot… what you see may be out of date.</div>}
              {pause.paused && (
                <div className="banner is-pause">
                  <CircleAlert size={14} /> All agents are paused{pause.reason ? `: ${pause.reason}` : ''}. Nothing new will run.
                  <button type="button" className="banner__btn" onClick={() => api.post('/pause', { paused: false }).catch(() => {})}>Resume</button>
                </div>
              )}
              {handoff && (
                <div className="banner is-handoff" role="status">
                  <span>
                    <b>{handoff.title || (handoff.action === 'open_url' ? 'Link handoff' : handoff.action === 'clipboard' ? 'Clipboard handoff' : 'Device notice')}</b>
                    {handoff.body ? ` · ${handoff.body}` : ''}
                    {handoff.action === 'open_url' && handoff.url ? ` · ${handoff.url}` : ''}
                    {handoff.action === 'clipboard' && handoff.text ? ` · ${handoff.text.slice(0, 120)}${handoff.text.length > 120 ? '…' : ''}` : ''}
                  </span>
                  {handoff.action === 'open_url' && handoff.url && (
                    <button type="button" className="banner__btn" onClick={() => { window.open(handoff.url, '_blank', 'noopener,noreferrer'); dismissHandoff(); }}>Open</button>
                  )}
                  {handoff.action === 'clipboard' && handoff.text && (
                    <button type="button" className="banner__btn" onClick={copyHandoff}>Copy</button>
                  )}
                  <button type="button" className="banner__btn" onClick={dismissHandoff}>Dismiss</button>
                </div>
              )}
            </div>
          )}
          <div className={`main__view${!panelOpen && panelPresent ? ' is-panel-closing' : ''}`}>
            {!phone && background === 'agent' && <div style={{display: mode === 'full' && panel ? 'none' : 'contents'}}><Conversation onBack={back} /></div>}
            {!phone && background === 'agent' && panel && mode === 'drawer' && <button type="button" className="drawer-scrim" aria-label="Close workspace" onClick={() => useStore.getState().togglePanel(panelKey, false)} />}
            {!phone && panel}
            <Suspense fallback={<div className="loading loading--center"><Spinner /> Loading…</div>}>
              {background === 'feed' && <Feed onBack={back} />}
              {background === 'goals' && <Goals onBack={back} />}
              {background === 'routines' && <Routines onBack={back} />}
              {background === 'experiments' && <Experiments onBack={back} />}
              {background === 'brain' && <Brain onBack={back} />}
              {view === 'settings' && !sheet && <Settings onBack={back} narrow={narrow} />}
            </Suspense>
          </div>
          <VoiceCallBar floating={view !== 'agent'} />
        </div>
      )}
      {sheet && <Modal title="Settings" className="settings-sheet" onClose={() => useStore.getState().setView(previousView.current)}><Suspense fallback={<div className="loading"><Spinner /> Loading…</div>}><Settings narrow={false} /></Suspense></Modal>}
      <ModalHost />
      {!phone && onboarding && <Suspense fallback={null}><Welcome kind={onboarding} /></Suspense>}
      {toast && <div className={`toast is-${toast.tone}`} role="status">{toast.text}</div>}
    </div>
  );
}
