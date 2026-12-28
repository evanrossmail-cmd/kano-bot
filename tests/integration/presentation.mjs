#!/usr/bin/env node
// Presentation formats, end to end: a real Kanto server, the real pinned Hermes gateway, the scripted
// model and the speech stand-in. Rich cards, an agent's emoji reaction, a question card answered by
// the owner, and a spoken voice memo.
//
//   node tests/integration/presentation.mjs
import fs from 'node:fs';
import { Kanto, hermesAvailable, sleep } from './harness.mjs';

if (!hermesAvailable()) { console.error('BLOCKED: Hermes is not installed.'); process.exit(2); }
const k = new Kanto({ port: 18957, hermesPort: 18958, modelPort: 18959, standins: true, standinPort: 18960 });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { void k.destroy().finally(() => process.exit(130)); });
const results = [];
async function check(name, fn) {
  try { const ev = await fn(); results.push({ name, ok: true }); console.log(`  ok    ${name}${ev ? `\n          ${ev}` : ''}`); }
  catch (e) { results.push({ name, ok: false }); console.log(`  FAIL  ${name}\n          ${String(e?.message ?? e).slice(0, 700)}`); }
}
const assert = (c, m) => { if (!c) throw new Error(m); };
const tool = (name, args) => `[[tool:${name} ${JSON.stringify(args)}]]`;

