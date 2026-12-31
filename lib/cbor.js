'use strict';
// Minimal CBOR (RFC 8949) codec — just enough for WebAuthn attestation
// objects and COSE keys. Maps decode to JS Maps (keys may be integers,
// e.g. COSE, or strings, e.g. the attestation object). Byte strings
// decode to Buffers. The encoder exists mainly so tests can craft
// attestation objects; it covers the same subset.

function decode(buf, offset = 0) {
  let pos = offset;
  const readByte = () => {
    if (pos >= buf.length) throw new Error('CBOR: unexpected end of input');
    return buf[pos++];
  };
  const readN = (n) => {
    if (pos + n > buf.length) throw new Error('CBOR: unexpected end of input');
    const b = buf.subarray(pos, pos + n);
    pos += n;
    return b;
  };
  const readArg = (ai) => {
    if (ai < 24) return ai;
    if (ai === 24) return readByte();
    if (ai === 25) return readN(2).readUInt16BE(0);
    if (ai === 26) return readN(4).readUInt32BE(0);
    if (ai === 27) {
      const v = readN(8).readBigUInt64BE(0);
      if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('CBOR: integer too large');
      return Number(v);
    }
    throw new Error('CBOR: indefinite length not supported');
  };

  function item() {
    const ib = readByte();
    const major = ib >> 5;
    const ai = ib & 0x1f;
    switch (major) {
      case 0: return readArg(ai);
      case 1: return -1 - readArg(ai);
      case 2: return Buffer.from(readN(readArg(ai)));
      case 3: return readN(readArg(ai)).toString('utf8');
      case 4: {
        const n = readArg(ai);
        const arr = new Array(n);
        for (let i = 0; i < n; i++) arr[i] = item();
        return arr;
      }
      case 5: {
        const n = readArg(ai);
        const map = new Map();
        for (let i = 0; i < n; i++) {
          const k = item();
          map.set(k, item());
        }
        return map;
      }
      case 6: return item(); // tag: unwrap
      case 7: {
        if (ai === 20) return false;
        if (ai === 21) return true;
        if (ai === 22 || ai === 23) return null;
        if (ai === 25) { const hb = readN(2); return decodeFloat16(hb[0], hb[1]); }
        if (ai === 26) return readN(4).readFloatBE(0);
        if (ai === 27) return readN(8).readDoubleBE(0);
        throw new Error('CBOR: unsupported simple value');
      }
      default: throw new Error('CBOR: bad major type');
    }
  }

  const value = item();
  return [value, pos - offset];
}

function decodeFloat16(hb, lb) {
  const h = (hb << 8) | lb;
  const sign = (h & 0x8000) ? -1 : 1;
  const exp = (h >> 10) & 0x1f;
  const frac = h & 0x3ff;
  if (exp === 0) return sign * (frac / 1024) * Math.pow(2, -14);
  if (exp === 31) return frac ? NaN : sign * Infinity;
  return sign * (1 + frac / 1024) * Math.pow(2, exp - 15);
}

function encodeHead(major, arg) {
  const m = major << 5;
  if (arg < 24) return Buffer.from([m | arg]);
  if (arg < 256) return Buffer.from([m | 24, arg]);
  if (arg < 65536) { const b = Buffer.alloc(3); b[0] = m | 25; b.writeUInt16BE(arg, 1); return b; }
  if (arg < 4294967296) { const b = Buffer.alloc(5); b[0] = m | 26; b.writeUInt32BE(arg, 1); return b; }
  const b = Buffer.alloc(9); b[0] = m | 27; b.writeBigUInt64BE(BigInt(arg), 1); return b;
}

function encode(value) {
  if (value === null || value === undefined) return Buffer.from([0xf6]);
  if (value === true) return Buffer.from([0xf5]);
  if (value === false) return Buffer.from([0xf4]);
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) throw new Error('CBOR encode: only integers supported');
    return value >= 0 ? encodeHead(0, value) : encodeHead(1, -1 - value);
  }
  if (typeof value === 'string') {
    const b = Buffer.from(value, 'utf8');
    return Buffer.concat([encodeHead(3, b.length), b]);
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const b = Buffer.from(value);
    return Buffer.concat([encodeHead(2, b.length), b]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([encodeHead(4, value.length), ...value.map(encode)]);
  }
  if (value instanceof Map) {
    const parts = [encodeHead(5, value.size)];
    for (const [k, v] of value) parts.push(encode(k), encode(v));
    return Buffer.concat(parts);
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    const parts = [encodeHead(5, keys.length)];
    for (const k of keys) parts.push(encode(k), encode(value[k]));
    return Buffer.concat(parts);
  }
  throw new Error('CBOR encode: unsupported type ' + typeof value);
}

module.exports = { decode, encode };
