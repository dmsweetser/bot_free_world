'use strict';
// Unit tests for the hand-rolled WebAuthn verification: a correctly
// crafted credential must pass, and the classic forgeries must not.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const webauthn = require('../lib/webauthn');
const { b64uEncode } = require('../lib/b64u');
const { makeCredential, buildAttestation, buildAssertion, RP_ID, ORIGIN } = require('./helper');

const CH = () => crypto.randomBytes(32);

test('attestation parses: credential ID and JWK round-trip', () => {
  const cred = makeCredential();
  const challenge = CH();
  const att = buildAttestation(cred, { challenge });
  const parsed = webauthn.parseAttestation(att.attestationObject, att.clientDataJSON, {
    challenge, rpId: RP_ID, origins: [ORIGIN],
  });
  assert.equal(b64uEncode(parsed.credId), b64uEncode(cred.credId));
  assert.equal(parsed.jwk.x, cred.jwk.x);
  assert.equal(parsed.jwk.y, cred.jwk.y);
  assert.equal(parsed.signCount, 1);
});

test('attestation without the UV flag is rejected', () => {
  const cred = makeCredential();
  const challenge = CH();
  const att = buildAttestation(cred, { challenge, uv: false });
  assert.throws(
    () => webauthn.parseAttestation(att.attestationObject, att.clientDataJSON, {
      challenge, rpId: RP_ID, origins: [ORIGIN],
    }),
    /user verification/i
  );
});

test('a correctly crafted assertion verifies', () => {
  const cred = makeCredential();
  const challenge = CH();
  const a = buildAssertion(cred, { challenge, signCount: 7 });
  const out = webauthn.verifyAssertion(
    { jwk: cred.jwk, signCount: 3 },
    {
      challenge, rpId: RP_ID, origins: [ORIGIN],
      authData: a.authenticatorData, clientDataJSON: a.clientDataJSON, signature: a.signature,
    }
  );
  assert.equal(out.signCount, 7);
});

test('assertion without the UV flag is rejected', () => {
  const cred = makeCredential();
  const challenge = CH();
  const a = buildAssertion(cred, { challenge, uv: false, signCount: 2 });
  assert.throws(
    () => webauthn.verifyAssertion(
      { jwk: cred.jwk, signCount: 1 },
      {
        challenge, rpId: RP_ID, origins: [ORIGIN],
        authData: a.authenticatorData, clientDataJSON: a.clientDataJSON, signature: a.signature,
      }
    ),
    /user verification/i
  );
});

test('assertion for the wrong challenge is rejected', () => {
  const cred = makeCredential();
  const issued = CH();
  const other = CH();
  // Authenticator was tricked into signing a different challenge than issued.
  const a = buildAssertion(cred, { challenge: other, signCount: 2 });
  assert.throws(
    () => webauthn.verifyAssertion(
      { jwk: cred.jwk, signCount: 1 },
      {
        challenge: issued, rpId: RP_ID, origins: [ORIGIN],
        authData: a.authenticatorData, clientDataJSON: a.clientDataJSON, signature: a.signature,
      }
    ),
    /challenge/i
  );
});

test('assertion with a bad signature is rejected', () => {
  const cred = makeCredential();
  const challenge = CH();
  const a = buildAssertion(cred, { challenge, signCount: 2, signBad: true });
  assert.throws(
    () => webauthn.verifyAssertion(
      { jwk: cred.jwk, signCount: 1 },
      {
        challenge, rpId: RP_ID, origins: [ORIGIN],
        authData: a.authenticatorData, clientDataJSON: a.clientDataJSON, signature: a.signature,
      }
    ),
    /signature/i
  );
});

test('assertion signed by a different key is rejected', () => {
  const cred = makeCredential();
  const impostor = makeCredential();
  const challenge = CH();
  const a = buildAssertion(impostor, { challenge, signCount: 2 });
  assert.throws(
    () => webauthn.verifyAssertion(
      { jwk: cred.jwk, signCount: 1 },
      {
        challenge, rpId: RP_ID, origins: [ORIGIN],
        authData: a.authenticatorData, clientDataJSON: a.clientDataJSON, signature: a.signature,
      }
    ),
    /signature/i
  );
});

test('assertion with a replayed signature counter is rejected', () => {
  const cred = makeCredential();
  const challenge = CH();
  const a = buildAssertion(cred, { challenge, signCount: 5 });
  assert.throws(
    () => webauthn.verifyAssertion(
      { jwk: cred.jwk, signCount: 5 },
      {
        challenge, rpId: RP_ID, origins: [ORIGIN],
        authData: a.authenticatorData, clientDataJSON: a.clientDataJSON, signature: a.signature,
      }
    ),
    /counter/i
  );
});

test('assertion from a foreign origin is rejected', () => {
  const cred = makeCredential();
  const challenge = CH();
  const a = buildAssertion(cred, { challenge, signCount: 2, origin: 'https://evil.example' });
  assert.throws(
    () => webauthn.verifyAssertion(
      { jwk: cred.jwk, signCount: 1 },
      {
        challenge, rpId: RP_ID, origins: [ORIGIN],
        authData: a.authenticatorData, clientDataJSON: a.clientDataJSON, signature: a.signature,
      }
    ),
    /origin/i
  );
});
