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
  follower_count integer not null default 0,
  following_count integer not null default 0,
  is_verified    boolean not null default false,  -- the checkmark; only an admin can change this
  is_admin       boolean not null default false,  -- only an existing admin (or the database owner) can change this
  banned         boolean not null default false,  -- suspended by an admin; details are in account_bans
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
  type       text not null check (type in ('description', 'friends', 'socials', 'text', 'announcement', 'gallery', 'embed', 'buttons', 'project', 'videos')),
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

-- A conversation is either "direct" (exactly two people) or a "group" (2 to 30 people).
-- Who is in it, and what each person has read or deleted, lives in conversation_members.
create table if not exists public.conversations (
  id              uuid primary key default gen_random_uuid(),
  kind            text not null default 'direct' check (kind in ('direct', 'group')),
  name            text not null default '' check (char_length(name) <= 60),
  direct_key      text unique,  -- "smaller-id:larger-id" for direct chats, so a pair can only have one
  created_by      uuid references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  check (
    (kind = 'direct' and direct_key is not null and name = '')
    or (kind = 'group' and direct_key is null and char_length(btrim(name)) > 0))
);

create table if not exists public.conversation_members (
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  role            text not null default 'member' check (role in ('admin', 'member')),
  joined_at       timestamptz not null default now(),
  -- Messages older than this are not shown to this person: set when they join, or delete the chat.
  visible_from    timestamptz not null default now(),
  last_read_at    timestamptz not null default now(),
  hidden          boolean not null default false,  -- "deleted" from their own list; a new message brings it back
  primary key (conversation_id, user_id)
);
create index if not exists conversation_members_user_idx on public.conversation_members (user_id);

create table if not exists public.messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  sender_id       uuid not null references public.profiles (id) on delete cascade,
  kind            text not null default 'text' check (kind in ('text', 'system')),  -- system: "Sam added Priya"
  body            text not null default '' check (char_length(body) <= 4000),
  attachment_path text,
  attachment_name text check (char_length(attachment_name) <= 200),
  attachment_type text check (char_length(attachment_type) <= 120),
  created_at      timestamptz not null default now(),
  check (char_length(btrim(body)) > 0 or attachment_path is not null)
);
create index if not exists messages_conversation_idx on public.messages (conversation_id, created_at desc);

create table if not exists public.notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  actor_id   uuid not null references public.profiles (id) on delete cascade,
  type       text not null check (type in ('friend_request', 'friend_accept', 'message', 'wave', 'follow', 'group_add', 'video_like', 'video_comment', 'verified', 'video_removed')),
  entity_id  uuid,
  created_at timestamptz not null default now(),
  read_at    timestamptz
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);

create table if not exists public.activity (
  id         uuid primary key default gen_random_uuid(),
  actor_id   uuid not null references public.profiles (id) on delete cascade,
  type       text not null check (type in ('joined', 'updated_profile', 'added_widget', 'new_friend', 'new_video')),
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

-- One-way "follow". Following someone shows you their videos; it gives no access to anything private.
create table if not exists public.follows (
  follower_id uuid not null references public.profiles (id) on delete cascade,
  followee_id uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (follower_id, followee_id),
  check (follower_id <> followee_id)
);
create index if not exists follows_followee_idx on public.follows (followee_id, created_at desc);

-- Short videos (the files are in the "videos" Storage bucket).
create table if not exists public.videos (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null references public.profiles (id) on delete cascade,
  caption          text not null default '' check (char_length(caption) <= 500),
  video_path       text not null unique,
  thumb_path       text,
  mime_type        text not null check (mime_type in ('video/mp4', 'video/webm', 'video/quicktime')),
  size_bytes       bigint not null check (size_bytes > 0 and size_bytes <= 52428800),
  duration_seconds numeric(7, 2) not null check (duration_seconds > 0 and duration_seconds <= 180),
  like_count       integer not null default 0,
  comment_count    integer not null default 0,
  created_at       timestamptz not null default now()
);
create index if not exists videos_created_idx on public.videos (created_at desc);
create index if not exists videos_owner_idx on public.videos (owner_id, created_at desc);

create table if not exists public.video_likes (
  video_id   uuid not null references public.videos (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (video_id, user_id)
);
create index if not exists video_likes_user_idx on public.video_likes (user_id);

create table if not exists public.video_comments (
  id         uuid primary key default gen_random_uuid(),
  video_id   uuid not null references public.videos (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  body       text not null check (char_length(btrim(body)) between 1 and 500),
  created_at timestamptz not null default now()
);
create index if not exists video_comments_video_idx on public.video_comments (video_id, created_at);

-- ---------------------------------------------------------------------------
-- Moderation: bans, reports, a log of what admins did, and a notice banner
-- ---------------------------------------------------------------------------
create table if not exists public.account_bans (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  reason     text not null default '' check (char_length(reason) <= 300),
  banned_by  uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.reports (
  id          uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  target_id   uuid not null references public.profiles (id) on delete cascade,  -- the person (or the owner of the video)
  video_id    uuid references public.videos (id) on delete set null,
  reason      text not null check (reason in ('spam', 'harassment', 'inappropriate', 'impersonation', 'other')),
  details     text not null default '' check (char_length(details) <= 500),
  status      text not null default 'open' check (status in ('open', 'resolved', 'dismissed')),
  handled_by  uuid references public.profiles (id) on delete set null,
  handled_at  timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists reports_status_idx on public.reports (status, created_at desc);
create index if not exists reports_target_idx on public.reports (target_id);

create table if not exists public.admin_log (
  id         uuid primary key default gen_random_uuid(),
  admin_id   uuid references public.profiles (id) on delete set null,
  action     text not null check (char_length(action) <= 60),
  target_id  uuid references public.profiles (id) on delete set null,
  detail     text not null default '' check (char_length(detail) <= 400),
  created_at timestamptz not null default now()
);
create index if not exists admin_log_created_idx on public.admin_log (created_at desc);

-- One row (id is always true): the banner admins can show at the top of the app.
create table if not exists public.site_notice (
  id         boolean primary key default true check (id),
  body       text not null default '' check (char_length(body) <= 300),
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.site_notice (id, body) values (true, '') on conflict do nothing;
