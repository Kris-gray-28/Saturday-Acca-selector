// Single serverless endpoint: POST /api/rpc  { action, ... }
// No npm dependencies. Talks to Supabase over its REST API using the service key,
// which only ever lives in server environment variables.
const crypto = require('crypto');

const STAKE_EACH = 5;

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

async function sb(method, path, body, prefer) {
  const key = process.env.SUPABASE_SERVICE_KEY;
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (!String(key).startsWith('sb_')) headers.Authorization = 'Bearer ' + key;
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(process.env.SUPABASE_URL + '/rest/v1/' + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error('Supabase ' + r.status + ': ' + text);
  return text ? JSON.parse(text) : null;
}

const upsert = (table, conflict, row) =>
  sb('POST', `${table}?on_conflict=${conflict}`, row, 'resolution=merge-duplicates,return=minimal');

function hashPin(name, pin) {
  return crypto.createHash('sha256').update((process.env.PIN_SALT || '') + '|' + name + '|' + pin).digest('hex');
}

// Standard bookie prices, used to show decimal odds typed in admin as fractions.
const LADDER = ('1/100 1/50 1/33 1/25 1/20 1/16 1/14 1/12 1/10 1/9 1/8 2/15 1/7 2/13 1/6 2/11 1/5 2/9 1/4 2/7 3/10 1/3 4/11 2/5 4/9 1/2 ' +
  '8/15 4/7 8/13 4/6 8/11 4/5 17/20 5/6 10/11 19/20 9/10 1/1 21/20 11/10 23/20 6/5 5/4 13/10 11/8 7/5 6/4 13/8 7/4 9/5 15/8 2/1 ' +
  '21/10 11/5 9/4 23/10 12/5 5/2 13/5 11/4 14/5 29/10 3/1 16/5 10/3 7/2 18/5 4/1 9/2 5/1 11/2 6/1 13/2 7/1 15/2 8/1 9/1 10/1 ' +
  '11/1 12/1 14/1 16/1 20/1 25/1 33/1 40/1 50/1 66/1 100/1').split(' ');

function ladderFrac(dec) {
  let best = null;
  let bd = Infinity;
  for (const f of LADDER) {
    const [a, b] = f.split('/').map(Number);
    const diff = Math.abs(a / b + 1 - dec);
    if (diff < bd) { bd = diff; best = f; }
  }
  return bd <= 0.02 ? best : null;
}

// Returns { dec, frac }. Accepts 1.8 or 4/5.
function parseOdds(v) {
  const s = String(v).trim().replace(/\s/g, '');
  let n;
  let frac = null;
  if (s.includes('/')) {
    const [a, b] = s.split('/').map(Number);
    n = a / b + 1;
    frac = a + '/' + b;
  } else {
    n = Number(s);
  }
  if (!isFinite(n) || n <= 1) throw new Error('bad odds "' + s + '"');
  const dec = Math.round(n * 100) / 100;
  return { dec, frac: frac || ladderFrac(dec) };
}

// "League, Home, 1.55, Away, 5.50" per line. Odds can be decimal (1.55) or fractional (11/20).
function parseFixtures(text) {
  const out = [];
  String(text || '').split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const p = line.split(',').map((x) => x.trim());
    if (p.length !== 5 || !p[0] || !p[1] || !p[3]) {
      throw fail(400, `Fixture line ${i + 1} should be: League, Home team, Home odds, Away team, Away odds`);
    }
    try {
      const h = parseOdds(p[2]);
      const a = parseOdds(p[4]);
      out.push({ league: p[0], home: p[1], homeOdds: h.dec, homeFrac: h.frac, away: p[3], awayOdds: a.dec, awayFrac: a.frac });
    } catch (e) {
      throw fail(400, `Fixture line ${i + 1}: ${e.message}`);
    }
  });
  const names = out.flatMap((f) => [f.home, f.away]);
  if (new Set(names).size !== names.length) throw fail(400, 'A team appears twice in the fixtures');
  return out;
}

const fixturesToText = (fx) => (fx || []).map((f) => `${f.league}, ${f.home}, ${f.homeFrac || f.homeOdds}, ${f.away}, ${f.awayFrac || f.awayOdds}`).join('\n');

function oddsFor(round, team) {
  for (const f of round.fixtures) {
    if (f.home === team) return { odds: f.homeOdds, frac: f.homeFrac || null };
    if (f.away === team) return { odds: f.awayOdds, frac: f.awayFrac || null };
  }
  return null;
}

