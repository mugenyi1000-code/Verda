-- Verda — the Claude connector.
--
-- A connection is one person letting one Claude account look into one
-- organisation. Only fingerprints of codes and tokens are kept, never the
-- tokens themselves.
create table connections (
  id            text primary key,
  org_id        text not null references orgs(id) on delete cascade,
  user_id       text not null references users(id) on delete cascade,
  app           text not null,
  scope         text not null,
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz,
  ended_at      timestamptz
);
create index connections_org_idx on connections (org_id);
create index connections_user_idx on connections (user_id);

create table connection_codes (
  code_hash     text primary key,
  org_id        text not null references orgs(id) on delete cascade,
  user_id       text not null references users(id) on delete cascade,
  client_id     text not null,
  redirect_uri  text not null,
  challenge     text not null,
  scope         text not null,
  app           text not null,
  expires_at    timestamptz not null,
  used_at       timestamptz,
  connection_id text references connections(id) on delete cascade
);

create table connection_tokens (
  token_hash    text primary key,
  connection_id text not null references connections(id) on delete cascade,
  client_id     text not null,
  kind          text not null check (kind in ('access','refresh')),
  expires_at    timestamptz not null,
  used_at       timestamptz
);
create index connection_tokens_connection_idx on connection_tokens (connection_id);

-- What Claude prepared. It is not a record until somebody in the team says so.
create table proposals (
  id            text primary key,
  org_id        text not null references orgs(id) on delete cascade,
  site_id       text references sites(id) on delete cascade,
  user_id       text not null references users(id) on delete cascade,
  list          text not null,
  fields        jsonb not null,
  said          jsonb not null default '{}'::jsonb,
  why           text,
  status        text not null default 'waiting' check (status in ('waiting','saved','refused')),
  record_id     text references records(id) on delete set null,
  decided_by    text references users(id) on delete set null,
  decided_at    timestamptz,
  created_at    timestamptz not null default now()
);
create index proposals_org_idx on proposals (org_id, status, created_at);
