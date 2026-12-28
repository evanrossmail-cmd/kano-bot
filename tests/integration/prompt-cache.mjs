#!/usr/bin/env node
// Prompt-cache check: a real Kanto server, the real pinned Hermes gateway and the scripted model.
// Two turns in one chat must send the model a byte-identical system prompt, so the provider can
// reuse its cached prefix (the system prompt plus earlier turns) instead of reprocessing it.
// The per-turn context (time, recalled memory, devices) must still reach the model, in the user turn.
//
//   node tests/integration/prompt-cache.mjs
import { Kanto, hermesAvailable, sleep } from './harness.mjs';

if (!hermesAvailable()) { console.error('BLOCKED: Hermes is not installed.'); process.exit(2); }
const k = new Kanto({ port: 18877, hermesPort: 18672, modelPort: 18889 });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { void k.destroy().finally(() => process.exit(130)); });
let failed = false;
try {
  await k.start();
  await k.setup();
  const b = await k.get('/bootstrap');
  const main = b.agents.find((a) => a.isMain);
  const chat = b.chats[main.id].find((c) => c.kind === 'main');
  const log = async () => (await (await fetch(`http://127.0.0.1:${k.modelPort}/_log`)).json()).requests;
  // The first turn also proves the agent's bridge plugin collects per-turn context; the next two are compared.
  await k.say(chat.id, 'Remember that the spare key is under the blue pot.');
  await sleep(300);
  const before = (await log()).length;
  await k.say(chat.id, 'Where is the spare key?');
  await sleep(1100);
  await k.say(chat.id, 'And where is the spare key again?');
  const turns = (await log()).slice(before).map((r) => JSON.parse(r.raw));
  // The first request of each user turn (later ones are tool-result continuations within a turn).
  const firsts = turns.filter((t, i) => i === 0 || t.messages.filter((m) => m.role === 'user').length > turns[i - 1].messages.filter((m) => m.role === 'user').length);
  const [a, z] = [firsts[0], firsts.at(-1)];
  const sys = (t) => t.messages.find((m) => m.role === 'system')?.content ?? '';
  const text = (m) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((p) => p.text ?? '').join(''));
  const wire = (t) => JSON.stringify(t.messages);
  let common = 0;
  const wa = wire(a), wz = wire(z);
  while (common < wa.length && wa[common] === wz[common]) common++;
  const lastUser = z.messages.filter((m) => m.role === 'user').at(-1);
  const stable = sys(a) === sys(z);
  const delivered = /spare key is under the blue pot/i.test(text(lastUser)) && /<kano_turn>/.test(text(lastUser));
  console.log(`system prompt identical across turns: ${stable} (${sys(a).length} chars)`);
  if (!stable && process.env.KANO_TEST_VERBOSE) {
    const la = sys(a).split('\n'), lz = sys(z).split('\n');
    for (let i = 0; i < Math.max(la.length, lz.length); i++) if (la[i] !== lz[i]) console.log(`  differs: ${JSON.stringify((la[i] ?? '').slice(0, 140))} -> ${JSON.stringify((lz[i] ?? '').slice(0, 140))}`);
  }
  console.log(`turn 2 request shares its first ${common} of ${wz.length} bytes with turn 1 (${Math.round((common / wz.length) * 100)}%)`);
  console.log(`per-turn context (time, recalled memory) reached the model in the user turn: ${delivered}`);
  failed = !stable || !delivered;
  console.log(failed ? 'FAIL' : 'PASS prompt cache prefix is stable and per-turn context is delivered');
} catch (e) {
  failed = true;
  console.log(`FAIL ${e?.stack ?? e}`);
} finally {
  await k.destroy();
}
process.exit(failed ? 1 : 0);
