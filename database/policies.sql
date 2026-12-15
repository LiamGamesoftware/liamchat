-- Portfolio: security rules, server-side functions, storage buckets and realtime.
-- Run after schema.sql. Safe to run again after changes.

-- ---------------------------------------------------------------------------
-- Helpers (in a "private" schema that the public API does not expose)
-- ---------------------------------------------------------------------------
create schema if not exists private;

create or replace function private.are_friends(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.friendships f where f.user_a = least(a, b) and f.user_b = greatest(a, b));
$$;

create or replace function private.can_view_profile(owner uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select owner = auth.uid()
      or exists (select 1 from public.profiles p where p.id = owner and p.visibility = 'public')
      or private.are_friends(auth.uid(), owner);
$$;

create or replace function private.can_view_friends(owner uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select owner = auth.uid()
      or (private.can_view_profile(owner) and exists (select 1 from public.profiles p where p.id = owner and p.show_friends));
$$;

create or replace function private.can_message(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select target <> auth.uid() and exists (
    select 1 from public.profiles p
    where p.id = target and (p.allow_messages = 'everyone' or private.are_friends(auth.uid(), target)));
$$;

create or replace function private.is_participant(conversation uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.conversations c where c.id = conversation and auth.uid() in (c.user_a, c.user_b));
$$;

create or replace function private.other_participant(conversation uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select case when c.user_a = auth.uid() then c.user_b else c.user_a end
  from public.conversations c where c.id = conversation and auth.uid() in (c.user_a, c.user_b);
$$;

create or replace function private.notify(recipient uuid, actor uuid, kind text, entity uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare wanted boolean;
begin
  if recipient = actor then return; end if;
  select case kind
           when 'friend_request' then s.notify_friend_requests
           when 'friend_accept' then s.notify_accepts
           when 'message' then s.notify_messages
           else s.notify_other
         end into wanted
  from public.user_settings s where s.user_id = recipient;
  if not coalesce(wanted, false) then return; end if;
  if kind = 'message' then  -- one unread notification per conversation
    update public.notifications n set created_at = now()
    where n.user_id = recipient and n.type = 'message' and n.entity_id = entity and n.read_at is null;
    if found then return; end if;
  end if;
  insert into public.notifications (user_id, actor_id, type, entity_id) values (recipient, actor, kind, entity);
end $$;

create or replace function private.log_activity(actor uuid, kind text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if kind = 'updated_profile' and exists (
    select 1 from public.activity a where a.actor_id = actor and a.type = kind and a.created_at > now() - interval '6 hours')
  then return; end if;
  insert into public.activity (actor_id, type) values (actor, kind);
end $$;

create or replace function private.befriend(a uuid, b uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.friendships (user_a, user_b) values (least(a, b), greatest(a, b)) on conflict do nothing;
  delete from public.friend_requests r
  where (r.sender_id = a and r.receiver_id = b) or (r.sender_id = b and r.receiver_id = a);
end $$;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
create or replace function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  wanted text := lower(coalesce(new.raw_user_meta_data ->> 'username', ''));
  chosen text;
  shown  text := left(btrim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), 40);
begin
  if wanted ~ '^[a-z0-9_]{3,24}$' and not exists (select 1 from public.profiles p where p.username = wanted) then
    chosen := wanted;
  else
    chosen := 'user_' || substr(replace(new.id::text, '-', ''), 1, 16);
  end if;
  if shown = '' then shown := chosen; end if;

  insert into public.profiles (id, username, display_name) values (new.id, chosen, shown);
  insert into public.profile_details (user_id) values (new.id);
  insert into public.user_settings (user_id) values (new.id);
  insert into public.profile_widgets (user_id, type, config, position) values
    (new.id, 'description', '{"title": "Description"}', 0),
    (new.id, 'friends', '{"title": "Friends"}', 1),
    (new.id, 'socials', '{"title": "Socials", "style": "icons"}', 2);
  perform private.log_activity(new.id, 'joined');
  return new;
end $$;
drop trigger if exists portfolio_new_user on auth.users;
create trigger portfolio_new_user after insert on auth.users for each row execute function private.handle_new_user();

create or replace function private.on_friendship_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    update public.profiles p set friend_count = p.friend_count + 1 where p.id in (new.user_a, new.user_b);
    perform private.log_activity(new.user_a, 'new_friend');
    perform private.log_activity(new.user_b, 'new_friend');
  else
    update public.profiles p set friend_count = greatest(p.friend_count - 1, 0) where p.id in (old.user_a, old.user_b);
  end if;
  return null;
end $$;
drop trigger if exists portfolio_friendship_change on public.friendships;
create trigger portfolio_friendship_change after insert or delete on public.friendships
  for each row execute function private.on_friendship_change();

create or replace function private.on_new_message() returns trigger
language plpgsql security definer set search_path = '' as $$
declare recipient uuid;
begin
  update public.conversations c set last_message_at = new.created_at where c.id = new.conversation_id
  returning case when c.user_a = new.sender_id then c.user_b else c.user_a end into recipient;
  insert into public.conversation_reads (conversation_id, user_id, last_read_at)
  values (new.conversation_id, new.sender_id, new.created_at)
  on conflict (conversation_id, user_id) do update set last_read_at = excluded.last_read_at;
  perform private.notify(recipient, new.sender_id, 'message', new.conversation_id);
  return null;
end $$;
drop trigger if exists portfolio_new_message on public.messages;
create trigger portfolio_new_message after insert on public.messages for each row execute function private.on_new_message();

create or replace function private.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists portfolio_touch_profile on public.profiles;
create trigger portfolio_touch_profile before update on public.profiles for each row execute function private.touch_updated_at();
drop trigger if exists portfolio_touch_details on public.profile_details;
create trigger portfolio_touch_details before update on public.profile_details for each row execute function private.touch_updated_at();

create or replace function private.on_profile_edit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'profiles' then
    perform private.log_activity(new.id, 'updated_profile');
  elsif tg_table_name = 'profile_details' then
    perform private.log_activity(new.user_id, 'updated_profile');
  elsif exists (select 1 from public.profiles p where p.id = new.user_id and p.created_at < now() - interval '1 minute') then
    perform private.log_activity(new.user_id, 'added_widget');
  end if;
  return null;
end $$;
drop trigger if exists portfolio_log_profile on public.profiles;
create trigger portfolio_log_profile after update of username, display_name, avatar_url on public.profiles
  for each row when (old.username is distinct from new.username or old.display_name is distinct from new.display_name or old.avatar_url is distinct from new.avatar_url)
  execute function private.on_profile_edit();
drop trigger if exists portfolio_log_details on public.profile_details;
create trigger portfolio_log_details after update of bio, theme on public.profile_details
  for each row when (old.bio is distinct from new.bio or old.theme is distinct from new.theme)
  execute function private.on_profile_edit();
drop trigger if exists portfolio_log_widget on public.profile_widgets;
create trigger portfolio_log_widget after insert on public.profile_widgets for each row execute function private.on_profile_edit();

-- ---------------------------------------------------------------------------
-- Functions the app calls (RPC). Friendships, requests and conversations can
-- ONLY be changed through these, so the rules cannot be skipped.
-- ---------------------------------------------------------------------------
create or replace function public.username_available(name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.profiles p where p.username = lower(name) and p.id is distinct from auth.uid());
$$;

create or replace function public.send_friend_request(target uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  them public.profiles;
begin
  if me is null then raise exception 'Please log in first.'; end if;
  select * into them from public.profiles p where p.id = target;
  if them.id is null or target = me then raise exception 'You cannot add that person.'; end if;
  -- Two people pressing "Add" at the same moment are handled one after the other.
  perform pg_advisory_xact_lock(hashtextextended(least(me, target)::text || greatest(me, target)::text, 0));
  if private.are_friends(me, target) then return 'friends'; end if;
  if exists (select 1 from public.friend_requests r where r.sender_id = target and r.receiver_id = me) then
    perform private.befriend(me, target);
    perform private.notify(target, me, 'friend_accept', null);
    return 'friends';
  end if;
  if not them.allow_requests then raise exception '% is not accepting friend requests.', them.display_name; end if;
  insert into public.friend_requests (sender_id, receiver_id) values (me, target) on conflict do nothing;
  if found then perform private.notify(target, me, 'friend_request', null); end if;
  return 'requested';
end $$;

create or replace function public.respond_friend_request(request_id uuid, accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  request public.friend_requests;
begin
  select * into request from public.friend_requests r where r.id = request_id and r.receiver_id = me for update;
  if request.id is null then raise exception 'That request is no longer open.'; end if;
  update public.notifications n set read_at = coalesce(n.read_at, now())
  where n.user_id = me and n.actor_id = request.sender_id and n.type = 'friend_request';
  if accept then
    perform private.befriend(me, request.sender_id);
    perform private.notify(request.sender_id, me, 'friend_accept', null);
  else
    delete from public.friend_requests r where r.id = request.id;
  end if;
end $$;

create or replace function public.cancel_friend_request(request_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare target uuid;
begin
  delete from public.friend_requests r where r.id = request_id and r.sender_id = auth.uid() returning r.receiver_id into target;
  if target is not null then
    delete from public.notifications n
    where n.user_id = target and n.actor_id = auth.uid() and n.type = 'friend_request' and n.read_at is null;
  end if;
end $$;

create or replace function public.remove_friend(other uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.friendships f where f.user_a = least(auth.uid(), other) and f.user_b = greatest(auth.uid(), other);
$$;

create or replace function public.send_wave(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.are_friends(auth.uid(), target) then raise exception 'You can only wave at friends.'; end if;
  if exists (select 1 from public.notifications n where n.user_id = target and n.actor_id = auth.uid() and n.type = 'wave' and n.read_at is null) then
    raise exception 'Your last wave has not been seen yet.';
  end if;
  perform private.notify(target, auth.uid(), 'wave', null);
end $$;

create or replace function public.friends_of(owner uuid) returns setof public.profiles
language sql stable security definer set search_path = '' as $$
  select p.* from public.friendships f
  join public.profiles p on p.id = case when f.user_a = owner then f.user_b else f.user_a end
  where (f.user_a = owner or f.user_b = owner) and private.can_view_friends(owner)
  order by p.display_name;
$$;

create or replace function public.mutual_friends(other uuid) returns setof public.profiles
language sql stable security definer set search_path = '' as $$
  select p.* from public.profiles p
  where private.can_view_friends(other) and other <> auth.uid()
    and private.are_friends(auth.uid(), p.id) and private.are_friends(other, p.id)
  order by p.display_name;
$$;

create or replace function public.suggested_profiles(max_rows integer default 6)
returns table (profile jsonb, mutual_count bigint)
language sql stable security definer set search_path = '' as $$
  with mine as (
    select case when f.user_a = auth.uid() then f.user_b else f.user_a end as id
    from public.friendships f where auth.uid() in (f.user_a, f.user_b))
  select to_jsonb(p.*), count(m.id)
  from public.profiles p
  left join mine m on p.show_friends and private.are_friends(m.id, p.id)
  where auth.uid() is not null and p.id <> auth.uid() and p.discoverable
    and not private.are_friends(auth.uid(), p.id)
    and not exists (select 1 from public.friend_requests r
                    where (r.sender_id = auth.uid() and r.receiver_id = p.id) or (r.receiver_id = auth.uid() and r.sender_id = p.id))
  group by p.id
  order by count(m.id) desc, p.friend_count desc, p.created_at desc
  limit least(greatest(max_rows, 1), 24);
$$;

create or replace function public.get_or_create_conversation(other uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  found_id uuid;
  other_name text;
begin
  if me is null then raise exception 'Please log in first.'; end if;
  select c.id into found_id from public.conversations c where c.user_a = least(me, other) and c.user_b = greatest(me, other);
  if found_id is not null then return found_id; end if;
  if not private.can_message(other) then
    select p.display_name into other_name from public.profiles p where p.id = other;
    raise exception '% only accepts messages from friends.', coalesce(other_name, 'This person');
  end if;
  insert into public.conversations (user_a, user_b) values (least(me, other), greatest(me, other))
  on conflict (user_a, user_b) do update set user_a = excluded.user_a
  returning id into found_id;
  return found_id;
end $$;

-- Runs with the caller's own permissions, so Row Level Security applies.
create or replace function public.my_conversations()
returns table (id uuid, other jsonb, last_message jsonb, unread bigint)
language sql stable security invoker set search_path = '' as $$
  select c.id,
         to_jsonb(p.*),
         (select to_jsonb(m.*) from public.messages m where m.conversation_id = c.id order by m.created_at desc limit 1),
         (select count(*) from public.messages m
           where m.conversation_id = c.id and m.sender_id <> auth.uid()
             and m.created_at > coalesce(r.last_read_at, '-infinity'::timestamptz))
  from public.conversations c
  join public.profiles p on p.id = case when c.user_a = auth.uid() then c.user_b else c.user_a end
  left join public.conversation_reads r on r.conversation_id = c.id and r.user_id = auth.uid()
  where auth.uid() in (c.user_a, c.user_b)
  order by c.last_message_at desc;
$$;

create or replace function public.mark_conversation_read(conversation uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_participant(conversation) then raise exception 'Conversation not found.'; end if;
  insert into public.conversation_reads (conversation_id, user_id, last_read_at) values (conversation, auth.uid(), now())
  on conflict (conversation_id, user_id) do update set last_read_at = now();
  update public.notifications n set read_at = now()
  where n.user_id = auth.uid() and n.type = 'message' and n.entity_id = conversation and n.read_at is null;
end $$;

-- Deletes the login itself; every table row cascades from it. The app removes the files first.
create or replace function public.delete_my_account() returns void
language sql security definer set search_path = '' as $$
  delete from auth.users where id = auth.uid();
$$;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.profiles           enable row level security;
alter table public.profile_details    enable row level security;
alter table public.user_settings      enable row level security;
alter table public.profile_widgets    enable row level security;
alter table public.social_links       enable row level security;
alter table public.friend_requests    enable row level security;
alter table public.friendships        enable row level security;
alter table public.conversations      enable row level security;
alter table public.messages           enable row level security;
alter table public.conversation_reads enable row level security;
alter table public.notifications      enable row level security;
alter table public.activity           enable row level security;
alter table public.media              enable row level security;

-- Basic identity (name, username, picture) is visible to anyone who is signed in.
drop policy if exists "profiles: signed-in read" on public.profiles;
create policy "profiles: signed-in read" on public.profiles for select to authenticated using (true);
drop policy if exists "profiles: edit own" on public.profiles;
create policy "profiles: edit own" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

drop policy if exists "details: read if visible" on public.profile_details;
create policy "details: read if visible" on public.profile_details for select to authenticated using (private.can_view_profile(user_id));
drop policy if exists "details: edit own" on public.profile_details;
create policy "details: edit own" on public.profile_details for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists "settings: read own" on public.user_settings;
create policy "settings: read own" on public.user_settings for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "settings: edit own" on public.user_settings;
create policy "settings: edit own" on public.user_settings for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists "widgets: read if visible" on public.profile_widgets;
create policy "widgets: read if visible" on public.profile_widgets for select to authenticated using (private.can_view_profile(user_id));
drop policy if exists "widgets: add own" on public.profile_widgets;
create policy "widgets: add own" on public.profile_widgets for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists "widgets: edit own" on public.profile_widgets;
create policy "widgets: edit own" on public.profile_widgets for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "widgets: remove own" on public.profile_widgets;
create policy "widgets: remove own" on public.profile_widgets for delete to authenticated using (user_id = (select auth.uid()));

drop policy if exists "links: read if visible" on public.social_links;
create policy "links: read if visible" on public.social_links for select to authenticated using (private.can_view_profile(user_id));
drop policy if exists "links: add own" on public.social_links;
create policy "links: add own" on public.social_links for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists "links: edit own" on public.social_links;
create policy "links: edit own" on public.social_links for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "links: remove own" on public.social_links;
create policy "links: remove own" on public.social_links for delete to authenticated using (user_id = (select auth.uid()));

drop policy if exists "requests: read mine" on public.friend_requests;
create policy "requests: read mine" on public.friend_requests for select to authenticated
  using ((select auth.uid()) in (sender_id, receiver_id));

drop policy if exists "friendships: read mine" on public.friendships;
create policy "friendships: read mine" on public.friendships for select to authenticated
  using ((select auth.uid()) in (user_a, user_b));

-- Private messages: participants only.
drop policy if exists "conversations: participants read" on public.conversations;
create policy "conversations: participants read" on public.conversations for select to authenticated
  using ((select auth.uid()) in (user_a, user_b));
drop policy if exists "messages: participants read" on public.messages;
create policy "messages: participants read" on public.messages for select to authenticated
  using (private.is_participant(conversation_id));
drop policy if exists "messages: participants send" on public.messages;
create policy "messages: participants send" on public.messages for insert to authenticated
  with check (
    sender_id = (select auth.uid())
    and private.is_participant(conversation_id)
    and private.can_message(private.other_participant(conversation_id))
    and (attachment_path is null or attachment_path like conversation_id::text || '/' || (select auth.uid())::text || '/%'));

drop policy if exists "reads: own" on public.conversation_reads;
create policy "reads: own" on public.conversation_reads for select to authenticated using (user_id = (select auth.uid()));

drop policy if exists "notifications: read own" on public.notifications;
create policy "notifications: read own" on public.notifications for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "notifications: mark own" on public.notifications;
create policy "notifications: mark own" on public.notifications for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "notifications: clear own" on public.notifications;
create policy "notifications: clear own" on public.notifications for delete to authenticated using (user_id = (select auth.uid()));

drop policy if exists "activity: mine and friends" on public.activity;
create policy "activity: mine and friends" on public.activity for select to authenticated
  using (actor_id = (select auth.uid()) or private.are_friends((select auth.uid()), actor_id));

drop policy if exists "media: read own" on public.media;
create policy "media: read own" on public.media for select to authenticated using (owner_id = (select auth.uid()));
drop policy if exists "media: add own" on public.media;
create policy "media: add own" on public.media for insert to authenticated
  with check (owner_id = (select auth.uid()) and path like (select auth.uid())::text || '/%');
drop policy if exists "media: remove own" on public.media;
create policy "media: remove own" on public.media for delete to authenticated using (owner_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Data API access. New Supabase projects expose nothing until granted.
-- Column lists stop people from editing counters, owners or timestamps.
-- ---------------------------------------------------------------------------
revoke all on public.profiles, public.profile_details, public.user_settings, public.profile_widgets, public.social_links,
  public.friend_requests, public.friendships, public.conversations, public.messages, public.conversation_reads,
  public.notifications, public.activity, public.media from anon, authenticated;

grant select on public.profiles, public.profile_details, public.user_settings, public.profile_widgets, public.social_links,
  public.friend_requests, public.friendships, public.conversations, public.messages, public.conversation_reads,
  public.notifications, public.activity, public.media to authenticated;

grant update (username, display_name, avatar_url, visibility, allow_requests, allow_messages, show_friends, discoverable)
  on public.profiles to authenticated;
grant update (bio, theme) on public.profile_details to authenticated;
grant update (notify_friend_requests, notify_accepts, notify_messages, notify_other) on public.user_settings to authenticated;
grant insert, update, delete on public.profile_widgets, public.social_links to authenticated;
grant insert (conversation_id, sender_id, body, attachment_path, attachment_name, attachment_type) on public.messages to authenticated;
grant update (read_at), delete on public.notifications to authenticated;
grant insert, delete on public.media to authenticated;

grant all on public.profiles, public.profile_details, public.user_settings, public.profile_widgets, public.social_links,
  public.friend_requests, public.friendships, public.conversations, public.messages, public.conversation_reads,
  public.notifications, public.activity, public.media to service_role;

revoke all on all functions in schema private from public, anon, authenticated;
grant usage on schema private to authenticated;
grant execute on function private.are_friends(uuid, uuid), private.can_view_profile(uuid), private.can_view_friends(uuid),
  private.can_message(uuid), private.is_participant(uuid), private.other_participant(uuid) to authenticated;

revoke all on function
  public.username_available(text), public.send_friend_request(uuid), public.respond_friend_request(uuid, boolean),
  public.cancel_friend_request(uuid), public.remove_friend(uuid), public.send_wave(uuid), public.friends_of(uuid),
  public.mutual_friends(uuid), public.suggested_profiles(integer), public.get_or_create_conversation(uuid),
  public.my_conversations(), public.mark_conversation_read(uuid), public.delete_my_account()
from public, anon;
grant execute on function
  public.username_available(text), public.send_friend_request(uuid), public.respond_friend_request(uuid, boolean),
  public.cancel_friend_request(uuid), public.remove_friend(uuid), public.send_wave(uuid), public.friends_of(uuid),
  public.mutual_friends(uuid), public.suggested_profiles(integer), public.get_or_create_conversation(uuid),
  public.my_conversations(), public.mark_conversation_read(uuid), public.delete_my_account()
to authenticated;
grant execute on function public.username_available(text) to anon;  -- checked on the sign-up form

-- ---------------------------------------------------------------------------
-- Storage
-- ---------------------------------------------------------------------------
-- public-media: profile pictures, backgrounds, galleries. Anyone with the (unguessable) link can view.
-- attachments:  private message files. Only the two participants can read them.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('public-media', 'public-media', true, 5242880, array['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  ('attachments', 'attachments', false, 10485760, null)
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "portfolio media: list own" on storage.objects;
create policy "portfolio media: list own" on storage.objects for select to authenticated
  using (bucket_id = 'public-media' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "portfolio media: upload own" on storage.objects;
create policy "portfolio media: upload own" on storage.objects for insert to authenticated
  with check (bucket_id = 'public-media' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "portfolio media: delete own" on storage.objects;
create policy "portfolio media: delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'public-media' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "portfolio attachments: participants read" on storage.objects;
create policy "portfolio attachments: participants read" on storage.objects for select to authenticated
  using (bucket_id = 'attachments' and exists (
    select 1 from public.conversations c
    where c.id::text = (storage.foldername(objects.name))[1] and (select auth.uid()) in (c.user_a, c.user_b)));
drop policy if exists "portfolio attachments: participants upload" on storage.objects;
create policy "portfolio attachments: participants upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'attachments' and (storage.foldername(name))[2] = (select auth.uid())::text and exists (
    select 1 from public.conversations c
    where c.id::text = (storage.foldername(objects.name))[1] and (select auth.uid()) in (c.user_a, c.user_b)));
drop policy if exists "portfolio attachments: delete own" on storage.objects;
create policy "portfolio attachments: delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'attachments' and (storage.foldername(name))[2] = (select auth.uid())::text);

-- ---------------------------------------------------------------------------
-- Realtime (live messages and notifications; Row Level Security still applies)
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['messages', 'notifications'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;
