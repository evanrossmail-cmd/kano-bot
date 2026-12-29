#!/usr/bin/env node
// TEST MODE ONLY: a scripted, deterministic OpenAI-compatible "model".
//
// It exists so the Kanto Bot test suite can drive the real Hermes runtime (real
// sessions, real tool execution, real approvals) without any provider
// credentials. It is NOT an AI model and is never used unless an agent is
// explicitly pointed at the "Scripted test model" provider, which the UI labels
// as test mode.
//
// Protocol: the newest user message may contain directives of the form
//   [[tool:NAME {"json":"args"}]]
// (inside an argument string, <<...>> becomes [[...]] for the agent that receives it)
// The model calls those tools in order, one per turn, then answers with a short
// summary of what each tool returned. With no directives it answers
// "Echo: <text>". A directive [[say:TEXT]] sets the final answer text.
import http from 'node:http';

const PORT = Number(process.env.SCRIPTED_MODEL_PORT ?? 8799);
const MODEL = 'kano-scripted-test';
const log = [];

const textOf = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).join('')
      : '';

// A directive nested inside a tool argument is written with << >> and handed on as [[ ]], so one
// scripted agent can make another scripted agent call a tool (used to test delegation limits).
function unnest(v) {
  if (typeof v === 'string') return v.replaceAll('<<', '[[').replaceAll('>>', ']]');
  if (Array.isArray(v)) return v.map(unnest);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unnest(x)]));
  return v;
}

function parseDirectives(text) {
  const tools = [];
  let say = null;
  const re = /\[\[(tool|say):([^\]\s]*)\s*([\s\S]*?)\]\]/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1] === 'say') say = `${m[2]} ${m[3]}`.trim();
    else {
      let args = {};
      const raw = m[3].trim();
      if (raw) {
        try { args = JSON.parse(raw); } catch { args = { _unparsed: raw }; }
      }
      tools.push({ name: m[2], args: unnest(args) });
    }
  }
  return { tools, say };
}

