'use strict';
// Item 47 (Daniel, Jan 1, 2027): the name fence. Names are the
// game's only free text: the gate refuses profanity, slurs, and
// blasphemy with kind words (wise to leetspeak and spacing, blind
// to innocent substrings); a name that slips past can be flagged
// by any hero; the author's rename is the only remedy.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeCredential, buildAssertion, post, registerPlayer,
  tryConnect, waitFor, startTestServer,
} = require('./helper');
const { b64uDecode, b64uEncode } = require('../lib/b64u');

async function authorLogin(base, cred) {
  const start = await post(base, '/auth/author/start', { credId: b64uEncode(cred.credId) });
  if (start.status !== 200) return { status: start.status };
  const challenge = b64uDecode(start.json.publicKey.challenge);
  const a = buildAssertion(cred, { challenge });
  const fin = await post(base, '/auth/author/finish', {
    session: start.json.session,
    response: {
      id: b64uEncode(cred.credId),
      authenticatorData: b64uEncode(a.authenticatorData),
      clientDataJSON: b64uEncode(a.clientDataJSON),
      signature: b64uEncode(a.signature),
    },
  });
  return { status: fin.status, token: fin.json?.token };
}

async function joinPlayer(handle, base, wsBase, cred, name, cls = 'wayfarer') {
  const { ticket } = await registerPlayer(base, cred, name, cls);
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...handle.internals.players.values()].some((p) => p.name === name));
  const p = [...handle.internals.players.values()].find((q) => q.name === name);
  return { conn, p };
}

test('the fence at the gate: hard names refused kindly, innocent names pass', async (t) => {
  const { handle, base } = await startTestServer({});
  t.after(() => handle.close());
  const start = (name) => post(base, '/auth/register/start', { name, cls: 'gardener' });

  const refused = ['Fuck', 'f u c k', 'FuckYou', 'Phuck', 'F4gg0t', 'Sh1t', 'Goddamn', 'N1gger', 'bitch', 'Asshole'];
  for (const name of refused) {
    const r = await start(name);
    assert.equal(r.status, 400, `‘${name}’ should be refused`);
    assert.match(r.json.error, /can’t be borne in the Vale/, `‘${name}’ gets the kind words, not a code`);
  }
  for (const name of ['Jesus', 'God', 'JesusChrist']) {
    const r = await start(name);
    assert.equal(r.status, 400, `‘${name}’ should be refused`);
    assert.match(r.json.error, /kept in reverence/);
  }
  // Whole words only: an innocent name that merely CONTAINS a
  // hard string inside a longer word passes untouched.
  const welcome = ['Cassandra', 'Dickens', 'Scunthorpe', 'Godfrey', 'Christian', 'Essex', 'Maggot', 'Daniel', 'Vale Walker', 'Bramble'];
  for (const name of welcome) {
    const r = await start(name);
    assert.equal(r.status, 200, `‘${name}’ should pass the fence`);
  }
  // And no refused name ever became a hero.
  const names = handle.store.db.prepare('SELECT name FROM players').all().map((r) => r.name);
  for (const name of refused) assert.ok(!names.includes(name), `‘${name}’ was never created`);
});

test('a flag lands with the author, once per flagger, and the rename is the remedy', async (t) => {
  const authorCred = makeCredential();
  const { handle, base, wsBase } = await startTestServer({ authorCredIds: [b64uEncode(authorCred.credId)] });
  t.after(() => handle.close());
  await registerPlayer(base, authorCred, 'Author', 'lorekeeper');
  const wretch = await joinPlayer(handle, base, wsBase, makeCredential(), 'Wretch');
  const witness = await joinPlayer(handle, base, wsBase, makeCredential(), 'Witness', 'gardener');

  // No flagging yourself, no flagging ghosts.
  witness.conn.ws.send(JSON.stringify({ t: 'flagname', pid: witness.p.id }));
  witness.conn.ws.send(JSON.stringify({ t: 'flagname', pid: 99999 }));
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(handle.store.openNameFlags().length, 0, 'self-flags and ghost-flags land nowhere');

  witness.conn.ws.send(JSON.stringify({ t: 'flagname', pid: wretch.p.id }));
  await waitFor(() => handle.store.openNameFlags().length === 1);
  witness.conn.ws.send(JSON.stringify({ t: 'flagname', pid: wretch.p.id }));
  await new Promise((r) => setTimeout(r, 250));
  const flags = handle.store.openNameFlags();
  assert.equal(flags.length, 1, 'one hero flagged');
  assert.equal(flags[0].flags, 1, 'a second flag from the same hero adds nothing');
  assert.equal(flags[0].heroName, 'Wretch');
  assert.match(flags[0].flaggers, /Witness/);

  const login = await authorLogin(base, authorCred);
  assert.equal(login.status, 200);
  const auth = { Authorization: 'Bearer ' + login.token };
  const listRes = await fetch(base + '/author/api/nameflags', { headers: auth });
  assert.equal(listRes.status, 200);
  const list = await listRes.json();
  assert.equal(list.flags.length, 1);

  // The remedy itself passes the fence.
  const rename = (name) => fetch(base + '/author/api/rename', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth },
    body: JSON.stringify({ playerId: wretch.p.id, name }),
  });
  const badRename = await rename('Sh1t');
  assert.equal(badRename.status, 400, 'the author cannot set a name the fence refuses');

  const okRes = await rename('Bramble');
  assert.equal(okRes.status, 200);
  const ok = await okRes.json();
  assert.equal(handle.store.getPlayer(wretch.p.id).name, 'Bramble', 'the store carries the new name');
  assert.equal(handle.store.openNameFlags().length, 0, 'the rename settles the flags');
  await waitFor(() => {
    const s = [...wretch.conn.msgs].reverse().find((m) => m.t === 's');
    return s && s.ps.some((row) => row[0] === wretch.p.id && row[1] === 'Bramble');
  });
  wretch.conn.ws.close(); witness.conn.ws.close();
});
