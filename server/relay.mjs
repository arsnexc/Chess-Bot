// Standalone relay for development. The app is served by Vite on :5173 and
// proxies /bridge to this process.
//
//   node server/relay.mjs
//
// Frames are forwarded verbatim inside a room; nothing is stored.

import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.BRIDGE_PORT ?? 8787);

const http = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify({ ok: true, service: 'chess-coach relay' }));
});
http.listen(PORT, '0.0.0.0');

const wss = new WebSocketServer({ server: http, path: '/ws' });
const rooms = new Map();

function broadcast(room, payload, except) {
  const peers = rooms.get(room);
  if (!peers) return;
  const text = JSON.stringify(payload);
  for (const socket of peers) {
    if (socket !== except && socket.readyState === 1) socket.send(text);
  }
}

wss.on('connection', (socket, req) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  let room = (url.searchParams.get('room') ?? 'default').slice(0, 32);

  const join = (next) => {
    rooms.get(room)?.delete(socket);
    room = next;
    if (!rooms.has(room)) rooms.set(room, new Set());
    rooms.get(room).add(socket);
    socket.send(JSON.stringify({ type: 'joined', room, peers: rooms.get(room).size }));
    broadcast(room, { type: 'peers', peers: rooms.get(room).size }, socket);
  };

  join(room);

  socket.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'hello' && typeof msg.room === 'string') {
      join(msg.room.slice(0, 32));
      return;
    }
    broadcast(room, msg, socket);
  });

  socket.on('close', () => {
    const peers = rooms.get(room);
    peers?.delete(socket);
    if (peers) broadcast(room, { type: 'peers', peers: peers.size });
    if (peers && peers.size === 0) rooms.delete(room);
  });

  socket.on('error', () => {});
});

console.log(`relay listening on ws://0.0.0.0:${PORT}/ws`);
