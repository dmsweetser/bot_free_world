'use strict';
// Test helpers: craft real WebAuthn credentials and ceremonies entirely
// in software, so the server's hand-rolled verification is exercised
// end-to-end (valid signatures, real CBOR, real authData) without a
// physical authenticator.

const crypto = require('node:crypto');
const { WebSocket } = require('ws');
const cbor = require('../lib/cbor');
const { b64uEncode, b64uDecode } = require('../lib/b64u');

const RP_ID = 'localhost';
const ORIGIN = 'http://localhost';

function makeCredential() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credId = crypto.randomBytes(32);
  const cose = new Map([
    [1, 2], [3, -7], [-1, 1],
    [-2, b64uDecode(jwk.x)],
    [-3, b64uDecode(jwk.y)],
  ]);
  return { privateKey, publicKey, jwk, credId, cose, nextCount: 1 };
}

function authDataBase(rpId, flags, signCount) {
  const rpHash = crypto.createHash('sha256').update(rpId, 'utf8').digest();
  const sc = Buffer.alloc(4);
  sc.writeUInt32BE(signCount >>> 0);
  return Buffer.concat([rpHash, Buffer.from([flags]), sc]);
}

function clientData(type, challenge, origin = ORIGIN) {
  return Buffer.from(JSON.stringify({
    type, challenge: b64uEncode(challenge), origin, crossOrigin: false,
  }));
}

// A registration attestation (fmt "none") for `cred`.
function buildAttestation(cred, { challenge, rpId = RP_ID, origin = ORIGIN, uv = true } = {}) {
  const flags = 0x01 | (uv ? 0x04 : 0) | 0x40; // UP | UV | AT
  const len = Buffer.alloc(2);
  len.writeUInt16BE(cred.credId.length);
  const authData = Buffer.concat([
    authDataBase(rpId, flags, cred.nextCount),
    Buffer.alloc(16), // AAGUID
    len,
    cred.credId,
    cbor.encode(cred.cose),
  ]);
  const attestationObject = cbor.encode(new Map([
    ['fmt', 'none'],
    ['attStmt', new Map()],
    ['authData', authData],
  ]));
  return { attestationObject, clientDataJSON: clientData('webauthn.create', challenge, origin) };
}

// A get() assertion signed by `cred`. Pass uv:false or a wrong challenge
// to build the rejection cases. Uses and bumps cred.nextCount unless an
// explicit signCount is given.
function buildAssertion(cred, { challenge, rpId = RP_ID, origin = ORIGIN, uv = true, signCount, signBad = false } = {}) {
  const count = signCount !== undefined ? signCount : ++cred.nextCount;
  const flags = 0x01 | (uv ? 0x04 : 0);
  const authenticatorData = authDataBase(rpId, flags, count);
  const cdj = clientData('webauthn.get', challenge, origin);
  const hash = crypto.createHash('sha256').update(cdj).digest();
  const signed = signBad
    ? Buffer.concat([authenticatorData, Buffer.alloc(32, 7)])
    : Buffer.concat([authenticatorData, hash]);
  const signature = crypto.sign('sha256', signed, { key: cred.privateKey, dsaEncoding: 'der' });
  return { authenticatorData, clientDataJSON: cdj, signature };
}

async function post(base, pathName, body) {
  const res = await fetch(base + pathName, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* no body */ }
  return { status: res.status, json };
}

// Full HTTP registration; returns { credId, ticket, start }.
async function registerPlayer(base, cred, name = 'Ada', cls = 'wayfarer') {
  const start = await post(base, '/auth/register/start', { name, cls });
  if (start.status !== 200) throw new Error('register/start: ' + JSON.stringify(start));
  const challenge = b64uDecode(start.json.publicKey.challenge);
  const att = buildAttestation(cred, { challenge });
  const fin = await post(base, '/auth/register/finish', {
    session: start.json.session,
    response: {
      id: b64uEncode(cred.credId),
      attestationObject: b64uEncode(att.attestationObject),
      clientDataJSON: b64uEncode(att.clientDataJSON),
    },
  });
  if (fin.status !== 200) throw new Error('register/finish: ' + JSON.stringify(fin));
  return { credId: fin.json.credId, ticket: fin.json.ticket };
}

// Full HTTP entry ceremony; returns a fresh ticket.
async function enterPlayer(base, cred) {
  const start = await post(base, '/auth/enter/start', { credId: b64uEncode(cred.credId) });
  if (start.status !== 200) throw new Error('enter/start: ' + JSON.stringify(start));
  const challenge = b64uDecode(start.json.publicKey.challenge);
  const a = buildAssertion(cred, { challenge });
  const fin = await post(base, '/auth/enter/finish', {
    session: start.json.session,
    response: {
      id: b64uEncode(cred.credId),
      authenticatorData: b64uEncode(a.authenticatorData),
      clientDataJSON: b64uEncode(a.clientDataJSON),
      signature: b64uEncode(a.signature),
    },
  });
  if (fin.status !== 200) throw new Error('enter/finish: ' + JSON.stringify(fin));
  return fin.json.ticket;
}

// Try to open a game socket. Resolves {opened:true, ws, msgs} or
// {opened:false} when the upgrade is refused.
function tryConnect(wsBase, ticket) {
  return new Promise((resolve) => {
    const url = ticket ? `${wsBase}/?ticket=${encodeURIComponent(ticket)}` : `${wsBase}/`;
    const ws = new WebSocket(url);
    const msgs = [];
    let opened = false;
    ws.on('message', (d) => { try { msgs.push(JSON.parse(d.toString())); } catch { /* ignore */ } });
    ws.once('open', () => { opened = true; resolve({ opened: true, ws, msgs }); });
    ws.once('error', () => { if (!opened) resolve({ opened: false, ws, msgs }); });
    ws.once('close', () => { if (!opened) resolve({ opened: false, ws, msgs }); });
  });
}

function waitFor(fn, timeout = 4000, step = 20) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    (function chk() {
      let ok = false;
      try { ok = fn(); } catch { /* keep waiting */ }
      if (ok) return resolve();
      if (Date.now() - t0 > timeout) return reject(new Error('waitFor timed out'));
      setTimeout(chk, step);
    })();
  });
}

async function startTestServer(overrides = {}) {
  const { createServer } = require('../server');
  const handle = createServer({
    dbPath: ':memory:',
    rpId: RP_ID,
    origins: [ORIGIN],
    pulseIntervalMs: 60_000,
    pulseTimeoutMs: 30_000,
    ...overrides,
  });
  await new Promise((resolve) => handle.listen(0, resolve));
  const port = handle.server.address().port;
  return { handle, base: `http://127.0.0.1:${port}`, wsBase: `ws://127.0.0.1:${port}` };
}

module.exports = {
  RP_ID, ORIGIN,
  makeCredential, buildAttestation, buildAssertion,
  post, registerPlayer, enterPlayer, tryConnect, waitFor, startTestServer,
};