function buildAcca(round, picks) {
  const votes = {};
  const odds = {};
  const fracs = {};
  picks.forEach((p) => p.teams.forEach((t) => {
    votes[t.team] = (votes[t.team] || 0) + 1;
    odds[t.team] = t.odds;
    fracs[t.team] = t.frac || null;
  }));
  const legs = Object.keys(votes)
    .sort((a, b) => votes[b] - votes[a] || odds[a] - odds[b] || a.localeCompare(b))
    .slice(0, round.acca_size)
    .map((team) => ({ team, votes: votes[team], odds: odds[team], frac: fracs[team] }));
  const combined = legs.reduce((x, l) => x * l.odds, 1);
  const stake = STAKE_EACH * picks.length;
  return {
    legs,
    combined: Math.round(combined * 100) / 100,
    stake,
    returns: Math.round(stake * combined * 100) / 100,
  };
}

async function calculateStats(roundId) {
  console.log("Starting calculation", roundId);

  const picks = await sb(
    'GET',
    `picks?round_id=eq.${encodeURIComponent(roundId)}`
  );

  console.log("Picks loaded:", picks.length);

  const results = await sb(
    'GET',
    `round_results?round_id=eq.${encodeURIComponent(roundId)}&won=eq.true`
  );

  console.log("Results loaded:", results.length);

  const winners = new Set(results.map(r => r.team));

  for (const pick of picks) {
    let correct = 0;

    for (const team of pick.teams) {
      if (winners.has(team.team)) {
        correct++;
      }
    }

    console.log("Saving", pick.player, correct);

    await sb(
      'POST',
      'round_stats',
      {
        round_id: roundId,
        player: pick.player,
        correct_picks: correct,
        total_picks: pick.teams.length,
        profit: correct
      },
      'return=minimal'
    );
  }

  return { ok: true };
}

    await upsert(
      'round_stats',
      'round_id,player',
      {
        round_id: roundId,
        player: pick.player,
        correct_picks: correct,
        total_picks: pick.teams.length,
        profit: correct
      }
    );
  }

  return { ok: true };
}

async function loadAll() {
  const [players, rounds] = await Promise.all([
    sb('GET', 'players?select=name,pin_hash,active&order=name'),
    sb('GET', 'rounds?select=*&order=lock_at.desc&limit=1'),
  ]);

  const round = rounds[0] || null;

  const picks = round
    ? await sb(
        'GET',
        `picks?round_id=eq.${encodeURIComponent(round.id)}&select=player,teams`
      )
    : [];

  const results = round
    ? await sb(
        'GET',
        `round_results?round_id=eq.${encodeURIComponent(round.id)}`
      )
    : [];

  const stats = round
    ? await sb(
        'GET',
        `round_stats?round_id=eq.${encodeURIComponent(round.id)}`
      )
    : [];

  return { players, round, picks, results, stats };
}



// Checks name + PIN. First time a player uses a PIN it is saved as theirs.
async function authenticate(b, players) {
  const me = players.find((p) => p.name === b.name && p.active);
  if (!me) throw fail(404, 'Unknown player');
  if (!/^\d{4}$/.test(String(b.pin || ''))) throw fail(400, 'PIN must be 4 digits');
  const h = hashPin(me.name, b.pin);
  if (!me.pin_hash) {
    await sb('PATCH', `players?name=eq.${encodeURIComponent(me.name)}`, { pin_hash: h }, 'return=minimal');
    me.pin_hash = h;
  } else if (me.pin_hash !== h) {
    throw fail(401, 'Wrong PIN');
  }
  return me;
}

async function state(b) {
  const { players, round, picks } = await loadAll();
  const active = players.filter((p) => p.active);
  const out = { players: active.map((p) => p.name) };
  if (!b.name) return out;

  const who = active.find((p) => p.name === b.name);
  if (!who) throw fail(404, 'Unknown player');
  if (!b.pin) {
    out.needsPin = who.pin_hash ? 'enter' : 'set';
    return out;
  }
  const me = await authenticate(b, players);

  const activeNames = new Set(active.map((p) => p.name));
  const livePicks = picks.filter((p) => activeNames.has(p.player));
  const mine = livePicks.find((p) => p.player === me.name);
  const locked = round ? Date.now() >= new Date(round.lock_at).getTime() : false;
  const visible = !!mine || locked;

  out.me = me.name;
  out.round = round && { id: round.id, lock_at: round.lock_at, picks_each: round.picks_each, acca_size: round.acca_size, fixtures: round.fixtures };
  out.locked = locked;
  out.myPicks = mine ? mine.teams.map((t) => t.team) : [];
  out.voted = livePicks.filter((p) => p.teams.length).map((p) => p.player);
  out.picksVisible = visible;
  if (round && visible) {
    out.ballots = livePicks.map((p) => ({ player: p.player, teams: p.teams }));
    out.acca = buildAcca(round, livePicks);
  }
  return out;
}

