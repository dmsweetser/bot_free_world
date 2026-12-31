'use strict';
// The hard budget: the entire browser client is one self-contained HTML
// file of at most 32 KiB (32,768 bytes), raw, as served.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('client fits the 32 KB budget', () => {
  const file = path.join(__dirname, '..', 'public', 'index.html');
  const { size } = fs.statSync(file);
  assert.ok(size <= 32768, `client is ${size} bytes, over the 32,768-byte budget`);
});
