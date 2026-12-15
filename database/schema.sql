-- Portfolio: tables.
-- Run this first, then policies.sql, in the Supabase SQL Editor (Dashboard > SQL Editor > New query).
-- "Users" are Supabase's built-in auth.users table; everything else lives in the public schema.
-- Row Level Security is switched on in policies.sql. Tables are not reachable from the app until
-- that file grants access, so nothing is exposed in between.

create table if not exists public.profiles (
  id             uuid primary key references auth.users (id) on delete cascade,
  username       text not null unique check (username ~ '^[a-z0-9_]{3,24}$'),
  display_name   text not null check (char_length(btrim(display_name)) between 1 and 40),
  avatar_url     text not null default '' check (char_length(avatar_url) <= 1000 and (avatar_url = '' or avatar_url ~* '^https?://')),
  visibility     text not null default 'public' check (visibility in ('public', 'friends')),
  allow_requests boolean not null default true,
  allow_messages text not null default 'friends' check (allow_messages in ('everyone', 'friends')),
  show_friends   boolean not null default true,
  discoverable   boolean not null default true,
  friend_count   integer not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- The part of a profile that "friends only" visibility protects.
create table if not exists public.profile_details (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  bio        text not null default '' check (char_length(bio) <= 600),
  theme      jsonb not null default '{}' check (jsonb_typeof(theme) = 'object' and octet_length(theme::text) <= 4000),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_settings (
  user_id                uuid primary key references public.profiles (id) on delete cascade,
  notify_friend_requests boolean not null default true,
  notify_accepts         boolean not null default true,
  notify_messages        boolean not null default true,
  notify_other           boolean not null default true
);

create table if not exists public.profile_widgets (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  type       text not null check (type in ('description', 'friends', 'socials', 'text', 'announcement', 'gallery', 'embed', 'buttons', 'project')),
  size       text not null default 'full' check (size in ('full', 'half')),
  config     jsonb not null default '{}' check (jsonb_typeof(config) = 'object' and octet_length(config::text) <= 20000),
  position   integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists profile_widgets_user_idx on public.profile_widgets (user_id, position);

create table if not exists public.social_links (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  platform   text not null check (platform in ('youtube', 'tiktok', 'instagram', 'x', 'discord', 'spotify', 'twitch', 'reddit', 'github', 'snapchat', 'website')),
  url        text not null check (url ~* '^https?://' and char_length(url) <= 1000),
  label      text not null default '' check (char_length(label) <= 40),
  position   integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists social_links_user_idx on public.social_links (user_id, position);

create table if not exists public.friend_requests (
  id          uuid primary key default gen_random_uuid(),
  sender_id   uuid not null references public.profiles (id) on delete cascade,
  receiver_id uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  check (sender_id <> receiver_id)
);
-- Only one open request between two people, whichever direction it was sent.
create unique index if not exists friend_requests_pair_idx on public.friend_requests (least(sender_id, receiver_id), greatest(sender_id, receiver_id));

-- One row per friendship; the smaller id is always stored first.
create table if not exists public.friendships (
  user_a     uuid not null references public.profiles (id) on delete cascade,
  user_b     uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_a, user_b),
  check (user_a < user_b)
);
create index if not exists friendships_user_b_idx on public.friendships (user_b);

create table if not exists public.conversations (
  id              uuid primary key default gen_random_uuid(),
  user_a          uuid not null references public.profiles (id) on delete cascade,
  user_b          uuid not null references public.profiles (id) on delete cascade,
  created_at      timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  unique (user_a, user_b),
  check (user_a < user_b)
);
create index if not exists conversations_user_b_idx on public.conversations (user_b);

create table if not exists public.messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  sender_id       uuid not null references public.profiles (id) on delete cascade,
  body            text not null default '' check (char_length(body) <= 4000),
  attachment_path text,
  attachment_name text check (char_length(attachment_name) <= 200),
  attachment_type text check (char_length(attachment_type) <= 120),
  created_at      timestamptz not null default now(),
  check (char_length(btrim(body)) > 0 or attachment_path is not null)
);
create index if not exists messages_conversation_idx on public.messages (conversation_id, created_at desc);

create table if not exists public.conversation_reads (
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  last_read_at    timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

create table if not exists public.notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  actor_id   uuid not null references public.profiles (id) on delete cascade,
  type       text not null check (type in ('friend_request', 'friend_accept', 'message', 'wave')),
  entity_id  uuid,
  created_at timestamptz not null default now(),
  read_at    timestamptz
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);

create table if not exists public.activity (
  id         uuid primary key default gen_random_uuid(),
  actor_id   uuid not null references public.profiles (id) on delete cascade,
  type       text not null check (type in ('joined', 'updated_profile', 'added_widget', 'new_friend')),
  created_at timestamptz not null default now()
);
create index if not exists activity_actor_idx on public.activity (actor_id, created_at desc);

-- A record of uploaded profile images (the files themselves are in Supabase Storage).
create table if not exists public.media (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.profiles (id) on delete cascade,
  bucket     text not null,
  path       text not null unique,
  mime_type  text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  name       text not null default '' check (char_length(name) <= 200),
  created_at timestamptz not null default now()
);
create index if not exists media_owner_idx on public.media (owner_id);