/**
 * A few plain sentences the scripted model understands, so the app can be
 * tried by hand and in the browser tests without typing [[tool:...]] directives.
 * Each maps to one fixed tool call. This is still a script, not a model.
 */
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const field = (json, key) => { try { const v = JSON.parse(json); return typeof v?.[key] === 'string' ? v[key] : null; } catch { return null; } };
const PHRASES = [
  [/weather (?:in|for|at) ([A-Za-z][A-Za-z ,'-]{1,40}?)\s*[?.!]*\s*$/im, (m) => ({ name: 'show_weather', args: { location: m[1].trim() }, say: () => `Here is the forecast for ${m[1].trim()}.` })],
  [/draft an email to (\S+@[\w.-]+\w) about ([^\n]{2,120}?)\s*[.!]*\s*$/im, (m) => ({ name: 'draft_email', args: { to: [m[1]], subject: cap(m[2].trim()), body: `Hello,\n\nI am writing about ${m[2].trim()}. Would that suit you?\n\nBest wishes` }, say: () => 'The draft is ready for you to check. Nothing has been sent.' })],
  [/remember that ([^\n]{3,300}?)\s*[.!]*\s*$/im, (m) => ({ name: 'remember_fact', args: { text: cap(m[1].trim()), scope: 'shared', basis: 'stated', quote: m[0].trim().slice(0, 280) }, say: () => 'Noted. I will remember that.' })],
  [/ask (\w+) (to |for |about |whether |what |how |which )([^\n]{2,300}?)\s*[?.!]*\s*$/im, (m) => ({ name: 'ask_agent', args: { agent: m[1], request: `${m[2]}${m[3]}`.trim() }, say: (r) => (field(r, 'answer') ? `${m[1]} says: ${field(r, 'answer')}` : `I asked ${m[1]}. ${r.replace(/\s+/g, ' ').slice(0, 300)}`) })],
  [/write (?:a |an )?(?:note|plan|document|page) (?:called|titled|named) ["“]?([^"”\n]{1,80}?)["”]?(?: about ([^\n]{1,200}?))?\s*[.!]*\s*$/im, (m) => ({ name: 'save_document', args: { title: m[1].trim(), content: `# ${m[1].trim()}\n\n${m[2] ? `Notes about ${m[2].trim()}.\n\n` : ''}- First point\n- Second point\n- Third point\n`, reason: 'First version' }, say: () => `I have saved “${m[1].trim()}”. You can open it from the card.` })],
  [/(?:track|add) (?:this as )?a task:? ([^\n]{2,160}?)\s*[.!]*\s*$/im, (m) => ({ name: 'task_update', args: { title: cap(m[1].trim()), state: 'working', progress: 0.3, note: 'Started.' }, say: () => 'I have added that to my tasks and started on it.' })],
  [/open (https?:\/\/\S+) on (?:your|the) computer/im, (m) => ({ name: 'computer_open_url', args: { url: m[1] }, say: (r) => (/"error"|not set up|setup/i.test(r) ? 'I could not open that: the cloud computer is not set up yet.' : `I opened ${m[1]}.`) })],
  [/run the command `([^`\n]{1,300})`/im, (m) => ({ name: 'terminal', args: { command: m[1] }, say: (r) => `The command finished. ${r.replace(/\s+/g, ' ').slice(0, 300)}` })],
];
function phrase(text) {
  for (const [re, make] of PHRASES) { const m = re.exec(text); if (m) return make(m); }
  return null;
}

function plan(messages) {
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') { lastUser = i; break; }
  }
  // Hermes appends Kanto's per-turn context (<kano_turn>…</kano_turn>) to the user message; match on what the owner wrote.
  const userText = lastUser >= 0 ? textOf(messages[lastUser].content).replace(/\s*<kano_turn>[\s\S]*?<\/kano_turn>\s*/g, '\n').trim() : '';
  const { tools, say } = parseDirectives(userText);
  const after = messages.slice(lastUser + 1);
  const results = after.filter((m) => m.role === 'tool').map((m) => textOf(m.content));
  if (results.length < tools.length) return { call: tools[results.length], index: results.length };
  if (tools.length) {
    const lines = tools.map((t, i) => `${t.name}: ${results[i].replace(/\s+/g, ' ').slice(0, 400)}`);
    return { text: say ?? `Done. ${lines.join(' | ')}` };
  }
  if (!say) {
    const p = phrase(userText);
    if (p) return results.length < 1 ? { call: { name: p.name, args: p.args }, index: 0 } : { text: p.say(results[0]) };
  }
  if (userText.trim().endsWith('How does a long reply fit in this conversation?')) {
    return { text: [
      'As this reply grows, the text wraps to the width of the conversation. Opening a workspace beside the chat leaves a narrower column, so the same sentence may end up on another line.',
      'The avatar above the conversation watches the end of the text while the reply is arriving. Moving your pointer over the character gives it something closer to look at. When the pointer leaves, it can follow the reply again.',
      'You can scroll back to an earlier paragraph while I am writing. The down arrow takes you to the newest message whenever you are ready. A finished reply stays available at its full length.',
      'This passage was sent by the scripted model through Hermes for the native interface test. Finished.'
    ].join('\n\n') };
  }
  const clean = userText.replace(/\s+/g, ' ').trim();
  return { text: say ?? `Echo: ${clean.slice(-400)}` };
}

const approxTokens = (s) => Math.max(1, Math.ceil(s.length / 4));

function completion(body) {
  const messages = body.messages ?? [];
  const step = plan(messages);
  const promptTokens = approxTokens(JSON.stringify(messages));
  const id = `chatcmpl-scripted-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  if (step.call) {
    const offered = new Set((body.tools ?? []).map((t) => t.function?.name ?? t.name));
    if (offered.size && !offered.has(step.call.name)) {
      const text = `The tool "${step.call.name}" is not available to this agent.`;
      return { id, text, promptTokens, completionTokens: approxTokens(text) };
    }
    const args = JSON.stringify(step.call.args);
    return {
      id,
      toolCall: { id: `call_${id.slice(-10)}_${step.index}`, name: step.call.name, arguments: args },
      promptTokens,
      completionTokens: approxTokens(args) + 8,
    };
  }
  return { id, text: step.text, promptTokens, completionTokens: approxTokens(step.text) };
}

function usageOf(c) {
  return { prompt_tokens: c.promptTokens, completion_tokens: c.completionTokens, total_tokens: c.promptTokens + c.completionTokens };
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const LOCAL_KEY = 'sk-flash-kanotest-91d7c3';
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  // The same model behind a key, like a local server that asks for one.
  if (url.pathname.startsWith('/keyed/') && req.headers.authorization !== `Bearer ${LOCAL_KEY}`) return sendJson(res, 401, { error: { message: 'invalid api key' } });
  if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) {
    return sendJson(res, 200, { object: 'list', data: [{ id: MODEL, object: 'model', owned_by: 'kano-test', context_length: 128000 }] });
  }
  if (req.method === 'GET' && url.pathname === '/health') return sendJson(res, 200, { ok: true, testMode: true });
  if (req.method === 'GET' && url.pathname === '/_log') return sendJson(res, 200, { requests: log.slice(-50) });
  if (req.method === 'POST' && /\/chat\/completions$/.test(url.pathname)) {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body;
    try { body = JSON.parse(raw); } catch { return sendJson(res, 400, { error: { message: 'invalid json' } }); }
    const c = completion(body);
    log.push({ at: Date.now(), model: body.model, messages: body.messages?.length ?? 0, tools: (body.tools ?? []).length, raw: raw.slice(0, 200000), reply: c.toolCall ? { tool: c.toolCall.name } : { text: c.text } });
    if (log.length > 200) log.shift();
    const created = Math.floor(Date.now() / 1000);
    const model = body.model ?? MODEL;
    if (!body.stream) {
      return sendJson(res, 200, {
        id: c.id, object: 'chat.completion', created, model,
        choices: [{
          index: 0,
          message: c.toolCall
            ? { role: 'assistant', content: null, tool_calls: [{ id: c.toolCall.id, type: 'function', function: { name: c.toolCall.name, arguments: c.toolCall.arguments } }] }
            : { role: 'assistant', content: c.text },
          finish_reason: c.toolCall ? 'tool_calls' : 'stop',
        }],
        usage: usageOf(c),
      });
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const chunk = (delta, finish = null, extra = {}) =>
      res.write(`data: ${JSON.stringify({ id: c.id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`);
    chunk({ role: 'assistant', content: '' });
    if (c.toolCall) {
      chunk({ tool_calls: [{ index: 0, id: c.toolCall.id, type: 'function', function: { name: c.toolCall.name, arguments: '' } }] });
      chunk({ tool_calls: [{ index: 0, function: { arguments: c.toolCall.arguments } }] });
      chunk({}, 'tool_calls');
    } else {
      const words = c.text.split(/(?<=\s)/);
      for (const w of words) {
        chunk({ content: w });
        await new Promise((r) => setTimeout(r, 12));
      }
      chunk({}, 'stop');
    }
    res.write(`data: ${JSON.stringify({ id: c.id, object: 'chat.completion.chunk', created, model, choices: [], usage: usageOf(c) })}\n\n`);
    res.write('data: [DONE]\n\n');
    return res.end();
  }
  sendJson(res, 404, { error: { message: `no route ${req.method} ${url.pathname}` } });
});

server.listen(PORT, '127.0.0.1', () => console.log(`[scripted-model] TEST MODE model "${MODEL}" on http://127.0.0.1:${PORT}/v1`));

// Started by the test harness: stop when the harness is gone, so nothing is left listening.
const parent = Number(process.env.KANO_TEST_PARENT_PID);
if (parent) setInterval(() => { try { process.kill(parent, 0); } catch { process.exit(0); } }, 2000).unref();
