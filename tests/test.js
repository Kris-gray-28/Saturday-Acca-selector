// Runs the API logic against an in-memory fake of Supabase. Run: node tests/test.js
process.env.SUPABASE_URL = 'http://fake';
process.env.SUPABASE_SERVICE_KEY = 'fake';
process.env.ADMIN_PIN = '9999';
process.env.PIN_SALT = 'salt';

const db = { players: [], rounds: [], picks: [] };
const pk = { players: ['name'], rounds: ['id'], picks: ['round_id', 'player'] };
['Kris G', 'Anton D', 'Paul M'].forEach((name) => db.players.push({ name, pin_hash: null, active: true }));

global.fetch = async (url, opts) => {
  const u = new URL(url);
  const table = u.pathname.split('/').pop();
  const rows = db[table];
  const reply = (status, body) => ({ ok: status < 300, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
  const eq = [...u.searchParams].filter(([, v]) => v.startsWith('eq.')).map(([k, v]) => [k, decodeURIComponent(v.slice(3))]);
  const match = (r) => eq.every(([k, v]) => String(r[k]) === v);
  if (opts.method === 'GET') {
    let out = rows.filter(match).map((r) => JSON.parse(JSON.stringify(r)));
    if (u.searchParams.get('order') === 'lock_at.desc') out.sort((a, b) => new Date(b.lock_at) - new Date(a.lock_at));
    if (u.searchParams.get('limit')) out = out.slice(0, +u.searchParams.get('limit'));
    return reply(200, out);
  }
  if (opts.method === 'PATCH') { rows.filter(match).forEach((r) => Object.assign(r, JSON.parse(opts.body))); return reply(204); }
  if (opts.method === 'POST') {
    const row = JSON.parse(opts.body);
    const ex = rows.find((r) => pk[table].every((k) => r[k] === row[k]));
    if (ex) Object.assign(ex, row); else rows.push({ pin_hash: null, active: true, ...row });
    return reply(201);
  }
  return reply(405, {});
};

const { handle, parseFixtures } = require('../api/rpc.js');
let failed = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };
const err = async (p) => { try { await p; return null; } catch (e) { return e; } };

(async () => {
  // fixtures parsing
  const fx = parseFixtures('Prem, Celtic, 1/4, Hibs, 9/1\nChamp, Leeds, 1.8, Hull, 4.2');
  ok(fx[0].homeOdds === 1.25 && fx[0].awayOdds === 10 && fx[1].homeOdds === 1.8, 'fractional + decimal odds parse');
  ok((await err(Promise.resolve().then(() => parseFixtures('bad line')))).status === 400, 'bad fixture line rejected');

  // admin
  ok((await err(handle({ action: 'admin_state', adminPin: 'nope' }))).status === 401, 'wrong admin PIN rejected');
  const future = new Date(Date.now() + 3600e3).toISOString();
  const text = 'Prem, Celtic, 1/4, Hibs, 9/1\nPrem, Rangers, 1/3, Hearts, 7/1\nChamp, Leeds, 1.8, Hull, 4.2\nL1, Bolton, 2.0, Wigan, 3.5';
  await handle({ action: 'admin_saveround', adminPin: '9999', lock_at: future, picks_each: 2, acca_size: 2, fixturesText: text });
  ok(db.rounds.length === 1, 'round saved');

  // login
  let s = await handle({ action: 'state', name: 'Kris G' });
  ok(s.needsPin === 'set', 'new player is asked to set a PIN');
  ok((await err(handle({ action: 'state', name: 'Kris G', pin: '12' }))).status === 400, 'short PIN rejected');
  s = await handle({ action: 'state', name: 'Kris G', pin: '1234' });
  ok(s.me === 'Kris G' && s.round.fixtures.length === 4 && s.picksVisible === false, 'PIN set, round visible, picks hidden before voting');
  ok((await err(handle({ action: 'state', name: 'Kris G', pin: '0000' }))).status === 401, 'wrong PIN rejected');
  ok(!JSON.stringify(await handle({ action: 'state' })).includes('pin_hash'), 'no PIN hashes leak');

  // submit rules
  const sub = (name, pin, teams) => handle({ action: 'submit', name, pin, teams });
  ok((await err(sub('Kris G', '1234', ['Celtic']))).status === 400, 'wrong number of picks rejected');
  ok((await err(sub('Kris G', '1234', ['Celtic', 'Hibs']))).status === 400, 'both sides of a fixture rejected');
  ok((await err(sub('Kris G', '1234', ['Celtic', 'Nobody']))).status === 400, 'unknown team rejected');
  ok((await err(sub('Kris G', '4321', ['Celtic', 'Leeds']))).status === 401, 'submit with wrong PIN rejected');
  await sub('Kris G', '1234', ['Celtic', 'Leeds']);

  // visibility
  await handle({ action: 'state', name: 'Anton D', pin: '1111' });
  s = await handle({ action: 'state', name: 'Anton D', pin: '1111' });
  ok(s.picksVisible === false && !s.ballots && s.voted.join() === 'Kris G', "Anton can't see picks before voting, can see who has voted");
  await sub('Anton D', '1111', ['Celtic', 'Hull']);
  s = await handle({ action: 'state', name: 'Anton D', pin: '1111' });
  ok(s.picksVisible && s.ballots.length === 2, 'after voting Anton sees everyone');
  ok(s.acca.legs[0].team === 'Celtic' && s.acca.legs[0].votes === 2, 'most-voted team leads the acca');
  ok(s.acca.legs.length === 2 && s.acca.stake === 10, 'acca size and stake (2 voters x £5)');
  ok(Math.abs(s.acca.combined - 1.25 * 1.8) < 0.01 || Math.abs(s.acca.combined - 1.25 * 4.2) < 0.01, 'combined odds sensible');

  // reset PIN / remove player
  await handle({ action: 'admin_resetpin', adminPin: '9999', name: 'Anton D' });
  ok((await handle({ action: 'state', name: 'Anton D' })).needsPin === 'set', 'PIN reset works');
  await handle({ action: 'admin_remove', adminPin: '9999', name: 'Paul M' });
  ok(!(await handle({ action: 'state' })).players.includes('Paul M'), 'removed player leaves the list');
  await handle({ action: 'admin_add', adminPin: '9999', name: 'Davie B' });
  ok((await handle({ action: 'state' })).players.includes('Davie B'), 'new player added');

  // lock
  await handle({ action: 'admin_saveround', adminPin: '9999', lock_at: new Date(Date.now() - 1000).toISOString(), picks_each: 2, acca_size: 2, fixturesText: text });
  ok(db.rounds.length === 1 || db.rounds.length === 1, 'same-day round updated in place');
  const e = await err(sub('Kris G', '1234', ['Celtic', 'Leeds']));
  ok(e && e.status === 403, 'voting after lock rejected');
  s = await handle({ action: 'state', name: 'Kris G', pin: '1234' });
  ok(s.locked && s.picksVisible, 'after lock everyone can see picks');

  console.log(failed ? '\n' + failed + ' FAILED' : '\nAll tests passed');
  process.exit(failed ? 1 : 0);
})();