async function submit(b) {
  const { players, round, picks } = await loadAll();
  const me = await authenticate(b, players);
  if (!round) throw fail(400, 'No round set up yet');
  if (Date.now() >= new Date(round.lock_at).getTime()) throw fail(403, 'Voting is locked');
  if (picks.some((p) => p.player === me.name && p.teams.length)) {
    throw fail(403, 'Your picks are locked in. Ask the organiser if you need them unlocked.');
  }
  const teams =Array.isArray(b.teams) ? b.teams : [];
  if (new Set(teams).size !== teams.length) throw fail(400, 'Duplicate team');
  if (teams.length !== round.picks_each) throw fail(400, `Pick exactly ${round.picks_each} teams`);
  const rows = teams.map((t) => {
    const o = oddsFor(round, t);
    if (o === null) throw fail(400, 'Unknown team: ' + t);
    return { team: t, odds: o.odds, frac: o.frac };
  });
  for (const f of round.fixtures) {
    if (teams.includes(f.home) && teams.includes(f.away)) throw fail(400, `You can't back both sides of ${f.home} v ${f.away}`);
  }
  await upsert('picks', 'round_id,player', { round_id: round.id, player: me.name, teams: rows, updated_at: new Date().toISOString() });
  return { ok: true };
}

// ---------- Admin ----------
function checkAdmin(b) {
  const real = String(process.env.ADMIN_PIN || '');
  const given = String(b.adminPin || '');
  const a = crypto.createHash('sha256').update(real).digest();
  const c = crypto.createHash('sha256').update(given).digest();
  if (!real || !crypto.timingSafeEqual(a, c)) throw fail(401, 'Wrong admin PIN');
}

async function adminState() {
  const { players, round, picks } = await loadAll();
  return {
    players: players.map((p) => ({
      name: p.name,
      active: p.active,
      hasPin: !!p.pin_hash,
      voted: picks.some((x) => x.player === p.name && x.teams.length > 0),
    })),
    round: round && { id: round.id, lock_at: round.lock_at, picks_each: round.picks_each, acca_size: round.acca_size },
    fixturesText: round ? fixturesToText(round.fixtures) : '',
    votedCount: picks.length,
  };
}

async function admin(b) {
  checkAdmin(b);
  const name = String(b.name || '').trim();
  switch (b.action) {
    case 'admin_state':
      return adminState();
    case 'admin_add': {
      if (!name || name.length > 30) throw fail(400, 'Enter a name');
      await upsert('players', 'name', { name, active: true });
      return adminState();
    }
    case 'admin_remove':
      await sb('PATCH', `players?name=eq.${encodeURIComponent(name)}`, { active: false }, 'return=minimal');
      return adminState();
    case 'admin_resetpin':
      await sb('PATCH', `players?name=eq.${encodeURIComponent(name)}`, { pin_hash: null }, 'return=minimal');
      return adminState();
    case 'admin_unlock': {
      const rounds = await sb('GET', 'rounds?select=id&order=lock_at.desc&limit=1');
      if (rounds[0]) {
        await sb('DELETE', `picks?round_id=eq.${encodeURIComponent(rounds[0].id)}&player=eq.${encodeURIComponent(name)}`, undefined, 'return=minimal');
      }
      return adminState();
    }
    case 'admin_saveround': {
      const lock = new Date(b.lock_at);
      if (isNaN(lock)) throw fail(400, 'Pick a lock time');
      const picksEach = parseInt(b.picks_each, 10);
      const accaSize = parseInt(b.acca_size, 10);
      if (!(picksEach >= 1 && picksEach <= 20)) throw fail(400, 'Picks each must be 1-20');
      if (!(accaSize >= 2 && accaSize <= 12)) throw fail(400, 'Acca size must be 2-12');
      const fixtures = parseFixtures(b.fixturesText);
      if (fixtures.length * 2 < picksEach) throw fail(400, 'Not enough teams for that many picks');
      const id = lock.toISOString().slice(0, 10);
      await upsert('rounds', 'id', { id, lock_at: lock.toISOString(), picks_each: picksEach, acca_size: accaSize, fixtures });
      return adminState();
    }
      case 'admin_calculatestats': {
        return {
          test: 'reached admin_calculatestats'
        };
      }

            default:
              throw fail(400, 'Unknown action');
        
        }
      }

async function handle(b) {
  if (b.action === 'state') return state(b);
  if (b.action === 'submit') return submit(b);
  if (String(b.action || '').startsWith('admin_')) return admin(b);
  throw fail(400, 'Unknown action');
}

module.exports = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    res.status(200).json(await handle(body));
  } catch (e) {
    if (!e.status) console.error(e);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Server error - check the Vercel logs' });
  }
};
module.exports.handle = handle;
module.exports.parseFixtures = parseFixtures;
