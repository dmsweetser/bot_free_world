'use strict';
// Hand-rolled WebAuthn verification using only node:crypto.
// No @simplewebauthn, no third-party crypto. We support exactly what the
// game issues: attestation "none", ES256 (ECDSA P-256 + SHA-256)
// credentials, and user verification REQUIRED on every ceremony.
//
// The security model in one paragraph: an assertion is accepted only if
// it carries the User Verified flag — meaning a human physically
// interacted with an authenticator (biometric, PIN, or security-key
// touch) for THIS challenge. Software alone cannot produce one.

const crypto = require('node:crypto');
const cbor = require('./cbor');
const { b64uEncode } = require('./b64u');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest();
const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;

function parseAuthData(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 37) throw new Error('authenticator data too short');
  const rpIdHash = buf.subarray(0, 32);
  const flags = buf[32];
  const signCount = buf.readUInt32BE(33);
  let attested = null;
  if (flags & FLAG_AT) {
    let off = 37;
    const aaguid = buf.subarray(off, off + 16); off += 16;
    if (off + 2 > buf.length) throw new Error('authenticator data truncated');
    const credLen = buf.readUInt16BE(off); off += 2;
    const credId = buf.subarray(off, off + credLen); off += credLen;
    if (credId.length !== credLen) throw new Error('authenticator data truncated');
    const [coseKey, used] = cbor.decode(buf, off);
    attested = { aaguid: Buffer.from(aaguid), credId: Buffer.from(credId), coseKey };
    off += used;
  }
  return {
    rpIdHash: Buffer.from(rpIdHash),
    flags,
    userPresent: !!(flags & FLAG_UP),
    userVerified: !!(flags & FLAG_UV),
    hasAttestedCredential: !!(flags & FLAG_AT),
    signCount,
    attested,
  };
}

// COSE key (EC2) -> JWK usable by node:crypto.
function coseToJwk(coseKey) {
  if (!(coseKey instanceof Map)) throw new Error('COSE key is not a map');
  const kty = coseKey.get(1);
  const alg = coseKey.get(3);
  const crv = coseKey.get(-1);
  const x = coseKey.get(-2);
  const y = coseKey.get(-3);
  if (kty !== 2) throw new Error('COSE key is not EC2');
  if (alg !== -7) throw new Error('COSE key is not ES256');
  if (crv !== 1) throw new Error('COSE key curve is not P-256');
  if (!Buffer.isBuffer(x) || x.length !== 32 || !Buffer.isBuffer(y) || y.length !== 32) {
    throw new Error('COSE key coordinates malformed');
  }
  return { kty: 'EC', crv: 'P-256', x: b64uEncode(x), y: b64uEncode(y) };
}

function checkClientData(clientDataJSON, { type, challenge, origins }) {
  let cd;
  try {
    cd = JSON.parse(clientDataJSON.toString('utf8'));
  } catch {
    throw new Error('clientDataJSON is not valid JSON');
  }
  if (cd.type !== type) throw new Error(`clientData type is ${cd.type}, expected ${type}`);
  if (cd.challenge !== b64uEncode(challenge)) throw new Error('challenge mismatch');
  if (!origins.includes(cd.origin)) throw new Error(`origin ${cd.origin} not allowed`);
  return cd;
}

function checkRpAndPresence(authData, rpId, { requireUv }) {
  if (!authData.rpIdHash.equals(sha256(Buffer.from(rpId, 'utf8')))) {
    throw new Error('rpIdHash mismatch');
  }
  if (!authData.userPresent) throw new Error('user presence flag missing');
  if (requireUv && !authData.userVerified) throw new Error('user verification flag missing');
}

// Parse + validate a registration attestation (fmt "none" only, which is
// all we request). Returns { credId (Buffer), jwk, signCount }.
function parseAttestation(attestationObject, clientDataJSON, { challenge, rpId, origins }) {
  checkClientData(clientDataJSON, { type: 'webauthn.create', challenge, origins });
  const [attObj] = cbor.decode(attestationObject);
  if (!(attObj instanceof Map)) throw new Error('attestation object is not a map');
  const fmt = attObj.get('fmt');
  if (fmt !== 'none') throw new Error(`unsupported attestation format: ${fmt}`);
  const authDataBuf = attObj.get('authData');
  if (!Buffer.isBuffer(authDataBuf)) throw new Error('attestation has no authData');
  const authData = parseAuthData(authDataBuf);
  checkRpAndPresence(authData, rpId, { requireUv: true });
  if (!authData.attested) throw new Error('attestation carries no credential');
  return {
    credId: authData.attested.credId,
    jwk: coseToJwk(authData.attested.coseKey),
    signCount: authData.signCount,
  };
}

// Verify a get() assertion against a stored credential.
// credential: { jwk, signCount }. Returns { signCount } to persist.
// Throws Error with a human-readable reason on any failure.
function verifyAssertion(credential, { challenge, rpId, origins, authData: authDataBuf, clientDataJSON, signature }) {
  checkClientData(clientDataJSON, { type: 'webauthn.get', challenge, origins });
  const authData = parseAuthData(authDataBuf);
  checkRpAndPresence(authData, rpId, { requireUv: true });
  // Signature-counter clone detection. Authenticators with synced
  // passkeys legitimately report 0 forever, so the counter rule only
  // bites when the authenticator actually reports a nonzero count:
  // then it must strictly increase.
  if (authData.signCount !== 0 && authData.signCount <= credential.signCount) {
    throw new Error('signature counter did not increase (possible cloned authenticator)');
  }
  const key = crypto.createPublicKey({ key: credential.jwk, format: 'jwk' });
  const signed = Buffer.concat([authDataBuf, sha256(clientDataJSON)]);
  const ok = crypto.verify('sha256', signed, { key, dsaEncoding: 'der' }, signature);
  if (!ok) throw new Error('signature verification failed');
  return { signCount: Math.max(authData.signCount, credential.signCount) };
}

module.exports = { parseAuthData, parseAttestation, verifyAssertion, coseToJwk, sha256 };
