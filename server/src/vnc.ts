import type { IncomingMessage, Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { getAgent } from './agents.js';
import { config } from './config.js';
import { onPassphraseChange, ownerFromCookieHeader } from './auth.js';
import { ownerControls, provider, screenFor, viewerClosed, viewerOpened } from './computer.js';
import type { VncTransport } from './computers/provider.js';
import { vncAuthResponse } from './lib/des.js';
import { log } from './lib/log.js';

/**
 * VNC relay: browser <-> Kano server <-> the desktop's VNC server (from the Grokbot clone).
 * Upstream is whatever the computer backend provides: Orgo's websockify, or a loopback
 * TCP port forwarded from the local virtual machine. The server performs the RFB
 * handshake upstream with the desktop's VNC password (which never reaches the browser), then offers the browser
 * an unauthenticated RFB session over the owner's authenticated connection.
 *
 * Changed for Kano Bot: whether the browser may send input is decided here, per
 * message, from the server-side takeover state. Keyboard, pointer and clipboard
 * messages are dropped unless the owner currently holds control of that screen,
 * so "Take control" and "Hand back" need no reconnect and cannot be bypassed by
 * a modified client.
 */

const MAX_QUEUE_BYTES = 8 * 1024 * 1024;

class ByteQueue {
  private buf = Buffer.alloc(0);
  private waiters: { n: number; resolve: (b: Buffer) => void; reject: (e: Error) => void }[] = [];
  private closed: Error | null = null;
  push(b: Buffer) {
    if (this.closed) return;
    if (this.buf.length + b.length > MAX_QUEUE_BYTES) {
      this.close(new Error('VNC buffer limit exceeded'));
      return;
    }
    this.buf = Buffer.concat([this.buf, b]);
    this.drain();
  }
  close(e: Error) { this.closed = e; for (const w of this.waiters) w.reject(e); this.waiters = []; }
  read(n: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(this.closed);
      this.waiters.push({ n, resolve, reject });
      this.drain();
    });
  }
  takeAll(): Buffer { const b = this.buf; this.buf = Buffer.alloc(0); return b; }
  private drain() {
    while (this.waiters.length && this.buf.length >= this.waiters[0].n) {
      const w = this.waiters.shift()!;
      const out = this.buf.subarray(0, w.n);
      this.buf = this.buf.subarray(w.n);
      w.resolve(Buffer.from(out));
    }
  }
}

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };

async function upstreamHandshake(q: ByteQueue, send: (b: Buffer) => void, password: string): Promise<Buffer> {
  await q.read(12); // server ProtocolVersion
  send(Buffer.from('RFB 003.008\n'));
  const n = (await q.read(1))[0];
  if (n === 0) {
    const len = (await q.read(4)).readUInt32BE();
    throw new Error(`VNC refused: ${(await q.read(len)).toString()}`);
  }
  const types = [...(await q.read(n))];
  const choice = types.includes(2) ? 2 : types.includes(1) ? 1 : -1;
  if (choice < 0) throw new Error(`Unsupported VNC security types: ${types.join(',')}`);
  send(Buffer.from([choice]));
  if (choice === 2) {
    const challenge = await q.read(16);
    send(vncAuthResponse(password, challenge));
  }
  const result = (await q.read(4)).readUInt32BE();
  if (result !== 0) {
    let reason = '';
    try { const len = (await q.read(4)).readUInt32BE(); reason = (await q.read(len)).toString(); } catch { /* none */ }
    throw new Error(`VNC auth failed ${reason}`);
  }
  send(Buffer.from([1])); // ClientInit: shared
  const head = await q.read(24); // w,h,pixfmt(16),nameLen
  const nameLen = head.readUInt32BE(20);
  const name = await q.read(nameLen);
  return Buffer.concat([head, name]);
}

async function browserHandshake(q: ByteQueue, send: (b: Buffer) => void, serverInit: Buffer) {
  send(Buffer.from('RFB 003.008\n'));
  await q.read(12);
  send(Buffer.from([1, 1])); // one security type: None
  await q.read(1);
  send(u32(0)); // SecurityResult OK
  await q.read(1); // ClientInit
  send(serverInit);
}

/** Filters a client->server RFB stream, dropping input events. Returns bytes to forward. */
class InputGate {
  private pending = Buffer.alloc(0);
  feed(chunk: Buffer, allowInput: boolean): Buffer {
    if (this.pending.length + chunk.length > MAX_QUEUE_BYTES) {
      this.pending = Buffer.alloc(0);
      return Buffer.alloc(0);
    }
    this.pending = Buffer.concat([this.pending, chunk]);
    const out: Buffer[] = [];
    for (;;) {
      const b = this.pending;
      if (!b.length) break;
      const len = msgLength(b);
      if (len === -1) { if (allowInput) out.push(Buffer.from(b)); this.pending = Buffer.alloc(0); break; } // unknown message: dropped unless the owner has control
      if (len === 0 || b.length < len) break; // need more bytes
      const msg = b.subarray(0, len);
      const t = b[0];
      if (allowInput || (t !== 4 && t !== 5 && t !== 6)) out.push(Buffer.from(msg));
      this.pending = b.subarray(len);
    }
    return Buffer.concat(out);
  }
}

