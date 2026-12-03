// WhatsApp voice-note sender: the Voice Note page posts audio here, this sends it as a voice note (ptt).
import http from 'node:http';
import { makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers } from '@whiskeysockets/baileys';
import pino from 'pino';

const PORT = Number(process.env.PORT || 3000);
const KEY = process.env.API_KEY;
const ORIGIN = process.env.ALLOW_ORIGIN || 'https://g41us.github.io';
const AUTH_DIR = process.env.AUTH_DIR || new URL('./auth', import.meta.url).pathname;
if (!KEY || KEY.length < 16) { console.error('Set API_KEY (16+ chars)'); process.exit(1); }

const logger = pino({ level: 'warn' });
let sock = null, state = 'starting', pairing = null; // pairing: {phone, resolve, reject}

async function connect() {
  const { state: auth, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion().catch(() => ({}));
  sock = makeWASocket({ auth, logger, version, browser: Browsers.ubuntu('Chrome'), markOnlineOnConnect: false });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      state = 'unlinked';
      if (pairing) {
        const p = pairing; pairing = null;
        sock.requestPairingCode(p.phone).then(p.resolve, p.reject);
      }
    }
    if (connection === 'open') state = 'connected';
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        state = 'logged_out';
        const fs = await import('node:fs');
        fs.rmSync(AUTH_DIR, { recursive: true, force: true }); // start fresh so it can be linked again
      } else state = 'reconnecting';
      setTimeout(connect, 3000);
    }
  });
}

const digits = s => String(s || '').replace(/\D/g, '');

function send(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json',
    'access-control-allow-origin': ORIGIN,
    'access-control-allow-headers': 'content-type,x-api-key',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  });
  res.end(JSON.stringify(body));
}

function readJson(req, limit = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('Too large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString() || '{}')); } catch { reject(new Error('Bad JSON')); } });
    req.on('error', reject);
  });
}

http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.headers['x-api-key'] !== KEY) return send(res, 401, { error: 'Wrong server key' });
  try {
    if (req.method === 'GET' && req.url === '/status') {
      return send(res, 200, { state, me: state === 'connected' ? sock.user?.id?.split(':')[0] : null });
    }
    if (req.method === 'POST' && req.url === '/link') {
      const { phone } = await readJson(req);
      if (!/^\d{8,15}$/.test(digits(phone))) return send(res, 400, { error: 'Enter your number with country code' });
      if (state === 'connected') return send(res, 400, { error: 'Already linked' });
      const code = await new Promise((resolve, reject) => {
        pairing = { phone: digits(phone), resolve, reject };
        setTimeout(() => { if (pairing) { pairing = null; reject(new Error('Timed out, try again')); } }, 30000);
        // a fresh socket emits a qr event; that triggers the pairing request
        if (state === 'unlinked') { sock.end(undefined); }
      });
      return send(res, 200, { code });
    }
    if (req.method === 'POST' && req.url === '/send') {
      if (state !== 'connected') return send(res, 409, { error: 'WhatsApp not linked' });
      const { to, audio, seconds, waveform } = await readJson(req);
      const num = digits(to);
      if (!/^\d{8,15}$/.test(num)) return send(res, 400, { error: 'Enter the number with country code' });
      const [hit] = await sock.onWhatsApp(num);
      if (!hit?.exists) return send(res, 404, { error: 'That number is not on WhatsApp' });
      const buf = Buffer.from(String(audio || ''), 'base64');
      if (buf.length < 100 || buf.subarray(0, 4).toString() !== 'OggS') return send(res, 400, { error: 'Audio must be Ogg Opus' });
      const msg = {
        audio: buf, ptt: true, mimetype: 'audio/ogg; codecs=opus',
        seconds: Math.max(1, Math.round(Number(seconds) || 1)),
      };
      if (Array.isArray(waveform) && waveform.length) msg.waveform = Uint8Array.from(waveform.slice(0, 64).map(v => Math.max(0, Math.min(100, v | 0))));
      await sock.sendMessage(hit.jid, msg);
      return send(res, 200, { ok: true });
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    send(res, 500, { error: e.message || 'Server error' });
  }
}).listen(PORT, '127.0.0.1', () => console.log('listening on', PORT));

connect();
