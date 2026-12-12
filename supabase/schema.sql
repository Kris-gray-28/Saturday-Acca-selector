-- Run this once in Supabase: SQL Editor -> New query -> paste -> Run.

create table if not exists players (
  name text primary key,
  pin_hash text,
  active boolean not null default true
);

create table if not exists rounds (
  id text primary key,                    -- e.g. 2026-12-12
  lock_at timestamptz not null,           -- voting locks here
  picks_each int not null default 5,
  acca_size int not null default 4,
  fixtures jsonb not null default '[]'::jsonb
);

create table if not exists picks (
  round_id text not null references rounds(id) on delete cascade,
  player text not null references players(name) on delete cascade,
  teams jsonb not null default '[]'::jsonb,   -- [{team, odds}]
  updated_at timestamptz not null default now(),
  primary key (round_id, player)
);

-- Lock the tables down: only the server (service key) can read or write.
alter table players enable row level security;
alter table rounds enable row level security;
alter table picks enable row level security;

insert into players (name) values
  ('Kris G'), ('Anton D'), ('Paul M'), ('Craig M'), ('Danny M'),
  ('Googs M'), ('Jordan G'), ('Sturq'), ('Stoob')
on conflict (name) do nothing;