/** Length of the client message at the head of `b`, 0 if more bytes are needed to know, -1 if unknown. */
function msgLength(b: Buffer): number {
  const t = b[0];
  switch (t) {
    case 0: return 20; // SetPixelFormat
    case 2: return b.length < 4 ? 0 : 4 + 4 * b.readUInt16BE(2); // SetEncodings
    case 3: return 10; // FramebufferUpdateRequest
    case 4: return 8; // KeyEvent
    case 5: return 6; // PointerEvent
    case 6: return b.length < 8 ? 0 : 8 + Math.abs(b.readInt32BE(4)); // ClientCutText (+extended)
    case 150: return 10; // EnableContinuousUpdates
    case 248: return b.length < 9 ? 0 : 9 + b[8]; // ClientFence
    case 251: return b.length < 8 ? 0 : 8 + 16 * b[6]; // SetDesktopSize
    default: return -1;
  }
}

/** Browsers send Origin on WebSocket upgrades; refuse pages from other sites. */
export function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  const rawFwd = req.headers['x-forwarded-host'];
  const expected = (Array.isArray(rawFwd) ? rawFwd[0] : rawFwd)?.split(',')[0]?.trim() || req.headers.host;
  try { return new URL(origin).host === expected || origin === config.devOrigin; } catch { return false; }
}

export function attachVncRelay(server: Server) {
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => (protocols.has('binary') ? 'binary' : false) });

  const stopWatching = onPassphraseChange(() => {
    for (const client of wss.clients) client.terminate();
  });
  server.once('close', stopWatching);
  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      const m = url.pathname.match(/^\/api\/agents\/([^/]+)\/screen$/);
      if (!m) return; // not ours
      const agent = ownerFromCookieHeader(req.headers.cookie) && sameOrigin(req) ? getAgent(m[1]) : null;
      if (!agent) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (client) => relay(client, agent.id));
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
    }
  });
}

async function relay(client: WebSocket, agentId: string) {
  const fromClient = new ByteQueue();
  const fromUp = new ByteQueue();
  let upstream: VncTransport | null = null;
  let piping = false;
  let closed = false;
  const gate = new InputGate();
  let screen: string | null = null;
  const mayInput = () => !!screen && ownerControls(screen);
  const closeAll = (code = 1000, reason = '') => {
    try { client.close(code, reason.slice(0, 120)); } catch { /* */ }
    try { upstream?.close(); } catch { /* */ }
  };

  client.on('message', (data: Buffer) => {
    if (!piping) return fromClient.push(Buffer.from(data));
    const fwd = gate.feed(Buffer.from(data), mayInput());
    if (fwd.length) upstream?.send(fwd);
  });
  client.on('close', () => {
    closed = true;
    viewerClosed();
    fromClient.close(new Error('client closed'));
    fromUp.close(new Error('client closed'));
    try { upstream?.close(); } catch { /* */ }
  });
  viewerOpened(); // keeps the computer awake while someone is watching

  const handshakeTimer = setTimeout(() => {
    if (!piping) {
      const err = new Error('VNC handshake timed out');
      fromClient.close(err);
      fromUp.close(err);
      closeAll(1011, err.message);
    }
  }, 15_000);
  handshakeTimer.unref?.();

  try {
    const { computerId, screenId } = await screenFor(agentId);
    if (closed || client.readyState !== WebSocket.OPEN) return;
    screen = screenId;
    const { password, connect } = await provider().vnc(computerId, screenId);
    if (closed || client.readyState !== WebSocket.OPEN) return;
    const up = await connect();
    if (closed || client.readyState !== WebSocket.OPEN) {
      try { up.close(); } catch { /* */ }
      return;
    }
    upstream = up;
    up.onData((data) => {
      if (!piping) return fromUp.push(data);
      if (client.readyState === WebSocket.OPEN) client.send(data);
    });
    up.onClose((reason) => { fromUp.close(new Error(reason)); closeAll(1000, reason); });

    const serverInit = await upstreamHandshake(fromUp, (b) => up.send(b), password);
    await browserHandshake(fromClient, (b) => client.send(b), serverInit);
    clearTimeout(handshakeTimer);
    // Flush anything that arrived during the handshake, then switch to piping.
    piping = true;
    const leftoverUp = fromUp.takeAll();
    if (leftoverUp.length && client.readyState === WebSocket.OPEN) client.send(leftoverUp);
    const leftoverClient = fromClient.takeAll();
    if (leftoverClient.length) {
      const fwd = gate.feed(leftoverClient, mayInput());
      if (fwd.length) up.send(fwd);
    }
  } catch (e: any) {
    clearTimeout(handshakeTimer);
    log.warn('vnc', `relay failed: ${e?.message ?? e}`);
    closeAll(1011, String(e?.message ?? e));
  }
}
