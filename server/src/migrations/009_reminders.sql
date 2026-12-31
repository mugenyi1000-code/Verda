-- Verda — reminders by email.
--
-- Nobody gets the summary until they ask for it. `tasks` is the message about a
-- task somebody gave you by name; it is on until you turn it off.
create table reminder_prefs (
  org_id        text not null references orgs(id) on delete cascade,
  user_id       text not null references users(id) on delete cascade,
  digest        text not null default 'off' check (digest in ('off','daily','weekly')),
  tasks         boolean not null default true,
  updated_at    timestamptz not null default now(),
  primary key (org_id, user_id)
);

-- One row per message owed. The key names it ("digest:org:user:2027-01-04"), so
-- it is sent once even if two servers are running or one restarts half way.
create table jobs (
  id            text primary key,
  key           text not null unique,
  kind          text not null check (kind in ('digest','assigned','remind')),
  org_id        text not null references orgs(id) on delete cascade,
  user_id       text not null references users(id) on delete cascade,
  record_id     text references records(id) on delete cascade,
  run_at        timestamptz not null,
  status        text not null default 'waiting' check (status in ('waiting','sent','skipped','failed')),
  attempts      int not null default 0,
  locked_until  timestamptz,
  note          text,
  created_at    timestamptz not null default now(),
  done_at       timestamptz
);
create index jobs_ready_idx on jobs (status, run_at);
create index jobs_org_idx on jobs (org_id, created_at);
