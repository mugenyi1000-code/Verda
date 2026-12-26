-- Verda — taking money.
--
-- 1. The amount is never the client's to choose. A payment row records what
--    the SERVER decided the SKU costs, and settlement is checked against it.
-- 2. A webhook may arrive twice, or ten times, and alongside the buyer's own
--    redirect. Settling is one conditional UPDATE on the payment row: whoever
--    flips it to 'succeeded' grants the goods, in the same transaction, and
--    everyone after that finds nothing to do.
-- 3. Money has a currency. 25 USD and 25 UGX are not the same payment.

create table payments (
  id              text primary key,
  org_id          text not null references orgs(id) on delete restrict,
  user_id         text references users(id),
  provider        text not null check (provider in ('flutterwave', 'manual')),
  reference       text not null unique,             -- ours, given to the provider
  provider_ref    text,                             -- theirs, once known
  sku             text not null,
  amount_minor    bigint not null check (amount_minor > 0),
  currency        text not null,
  status          text not null default 'pending'
                    check (status in ('pending', 'succeeded', 'failed')),
  credits_granted integer,
  note            text,                             -- why it failed, or needs a human
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  settled_at      timestamptz
);
-- One provider transaction settles one payment.
create unique index payments_provider_ref_idx on payments (provider, provider_ref);
create index payments_org_idx on payments (org_id, created_at desc);

-- One row per organisation. The limits are copied at purchase, so a later
-- change to the packaging does not re-grade an account that has already paid.
-- There is no auto-renewal: mobile money is approved by hand each time, so a
-- plan is a month bought in advance and simply runs out.
create table subscriptions (
  org_id             text primary key references orgs(id) on delete cascade,
  plan               text not null,
  site_limit         integer,
  user_limit         integer,
  current_period_end timestamptz not null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

alter table credit_ledger add column payment_id text references payments(id);
-- The database's own refusal to credit one payment twice.
create unique index credit_ledger_payment_idx on credit_ledger (payment_id);
