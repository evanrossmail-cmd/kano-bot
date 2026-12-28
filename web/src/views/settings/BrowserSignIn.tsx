import { useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent, type WheelEvent } from 'react';
import { ServiceMark } from '../../components/ServiceMark';
import { ArrowLeft, Globe, RefreshCw, Send, Trash2, X } from 'lucide-react';
import { api, errorText } from '../../lib/api';
import { Badge, Button, Notice, Section } from '../../components/ui';

interface LiveFrame {
  active: boolean;
  url: string;
  title: string;
  width: number;
  height: number;
  dataUrl: string | null;
}

interface SavedSite {
  domain: string;
  cookies: number;
}

const QUICK_SITES = [
  { label: 'Google', url: 'https://accounts.google.com' },
  { label: 'GitHub', url: 'https://github.com/login' },
  { label: 'X', url: 'https://x.com/i/flow/login' },
  { label: 'Amazon', url: 'https://www.amazon.co.uk/ap/signin' },
  { label: 'Notion', url: 'https://www.notion.so/login' },
  { label: 'LinkedIn', url: 'https://www.linkedin.com/login' },
];

export function BrowserSignInSettings() {
  const [urlInput, setUrlInput] = useState('https://github.com/login');
  const [frame, setFrame] = useState<LiveFrame | null>(null);
  const [sites, setSites] = useState<SavedSite[]>([]);
  const [busy, setBusy] = useState(false);
  const [textInput, setTextInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  const loadSites = useCallback(async () => {
    try {
      const res = await api.get<{ sites: SavedSite[] }>('/browser/live/sites');
      setSites(res.sites ?? []);
    } catch { /* ignore if browser unavailable */ }
  }, []);

  useEffect(() => {
    void api.get<LiveFrame>('/browser/live/frame').then((f) => {
      if (f.active) {
        setFrame(f);
        if (f.url) setUrlInput(f.url);
      }
    }).catch(() => {});
    void loadSites();
  }, [loadSites]);

  useEffect(() => {
    if (!frame?.active) return;
    const t = setInterval(() => {
      if (document.hidden) return;
      void api.get<LiveFrame>('/browser/live/frame').then((f) => {
        setFrame(f);
        if (!f.active) void loadSites();
      }).catch(() => {});
    }, 1100);
    return () => clearInterval(t);
  }, [frame?.active, loadSites]);

  const openUrl = async (target: string) => {
    const clean = target.trim();
    if (!clean) return;
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const f = await api.post<LiveFrame>('/browser/live/open', { url: clean });
      setFrame(f);
      if (f.url) setUrlInput(f.url);
      void loadSites();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const sendInput = async (payload: Record<string, unknown>) => {
    setError(null);
    try {
      const f = await api.post<LiveFrame>('/browser/live/input', payload);
      setFrame(f);
      if (f.url) setUrlInput(f.url);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const onCanvasClick = (e: MouseEvent<HTMLImageElement>) => {
    const el = imgRef.current;
    if (!el || !frame) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = ((e.clientX - rect.left) / rect.width) * frame.width;
    const y = ((e.clientY - rect.top) / rect.height) * frame.height;
    void sendInput({ type: 'click', x, y });
  };

  const onCanvasWheel = (e: WheelEvent<HTMLImageElement>) => {
    const el = imgRef.current;
    if (!el || !frame) return;
    const rect = el.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * frame.width;
    const y = ((e.clientY - rect.top) / rect.height) * frame.height;
    void sendInput({ type: 'wheel', x, y, deltaX: e.deltaX, deltaY: e.deltaY });
  };

  const submitText = async (e: FormEvent) => {
    e.preventDefault();
    if (!textInput) return;
    const val = textInput;
    setTextInput('');
    await sendInput({ type: 'text', text: val });
  };

  const closeLive = async () => {
    setBusy(true);
    try {
      await api.post('/browser/live/close', {});
      setFrame(null);
      setInfo('Browser window closed. Your logins and cookies stay saved for all agents.');
      await loadSites();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const clearSite = async (domain: string) => {
    setError(null);
    try {
      await api.post('/browser/live/clear-site', { domain });
      setSites((prev) => prev.filter((s) => s.domain !== domain));
      setInfo(`Cleared saved session for ${domain}.`);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <>
      <Section
        title="Sign in once (Persistent Browser)"
        hint="Sign into any website — including 2FA or passkey prompts — in Kanto’s shared browser profile. Your agents automatically reuse these sessions when using browser tools, without needing OAuth apps or API keys."
      >
        {error && <Notice tone="error">{error}</Notice>}
        {info && <Notice tone="info">{info}</Notice>}

        <form
          onSubmit={(e) => { e.preventDefault(); void openUrl(urlInput); }}
          style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
        >
          <input
            type="text"
            className="text-input"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="https://example.com/login"
            aria-label="Web address"
            style={{ flex: '1 1 260px' }}
          />
          <Button type="submit" variant="primary" disabled={busy}>
            <Globe size={14} /> {frame?.active ? 'Go' : 'Open live browser'}
          </Button>
          {frame?.active && (
            <Button type="button" onClick={() => void closeLive()} disabled={busy}>
              <X size={14} /> Done &amp; save
            </Button>
          )}
        </form>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
          {QUICK_SITES.map((s) => (
            <Button key={s.label} size="sm" icon={<ServiceMark id={s.label} size={16} />} onClick={() => { setUrlInput(s.url); void openUrl(s.url); }} disabled={busy}>
              {s.label}
            </Button>
          ))}
        </div>

        {frame?.active && frame.dataUrl && (
          <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Button size="sm" onClick={() => void sendInput({ type: 'back' })}><ArrowLeft size={13} /> Back</Button>
              <Button size="sm" onClick={() => void sendInput({ type: 'reload' })}><RefreshCw size={13} /> Reload</Button>
              <Button size="sm" onClick={() => void sendInput({ type: 'key', key: 'Tab' })}>Tab</Button>
              <Button size="sm" onClick={() => void sendInput({ type: 'key', key: 'Enter' })}>Enter</Button>
              <Button size="sm" onClick={() => void sendInput({ type: 'key', key: 'Backspace' })}>Backspace</Button>
              <span style={{ fontSize: 12, opacity: 0.72, marginLeft: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 380 }}>
                {frame.title || frame.url}
              </span>
            </div>

            <div style={{ border: '1px solid var(--border)', overflow: 'hidden', background: '#0b0d10', cursor: 'pointer' }}>
              <img
                ref={imgRef}
                src={frame.dataUrl}
                alt={frame.title || 'Live browser session'}
                onClick={onCanvasClick}
                onWheel={onCanvasWheel}
                style={{ width: '100%', height: 'auto', display: 'block', userSelect: 'none' }}
                draggable={false}
              />
            </div>

            <form onSubmit={(e) => void submitText(e)} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="text"
                className="text-input"
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                placeholder="Text for the selected field"
                aria-label="Text for the selected field"
                style={{ flex: 1, minWidth: 0 }}
              />
              <Button type="submit" variant="primary" size="sm"><Send size={13} /> Type</Button>
            </form>
          </div>
        )}
      </Section>

      <Section
        title="Saved signed-in sites"
        hint="Domains currently holding cookies in Kanto’s persistent browser profile. Cookie values are never shown."
        action={<Button size="sm" onClick={() => void loadSites()}><RefreshCw size={13} /> Refresh</Button>}
      >
        {sites.length === 0 ? (
          <div style={{ fontSize: 13, opacity: 0.7 }}>No saved browser sessions yet. Open any site above to sign in once.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {sites.map((s) => (
              <div
                key={s.domain}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, padding: '8px 10px', border: '1px solid var(--border)' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
                  <ServiceMark id={s.domain} kind="site" size={16} />
                  <strong style={{ overflowWrap: 'anywhere' }}>{s.domain}</strong>
                  <Badge>{s.cookies} cookies</Badge>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <Button size="sm" onClick={() => { const u = `https://${s.domain}`; setUrlInput(u); void openUrl(u); }}>Open</Button>
                  <Button size="sm" onClick={() => void clearSite(s.domain)}><Trash2 size={13} /> Sign out</Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>
    </>
  );
}
