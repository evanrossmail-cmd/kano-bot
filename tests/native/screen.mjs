import { WebSocketServer } from 'ws';
import assert from 'node:assert/strict';

// A two-pixel desktop exercises the native RFB reader and input encoder without
// moving the mouse or sending keystrokes in the owner's Linux workspace.
export function testScreen() {
  const server = new WebSocketServer({host:'127.0.0.1',port:18866});
  const events = [];
  server.on('connection',ws=>{
    let stage = 0, drawn = false;
    ws.send(Buffer.from('RFB 003.008\n'));
    ws.on('message',msg=>{
      if (stage === 0) { assert.equal(msg.toString(),'RFB 003.008\n'); ws.send(Buffer.from([1,1])); }
      else if (stage === 1) { assert.deepEqual([...msg],[1]); ws.send(Buffer.alloc(4)); }
      else if (stage === 2) {
        const init = Buffer.alloc(24); init.writeUInt16BE(2); init.writeUInt16BE(1,2); ws.send(init);
      } else if (msg[0] === 3 && !drawn) {
        drawn = true;
        const header = Buffer.alloc(16); header.writeUInt16BE(1,2); header.writeUInt16BE(2,8); header.writeUInt16BE(1,10);
        ws.send(header.subarray(0,5)); ws.send(Buffer.concat([header.subarray(5),Buffer.from([255,0,0,0,0,255,0,0])]));
      } else if ([4,5].includes(msg[0])) events.push([...msg]);
      stage++;
    });
  });
  return {
    verify() { assert.deepEqual(events,[[5,1,0,1,0,0],[5,0,0,1,0,0],[4,1,0,0,0,0,255,81],[4,0,0,0,0,0,255,81]]); },
    close() { for (const socket of server.clients) socket.terminate(); server.close(); }
  };
}
