/*
 * Real backend: Supabase Auth, Postgres (with Row Level Security), Storage and Realtime.
 * Every permission is enforced by database/policies.sql; checks in the page are only for friendliness.
 */
(function () {
  'use strict';
  const PF = window.PF;

  const LIB_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/dist/umd/supabase.js';
  const LIB_HASH = 'sha384-A97u3Qnt9GZHURO9YJZRe7VQgGUeFzcv6I1oIGnUTxQrCxnpQMwR0/G8F2zt9abZ';
  const PUBLIC_BUCKET = 'public-media';
  const PRIVATE_BUCKET = 'attachments';

  function loadLibrary() {
    if (window.supabase) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = PF.h('script', { src: LIB_URL, integrity: LIB_HASH, crossorigin: 'anonymous' });
      script.onload = resolve;
      script.onerror = () => reject(new Error('Could not load the Supabase library. Check your connection and reload.'));
      document.head.append(script);
    });
  }

  const toProfile = (row) => row && ({
    id: row.id, username: row.username, displayName: row.display_name, avatarUrl: row.avatar_url || '',
    visibility: row.visibility, allowRequests: row.allow_requests, allowMessages: row.allow_messages,
    showFriends: row.show_friends, discoverable: row.discoverable, friendCount: row.friend_count, createdAt: row.created_at,
  });

  const PROFILE_COLUMNS = {
    username: 'username', displayName: 'display_name', avatarUrl: 'avatar_url', visibility: 'visibility',
    allowRequests: 'allow_requests', allowMessages: 'allow_messages', showFriends: 'show_friends', discoverable: 'discoverable',
  };
  const SETTING_COLUMNS = { friendRequests: 'notify_friend_requests', accepts: 'notify_accepts', messages: 'notify_messages', other: 'notify_other' };

  const toColumns = (patch, columns) => Object.fromEntries(Object.entries(patch).filter(([k]) => columns[k]).map(([k, v]) => [columns[k], v]));

  const FRIENDLY = [
    [/duplicate key.*username|profiles_username_key/i, 'That username is taken.'],
    [/invalid login credentials/i, 'Wrong email or password.'],
    [/email not confirmed/i, 'Please confirm your email address first (check your inbox).'],
    [/relation .* does not exist|could not find the (table|function)|schema cache/i, 'The database is not set up yet. Run database/schema.sql and database/policies.sql in Supabase.'],
    [/row-level security/i, 'You are not allowed to do that.'],
    [/failed to fetch|networkerror/i, 'Cannot reach Supabase. Check your connection and project URL.'],
  ];

  function check({ data, error }) {
    if (!error) return data;
    const match = FRIENDLY.find(([pattern]) => pattern.test(error.message));
    throw new Error(match ? match[1] : error.message);
  }

  PF.adapters.supabase = function (config) {
    let client = null;
    let me = null;
    let channel = null;
    let emit = () => {};

    const requireMe = () => { if (!me) throw new Error('Please log in first.'); return me; };
    const rpc = async (name, args) => check(await client.rpc(name, args));
    const redirectTo = () => location.origin + location.pathname;
    const publicPrefix = () => config.url + '/storage/v1/object/public/' + PUBLIC_BUCKET + '/';

    let listeningFor = null;
    function listen() {
      if (channel && listeningFor === me) return;
      stopListening();
      if (!me) return;
      listeningFor = me;
      // A fresh topic name each time: a channel that is still closing must not be reused.
      channel = client.channel('portfolio-' + me + '-' + Date.now())
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, () => emit({ type: 'messages' }))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + me }, () => emit({ type: 'notifications' }))
        .subscribe();
    }
    function stopListening() {
      if (channel) client.removeChannel(channel);
      channel = null;
    }

    async function profilesByQuery(build) {
      return check(await build(client.from('profiles').select('*'))).map(toProfile);
    }

    const extensionFor = (type) => ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[type] || 'bin');

    return {
      mode: 'supabase',

      async init(onEvent) {
        emit = onEvent;
        await loadLibrary();
        client = window.supabase.createClient(config.url, config.key);
        client.auth.onAuthStateChange((event, sessionData) => {
          const id = sessionData?.user?.id || null;
          if (event === 'PASSWORD_RECOVERY') setTimeout(() => emit({ type: 'password-recovery' }), 0);
          if (id === me || event === 'INITIAL_SESSION') return;
          me = id;
          // Defer: calling Supabase from inside this callback can deadlock the auth client.
          setTimeout(() => { listen(); emit({ type: 'auth' }); }, 0);
        });
        const { data, error } = await client.auth.getSession();
        if (error) console.warn(error.message);
        me = data?.session?.user?.id || null;
        listen();
        return me;
      },
      getUserId: () => me,

      /* ---------- Accounts ---------- */
      async signUp({ email, password, username, displayName }) {
        if (!(await rpc('username_available', { name: username }))) throw new Error('That username is taken.');
        const data = check(await client.auth.signUp({ email, password, options: { data: { username, display_name: displayName }, emailRedirectTo: redirectTo() } }));
        if (data.session) { me = data.session.user.id; listen(); }
        return { userId: me, needsConfirmation: !data.session };
      },
      async signIn({ email, password }) {
        const data = check(await client.auth.signInWithPassword({ email, password }));
        me = data.user.id;
        listen();
        return me;
      },
      async signOut() { stopListening(); me = null; check(await client.auth.signOut()); },
      async resetPassword(email) { check(await client.auth.resetPasswordForEmail(email, { redirectTo: redirectTo() })); },
      async updatePassword(password) { check(await client.auth.updateUser({ password })); },
      async updateEmail(email) { check(await client.auth.updateUser({ email }, { emailRedirectTo: redirectTo() })); },
      async getEmail() { const { data } = await client.auth.getSession(); return data?.session?.user?.email || ''; },
      async usernameAvailable(name) { return rpc('username_available', { name }); },
      async deleteAccount() {
        const id = requireMe();
        // Files first (through the Storage API), then the account; table rows cascade.
        for (;;) {
          const files = check(await client.storage.from(PUBLIC_BUCKET).list(id, { limit: 100 }));
          if (!files.length) break;
          const removed = check(await client.storage.from(PUBLIC_BUCKET).remove(files.map((f) => id + '/' + f.name)));
          if (!removed.length) break;
        }
        const sent = check(await client.from('messages').select('attachment_path').eq('sender_id', id).not('attachment_path', 'is', null));
        if (sent.length) check(await client.storage.from(PRIVATE_BUCKET).remove(sent.map((m) => m.attachment_path)));
        await rpc('delete_my_account');
        stopListening();
        me = null;
        await client.auth.signOut({ scope: 'local' });
      },

      /* ---------- Profiles ---------- */
      async getProfile(id) { return toProfile(check(await client.from('profiles').select('*').eq('id', id).maybeSingle())); },
      async getProfileByUsername(username) { return toProfile(check(await client.from('profiles').select('*').eq('username', username).maybeSingle())); },
      async getDetails(id) {
        const row = check(await client.from('profile_details').select('bio, theme').eq('user_id', id).maybeSingle());
        return row ? { bio: row.bio, theme: row.theme || {} } : null;
      },
      async updateProfile(patch) {
        if (patch.username !== undefined && PF.usernameError(patch.username)) throw new Error(PF.usernameError(patch.username));
        check(await client.from('profiles').update(toColumns(patch, PROFILE_COLUMNS)).eq('id', requireMe()));
      },
      async updateDetails(patch) { check(await client.from('profile_details').update(patch).eq('user_id', requireMe())); },
      async getSettings() {
        const row = check(await client.from('user_settings').select('*').eq('user_id', requireMe()).single());
        return Object.fromEntries(Object.entries(SETTING_COLUMNS).map(([k, column]) => [k, row[column]]));
      },
      async updateSettings(patch) { check(await client.from('user_settings').update(toColumns(patch, SETTING_COLUMNS)).eq('user_id', requireMe())); },

      async searchProfiles(query) {
        const id = requireMe();
        const q = query.trim().replace(/^@/, '').toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '');
        if (!q) return [];
        const pattern = '%' + q.replace(/_/g, '\\_') + '%';
        const found = await profilesByQuery((t) => t.eq('discoverable', true).neq('id', id).or(`username.ilike."${pattern}",display_name.ilike."${pattern}"`).limit(40));
        if (!PF.usernameError(q)) { // an exact username finds people who opted out of Explore
          const exact = await profilesByQuery((t) => t.eq('username', q).neq('id', id));
          exact.forEach((p) => { if (!found.some((f) => f.id === p.id)) found.unshift(p); });
        }
        return found;
      },
      async discover() {
        const id = requireMe();
        const [suggested, recent, popular] = await Promise.all([
          rpc('suggested_profiles', { max_rows: 6 }),
          profilesByQuery((t) => t.eq('discoverable', true).neq('id', id).order('created_at', { ascending: false }).limit(6)),
          profilesByQuery((t) => t.eq('discoverable', true).neq('id', id).gt('friend_count', 0).order('friend_count', { ascending: false }).limit(6)),
        ]);
        return { suggested: suggested.map((row) => ({ ...toProfile(row.profile), mutualCount: row.mutual_count })), recent, popular };
      },

      /* ---------- Widgets and links ---------- */
      async getWidgets(userId) {
        return check(await client.from('profile_widgets').select('id, type, size, config').eq('user_id', userId).order('position'));
      },
      async saveWidgets(widgets) {
        const id = requireMe();
        if (widgets.length) {
          check(await client.from('profile_widgets').upsert(widgets.map((w, position) => ({ id: w.id, user_id: id, type: w.type, size: w.size, config: w.config, position }))));
        }
        let remove = client.from('profile_widgets').delete().eq('user_id', id);
        if (widgets.length) remove = remove.not('id', 'in', '(' + widgets.map((w) => w.id).join(',') + ')');
        check(await remove);
      },
      async getSocialLinks(userId) {
        return check(await client.from('social_links').select('id, platform, url, label').eq('user_id', userId).order('position'));
      },
      async saveSocialLinks(links) {
        const id = requireMe();
        if (links.length) {
          check(await client.from('social_links').upsert(links.map((l, position) => ({ id: l.id, user_id: id, platform: l.platform, url: l.url, label: l.label || '', position }))));
        }
        let remove = client.from('social_links').delete().eq('user_id', id);
        if (links.length) remove = remove.not('id', 'in', '(' + links.map((l) => l.id).join(',') + ')');
        check(await remove);
      },

      /* ---------- Friends ---------- */
      async getFriends(userId) { return (await rpc('friends_of', { owner: userId })).map(toProfile); },
      async getMutualFriends(userId) { return (await rpc('mutual_friends', { other: userId })).map(toProfile); },
      async getRequests() {
        const id = requireMe();
        const rows = check(await client.from('friend_requests')
          .select('id, created_at, sender_id, receiver_id, sender:profiles!friend_requests_sender_id_fkey(*), receiver:profiles!friend_requests_receiver_id_fkey(*)')
          .order('created_at', { ascending: false }));
        const shape = (row, key) => ({ id: row.id, createdAt: row.created_at, profile: toProfile(row[key]) });
        return {
          incoming: rows.filter((r) => r.receiver_id === id).map((r) => shape(r, 'sender')),
          outgoing: rows.filter((r) => r.sender_id === id).map((r) => shape(r, 'receiver')),
        };
      },
      async sendRequest(userId) { return rpc('send_friend_request', { target: userId }); },
      async respondRequest(requestId, accept) { await rpc('respond_friend_request', { request_id: requestId, accept }); },
      async cancelRequest(requestId) { await rpc('cancel_friend_request', { request_id: requestId }); },
      async removeFriend(userId) { await rpc('remove_friend', { other: userId }); },
      async wave(userId) { await rpc('send_wave', { target: userId }); },

      /* ---------- Messages ---------- */
      async getConversations() {
        const rows = await rpc('my_conversations');
        return rows.map((row) => ({
          id: row.id,
          other: toProfile(row.other),
          unread: Number(row.unread),
          lastMessage: row.last_message && {
            body: row.last_message.body, createdAt: row.last_message.created_at, senderId: row.last_message.sender_id,
            attachmentName: row.last_message.attachment_name || '',
          },
        }));
      },
      async openConversation(userId) { return rpc('get_or_create_conversation', { other: userId }); },
      async getMessages(conversationId) {
        const rows = check(await client.from('messages').select('*').eq('conversation_id', conversationId).order('created_at', { ascending: false }).limit(200)).reverse();
        const paths = rows.filter((m) => m.attachment_path).map((m) => m.attachment_path);
        const signed = paths.length ? check(await client.storage.from(PRIVATE_BUCKET).createSignedUrls(paths, 3600)) : [];
        const urls = new Map(signed.map((s) => [s.path, s.signedUrl]));
        return rows.map((m) => ({
          id: m.id, senderId: m.sender_id, body: m.body, createdAt: m.created_at,
          attachment: m.attachment_path ? { name: m.attachment_name, type: m.attachment_type, url: urls.get(m.attachment_path) || '' } : null,
        }));
      },
      async sendMessage(conversationId, { body, file }) {
        const id = requireMe();
        const text = (body || '').trim().slice(0, PF.LIMITS.message);
        if (!text && !file) return;
        const row = { conversation_id: conversationId, sender_id: id, body: text };
        if (file) {
          const blob = PF.ui.IMAGE_TYPES.includes(file.type) ? await PF.ui.prepareImage(file, 1600) : file;
          if (blob.size > PF.LIMITS.attachmentBytes) throw new Error('Attachments must be 10 MB or smaller.');
          const safeName = file.name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80) || 'file';
          row.attachment_path = `${conversationId}/${id}/${PF.uid()}-${safeName}`;
          row.attachment_name = file.name.slice(0, 200);
          row.attachment_type = blob.type || 'application/octet-stream';
          check(await client.storage.from(PRIVATE_BUCKET).upload(row.attachment_path, blob, { contentType: row.attachment_type }));
        }
        const result = await client.from('messages').insert(row);
        if (result.error && row.attachment_path) await client.storage.from(PRIVATE_BUCKET).remove([row.attachment_path]);
        check(result);
      },
      async markRead(conversationId) { await rpc('mark_conversation_read', { conversation: conversationId }); },

      /* ---------- Notifications and activity ---------- */
      async getNotifications() {
        const rows = check(await client.from('notifications').select('*, actor:profiles!notifications_actor_id_fkey(*)').order('created_at', { ascending: false }).limit(80));
        return rows.map((n) => ({ id: n.id, type: n.type, entityId: n.entity_id, createdAt: n.created_at, read: Boolean(n.read_at), actor: toProfile(n.actor) }));
      },
      async markNotificationRead(id) { check(await client.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', id).is('read_at', null)); },
      async markAllRead() { check(await client.from('notifications').update({ read_at: new Date().toISOString() }).eq('user_id', requireMe()).is('read_at', null)); },
      async clearRead() { check(await client.from('notifications').delete().eq('user_id', requireMe()).not('read_at', 'is', null)); },
      async getActivity() {
        const rows = check(await client.from('activity').select('id, type, created_at, actor:profiles!activity_actor_id_fkey(*)').order('created_at', { ascending: false }).limit(40));
        return rows.map((a) => ({ id: a.id, type: a.type, createdAt: a.created_at, actor: toProfile(a.actor) }));
      },

      /* ---------- Media ---------- */
      async uploadImage(file, maxSize) {
        const id = requireMe();
        const blob = await PF.ui.prepareImage(file, maxSize || 1600);
        if (blob.size > PF.LIMITS.imageBytes) throw new Error('Images must be 5 MB or smaller.');
        const path = `${id}/${PF.uid()}.${extensionFor(blob.type)}`;
        check(await client.storage.from(PUBLIC_BUCKET).upload(path, blob, { contentType: blob.type, cacheControl: '31536000' }));
        check(await client.from('media').insert({ owner_id: id, bucket: PUBLIC_BUCKET, path, mime_type: blob.type, size_bytes: blob.size, name: file.name.slice(0, 200) }));
        return publicPrefix() + path;
      },

      async exportData() {
        const id = requireMe();
        const [profile, details, settings, widgets, links, friends, conversations, notifications] = await Promise.all([
          this.getProfile(id), this.getDetails(id), this.getSettings(), this.getWidgets(id), this.getSocialLinks(id),
          this.getFriends(id), this.getConversations(), this.getNotifications(),
        ]);
        const messages = check(await client.from('messages').select('*').order('created_at'));
        return { profile, details, settings, widgets, links, friends: friends.map((f) => f.username), conversations, messages, notifications };
      },
    };
  };
})();
