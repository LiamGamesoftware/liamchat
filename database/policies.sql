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

create or replace function private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.is_admin and not p.banned from public.profiles p where p.id = auth.uid()), false);
$$;

-- False for a suspended account. Used to stop it from posting, messaging, following and so on.
create or replace function private.active_user() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and not coalesce((select p.banned from public.profiles p where p.id = auth.uid()), true);
$$;

create or replace function private.require_active() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Please log in first.'; end if;
  if not private.active_user() then raise exception 'Your account has been suspended.'; end if;
end $$;

create or replace function private.require_admin() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'Admins only.'; end if;
end $$;

create or replace function private.log_admin(action text, target uuid, detail text) returns void
language sql security definer set search_path = '' as $$
  insert into public.admin_log (admin_id, action, target_id, detail) values (auth.uid(), action, target, coalesce(detail, ''));
$$;

-- Also stops the login itself (Supabase's own "banned_until"), and signs the person out everywhere.
create or replace function private.set_auth_ban(target uuid, banned_now boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'banned_until') then
    execute 'update auth.users set banned_until = $1 where id = $2'
      using (case when banned_now then 'infinity'::timestamptz else null end), target;
  end if;
  if banned_now then
    begin
      execute 'delete from auth.sessions where user_id = $1' using target;
    exception when others then null;  -- older projects keep sessions elsewhere; the app-level block still applies
    end;
  end if;
end $$;

-- A suspended account's profile is hidden from everyone but admins (and the person themselves).
create or replace function private.can_view_profile(owner uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select owner = auth.uid()
      or private.is_admin()
      or exists (select 1 from public.profiles p
                 where p.id = owner and not p.banned and (p.visibility = 'public' or private.are_friends(auth.uid(), owner)));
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

create or replace function private.is_member(conversation uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.conversation_members m where m.conversation_id = conversation and m.user_id = auth.uid());
$$;

-- Members only see messages from the moment they joined (or last deleted the chat).
create or replace function private.can_read_message(conversation uuid, sent_at timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.conversation_members m
                 where m.conversation_id = conversation and m.user_id = auth.uid() and sent_at >= m.visible_from);
$$;

-- Members of a group can always post. In a direct chat the other person's "who can message me" rule applies.
create or replace function private.may_post(conversation uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.conversations c
    join public.conversation_members me on me.conversation_id = c.id and me.user_id = auth.uid()
    where c.id = conversation
      and (c.kind = 'group' or exists (
        select 1 from public.conversation_members o
        where o.conversation_id = c.id and o.user_id <> auth.uid() and private.can_message(o.user_id))));
$$;

create or replace function private.can_view_video(video uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.videos v where v.id = video and private.can_view_profile(v.owner_id));
$$;

create or replace function private.owns_video(video uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.videos v where v.id = video and v.owner_id = auth.uid());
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
  -- Repeats collapse into the one unread notification: a chat shows once, and so does
  -- the same person following, liking or commenting on the same thing again.
  if kind in ('message', 'follow', 'video_like', 'video_comment', 'verified') then
    update public.notifications n set created_at = now(), actor_id = actor
    where n.user_id = recipient and n.type = kind and n.read_at is null
      and n.entity_id is not distinct from entity
      and (kind = 'message' or n.actor_id = actor);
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
declare member uuid;
begin
  update public.conversations c set last_message_at = new.created_at where c.id = new.conversation_id;
  -- A new message brings a deleted chat back for everyone who had removed it from their list.
  update public.conversation_members m set hidden = false where m.conversation_id = new.conversation_id and m.hidden;
  if new.kind = 'text' then
    update public.conversation_members m set last_read_at = new.created_at
    where m.conversation_id = new.conversation_id and m.user_id = new.sender_id;
    for member in select m.user_id from public.conversation_members m
                  where m.conversation_id = new.conversation_id and m.user_id <> new.sender_id loop
      perform private.notify(member, new.sender_id, 'message', new.conversation_id);
    end loop;
  end if;
  return null;
end $$;
drop trigger if exists portfolio_new_message on public.messages;
create trigger portfolio_new_message after insert on public.messages for each row execute function private.on_new_message();

-- When someone leaves (or their account is deleted): a direct chat ends, an empty group goes,
-- and a group that has lost its last admin hands the role to whoever has been in it longest.
create or replace function private.on_member_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare chat_kind text;
begin
  select c.kind into chat_kind from public.conversations c where c.id = old.conversation_id;
  if not found then return null; end if;  -- the whole conversation is being deleted
  if chat_kind = 'direct' then
    delete from public.conversations c where c.id = old.conversation_id;
  elsif not exists (select 1 from public.conversation_members m where m.conversation_id = old.conversation_id) then
    delete from public.conversations c where c.id = old.conversation_id;
  elsif not exists (select 1 from public.conversation_members m where m.conversation_id = old.conversation_id and m.role = 'admin') then
    update public.conversation_members m set role = 'admin'
    where m.conversation_id = old.conversation_id
      and m.user_id = (select x.user_id from public.conversation_members x
                       where x.conversation_id = old.conversation_id order by x.joined_at, x.user_id limit 1);
  end if;
  return null;
end $$;
drop trigger if exists portfolio_member_removed on public.conversation_members;
create trigger portfolio_member_removed after delete on public.conversation_members
  for each row execute function private.on_member_removed();

-- Follower counts
create or replace function private.on_follow_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    update public.profiles p set follower_count = p.follower_count + 1 where p.id = new.followee_id;
    update public.profiles p set following_count = p.following_count + 1 where p.id = new.follower_id;
  else
    update public.profiles p set follower_count = greatest(p.follower_count - 1, 0) where p.id = old.followee_id;
    update public.profiles p set following_count = greatest(p.following_count - 1, 0) where p.id = old.follower_id;
  end if;
  return null;
end $$;
drop trigger if exists portfolio_follow_change on public.follows;
create trigger portfolio_follow_change after insert or delete on public.follows
  for each row execute function private.on_follow_change();

-- Video counters, and telling friends/followers about a new video
create or replace function private.on_like_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    update public.videos v set like_count = v.like_count + 1 where v.id = new.video_id;
  else
    update public.videos v set like_count = greatest(v.like_count - 1, 0) where v.id = old.video_id;
  end if;
  return null;
end $$;
drop trigger if exists portfolio_like_change on public.video_likes;
create trigger portfolio_like_change after insert or delete on public.video_likes
  for each row execute function private.on_like_change();

create or replace function private.on_comment_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare owner uuid;
begin
  if tg_op = 'INSERT' then
    update public.videos v set comment_count = v.comment_count + 1 where v.id = new.video_id returning v.owner_id into owner;
    perform private.notify(owner, new.user_id, 'video_comment', new.video_id);
  else
    update public.videos v set comment_count = greatest(v.comment_count - 1, 0) where v.id = old.video_id;
  end if;
  return null;
end $$;
drop trigger if exists portfolio_comment_change on public.video_comments;
create trigger portfolio_comment_change after insert or delete on public.video_comments
  for each row execute function private.on_comment_change();

create or replace function private.on_new_video() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.activity a where a.actor_id = new.owner_id and a.type = 'new_video' and a.created_at > now() - interval '6 hours') then
    perform private.log_activity(new.owner_id, 'new_video');
  end if;
  return null;
end $$;
drop trigger if exists portfolio_new_video on public.videos;
create trigger portfolio_new_video after insert on public.videos for each row execute function private.on_new_video();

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
  perform private.require_active();
  select * into them from public.profiles p where p.id = target;
  if them.id is null or target = me or them.banned then raise exception 'You cannot add that person.'; end if;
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
  perform private.require_active();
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
  perform private.require_active();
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
  where (f.user_a = owner or f.user_b = owner) and private.can_view_friends(owner) and not p.banned
  order by p.display_name;
$$;

create or replace function public.mutual_friends(other uuid) returns setof public.profiles
language sql stable security definer set search_path = '' as $$
  select p.* from public.profiles p
  where private.can_view_friends(other) and other <> auth.uid() and not p.banned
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
  where auth.uid() is not null and p.id <> auth.uid() and p.discoverable and not p.banned
    and not private.are_friends(auth.uid(), p.id)
    and not exists (select 1 from public.friend_requests r
                    where (r.sender_id = auth.uid() and r.receiver_id = p.id) or (r.receiver_id = auth.uid() and r.sender_id = p.id))
  group by p.id
  order by count(m.id) desc, p.friend_count desc, p.created_at desc
  limit least(greatest(max_rows, 1), 24);
$$;

-- ---- Following (one-way; gives no access to anything private)
create or replace function public.follow(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  them public.profiles;
begin
  perform private.require_active();
  select * into them from public.profiles p where p.id = target;
  if them.id is null or target = me or them.banned then raise exception 'You cannot follow that person.'; end if;
  if them.visibility <> 'public' and not private.are_friends(me, target) then
    raise exception '% shares with friends only. Send a friend request instead.', them.display_name;
  end if;
  insert into public.follows (follower_id, followee_id) values (me, target) on conflict do nothing;
  if found then perform private.notify(target, me, 'follow', null); end if;
end $$;

create or replace function public.unfollow(target uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.follows f where f.follower_id = auth.uid() and f.followee_id = target;
$$;

create or replace function public.followers_of(owner uuid) returns setof public.profiles
language sql stable security definer set search_path = '' as $$
  select p.* from public.follows f join public.profiles p on p.id = f.follower_id
  where f.followee_id = owner and private.can_view_friends(owner) and not p.banned
  order by f.created_at desc;
$$;

create or replace function public.following_of(owner uuid) returns setof public.profiles
language sql stable security definer set search_path = '' as $$
  select p.* from public.follows f join public.profiles p on p.id = f.followee_id
  where f.follower_id = owner and private.can_view_friends(owner) and not p.banned
  order by f.created_at desc;
$$;

-- ---- Chats: direct and group
create or replace function public.get_or_create_conversation(other uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  key text;
  found_id uuid;
  other_name text;
begin
  perform private.require_active();
  if other is null or other = me or not exists (select 1 from public.profiles p where p.id = other and not p.banned) then
    raise exception 'You cannot message that person.';
  end if;
  key := least(me, other)::text || ':' || greatest(me, other)::text;
  select c.id into found_id from public.conversations c where c.direct_key = key;
  if found_id is null then
    if not private.can_message(other) then
      select p.display_name into other_name from public.profiles p where p.id = other;
      raise exception '% only accepts messages from friends.', coalesce(other_name, 'This person');
    end if;
    insert into public.conversations (kind, direct_key, created_by) values ('direct', key, me)
    on conflict (direct_key) do update set direct_key = excluded.direct_key
    returning id into found_id;
    insert into public.conversation_members (conversation_id, user_id) values (found_id, me), (found_id, other)
    on conflict do nothing;
  end if;
  update public.conversation_members m set hidden = false where m.conversation_id = found_id and m.user_id = me;
  return found_id;
end $$;

create or replace function public.create_group(group_name text, members uuid[]) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  label text := btrim(coalesce(group_name, ''));
  others uuid[];
  other uuid;
  new_id uuid;
  names text;
begin
  perform private.require_active();
  if char_length(label) not between 1 and 60 then raise exception 'Give the group a name (up to 60 characters).'; end if;
  select coalesce(array_agg(distinct m), '{}') into others from unnest(members) as m where m is not null and m <> me;
  if cardinality(others) < 1 then raise exception 'Pick at least one friend.'; end if;
  if cardinality(others) > 29 then raise exception 'A group can have up to 30 people.'; end if;
  foreach other in array others loop
    if not private.are_friends(me, other) or exists (select 1 from public.profiles p where p.id = other and p.banned) then
      raise exception 'You can only add your friends to a group.';
    end if;
  end loop;
  insert into public.conversations (kind, name, created_by) values ('group', label, me) returning id into new_id;
  insert into public.conversation_members (conversation_id, user_id, role) values (new_id, me, 'admin');
  insert into public.conversation_members (conversation_id, user_id) select new_id, o from unnest(others) as o;
  select string_agg(p.display_name, ', ' order by p.display_name) into names from public.profiles p where p.id = any(others);
  insert into public.messages (conversation_id, sender_id, kind, body) values (new_id, me, 'system', 'created the group with ' || names);
  foreach other in array others loop perform private.notify(other, me, 'group_add', new_id); end loop;
  return new_id;
end $$;

create or replace function public.add_group_members(conversation uuid, members uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  fresh uuid[];
  other uuid;
  names text;
begin
  perform private.require_active();
  perform pg_advisory_xact_lock(hashtextextended(conversation::text, 1));
  if not exists (select 1 from public.conversations c where c.id = conversation and c.kind = 'group') or not private.is_member(conversation) then
    raise exception 'Group not found.';
  end if;
  select coalesce(array_agg(distinct m), '{}') into fresh from unnest(members) as m
  where m is not null and not exists (select 1 from public.conversation_members x where x.conversation_id = conversation and x.user_id = m);
  if cardinality(fresh) < 1 then raise exception 'Those people are already in the group.'; end if;
  foreach other in array fresh loop
    if not private.are_friends(me, other) or exists (select 1 from public.profiles p where p.id = other and p.banned) then
      raise exception 'You can only add your friends to a group.';
    end if;
  end loop;
  if (select count(*) from public.conversation_members x where x.conversation_id = conversation) + cardinality(fresh) > 30 then
    raise exception 'A group can have up to 30 people.';
  end if;
  insert into public.conversation_members (conversation_id, user_id) select conversation, o from unnest(fresh) as o;
  select string_agg(p.display_name, ', ' order by p.display_name) into names from public.profiles p where p.id = any(fresh);
  insert into public.messages (conversation_id, sender_id, kind, body) values (conversation, me, 'system', 'added ' || names);
  foreach other in array fresh loop perform private.notify(other, me, 'group_add', conversation); end loop;
end $$;

create or replace function public.remove_group_member(conversation uuid, member uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare name text;
begin
  perform pg_advisory_xact_lock(hashtextextended(conversation::text, 1));
  if not exists (select 1 from public.conversation_members m
                 where m.conversation_id = conversation and m.user_id = auth.uid() and m.role = 'admin')
     or not exists (select 1 from public.conversations c where c.id = conversation and c.kind = 'group') then
    raise exception 'Only a group admin can remove people.';
  end if;
  if member = auth.uid() then raise exception 'Use "Leave group" to leave.'; end if;
  select p.display_name into name from public.profiles p where p.id = member;
  delete from public.conversation_members m where m.conversation_id = conversation and m.user_id = member;
  if not found then raise exception 'That person is not in the group.'; end if;
  insert into public.messages (conversation_id, sender_id, kind, body) values (conversation, auth.uid(), 'system', 'removed ' || coalesce(name, 'a member'));
end $$;

create or replace function public.leave_group(conversation uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(conversation::text, 1));
  if not exists (select 1 from public.conversations c where c.id = conversation and c.kind = 'group') or not private.is_member(conversation) then
    raise exception 'Group not found.';
  end if;
  insert into public.messages (conversation_id, sender_id, kind, body) values (conversation, auth.uid(), 'system', 'left the group');
  delete from public.conversation_members m where m.conversation_id = conversation and m.user_id = auth.uid();
end $$;

create or replace function public.rename_group(conversation uuid, new_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare label text := btrim(coalesce(new_name, ''));
begin
  perform private.require_active();
  if char_length(label) not between 1 and 60 then raise exception 'Give the group a name (up to 60 characters).'; end if;
  if not exists (select 1 from public.conversations c where c.id = conversation and c.kind = 'group') or not private.is_member(conversation) then
    raise exception 'Group not found.';
  end if;
  update public.conversations c set name = label where c.id = conversation;
  insert into public.messages (conversation_id, sender_id, kind, body) values (conversation, auth.uid(), 'system', 'renamed the group to "' || label || '"');
end $$;

-- Deletes the group and every message in it, for everybody.
create or replace function public.delete_group(conversation uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.conversation_members m join public.conversations c on c.id = m.conversation_id
                 where m.conversation_id = conversation and m.user_id = auth.uid() and m.role = 'admin' and c.kind = 'group') then
    raise exception 'Only a group admin can delete the group.';
  end if;
  delete from public.conversations c where c.id = conversation;
end $$;

-- "Delete chat" for a direct conversation: it disappears from your list and your old messages are
-- gone for you. The other person keeps their copy. A new message starts it again, from that point on.
create or replace function public.delete_chat(conversation uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.conversations c where c.id = conversation and c.kind = 'direct') or not private.is_member(conversation) then
    raise exception 'Chat not found. To remove a group, leave it.';
  end if;
  update public.conversation_members m set hidden = true, visible_from = now(), last_read_at = now()
  where m.conversation_id = conversation and m.user_id = auth.uid();
  update public.notifications n set read_at = now()
  where n.user_id = auth.uid() and n.type = 'message' and n.entity_id = conversation and n.read_at is null;
end $$;

-- Runs with the caller's own permissions, so Row Level Security applies.
create or replace function public.my_conversations()
returns table (id uuid, kind text, name text, my_role text, members jsonb, last_message jsonb, unread bigint)
language sql stable security invoker set search_path = '' as $$
  select c.id, c.kind, c.name, me.role,
         (select coalesce(jsonb_agg(to_jsonb(p.*) || jsonb_build_object('role', m.role) order by m.joined_at, p.display_name), '[]'::jsonb)
            from public.conversation_members m join public.profiles p on p.id = m.user_id
           where m.conversation_id = c.id),
         (select to_jsonb(x.*) from public.messages x where x.conversation_id = c.id order by x.created_at desc limit 1),
         (select count(*) from public.messages x
           where x.conversation_id = c.id and x.kind = 'text' and x.sender_id <> auth.uid() and x.created_at > me.last_read_at)
  from public.conversations c
  join public.conversation_members me on me.conversation_id = c.id and me.user_id = auth.uid()
  where not me.hidden
  order by c.last_message_at desc;
$$;

create or replace function public.mark_conversation_read(conversation uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_member(conversation) then raise exception 'Conversation not found.'; end if;
  update public.conversation_members m set last_read_at = now() where m.conversation_id = conversation and m.user_id = auth.uid();
  update public.notifications n set read_at = now()
  where n.user_id = auth.uid() and n.type = 'message' and n.entity_id = conversation and n.read_at is null;
end $$;

-- ---- Videos
create or replace function public.set_video_like(video uuid, liked boolean) returns integer
language plpgsql security definer set search_path = '' as $$
declare owner uuid;
begin
  perform private.require_active();
  if not private.can_view_video(video) then raise exception 'Video not found.'; end if;
  if liked then
    insert into public.video_likes (video_id, user_id) values (video, auth.uid()) on conflict do nothing;
    if found then
      select v.owner_id into owner from public.videos v where v.id = video;
      perform private.notify(owner, auth.uid(), 'video_like', video);
    end if;
  else
    delete from public.video_likes l where l.video_id = video and l.user_id = auth.uid();
  end if;
  return (select v.like_count from public.videos v where v.id = video);
end $$;

-- The home feed: newest first, no algorithm. "following" = you, your friends and people you follow.
-- "discover" = everyone you are allowed to see who has not hidden themselves from discovery.
-- Runs with the caller's own permissions, so profile privacy (Row Level Security) applies.
create or replace function public.video_feed(tab text default 'following', before timestamptz default null, max_rows integer default 8)
returns table (video jsonb, owner jsonb, liked boolean)
language sql stable security invoker set search_path = '' as $$
  select to_jsonb(v.*), to_jsonb(p.*),
         exists (select 1 from public.video_likes l where l.video_id = v.id and l.user_id = auth.uid())
  from public.videos v
  join public.profiles p on p.id = v.owner_id
  where auth.uid() is not null
    and (before is null or v.created_at < before)
    and case when tab = 'discover'
             then (p.discoverable or v.owner_id = auth.uid())
             else (v.owner_id = auth.uid()
                   or private.are_friends(auth.uid(), v.owner_id)
                   or exists (select 1 from public.follows f where f.follower_id = auth.uid() and f.followee_id = v.owner_id))
        end
  order by v.created_at desc
  limit least(greatest(max_rows, 1), 20);
$$;

-- ---- Reporting (anyone) and moderation (admins only; every action is logged)
create or replace function public.report_content(target uuid, reason text, video uuid default null, details text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  perform private.require_active();
  if target = me then raise exception 'You cannot report yourself.'; end if;
  if not private.can_view_profile(target) or not exists (select 1 from public.profiles p where p.id = target) then
    raise exception 'Account not found.';
  end if;
  if video is not null and not exists (select 1 from public.videos v where v.id = video and v.owner_id = target) then
    raise exception 'Video not found.';
  end if;
  if (select count(*) from public.reports r where r.reporter_id = me and r.status = 'open') >= 20 then
    raise exception 'You already have many open reports. Please wait until they are reviewed.';
  end if;
  if exists (select 1 from public.reports r where r.reporter_id = me and r.target_id = target
             and r.video_id is not distinct from video and r.status = 'open') then
    return;
  end if;
  insert into public.reports (reporter_id, target_id, video_id, reason, details)
  values (me, target, video, reason, left(btrim(coalesce(details, '')), 500));
end $$;

create or replace function public.admin_set_verified(target uuid, verified boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin();
  if not exists (select 1 from public.profiles p where p.id = target) then raise exception 'Account not found.'; end if;
  update public.profiles p set is_verified = verified where p.id = target and p.is_verified is distinct from verified;
  if found then
    perform private.log_admin(case when verified then 'verify' else 'unverify' end, target, '');
    if verified then perform private.notify(target, auth.uid(), 'verified', null); end if;
  end if;
end $$;

create or replace function public.admin_ban(target uuid, reason text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare
  them public.profiles;
  why text := left(btrim(coalesce(reason, '')), 300);
begin
  perform private.require_admin();
  select * into them from public.profiles p where p.id = target;
  if them.id is null then raise exception 'Account not found.'; end if;
  if target = auth.uid() then raise exception 'You cannot ban yourself.'; end if;
  if them.is_admin then raise exception 'Admins cannot ban other admins. Remove their admin rights first.'; end if;
  insert into public.account_bans (user_id, reason, banned_by) values (target, why, auth.uid())
  on conflict (user_id) do update set reason = excluded.reason, banned_by = excluded.banned_by, created_at = now();
  update public.profiles p set banned = true where p.id = target;
  perform private.set_auth_ban(target, true);
  update public.reports r set status = 'resolved', handled_by = auth.uid(), handled_at = now()
  where r.target_id = target and r.status = 'open';
  perform private.log_admin('ban', target, why);
end $$;

create or replace function public.admin_unban(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin();
  if not exists (select 1 from public.profiles p where p.id = target) then raise exception 'Account not found.'; end if;
  delete from public.account_bans b where b.user_id = target;
  update public.profiles p set banned = false where p.id = target;
  perform private.set_auth_ban(target, false);
  perform private.log_admin('unban', target, '');
end $$;

create or replace function public.admin_set_admin(target uuid, make_admin boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare them public.profiles;
begin
  perform private.require_admin();
  select * into them from public.profiles p where p.id = target;
  if them.id is null then raise exception 'Account not found.'; end if;
  if make_admin and them.banned then raise exception 'Unban this account before making it an admin.'; end if;
  if not make_admin and them.is_admin and (select count(*) from public.profiles p where p.is_admin and not p.banned) <= 1 then
    raise exception 'There must always be at least one admin.';
  end if;
  update public.profiles p set is_admin = make_admin where p.id = target and p.is_admin is distinct from make_admin;
  if found then perform private.log_admin(case when make_admin then 'make_admin' else 'remove_admin' end, target, ''); end if;
end $$;

-- Returns the file paths so the app can delete the files too.
create or replace function public.admin_remove_video(target_video uuid, reason text default '')
returns table (video_path text, thumb_path text)
language plpgsql security definer set search_path = '' as $$
declare v public.videos;
begin
  perform private.require_admin();
  select * into v from public.videos x where x.id = target_video;
  if v.id is null then raise exception 'Video not found.'; end if;
  update public.reports r set status = 'resolved', handled_by = auth.uid(), handled_at = now()
  where r.video_id = target_video and r.status = 'open';
  delete from public.videos x where x.id = target_video;
  perform private.notify(v.owner_id, auth.uid(), 'video_removed', null);
  perform private.log_admin('remove_video', v.owner_id, left(btrim(coalesce(reason, '')), 300));
  return query select v.video_path, v.thumb_path;
end $$;

create or replace function public.admin_remove_comment(target_comment uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare commenter uuid;
begin
  perform private.require_admin();
  delete from public.video_comments c where c.id = target_comment returning c.user_id into commenter;
  if commenter is null then raise exception 'Comment not found.'; end if;
  perform private.log_admin('remove_comment', commenter, '');
end $$;

create or replace function public.admin_users(search text default '', filter text default 'all', max_rows integer default 30)
returns table (profile jsonb, ban jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return query
    select to_jsonb(p.*), (select to_jsonb(b.*) from public.account_bans b where b.user_id = p.id)
    from public.profiles p
    where (btrim(coalesce(search, '')) = '' or strpos(lower(p.username), lower(btrim(search))) > 0 or strpos(lower(p.display_name), lower(btrim(search))) > 0)
      and case filter when 'banned' then p.banned when 'verified' then p.is_verified when 'admins' then p.is_admin else true end
    order by p.created_at desc
    limit least(greatest(max_rows, 1), 100);
end $$;

create or replace function public.admin_reports(report_status text default 'open', max_rows integer default 50)
returns table (report jsonb, reporter jsonb, target jsonb, video jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return query
    select to_jsonb(r.*), to_jsonb(a.*), to_jsonb(t.*), (select to_jsonb(v.*) from public.videos v where v.id = r.video_id)
    from public.reports r
    join public.profiles a on a.id = r.reporter_id
    join public.profiles t on t.id = r.target_id
    where r.status = report_status
    order by r.created_at desc
    limit least(greatest(max_rows, 1), 100);
end $$;

create or replace function public.admin_resolve_report(report_id uuid, new_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare who uuid;
begin
  perform private.require_admin();
  if new_status not in ('resolved', 'dismissed', 'open') then raise exception 'Unknown status.'; end if;
  update public.reports r set status = new_status,
         handled_by = case when new_status = 'open' then null else auth.uid() end,
         handled_at = case when new_status = 'open' then null else now() end
  where r.id = report_id returning r.target_id into who;
  if who is null then raise exception 'Report not found.'; end if;
  perform private.log_admin('report_' || new_status, who, '');
end $$;

create or replace function public.admin_set_notice(new_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare text_now text := left(btrim(coalesce(new_body, '')), 300);
begin
  perform private.require_admin();
  update public.site_notice n set body = text_now, updated_by = auth.uid(), updated_at = now();
  perform private.log_admin(case when text_now = '' then 'clear_notice' else 'set_notice' end, null, text_now);
end $$;

create or replace function public.admin_activity(max_rows integer default 50)
returns table (entry jsonb, admin jsonb, target jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return query
    select to_jsonb(l.*), (select to_jsonb(a.*) from public.profiles a where a.id = l.admin_id),
           (select to_jsonb(t.*) from public.profiles t where t.id = l.target_id)
    from public.admin_log l order by l.created_at desc limit least(greatest(max_rows, 1), 200);
end $$;

create or replace function public.admin_stats() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return jsonb_build_object(
    'users', (select count(*) from public.profiles),
    'banned', (select count(*) from public.profiles p where p.banned),
    'verified', (select count(*) from public.profiles p where p.is_verified),
    'admins', (select count(*) from public.profiles p where p.is_admin),
    'videos', (select count(*) from public.videos),
    'open_reports', (select count(*) from public.reports r where r.status = 'open'));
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
alter table public.conversation_members enable row level security;
alter table public.follows           enable row level security;
alter table public.videos            enable row level security;
alter table public.video_likes       enable row level security;
alter table public.video_comments    enable row level security;
alter table public.notifications      enable row level security;
alter table public.activity           enable row level security;
alter table public.media              enable row level security;
alter table public.account_bans      enable row level security;
alter table public.reports           enable row level security;
alter table public.admin_log         enable row level security;
alter table public.site_notice       enable row level security;

-- Basic identity (name, username, picture) is visible to anyone who is signed in.
drop policy if exists "profiles: signed-in read" on public.profiles;
create policy "profiles: signed-in read" on public.profiles for select to authenticated
  using (not banned or id = (select auth.uid()) or (select private.is_admin()));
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

-- Private messages: members of the chat only, and only from the moment they joined.
drop policy if exists "conversations: members read" on public.conversations;
create policy "conversations: members read" on public.conversations for select to authenticated
  using (private.is_member(id));
drop policy if exists "members: read in my chats" on public.conversation_members;
create policy "members: read in my chats" on public.conversation_members for select to authenticated
  using (private.is_member(conversation_id));
drop policy if exists "messages: members read" on public.messages;
create policy "messages: members read" on public.messages for select to authenticated
  using (private.can_read_message(conversation_id, created_at));
drop policy if exists "messages: members send" on public.messages;
create policy "messages: members send" on public.messages for insert to authenticated
  with check (
    sender_id = (select auth.uid())
    and kind = 'text'
    and private.may_post(conversation_id)
    and (attachment_path is null or attachment_path like conversation_id::text || '/' || (select auth.uid())::text || '/%'));
drop policy if exists "messages: delete own" on public.messages;
create policy "messages: delete own" on public.messages for delete to authenticated
  using (sender_id = (select auth.uid()) and kind = 'text' and private.can_read_message(conversation_id, created_at));

-- Suspended accounts cannot change anything. These "restrictive" rules are checked IN ADDITION to
-- the ordinary rules, so they cannot be bypassed by a missing check somewhere else.
do $$
declare t text;
begin
  foreach t in array array['profiles', 'profile_details', 'user_settings', 'profile_widgets', 'social_links',
                           'messages', 'media', 'videos', 'video_comments'] loop
    execute format('drop policy if exists "active only: insert" on public.%I', t);
    execute format('create policy "active only: insert" on public.%I as restrictive for insert to authenticated with check ((select private.active_user()))', t);
    execute format('drop policy if exists "active only: update" on public.%I', t);
    execute format('create policy "active only: update" on public.%I as restrictive for update to authenticated using ((select private.active_user())) with check ((select private.active_user()))', t);
    execute format('drop policy if exists "active only: delete" on public.%I', t);
    execute format('create policy "active only: delete" on public.%I as restrictive for delete to authenticated using ((select private.active_user()))', t);
  end loop;
end $$;

-- Moderation records: admins read them; ordinary people only see their own ban note and their own reports.
drop policy if exists "bans: own or admin" on public.account_bans;
create policy "bans: own or admin" on public.account_bans for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_admin()));
drop policy if exists "reports: own or admin" on public.reports;
create policy "reports: own or admin" on public.reports for select to authenticated
  using (reporter_id = (select auth.uid()) or (select private.is_admin()));
drop policy if exists "admin log: admins" on public.admin_log;
create policy "admin log: admins" on public.admin_log for select to authenticated using ((select private.is_admin()));
drop policy if exists "notice: signed-in read" on public.site_notice;
create policy "notice: signed-in read" on public.site_notice for select to authenticated using (true);

-- Following: you can see who you follow. Everything else goes through functions.
drop policy if exists "follows: read mine" on public.follows;
create policy "follows: read mine" on public.follows for select to authenticated using (follower_id = (select auth.uid()));

-- Videos are visible to anyone who may see the owner's profile.
drop policy if exists "videos: read if visible" on public.videos;
create policy "videos: read if visible" on public.videos for select to authenticated using (private.can_view_profile(owner_id));
drop policy if exists "videos: add own" on public.videos;
create policy "videos: add own" on public.videos for insert to authenticated
  with check (owner_id = (select auth.uid())
    and video_path like (select auth.uid())::text || '/%'
    and (thumb_path is null or thumb_path like (select auth.uid())::text || '/%'));
drop policy if exists "videos: remove own" on public.videos;
create policy "videos: remove own" on public.videos for delete to authenticated using (owner_id = (select auth.uid()));

drop policy if exists "likes: read own" on public.video_likes;
create policy "likes: read own" on public.video_likes for select to authenticated using (user_id = (select auth.uid()));

drop policy if exists "comments: read if video visible" on public.video_comments;
create policy "comments: read if video visible" on public.video_comments for select to authenticated using (private.can_view_video(video_id));
drop policy if exists "comments: add own" on public.video_comments;
create policy "comments: add own" on public.video_comments for insert to authenticated
  with check (user_id = (select auth.uid()) and private.can_view_video(video_id));
drop policy if exists "comments: remove own or on my video" on public.video_comments;
create policy "comments: remove own or on my video" on public.video_comments for delete to authenticated
  using (user_id = (select auth.uid()) or private.owns_video(video_id));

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
  public.friend_requests, public.friendships, public.conversations, public.conversation_members, public.messages,
  public.notifications, public.activity, public.media, public.follows, public.videos, public.video_likes, public.video_comments,
  public.account_bans, public.reports, public.admin_log, public.site_notice
  from anon, authenticated;

grant select on public.profiles, public.profile_details, public.user_settings, public.profile_widgets, public.social_links,
  public.friend_requests, public.friendships, public.conversations, public.conversation_members, public.messages,
  public.notifications, public.activity, public.media, public.follows, public.videos, public.video_likes, public.video_comments,
  public.account_bans, public.reports, public.admin_log, public.site_notice
  to authenticated;

grant update (username, display_name, avatar_url, visibility, allow_requests, allow_messages, show_friends, discoverable)
  on public.profiles to authenticated;
grant update (bio, theme) on public.profile_details to authenticated;
grant update (notify_friend_requests, notify_accepts, notify_messages, notify_other) on public.user_settings to authenticated;
grant insert, update, delete on public.profile_widgets, public.social_links to authenticated;
grant insert (conversation_id, sender_id, body, attachment_path, attachment_name, attachment_type), delete on public.messages to authenticated;
grant update (read_at), delete on public.notifications to authenticated;
grant insert, delete on public.media to authenticated;
grant insert (owner_id, caption, video_path, thumb_path, mime_type, size_bytes, duration_seconds), delete on public.videos to authenticated;
grant insert (video_id, user_id, body), delete on public.video_comments to authenticated;

grant all on public.profiles, public.profile_details, public.user_settings, public.profile_widgets, public.social_links,
  public.friend_requests, public.friendships, public.conversations, public.conversation_members, public.messages,
  public.notifications, public.activity, public.media, public.follows, public.videos, public.video_likes, public.video_comments,
  public.account_bans, public.reports, public.admin_log, public.site_notice
  to service_role;

revoke all on all functions in schema private from public, anon, authenticated;
grant usage on schema private to authenticated;
grant execute on function private.are_friends(uuid, uuid), private.can_view_profile(uuid), private.can_view_friends(uuid),
  private.can_message(uuid), private.is_member(uuid), private.can_read_message(uuid, timestamptz), private.may_post(uuid),
  private.can_view_video(uuid), private.owns_video(uuid), private.is_admin(), private.active_user() to authenticated;

revoke all on function
  public.username_available(text), public.send_friend_request(uuid), public.respond_friend_request(uuid, boolean),
  public.cancel_friend_request(uuid), public.remove_friend(uuid), public.send_wave(uuid), public.friends_of(uuid),
  public.mutual_friends(uuid), public.suggested_profiles(integer), public.get_or_create_conversation(uuid),
  public.my_conversations(), public.mark_conversation_read(uuid), public.delete_my_account(),
  public.follow(uuid), public.unfollow(uuid), public.followers_of(uuid), public.following_of(uuid),
  public.create_group(text, uuid[]), public.add_group_members(uuid, uuid[]), public.remove_group_member(uuid, uuid),
  public.leave_group(uuid), public.rename_group(uuid, text), public.delete_group(uuid), public.delete_chat(uuid),
  public.set_video_like(uuid, boolean), public.video_feed(text, timestamptz, integer),
  public.report_content(uuid, text, uuid, text), public.admin_set_verified(uuid, boolean), public.admin_ban(uuid, text),
  public.admin_unban(uuid), public.admin_set_admin(uuid, boolean), public.admin_remove_video(uuid, text),
  public.admin_remove_comment(uuid), public.admin_users(text, text, integer), public.admin_reports(text, integer),
  public.admin_resolve_report(uuid, text), public.admin_set_notice(text), public.admin_activity(integer), public.admin_stats()
from public, anon;
grant execute on function
  public.username_available(text), public.send_friend_request(uuid), public.respond_friend_request(uuid, boolean),
  public.cancel_friend_request(uuid), public.remove_friend(uuid), public.send_wave(uuid), public.friends_of(uuid),
  public.mutual_friends(uuid), public.suggested_profiles(integer), public.get_or_create_conversation(uuid),
  public.my_conversations(), public.mark_conversation_read(uuid), public.delete_my_account(),
  public.follow(uuid), public.unfollow(uuid), public.followers_of(uuid), public.following_of(uuid),
  public.create_group(text, uuid[]), public.add_group_members(uuid, uuid[]), public.remove_group_member(uuid, uuid),
  public.leave_group(uuid), public.rename_group(uuid, text), public.delete_group(uuid), public.delete_chat(uuid),
  public.set_video_like(uuid, boolean), public.video_feed(text, timestamptz, integer),
  public.report_content(uuid, text, uuid, text), public.admin_set_verified(uuid, boolean), public.admin_ban(uuid, text),
  public.admin_unban(uuid), public.admin_set_admin(uuid, boolean), public.admin_remove_video(uuid, text),
  public.admin_remove_comment(uuid), public.admin_users(text, text, integer), public.admin_reports(text, integer),
  public.admin_resolve_report(uuid, text), public.admin_set_notice(text), public.admin_activity(integer), public.admin_stats()
to authenticated;
grant execute on function public.username_available(text) to anon;  -- checked on the sign-up form

-- ---------------------------------------------------------------------------
-- Storage
-- ---------------------------------------------------------------------------
-- public-media: profile pictures, backgrounds, galleries. Anyone with the (unguessable) link can view.
-- attachments:  private message files. Only members of that chat can read them.
-- videos:       short videos and their cover pictures. Anyone with the (unguessable) link can watch.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('public-media', 'public-media', true, 5242880, array['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  ('attachments', 'attachments', false, 10485760, null),
  ('videos', 'videos', true, 52428800, array['video/mp4', 'video/webm', 'video/quicktime', 'image/jpeg'])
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
drop policy if exists "portfolio attachments: participants upload" on storage.objects;
drop policy if exists "portfolio attachments: members read" on storage.objects;
create policy "portfolio attachments: members read" on storage.objects for select to authenticated
  using (bucket_id = 'attachments' and exists (
    select 1 from public.conversation_members m
    where m.conversation_id::text = (storage.foldername(objects.name))[1] and m.user_id = (select auth.uid())));
drop policy if exists "portfolio attachments: members upload" on storage.objects;
create policy "portfolio attachments: members upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'attachments' and (storage.foldername(name))[2] = (select auth.uid())::text and exists (
    select 1 from public.conversation_members m
    where m.conversation_id::text = (storage.foldername(objects.name))[1] and m.user_id = (select auth.uid())));
drop policy if exists "portfolio attachments: delete own" on storage.objects;
create policy "portfolio attachments: delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'attachments' and (storage.foldername(name))[2] = (select auth.uid())::text);

drop policy if exists "portfolio admin: list media" on storage.objects;
create policy "portfolio admin: list media" on storage.objects for select to authenticated
  using (bucket_id in ('videos', 'public-media') and (select private.is_admin()));
drop policy if exists "portfolio admin: delete media" on storage.objects;
create policy "portfolio admin: delete media" on storage.objects for delete to authenticated
  using (bucket_id in ('videos', 'public-media') and (select private.is_admin()));

-- Suspended accounts cannot upload or delete files in this project's buckets.
drop policy if exists "portfolio active only: insert" on storage.objects;
create policy "portfolio active only: insert" on storage.objects as restrictive for insert to authenticated
  with check (bucket_id not in ('public-media', 'attachments', 'videos') or (select private.active_user()));
drop policy if exists "portfolio active only: delete" on storage.objects;
create policy "portfolio active only: delete" on storage.objects as restrictive for delete to authenticated
  using (bucket_id not in ('public-media', 'attachments', 'videos') or (select private.active_user()) or (select private.is_admin()));

drop policy if exists "portfolio videos: list own" on storage.objects;
create policy "portfolio videos: list own" on storage.objects for select to authenticated
  using (bucket_id = 'videos' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "portfolio videos: upload own" on storage.objects;
create policy "portfolio videos: upload own" on storage.objects for insert to authenticated
  with check (bucket_id = 'videos' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "portfolio videos: delete own" on storage.objects;
create policy "portfolio videos: delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'videos' and (storage.foldername(name))[1] = (select auth.uid())::text);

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
