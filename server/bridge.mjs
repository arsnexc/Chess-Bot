// WebSocket relay + static file server for the production build.
//
//   node server/bridge.mjs            # serves dist/ on :4173 and the relay on :8787
//
// The relay only forwards JSON frames inside a room; it stores nothing and has
// no authentication, so treat it as a local-network convenience.

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT ?? 4173);
const BRIDGE_PORT = Number(process.env.BRIDGE_PORT ?? 8787);
const ROOT = fileURLToPath(new URL('../dist/', import.meta.url));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.map': 'application/json',
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    let path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    if (path.endsWith('/')) path += 'index.html';
    let file = join(ROOT, path);
    try {
      const info = await stat(file);
      if (info.isDirectory()) file = join(file, 'index.html');
    } catch {
      file = join(ROOT, 'index.html');
    }
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
      // the reader script is fetched from other origins
      'access-control-allow-origin': '*',
    });
    res.end(body);
  } catch (err) {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end(String(err));
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`app on http://0.0.0.0:${PORT}`);
});

const wss = new WebSocketServer({ port: BRIDGE_PORT, host: '0.0.0.0', path: '/ws' });

/** room -> set of sockets */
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

  const join = (nextRoom) => {
    if (room === nextRoom && rooms.get(room)?.has(socket)) return;
    rooms.get(room)?.delete(socket);
    room = nextRoom;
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
    // Everything else is forwarded to the other side of the room.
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

console.log(`relay on ws://0.0.0.0:${BRIDGE_PORT}/ws`);
