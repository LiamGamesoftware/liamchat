-- Portfolio: START OVER.
--
-- !!! THIS DELETES EVERYTHING Portfolio has stored: profiles, friends, messages, videos, all of it. !!!
--
-- You only need this if you set up an EARLIER version of Portfolio (before group chats, following and
-- videos) and want to move to this one. The simplest alternative is a brand new Supabase project.
--
-- Steps:  1) run this file   2) run schema.sql   3) run policies.sql
--         4) Authentication > Users: delete the old test users (their profiles were just removed)
--         5) Storage: empty the old buckets if you want the space back (this script cannot remove files)
-- It never touches your Supabase login system, other tables, or other projects.

drop trigger if exists portfolio_new_user on auth.users;

drop policy if exists "portfolio media: list own" on storage.objects;
drop policy if exists "portfolio media: upload own" on storage.objects;
drop policy if exists "portfolio media: delete own" on storage.objects;
drop policy if exists "portfolio attachments: participants read" on storage.objects;
drop policy if exists "portfolio attachments: participants upload" on storage.objects;
drop policy if exists "portfolio attachments: members read" on storage.objects;
drop policy if exists "portfolio attachments: members upload" on storage.objects;
drop policy if exists "portfolio attachments: delete own" on storage.objects;
drop policy if exists "portfolio admin: list media" on storage.objects;
drop policy if exists "portfolio admin: delete media" on storage.objects;
drop policy if exists "portfolio active only: insert" on storage.objects;
drop policy if exists "portfolio active only: delete" on storage.objects;
drop policy if exists "portfolio videos: list own" on storage.objects;
drop policy if exists "portfolio videos: upload own" on storage.objects;
drop policy if exists "portfolio videos: delete own" on storage.objects;

do $$
declare r record;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    for r in select tablename from pg_publication_tables
             where pubname = 'supabase_realtime' and schemaname = 'public' and tablename in ('messages', 'notifications') loop
      execute format('alter publication supabase_realtime drop table public.%I', r.tablename);
    end loop;
  end if;
end $$;

drop table if exists public.site_notice, public.admin_log, public.reports, public.account_bans, public.video_comments, public.video_likes, public.videos, public.follows, public.media,
  public.activity, public.notifications, public.conversation_reads, public.messages, public.conversation_members,
  public.conversations, public.friendships, public.friend_requests, public.social_links, public.profile_widgets,
  public.user_settings, public.profile_details, public.profiles cascade;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure as signature
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname = any (array[
             'username_available', 'send_friend_request', 'respond_friend_request', 'cancel_friend_request',
             'remove_friend', 'send_wave', 'friends_of', 'mutual_friends', 'suggested_profiles',
             'get_or_create_conversation', 'my_conversations', 'mark_conversation_read', 'delete_my_account',
             'follow', 'unfollow', 'followers_of', 'following_of', 'create_group', 'add_group_members',
             'remove_group_member', 'leave_group', 'rename_group', 'delete_group', 'delete_chat',
             'set_video_like', 'video_feed', 'report_content', 'admin_set_verified', 'admin_ban', 'admin_unban',
             'admin_set_admin', 'admin_remove_video', 'admin_remove_comment', 'admin_users', 'admin_reports',
             'admin_resolve_report', 'admin_set_notice', 'admin_activity', 'admin_stats']) loop
    execute 'drop function if exists ' || r.signature || ' cascade';
  end loop;
end $$;

drop schema if exists private cascade;
