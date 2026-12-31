'use strict';
// base64url helpers (RFC 4648 §5, no padding) — the encoding WebAuthn uses
// for challenges, credential IDs and binary fields in JSON.
function b64uEncode(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function b64uDecode(str) {
  if (typeof str !== 'string') throw new Error('base64url value must be a string');
  let s = str.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Buffer.from(s, 'base64');
}

module.exports = { b64uEncode, b64uDecode };
