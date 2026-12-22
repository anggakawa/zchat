import {
  createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman,
  generateKeyPairSync, hkdfSync, randomBytes, sign, verify, type KeyObject,
} from "node:crypto";
import { isNick } from "./text.ts";

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const unb64 = (s: string) => Buffer.from(s, "base64url");
const derive = (key: Uint8Array, salt: Uint8Array | string, info: string, size: number) => Buffer.from(hkdfSync("sha256", key, salt, info, size));

// ---- codes ----

const SECRET = /^[A-Za-z0-9_-]{22}$/;
export const newSecret = () => b64(randomBytes(16));
export const newId = () => randomBytes(16).toString("hex");

const TUNNEL = ".trycloudflare.com";
export const formatRoomCode = (address: string, secret: string) => `${address}#${secret}`;
export const tunnelAddress = (url: string) => new URL(url).hostname.replace(TUNNEL, "");

export function parseRoomCode(code: string): { url: string; secret: string } | null {
  const m = /^([a-z0-9-]+|(?:\d{1,3}\.){3}\d{1,3}:\d{1,5})#(.*)$/i.exec(code.trim());
  if (!m || !SECRET.test(m[2]!)) return null;
  const address = m[1]!;
  return { url: address.includes(":") ? `http://${address}` : `https://${address.toLowerCase()}${TUNNEL}`, secret: m[2]! };
}
export function parseChannelCode(code: string): { name: string; secret: string } | null {
  const [name, secret, extra] = code.trim().split("#");
  return isNick(name) && secret && SECRET.test(secret) && extra === undefined ? { name, secret } : null;
}

// ---- AES-256-GCM ----

function gcmSeal(key: Buffer, nonce: Buffer, text: string, aad = ""): Buffer {
  const c = createCipheriv("aes-256-gcm", key, nonce).setAAD(Buffer.from(aad));
  return Buffer.concat([c.update(text, "utf8"), c.final(), c.getAuthTag()]);
}
function gcmOpen(key: Buffer, nonce: Buffer, box: Uint8Array, aad = ""): string {
  if (box.length < 16) throw new Error("message too short");
  const buf = Buffer.from(box);
  const d = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 }).setAAD(Buffer.from(aad));
  d.setAuthTag(buf.subarray(-16));
  return Buffer.concat([d.update(buf.subarray(0, -16)), d.final()]).toString("utf8");
}

// ---- connection ----

export type Hello = { v: 2; nonce: string; pub: string };
export type OwnHello = { hello: Hello; priv: KeyObject };
export type Transport = { transcript: Buffer; seal(text: string): Buffer; open(frame: Uint8Array): string };

export function newHello(): OwnHello {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return { hello: { v: 2, nonce: b64(randomBytes(32)), pub: publicKey.export({ format: "jwk" }).x! }, priv: privateKey };
}
export function parseHello(raw: string): Hello | null {
  try {
    const h = JSON.parse(raw);
    const key = (s: unknown) => typeof s === "string" && /^[A-Za-z0-9_-]{43}$/.test(s);
    return h?.v === 2 && key(h.nonce) && key(h.pub) ? { v: 2, nonce: h.nonce, pub: h.pub } : null;
  } catch { return null; }
}

/** Mixes a one-time key exchange with the room secret, so a relay without the secret can neither read nor join. */
export function deriveTransport(side: "client" | "host", secret: string, own: OwnHello, peer: Hello): Transport {
  const [ch, hh] = side === "client" ? [own.hello, peer] : [peer, own.hello];
  const transcript = createHash("sha256").update(JSON.stringify(["zchat v2", ch.nonce, ch.pub, hh.nonce, hh.pub])).digest();
  const shared = diffieHellman({ privateKey: own.priv, publicKey: createPublicKey({ key: { kty: "OKP", crv: "X25519", x: peer.pub }, format: "jwk" }) });
  const ikm = Buffer.concat([shared, unb64(secret)]);
  const c2h = derive(ikm, transcript, "zchat v1 client to host", 32);
  const h2c = derive(ikm, transcript, "zchat v1 host to client", 32);
  const [out, inn] = side === "client" ? [c2h, h2c] : [h2c, c2h];
  let sent = 0, received = 0;
  const counter = (n: number) => { const b = Buffer.alloc(12); b.writeUIntBE(n, 6, 6); return b; };
  return {
    transcript,
    seal: (text) => gcmSeal(out, counter(sent++), text),
    open: (frame) => gcmOpen(inn, counter(received++), frame),
  };
}

// ---- private channels ----

export type ChannelKeys = { id: string; key: Buffer };
export function channelKeys(secret: string): ChannelKeys {
  const s = unb64(secret);
  return { id: derive(s, "", "zchat v1 channel id", 16).toString("hex"), key: derive(s, "", "zchat v1 channel key", 32) };
}
const bodyAad = (k: ChannelKeys, id: string, pub: string) => JSON.stringify([k.id, id, pub]);
export function sealBody(k: ChannelKeys, id: string, pub: string, text: string): string {
  const nonce = randomBytes(12);
  return b64(Buffer.concat([nonce, gcmSeal(k.key, nonce, text, bodyAad(k, id, pub))]));
}
export function openBody(k: ChannelKeys, id: string, pub: string, body: string): string {
  const buf = unb64(body);
  return gcmOpen(k.key, buf.subarray(0, 12), buf.subarray(12), bodyAad(k, id, pub));
}

// ---- identity ----

export type Identity = { pub: string; priv: string };
export type Signed = { ch: string; id: string; ts: number; nick: string; body: string };

export function newIdentity(): Identity {
  const jwk = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  return { pub: jwk.x!, priv: jwk.d! };
}
export const fingerprint = (pub: string) => createHash("sha256").update(unb64(pub)).digest("hex").slice(0, 24).match(/.{4}/g)!.join(" ");

function signText(me: Identity, text: string): string {
  const key = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", x: me.pub, d: me.priv }, format: "jwk" });
  return b64(sign(null, Buffer.from(text), key));
}
function verifyText(pub: string, text: string, sig: string): boolean {
  try {
    return verify(null, Buffer.from(text), createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: pub }, format: "jwk" }), unb64(sig));
  } catch { return false; }
}
/** A room is known by its host's key and an id, so a message signed in one room proves nothing in another. */
export type RoomRef = { owner: string; id: string };

const chatText = (r: RoomRef, m: Signed) => JSON.stringify(["zchat v2 chat", r.owner, r.id, m.ch, m.id, m.ts, m.nick, m.body]);
const joinText = (t: Buffer, nick: string) => JSON.stringify(["zchat v2 join", t.toString("hex"), nick]);
const hostText = (t: Buffer, id: string) => JSON.stringify(["zchat v2 host", t.toString("hex"), id]);
export const signChat = (me: Identity, r: RoomRef, m: Signed) => signText(me, chatText(r, m));
export const verifyChat = (pub: string, r: RoomRef, m: Signed, sig: string) => verifyText(pub, chatText(r, m), sig);
export const signHost = (me: Identity, t: Buffer, id: string) => signText(me, hostText(t, id));
export const verifyHost = (r: RoomRef, t: Buffer, sig: string) => verifyText(r.owner, hostText(t, r.id), sig);
export const signJoin = (me: Identity, t: Buffer, nick: string) => signText(me, joinText(t, nick));
export const verifyJoin = (pub: string, t: Buffer, nick: string, sig: string) => verifyText(pub, joinText(t, nick), sig);
