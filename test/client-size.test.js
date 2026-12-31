'use strict';
// The hard budget: the entire browser client is one self-contained HTML
// file of at most 256 KiB (262,144 bytes), raw, as served. (Raised from
// 32 KiB to 128 KiB and then to 256 KiB by Daniel's direction on
// Dec 31, 2026, to give the renderer room for real art — still one
// file, still no external assets.)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('client fits the 256 KB budget', () => {
  const file = path.join(__dirname, '..', 'public', 'index.html');
  const { size } = fs.statSync(file);
  assert.ok(size <= 262144, `client is ${size} bytes, over the 262,144-byte budget`);
});
