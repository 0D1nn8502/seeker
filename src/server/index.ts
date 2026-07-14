import path from 'path';
import express from 'express';
import http from 'http';
import { Server } from 'socket.io';

import { GameRoom } from './game';
import * as stats from './stats';
import type { JoinAck } from './types';

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const PHASE1_MINUTES = process.env.PHASE1_MINUTES ? Number(process.env.PHASE1_MINUTES) : 7;

const app = express();
// Compiled client JS + copied static HTML/CSS both land in dist/public — see
// scripts/copy-static.js, run as part of `npm run build`.
app.use(express.static(path.join(__dirname, '..', 'public')));

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
});

const room = new GameRoom(io);
room.setPhase1Duration(PHASE1_MINUTES);

app.get('/api/stats/:name', (req, res) => {
  res.json(stats.getStats(req.params.name));
});

io.on('connection', (socket) => {
  socket.on('join', (data: { name?: string } | undefined, ack?: (res: JoinAck) => void) => {
    const name = data?.name || `Player${Math.floor(Math.random() * 1000)}`;
    const player = room.addPlayer(socket.id, name);
    if (typeof ack === 'function') {
      ack({ ok: true, id: socket.id, myStats: stats.getStats(player.name) });
    }
  });

  socket.on('ready', (ready: boolean) => {
    room.setReady(socket.id, !!ready);
  });

  socket.on('input', (input) => {
    room.setInput(socket.id, input);
  });

  socket.on('attack', () => {
    room.attack(socket.id);
  });

  socket.on('toggleFlashlight', () => {
    room.toggleFlashlight(socket.id);
  });

  socket.on('chat', (text: string) => {
    room.chat(socket.id, text);
  });

  socket.on('getStats', (name: string, ack?: (res: ReturnType<typeof stats.getStats>) => void) => {
    if (typeof ack === 'function') ack(stats.getStats(name));
  });

  socket.on('disconnect', () => {
    room.removePlayer(socket.id);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Seeker server running: http://localhost:${PORT}`);
  console.log(`Phase 1 (flashlight-only) duration: ${PHASE1_MINUTES} minute(s)`);
});
