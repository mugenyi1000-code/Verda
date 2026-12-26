-- Verda — Community Voice: concerns raised by people who live beside a site.
--
-- The reporter has no account and may be afraid of the company being reported.
-- So: no IP address is stored, contact details are optional, and the tracking
-- code that lets them read the answer is stored only as a hash.
--
-- Nothing in the application deletes a concern. The company it is about is the
-- one reading it, and a register it could quietly prune would be worth nothing
-- to a lender or a regulator.

alter table sites add column voice_code text unique;     -- null: not switched on

create table concerns (
  id              text primary key,
  org_id          text not null references orgs(id) on delete cascade,
  site_id         text not null references sites(id) on delete restrict,
  tracking_hash   text not null unique,
  category        text not null,
  body            text not null,
  language        text not null default 'en',
  contact         text,
  status          text not null default 'new' check (status in ('new', 'acknowledged', 'resolved')),
  reply           text,                    -- what the reporter sees
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  acknowledged_at timestamptz,
  resolved_at     timestamptz
);
create index concerns_org_idx on concerns (org_id, created_at desc);
