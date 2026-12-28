import { useState, type FormEvent } from 'react';
import { Play, Plus, Trash2, Wrench } from 'lucide-react';
import type { CustomToolRecord, CustomToolRisk, CustomToolRuntime } from '@shared/types';
import { api, ApiError } from '../../lib/api';
import { ago, plural } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { Async, Badge, Button, ConfirmButton, Field, Notice, Section, Segmented, Toggle } from '../../components/ui';

interface CustomToolsResp {
  tools: CustomToolRecord[];
}

const DEFAULT_NODE_CODE = `// Reads JSON args from process.env.KANO_TOOL_ARGS (or stdin).
// Vault secrets appear as KANO_SECRET_<NAME>. Print JSON to stdout.
const args = JSON.parse(process.env.KANO_TOOL_ARGS || '{}');
console.log(JSON.stringify({ ok: true, echo: args }));`;

const DEFAULT_PYTHON_CODE = `# Reads JSON args from os.environ["KANO_TOOL_ARGS"] (or stdin).
# Vault secrets appear as KANO_SECRET_<NAME>. Print JSON to stdout.
import json, os
args = json.loads(os.environ.get("KANO_TOOL_ARGS", "{}"))
print(json.dumps({"ok": True, "echo": args}))`;

export function CustomToolsSection() {
  const data = useLoad(() => api.get<CustomToolsResp>('/custom-tools'), [], ['custom_tools']);
  const act = useAction();

  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [runtime, setRuntime] = useState<CustomToolRuntime>('node');
  const [risk, setRisk] = useState<CustomToolRisk>('internal');
  const [secretsText, setSecretsText] = useState('');
  const [code, setCode] = useState(DEFAULT_NODE_CODE);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [runArgsById, setRunArgsById] = useState<Record<string, string>>({});
  const [runOutputById, setRunOutputById] = useState<Record<string, string>>({});
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const switchRuntime = (next: CustomToolRuntime) => {
    setRuntime(next);
    if (code === DEFAULT_NODE_CODE || code === DEFAULT_PYTHON_CODE) {
      setCode(next === 'python' ? DEFAULT_PYTHON_CODE : DEFAULT_NODE_CODE);
    }
  };

  const resetForm = () => {
    setName('');
    setDescription('');
    setRuntime('node');
    setRisk('internal');
    setSecretsText('');
    setCode(DEFAULT_NODE_CODE);
    setAdding(false);
  };

  const create = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      setNote(null);
      const secretNames = secretsText.split(/[,\n]+/).map((s) => s.trim()).filter(Boolean);
      const created = await api.post<CustomToolRecord>('/custom-tools', {
        name: name.trim(),
        description: description.trim(),
        runtime,
        risk,
        secretNames,
        code,
      });
      resetForm();
      data.reload();
      setNote({ tone: 'ok', text: `Saved custom tool "${created.name}". Agents can now call it via forge_run_tool.` });
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  const toggleEnabled = (t: CustomToolRecord) => {
    void act.run(async () => {
      await api.patch(`/custom-tools/${t.id}`, { enabled: !t.enabled });
      data.reload();
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  const testRun = (t: CustomToolRecord) => {
    setRunningId(t.id);
    setNote(null);
    void act.run(async () => {
      try {
        let parsedArgs: Record<string, unknown> = {};
        const raw = (runArgsById[t.id] ?? '').trim();
        if (raw) parsedArgs = JSON.parse(raw);
        const res = await api.post<{ ok: boolean; output: unknown; stdout: string; stderr: string; durationMs: number; error?: string }>(
          `/custom-tools/${t.id}/run`,
          { args: parsedArgs },
        );
        const outStr = res.ok
          ? (typeof res.output === 'string' ? res.output : JSON.stringify(res.output, null, 2))
          : (res.error || res.stderr || 'Failed');
        setRunOutputById((prev) => ({ ...prev, [t.id]: `${res.ok ? 'OK' : 'ERROR'} (${res.durationMs}ms)\n${outStr}` }));
        data.reload();
      } finally {
        setRunningId(null);
      }
    }, (msg, e) => {
      setRunningId(null);
      if (e instanceof ApiError && e.data && (e.data.stderr || e.data.error || e.data.durationMs !== undefined)) {
        const dur = typeof e.data.durationMs === 'number' ? ` (${e.data.durationMs}ms)` : '';
        const detail = [e.data.error, e.data.stderr].filter((v) => typeof v === 'string' && v.trim()).join('\n') || msg;
        setRunOutputById((prev) => ({ ...prev, [t.id]: `ERROR${dur}\n${detail}` }));
        data.reload();
      }
      setNote({ tone: 'error', text: msg });
    });
  };

  const removeTool = (t: CustomToolRecord) => {
    void act.run(async () => {
      await api.del(`/custom-tools/${t.id}`);
      data.reload();
      setNote({ tone: 'ok', text: `Removed custom tool "${t.name}".` });
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  return (
    <Async state={data}>
      {({ tools }) => (
        <Section
          title="Tool Forge (Custom Tools)"
          hint="Reusable Node.js or Python tools created by you or your agents. Vault secrets are injected as KANO_SECRET_<NAME> and automatically scrubbed from output."
        >
          {note && <Notice tone={note.tone}>{note.text}</Notice>}

          <div className="clean-bar">
            <span className="card__fine">{tools.length} custom tool{tools.length === 1 ? '' : 's'}</span>
            <Button size="sm" variant="primary" onClick={() => setAdding((v) => !v)}>
              <Plus size={13} /> {adding ? 'Cancel' : 'New tool'}
            </Button>
          </div>

          {adding && (
            <form className="clean-composer" onSubmit={create}>
              <div className="grid2">
                <Field label="Tool name (snake_case)">
                  <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. fetch_shopify_orders" required />
                </Field>
                <Field label="Runtime">
                  <Segmented<CustomToolRuntime>
                    label="Tool runtime"
                    value={runtime}
                    onChange={switchRuntime}
                    options={[
                      { value: 'node', label: 'Node.js' },
                      { value: 'python', label: 'Python 3' },
                    ]}
                  />
                </Field>
              </div>

              <div className="grid2">
                <Field label="Description">
                  <input className="text-input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What this tool does and what arguments it expects" required />
                </Field>
                <Field label="Risk level">
                  <Segmented<CustomToolRisk>
                    label="Tool risk"
                    value={risk}
                    onChange={setRisk}
                    options={[
                      { value: 'read', label: 'Read' },
                      { value: 'internal', label: 'Internal' },
                      { value: 'external-send', label: 'External' },
                    ]}
                  />
                </Field>
              </div>

              <Field label="Vault secret names (optional, comma-separated)" hint="Injected as KANO_SECRET_<UPPER_NAME> at runtime.">
                <input className="text-input" value={secretsText} onChange={(e) => setSecretsText(e.target.value)} placeholder="e.g. stripe_key, shopify_token" />
              </Field>

              <Field label="Script source">
                <textarea
                  className="text-input"
                  rows={8}
                  style={{ fontFamily: 'var(--font-mono-stack)', fontSize: 12 }}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  required
                />
              </Field>

              <div className="form__row">
                <Button size="sm" variant="primary" type="submit" busy={act.busy}>Save tool</Button>
                <Button size="sm" variant="ghost" type="button" onClick={resetForm}>Cancel</Button>
              </div>
            </form>
          )}

          {tools.length === 0 ? (
            <p className="muted">No custom tools forged yet. Create one above or ask an agent in chat to forge a reusable tool for any API or workflow.</p>
          ) : (
            <ul className="compact-list">
              {tools.map((t) => (
                <li key={t.id} className="compact-row">
                  <div className="compact-row__head">
                    <div className="compact-row__main">
                      <div className="compact-row__title">
                        <Wrench size={13} />
                        <b><code>{t.name}</code></b>
                        <Badge tone="neutral">{t.runtime}</Badge>
                        <Badge tone={t.lastStatus === 'ok' ? 'ok' : t.lastStatus === 'error' ? 'error' : 'neutral'}>{t.lastStatus}</Badge>
                        {t.risk === 'external-send' && <Badge tone="warn">external</Badge>}
                      </div>
                      <div className="compact-row__meta">
                        {t.description || 'No description'}
                        {t.runCount > 0 ? ` · ${t.runCount} run${t.runCount === 1 ? '' : 's'}` : ''}
                        {t.lastRunAt ? ` · last run ${ago(t.lastRunAt)}` : ''}
                      </div>
                      {t.lastError && <p className="card__fine" style={{ color: 'var(--color-danger-text)' }}>{t.lastError}</p>}
                    </div>
                    <div className="compact-row__right">
                      <Toggle label={`Enable ${t.name}`} checked={t.enabled} onChange={() => toggleEnabled(t)} />
                      <Button size="sm" variant="ghost" busy={runningId === t.id} onClick={() => testRun(t)}>
                        <Play size={12} /> Test
                      </Button>
                      <ConfirmButton size="sm" variant="ghost" confirm="Remove" onConfirm={() => removeTool(t)}>
                        <Trash2 size={12} />
                      </ConfirmButton>
                    </div>
                  </div>

                  {runOutputById[t.id] && (
                    <pre className="code" style={{ marginTop: 8, whiteSpace: 'pre-wrap', fontSize: 11 }}>{runOutputById[t.id]}</pre>
                  )}

                  <details className="autonomy-more" style={{ marginTop: 8 }}>
                    <summary>Inspect code &amp; test input{t.secretNames.length ? ` · ${plural(t.secretNames.length, 'secret')}` : ''}</summary>
                    <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
                      <Field label="Test JSON arguments">
                        <input
                          className="text-input"
                          value={runArgsById[t.id] ?? ''}
                          onChange={(e) => setRunArgsById((prev) => ({ ...prev, [t.id]: e.target.value }))}
                          placeholder='{"query": "test"}'
                        />
                      </Field>
                      <pre className="code" style={{ whiteSpace: 'pre-wrap', fontSize: 11, maxHeight: 240, overflow: 'auto' }}>{t.code}</pre>
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}
    </Async>
  );
}