try {
  await k.start();
  await k.setup();
  const b = await k.get('/bootstrap');
  const main = b.agents.find((a) => a.isMain);
  const chat = b.chats[main.id].find((c) => c.kind === 'main');
  const rowsAfter = async (seq) => (await k.rows(chat.id)).filter((r) => r.seq > seq);
  const last = async () => Math.max(0, ...(await k.rows(chat.id)).map((r) => r.seq));

  await check('rich cards: products, flights, hotels and events show as typed cards; bad links are refused', async () => {
    const before = await last();
    const products = { kind: 'product', title: 'Headphones under £200', items: [{ title: 'Quiet Comfort Ultra', price: '£199', rating: 4.6, reviews: 1834, store: 'Example Shop', url: 'https://example.com/qc', image: 'https://example.com/qc.jpg' }] };
    const flights = { kind: 'flight', items: [{ title: 'London → Lisbon', airline: 'TAP', flightNumber: 'TP1351', from: 'LHR', to: 'LIS', depart: '12 Mar 09:10', arrive: '12 Mar 11:55', duration: '2h 45m', stops: 0, price: '£86' }] };
    const events = { kind: 'event', items: [{ title: 'Dentist', start: 'Tue 14 Jan 15:30', end: '16:00', location: 'High St Dental', calendar: 'Personal' }] };
    await k.say(chat.id, `${tool('show_cards', products)} ${tool('show_cards', flights)} ${tool('show_cards', events)}`);
    const cards = (await rowsAfter(before)).filter((r) => r.body.type === 'card' && r.body.card === 'items');
    assert(cards.map((c) => c.body.kind).join() === 'product,flight,event', `cards shown: ${cards.map((c) => c.body.kind).join()}`);
    assert(cards[0].body.items[0].price === '£199' && cards[0].body.items[0].image === 'https://example.com/qc.jpg', 'product details kept');
    const bad = await k.say(chat.id, tool('show_cards', { kind: 'hotel', items: [{ title: 'X', url: 'javascript:alert(1)' }] }));
    assert(!bad.rows.some((r) => r.body.card === 'items'), 'a javascript: link is refused');
    return 'product, flight and event cards arrived with their details; a hotel with a javascript: link was refused';
  });

  await check('reactions: the agent reacts to the owner\'s message with one emoji', async () => {
    const r = await k.say(chat.id, `Thanks for that! ${tool('react_with_emoji', { emoji: '👍' })}`);
    const mine = (await k.rows(chat.id)).find((x) => x.body.type === 'message' && x.body.role === 'user' && x.body.runId === r.runs[0].id);
    assert(mine?.body.reactions?.some((x) => x.emoji === '👍' && x.by === main.id), `reaction on the owner's message: ${JSON.stringify(mine?.body.reactions)}`);
    const refused = await k.say(chat.id, tool('react_with_emoji', { emoji: '<b>hi</b>' }));
    assert(!JSON.stringify(refused.rows).includes('<b>hi</b>"}],'), 'markup is not a reaction');
    return '👍 from the agent sits on the owner\'s message';
  });

  await check('question cards: the agent asks, the run waits, the owner\'s answer reaches the agent', async () => {
    const before = await last();
    const { runs } = await k.post(`/chats/${chat.id}/messages`, { text: tool('clarify', { questions: [{ question: 'Which day suits you?', choices: ['Saturday', 'Sunday'] }] }) });
    const card = await k.waitUntil(async () => (await rowsAfter(before)).find((r) => r.body.card === 'question' && r.body.status === 'pending'), 60_000, 'the question card');
    assert(card.body.question === 'Which day suits you?' && card.body.choices.join() === 'Saturday,Sunday', `card: ${JSON.stringify(card.body)}`);
    assert(card.body.recommended === 0 && card.body.skippable === true, `recommended and skip marked: ${JSON.stringify(card.body)}`);
    const waiting = await k.get(`/runs/${runs[0].id}`);
    assert(waiting.status === 'waiting', `run waits for the answer (${waiting.status})`);
    const bad = await k.api('POST', `/chats/${chat.id}/rows/${card.seq}/answer`, { answer: '' });
    assert(bad.status === 400, 'an empty answer is refused');
    await k.post(`/chats/${chat.id}/rows/${card.seq}/answer`, { answer: 'Sunday' });
    const [done] = await k.waitRuns(runs.map((r) => r.id));
    assert(done.status === 'completed', `run finished (${done.status})`);
    const rows = await rowsAfter(before);
    const answered = rows.find((r) => r.seq === card.seq);
    assert(answered.body.status === 'answered' && answered.body.answer === 'Sunday', `card answered: ${JSON.stringify(answered.body)}`);
    const reply = rows.filter((r) => r.body.type === 'message' && r.body.role === 'assistant').at(-1)?.body.text ?? '';
    assert(/Sunday/.test(reply), `the agent received the answer: ${reply.slice(0, 300)}`);
    const again = await k.api('POST', `/chats/${chat.id}/rows/${card.seq}/answer`, { answer: 'Saturday' });
    assert(again.status === 409, 'a second answer is refused');
    return 'card showed both choices, the run waited, "Sunday" reached the agent, and a second answer was refused';
  });

  await check('question cards: the recommended choice, several choices, Skip and a typed answer all reach the agent', async () => {
    const ask = async (questions, answer) => {
      const before = await last();
      const { runs } = await k.post(`/chats/${chat.id}/messages`, { text: tool('clarify', { questions }) });
      const card = await k.waitUntil(async () => (await rowsAfter(before)).find((r) => r.body.card === 'question' && r.body.status === 'pending'), 60_000, 'the question card');
      await k.post(`/chats/${chat.id}/rows/${card.seq}/answer`, { answer });
      await k.waitRuns(runs.map((r) => r.id));
      const rows = await rowsAfter(before);
      return { card: rows.find((r) => r.seq === card.seq).body, reply: rows.filter((r) => r.body.type === 'message' && r.body.role === 'assistant').at(-1)?.body.text ?? '' };
    };
    const rec = await ask([{ question: 'Which day?', choices: ['Saturday', 'Sunday'] }], 'Saturday');
    assert(rec.card.answer === 'Saturday' && /Saturday/.test(rec.reply) && !/skipped|unanswered/i.test(rec.reply), `recommended choice: ${rec.reply.slice(0, 300)}`);
    const multi = await ask([{ question: 'Which snacks?', choices: ['Crisps', 'Fruit', 'Nuts'], multi_select: true }], ['Crisps', 'Nuts']);
    assert(multi.card.answer === 'Crisps, Nuts' && /Crisps/.test(multi.reply) && /Nuts/.test(multi.reply), `several choices: ${multi.reply.slice(0, 400)}`);
    const skipped = await ask([{ question: 'Any allergies?', choices: ['None', 'Peanuts'] }], 'skip');
    assert(/skip/i.test(skipped.reply), `skip: ${skipped.reply.slice(0, 300)}`);
    const typed = await ask([{ question: 'What should I call the trip?' }], 'Lisbon long weekend');
    assert(typed.card.choices.length === 0 && /Lisbon long weekend/.test(typed.reply), `typed answer: ${typed.reply.slice(0, 300)}`);
    return 'recommended "Saturday", Crisps + Nuts, Skip and a typed name each reached the agent';
  });

  await check('voice memos: spoken in the agent\'s voice, posted as audio with its transcript', async () => {
    const noKey = await k.say(chat.id, tool('send_voice_memo', { text: 'Hello there.' }));
    assert(!noKey.rows.some((r) => r.body.voice), 'without an xAI key nothing is posted');
    await k.put('/integrations/xai', { key: 'standin-xai-key-123' });
    try {
      const before = await last();
      await k.say(chat.id, tool('send_voice_memo', { text: 'Your train leaves at nine.' }));
      const memo = (await rowsAfter(before)).find((r) => r.body.type === 'message' && r.body.voice);
      assert(memo && memo.body.text === 'Your train leaves at nine.', `memo row: ${JSON.stringify(memo?.body)}`);
      const att = memo.body.attachments?.[0];
      assert(att?.mime === 'audio/mpeg' && att.size > 100, `audio attached: ${JSON.stringify(att)}`);
      const audio = await fetch(`${k.base}/api/attachments/${att.id}`, { headers: { cookie: k.cookie } });
      assert(audio.ok && (await audio.arrayBuffer()).byteLength === att.size, 'the audio downloads');
      const spoken = (await k.standinState()).spoken.at(-1);
      assert(spoken?.text === 'Your train leaves at nine.' && spoken.auth === 'Bearer standin-xai-key-123', `speech request: ${JSON.stringify(spoken)}`);
    } finally { await k.del('/integrations/xai'); }
    return 'no key: nothing posted; with a key: an MP3 voice memo with its transcript, spoken in the agent\'s voice';
  });
} finally {
  await k.destroy();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
