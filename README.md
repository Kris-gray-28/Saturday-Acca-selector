# Saturday Acca

Weekly 3pm acca voting app for 9 mates. Plain HTML + one serverless function, no npm dependencies.
Stack: Vercel (hosting) + Supabase (database).

## Go live (about 20 minutes)

### 1. Supabase (database)
1. supabase.com -> sign up -> New project (any name, pick a region near London, save the database password).
2. Left menu -> SQL Editor -> New query -> paste all of `supabase/schema.sql` -> Run. Your 9 players are created.
3. Project Settings -> API (or "API Keys"). Copy two things:
   - Project URL (`https://xxxx.supabase.co`)
   - The **service_role** key (or the **secret** key `sb_secret_...`). Never put this in the browser or in GitHub.

### 2. Vercel (website)
In a terminal inside this folder:

    npm i -g vercel
    vercel login
    vercel          # answer the prompts; accept defaults; it's a plain static + api project

Then in the Vercel dashboard -> your project -> Settings -> Environment Variables, add (all environments):

| Name | Value |
|---|---|
| SUPABASE_URL | the Project URL |
| SUPABASE_SERVICE_KEY | the service_role / secret key |
| ADMIN_PIN | a PIN only you know |
| PIN_SALT | any long random string |

Redeploy so they apply:

    vercel --prod

You get a URL like `https://saturday-acca-xxxx.vercel.app`. That's the link for the group chat.
(Vercel's "Deployment Protection" can put a login wall on preview URLs. Use the production URL it prints for `--prod`. If your mates see a Vercel login, turn off Settings -> Deployment Protection -> Vercel Authentication.)

### 3. Set up the week
Open `YOUR-URL/admin`, enter your ADMIN_PIN, then:
- Set the lock time (defaults to the coming Saturday 14:00), picks each (5), teams in acca (4).
- Paste the fixtures, one per line: `League, Home team, Home odds, Away team, Away odds`
  Odds can be decimal (`1.25`) or fractional (`1/4`).
- Save round. Send everyone the main link.

Each player taps their name and chooses a 4-digit PIN the first time. Lost PIN? Admin -> Reset PIN.

## How it behaves
- Wins only. Each player picks N teams; can't back both sides of a fixture.
- You can see who has voted straight away, but not what they picked until you've voted yourself (or the lock has passed).
- Picks can be changed until the lock time. After it, voting is closed.
- Acca = most-backed teams, ties go to the shorter odds. Stake shown is £5 x voters.
- Removing a player hides them from voting but keeps their history.

## Run the checks locally
    node tests/test.js     # API logic against an in-memory fake database

## Not built yet (stage 2 ideas)
- Recording results (won/lost) to power the dashboard: win rate vs implied odds, risk profile, profit on £1 per pick, acca killer.
- Pulling fixtures, odds and results from The Odds API (free key, 500 credits/month).
- Brute-force protection on PINs (fine for a group of mates; add rate limiting if it ever goes public).

## Files
- `public/index.html` - player app
- `public/admin.html` - admin page (/admin)
- `api/rpc.js` - all server logic
- `supabase/schema.sql` - database tables and your 9 players
- `tests/test.js` - logic tests
