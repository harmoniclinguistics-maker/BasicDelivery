-- BasicDelivery database schema (PostgreSQL 15+; Supabase works as-is).
-- Run once on a new database:  psql "$DATABASE_URL" -f db/schema.sql
-- (or paste it all into Supabase → SQL Editor → Run). Safe to re-run: every statement is "if not exists".

create extension if not exists pgcrypto;

-- Everyone who signs in: customers, the owner and drivers. Accounts are by mobile number (E.164, e.g.
-- +12075550123), verified with a 6-digit code by text message or Telegram. Who is the owner or a driver
-- is decided by OWNER_PHONES / DRIVER_PHONES, not stored here.
create table if not exists users (
  id               uuid primary key default gen_random_uuid(),
  phone            text not null unique,
  name             text not null default '',
  street           text not null default '',
  city             text not null default '',
  zip              text not null default '',
  telegram_chat_id bigint,          -- set when they verify through Telegram: codes and order updates go there
  created_at       timestamptz not null default now(),
  last_login_at    timestamptz
);

create table if not exists sessions (
  token_hash  text primary key,
  user_id     uuid not null references users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index if not exists sessions_user on sessions (user_id);

-- Sign-in codes (hashed). A Telegram sign-in starts with a link (tg_token); the code is made and sent
-- once the person shares their phone number with the bot and it matches the number they typed.
create table if not exists codes (
  id          uuid primary key default gen_random_uuid(),
  phone       text not null,
  channel     text not null check (channel in ('sms', 'telegram', 'log')),
  code_hash   text,
  tg_token    text unique,
  tg_chat_id  bigint,
  attempts    integer not null default 0,
  ip          text not null default '',
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  sent_at     timestamptz,
  used_at     timestamptz
);
create index if not exists codes_phone on codes (phone, created_at desc);
create index if not exists codes_chat on codes (tg_chat_id, created_at desc) where tg_chat_id is not null;

-- Rate limits: codes sent and wrong codes, by phone and network address.
create table if not exists attempts (
  id    bigserial primary key,
  kind  text not null,     -- code | wrong
  key   text not null,     -- phone:+1207… | ip:… | site
  at    timestamptz not null default now()
);
create index if not exists attempts_kind_key_at on attempts (kind, key, at);

-- Settings: one row (src/server/settings.js).
create table if not exists settings (
  id         integer primary key default 1 check (id = 1),
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Uploaded files that aren't product photos: the banner logo.
create table if not exists files (
  key        text primary key,
  mime       text not null,
  data       bytea not null,
  width      integer,
  height     integer,
  updated_at timestamptz not null default now()
);

-- Products. Stock is counted in the product's unit (g, oz, each…). Each price option says how much
-- stock it uses: "1/8 oz" at $35 uses 3.5 g. available + held + sold = everything that came in minus
-- what was taken out.
create table if not exists products (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  category      text not null default '',
  description   text not null default '',
  unit          text not null default 'each',
  prices        jsonb not null default '[]',        -- [{ "label": "1/8 oz", "price": 35, "uses": 3.5 }]
  available     numeric(12,3) not null default 0 check (available >= 0),
  held          numeric(12,3) not null default 0 check (held >= 0),
  sold          numeric(12,3) not null default 0 check (sold >= 0),
  visible       boolean not null default false,     -- new products start hidden
  sort          integer not null default 0,
  photo_version integer not null default 0,         -- 0 = no photo
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists products_category on products (category, sort, name);

-- One photo per product (shrunk in the browser), plus a small copy for the list.
create table if not exists product_photos (
  product_id  uuid primary key references products(id) on delete cascade,
  mime        text not null,
  full_data   bytea not null,
  thumb_data  bytea not null,
  updated_at  timestamptz not null default now()
);

-- Every stock change: who, when, how much and why.
create table if not exists stock_log (
  id          bigserial primary key,
  product_id  uuid not null references products(id) on delete cascade,
  change      numeric(12,3) not null,
  reason      text not null,      -- new stock | count | restock | ordered | released | sold
  note        text not null default '',
  by_name     text not null default '',
  at          timestamptz not null default now()
);
create index if not exists stock_log_product on stock_log (product_id, at desc);

-- One number per order: #1001, #1002…
create sequence if not exists order_number_seq start 1001;

-- status: open | out (on the way) | delivered | cancelled. The window is empty when delivery windows are off.
create table if not exists orders (
  id            uuid primary key default gen_random_uuid(),
  number        integer not null unique default nextval('order_number_seq'),
  customer_id   uuid not null references users(id) on delete restrict,
  status        text not null default 'open' check (status in ('open', 'out', 'delivered', 'cancelled')),
  name          text not null,
  phone         text not null,
  street        text not null,
  city          text not null,
  zip           text not null,
  window_date   date,
  window_start  integer,          -- minutes after midnight, local time
  window_end    integer,
  subtotal      numeric(10,2) not null,
  fee           numeric(10,2) not null default 0,
  total         numeric(10,2) not null,
  note          text not null default '',
  client_id     text unique,      -- made on the phone, so a double tap can't place it twice
  placed_at     timestamptz not null default now(),
  started_at    timestamptz,
  started_by    text not null default '',
  delivered_at  timestamptz,
  delivered_by  text not null default '',
  cancelled_at  timestamptz,
  cancelled_by  text not null default '',
  cancel_reason text not null default ''
);
create index if not exists orders_open on orders (window_date, window_start) where status in ('open', 'out');
create index if not exists orders_customer on orders (customer_id, placed_at desc);

create table if not exists order_items (
  id          bigserial primary key,
  order_id    uuid not null references orders(id) on delete cascade,
  product_id  uuid not null references products(id) on delete restrict,
  name        text not null,                 -- as the customer saw them
  label       text not null,                 -- the price option, e.g. "1/8 oz"
  uses        numeric(12,3) not null,        -- stock used by one of these
  unit        text not null,
  qty         integer not null check (qty > 0),
  price       numeric(10,2) not null,
  line_total  numeric(10,2) not null
);
create index if not exists order_items_order on order_items (order_id);

-- Ask the budtender: every question, answered or not.
-- outcome: answered | too_long | customer_limit | site_limit | off | error
create table if not exists budtender_log (
  id            bigserial primary key,
  customer_id   uuid references users(id) on delete set null,
  question      text not null default '',
  answer        text not null default '',
  outcome       text not null default 'answered',
  model         text not null default '',
  input_tokens  integer not null default 0,
  output_tokens integer not null default 0,
  at            timestamptz not null default now()
);
create index if not exists budtender_log_at on budtender_log (at);
create index if not exists budtender_log_customer on budtender_log (customer_id, at);

-- Values the app keeps for itself (the Telegram connection).
create table if not exists app_secrets (
  key    text primary key,
  value  text not null
);

-- Row-level security on with no policies: the database is only reachable with the server's own
-- connection string, never from the browser (Supabase exposes tables through its public API by default).
alter table users          enable row level security;
alter table sessions       enable row level security;
alter table codes          enable row level security;
alter table attempts       enable row level security;
alter table settings       enable row level security;
alter table files          enable row level security;
alter table products       enable row level security;
alter table product_photos enable row level security;
alter table stock_log      enable row level security;
alter table orders         enable row level security;
alter table order_items    enable row level security;
alter table budtender_log  enable row level security;
alter table app_secrets    enable row level security;
