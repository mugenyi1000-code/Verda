-- Verda — what the first schema left for later.
--
-- Three things, all of which the product needs before it can be sold:
--
-- 1. Attachments that actually hold bytes. 001 created the table; nothing
--    wrote to it, so photographs lived in the browser's localStorage and died
--    with a cleared cache. The columns added here are what a stored object
--    needs beyond a pointer: its digest, so a re-upload of the same photograph
--    is recognised rather than duplicated, and the driver that holds it, so a
--    deployment can move from disk to object storage without orphaning rows.
--
-- 2. Password reset. An authentication system without one is an
--    authentication system that loses users permanently.
--
-- 3. Share links. A regulator or a lender has no account here and should not
--    need one to read a report that was submitted to them. A capability URL
--    with an expiry is the whole mechanism; the token is stored hashed, for
--    the same reason session tokens are.

alter table attachments
  add column sha256       text,
  add column storage      text not null default 'local',
  add column original_name text;

-- Looked up on every upload to find bytes this organisation already holds.
-- Deliberately NOT unique: one object legitimately backs several rows — the
-- same photograph of a damaged guard rail belongs to the incident, to the
-- corrective action and to the month's report. What is deduplicated is the
-- object, not the attachment.
create index attachments_digest_idx on attachments (org_id, sha256);

-- Sync reads these in updated_at order; without the index that is a table scan
-- on every poll.
create index records_updated_idx on records (org_id, updated_at desc);
create index sites_updated_idx on sites (org_id, updated_at desc);

-- A record's photographs are fetched per record; 001 indexed record_id but not
-- the report side, and a report's gallery is the same query.
create index attachments_report_idx on attachments (report_id);

create table password_resets (
  token_hash  text primary key,            -- sha256 of the emailed token
  user_id     text not null references users(id) on delete cascade,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  requested_ip text,
  created_at  timestamptz not null default now()
);
create index password_resets_user_idx on password_resets (user_id);
create index password_resets_expiry_idx on password_resets (expires_at);

-- A capability URL. `scope` is deliberately narrow: a share grants read access
-- to ONE report, never to an organisation.
create table report_shares (
  token_hash  text primary key,
  org_id      text not null references orgs(id) on delete cascade,
  report_id   text not null references reports(id) on delete cascade,
  label       text,                        -- "NEMA — Kampala district office"
  recipient   text,                        -- who it was issued to, for the audit trail
  expires_at  timestamptz not null,
  revoked_at  timestamptz,
  opened_at   timestamptz,                 -- first open
  open_count  integer not null default 0,
  created_by  text references users(id),
  created_at  timestamptz not null default now()
);
create index report_shares_report_idx on report_shares (report_id);
create index report_shares_org_idx on report_shares (org_id);
