import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { deriveTransport, newHello, parseHello, verifyJoin, type Transport } from "./crypto.ts";
import { MAX_FRAME, parseClientMessage, type HostMessage } from "./protocol.ts";
import { Room, type Member, type RoomState } from "./room.ts";

export const CLOSE = { badCode: 4001, refused: 4002, kicked: 4003, roomClosed: 4005, roomSaved: 4006 } as const;
export const GREETING = "zchat room";

const HANDSHAKE_MS = 10_000, PING_MS = 25_000, DEAD_MS = 75_000, MAX_SOCKETS = 200, MAX_BACKLOG = 16 * 1024 * 1024;

export type Host = { port: number; room: Room; close(saved?: boolean): Promise<void> };

export async function startHost(opts: { name: string; secret: string; owner: string; lan?: boolean; saved?: RoomState & { savedAt: number } }): Promise<Host> {
  const room = new Room(opts.name, opts.owner, opts.saved);
  const http = createServer((_req, res) => { res.setHeader("content-type", "text/plain"); res.end(GREETING); });
  const wss = new WebSocketServer({ server: http, maxPayload: MAX_FRAME, perMessageDeflate: false });
  const sockets = new Set<WebSocket>();
  wss.on("error", () => {});
  wss.on("connection", (ws) => {
    if (sockets.size >= MAX_SOCKETS) return ws.terminate();
    sockets.add(ws);
    ws.on("close", () => sockets.delete(ws));
    serve(ws, room, opts.secret);
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, opts.lan ? "0.0.0.0" : "127.0.0.1", resolve);
  });
  return {
    port: (http.address() as AddressInfo).port,
    room,
    async close(saved = false) {
      for (const ws of sockets) ws.close(saved ? CLOSE.roomSaved : CLOSE.roomClosed);
      await new Promise((r) => setTimeout(r, 300));
      for (const ws of sockets) ws.terminate();
      wss.close();
      http.close();
      http.closeAllConnections?.();
    },
  };
}

function serve(ws: WebSocket, room: Room, secret: string) {
  let transport: Transport | undefined, member: Member | undefined;
  let lastHeard = Date.now();
  const send = (m: HostMessage) => {
    if (!transport || ws.readyState !== ws.OPEN) return;
    if (ws.bufferedAmount > MAX_BACKLOG) return ws.terminate();
    ws.send(transport.seal(JSON.stringify(m)));
  };
  const deadline = setTimeout(() => ws.terminate(), HANDSHAKE_MS);
  const beat = setInterval(() => {
    if (Date.now() - lastHeard > DEAD_MS) ws.terminate();
    else if (member) send({ t: "ping" });
  }, PING_MS);

  ws.on("error", () => ws.terminate());
  ws.on("close", () => {
    clearTimeout(deadline);
    clearInterval(beat);
    if (member) room.leave(member);
  });
  ws.on("message", (data) => {
    if (ws.readyState !== ws.OPEN) return;
    lastHeard = Date.now();
    if (!transport) {
      const hello = parseHello(data.toString());
      if (!hello) return ws.terminate();
      const own = newHello();
      try { transport = deriveTransport("host", secret, own, hello); } catch { return ws.terminate(); }
      ws.send(JSON.stringify(own.hello));
      return;
    }
    let raw: string;
    try { raw = transport.open(data as Buffer); } catch { return ws.close(CLOSE.badCode); }
    const m = parseClientMessage(raw);
    if (!m) return ws.terminate();
    if (member) return room.handle(member, m);
    if (m.t !== "join" || !verifyJoin(m.pub, transport.transcript, m.nick, m.sig)) return ws.terminate();
    clearTimeout(deadline);
    const result = room.join(m.nick, m.pub, m.session, send, () => ws.close(CLOSE.kicked));
    if (typeof result !== "string") { member = result; return; }
    send({ t: "error", code: result });
    ws.close(CLOSE.refused);
  });
}
