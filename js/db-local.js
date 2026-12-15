/*
 * Local mode: used only while config/config.js has no Supabase details.
 * Everything is kept in this browser's localStorage, starting completely empty.
 * It follows the same privacy rules as database/policies.sql, but it is NOT a server:
 * nothing is shared with other people or devices.
 */
(function () {
  'use strict';
  const PF = window.PF;

  const DATA_KEY = 'portfolio_local_v1';
  const SESSION_KEY = 'portfolio_local_session';

  PF.adapters.local = function () {
    const memory = {};
    let me = null;
    let emit = () => {};

    const storage = (name) => ({
      get(key) { try { return window[name].getItem(key); } catch { return memory[name + key] || null; } },
      set(key, value) { try { window[name].setItem(key, value); } catch (e) { if (e.name === 'QuotaExceededError') throw e; memory[name + key] = value; } },
      remove(key) { try { window[name].removeItem(key); } catch { /* blocked storage */ } delete memory[name + key]; },
    });
    const local = storage('localStorage');
    const session = storage('sessionStorage'); // per tab, so two tabs can be two different people

    function read() {
      const raw = local.get(DATA_KEY);
      if (raw) {
        try { return JSON.parse(raw); } catch { /* corrupted: start over */ }
      }
      return emptyData();
    }

    function write(change) {
      const data = read();
      const result = change(data);
      try {
        local.set(DATA_KEY, JSON.stringify(data));
      } catch {
        throw new Error('This browser’s storage is full. Remove some pictures, or erase the data in Settings.');
      }
      return result;
    }

    const clone = (value) => (value === undefined ? value : JSON.parse(JSON.stringify(value)));
    const now = () => new Date().toISOString();
    const pair = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
    const requireMe = () => { if (!me) throw new Error('Please log in first.'); return me; };

    /* ---------- Rules (mirrors of the SQL helper functions) ---------- */
    const areFriends = (d, a, b) => Boolean(d.friendships[pair(a, b)]);
    const friendIds = (d, id) => Object.keys(d.friendships).map((k) => k.split('|')).filter((p) => p.includes(id)).map((p) => (p[0] === id ? p[1] : p[0]));
    const canView = (d, owner) => owner === me || d.profiles[owner]?.visibility === 'public' || areFriends(d, me, owner);
    const canViewFriends = (d, owner) => owner === me || (canView(d, owner) && d.profiles[owner]?.showFriends);
    const canMessage = (d, other) => d.profiles[other] && (d.profiles[other].allowMessages === 'everyone' || areFriends(d, me, other));
    const profileOf = (d, id) => (d.profiles[id] ? { ...clone(d.profiles[id]), friendCount: friendIds(d, id).length } : null);
    const mutualIds = (d, other) => friendIds(d, me).filter((id) => areFriends(d, id, other));
    const mutualCount = (d, other) => (d.profiles[other]?.showFriends ? mutualIds(d, other).length : 0);

    function notify(d, userId, type, actorId, entityId) {
      const pref = { friend_request: 'friendRequests', friend_accept: 'accepts', message: 'messages', wave: 'other' }[type];
      if (userId === actorId || !d.settings[userId]?.[pref]) return;
      if (type === 'message') { // one unread notification per conversation
        const old = d.notifications.find((n) => n.userId === userId && n.type === type && n.entityId === entityId && !n.readAt);
        if (old) { old.createdAt = now(); return; }
      }
      d.notifications.push({ id: PF.uid(), userId, actorId, type, entityId, createdAt: now(), readAt: null });
    }

    function logActivity(d, actorId, type) {
      const recent = Date.now() - 6 * 3600 * 1000;
      if (type === 'updated_profile' && d.activity.some((a) => a.actorId === actorId && a.type === type && Date.parse(a.createdAt) > recent)) return;
      d.activity.push({ id: PF.uid(), actorId, type, createdAt: now() });
      d.activity = d.activity.slice(-200);
    }

    function befriend(d, a, b) {
      d.friendships[pair(a, b)] = now();
      d.requests = d.requests.filter((r) => pair(r.from, r.to) !== pair(a, b));
      logActivity(d, a, 'new_friend');
      logActivity(d, b, 'new_friend');
    }

    function addProfile(d, id, username, displayName) {
      d.profiles[id] = {
        id, username, displayName, avatarUrl: '', visibility: 'public', allowRequests: true, allowMessages: 'friends',
        showFriends: true, discoverable: true, createdAt: now(),
      };
      d.details[id] = { bio: '', theme: {} };
      d.settings[id] = { friendRequests: true, accepts: true, messages: true, other: true };
      d.widgets[id] = PF.defaultWidgets();
      d.links[id] = [];
    }

    const emptyData = () => ({ profiles: {}, details: {}, settings: {}, widgets: {}, links: {}, friendships: {}, requests: [], conversations: [], messages: [], notifications: [], activity: [] });

    function signInAs(id) {
      me = id;
      session.set(SESSION_KEY, id);
      local.set(SESSION_KEY, id);
    }

    return {
      mode: 'local',

      async init(onEvent) {
        emit = onEvent;
        // An earlier version filled the site with made-up people; remove anything it left in this browser.
        local.remove('portfolio_demo_v1');
        local.remove('portfolio_demo_session');
        const data = read();
        const saved = session.get(SESSION_KEY) || local.get(SESSION_KEY);
        me = saved && data.profiles[saved] ? saved : null;
        if (me) session.set(SESSION_KEY, me);
        window.addEventListener('storage', (event) => { if (event.key === DATA_KEY) emit({ type: 'sync' }); });
        return me;
      },
      getUserId: () => me,

      /* ---------- Accounts (no passwords: they only exist on this device) ---------- */
      async localAccounts() { return Object.values(read().profiles).map(clone); },
      async signIn({ userId }) {
        if (!read().profiles[userId]) throw new Error('That account no longer exists on this device.');
        signInAs(userId);
        return userId;
      },
      async signUp({ username, displayName }) {
        const id = PF.uid();
        write((d) => {
          if (Object.values(d.profiles).some((p) => p.username === username)) throw new Error('That username is taken.');
          addProfile(d, id, username, displayName);
          logActivity(d, id, 'joined');
        });
        signInAs(id);
        return { userId: id, needsConfirmation: false };
      },
      async signOut() { me = null; session.remove(SESSION_KEY); local.remove(SESSION_KEY); },
      async deleteAccount() {
        const id = requireMe();
        write((d) => {
          delete d.profiles[id]; delete d.details[id]; delete d.settings[id]; delete d.widgets[id]; delete d.links[id];
          Object.keys(d.friendships).filter((k) => k.split('|').includes(id)).forEach((k) => delete d.friendships[k]);
          d.requests = d.requests.filter((r) => r.from !== id && r.to !== id);
          const gone = new Set(d.conversations.filter((c) => c.a === id || c.b === id).map((c) => c.id));
          d.conversations = d.conversations.filter((c) => !gone.has(c.id));
          d.messages = d.messages.filter((m) => !gone.has(m.conversationId));
          d.notifications = d.notifications.filter((n) => n.userId !== id && n.actorId !== id);
          d.activity = d.activity.filter((a) => a.actorId !== id);
        });
        await this.signOut();
      },
      async eraseLocalData() { local.remove(DATA_KEY); await this.signOut(); },
      async usernameAvailable(name) { return !Object.values(read().profiles).some((p) => p.username === name && p.id !== me); },

      /* ---------- Profiles ---------- */
      async getProfile(id) { requireMe(); return profileOf(read(), id); },
      async getProfileByUsername(username) {
        requireMe();
        const d = read();
        const found = Object.values(d.profiles).find((p) => p.username === username);
        return found ? profileOf(d, found.id) : null;
      },
      async getDetails(id) { const d = read(); return canView(d, id) ? clone(d.details[id]) : null; },
      async updateProfile(patch) {
        const id = requireMe();
        write((d) => {
          if (patch.username !== undefined) {
            const error = PF.usernameError(patch.username);
            if (error) throw new Error(error);
            if (Object.values(d.profiles).some((p) => p.username === patch.username && p.id !== id)) throw new Error('That username is taken.');
          }
          if (patch.displayName !== undefined && !patch.displayName.trim()) throw new Error('Your display name cannot be empty.');
          Object.assign(d.profiles[id], patch);
          if (patch.displayName !== undefined || patch.avatarUrl !== undefined || patch.username !== undefined) logActivity(d, id, 'updated_profile');
        });
      },
      async updateDetails(patch) {
        const id = requireMe();
        write((d) => { Object.assign(d.details[id], clone(patch)); logActivity(d, id, 'updated_profile'); });
      },
      async getSettings() { return clone(read().settings[requireMe()]); },
      async updateSettings(patch) { const id = requireMe(); write((d) => Object.assign(d.settings[id], patch)); },

      async searchProfiles(query) {
        requireMe();
        const d = read();
        const q = query.trim().replace(/^@/, '').toLowerCase();
        return Object.values(d.profiles)
          .filter((p) => p.id !== me && ((p.discoverable && (p.username.includes(q) || p.displayName.toLowerCase().includes(q))) || p.username === q))
          .slice(0, 40).map((p) => profileOf(d, p.id));
      },
      async discover() {
        requireMe();
        const d = read();
        const others = Object.values(d.profiles).filter((p) => p.id !== me && p.discoverable).map((p) => profileOf(d, p.id));
        const known = new Set([...friendIds(d, me), ...d.requests.filter((r) => r.from === me || r.to === me).flatMap((r) => [r.from, r.to])]);
        const suggested = others.filter((p) => !known.has(p.id)).map((p) => ({ ...p, mutualCount: mutualCount(d, p.id) }))
          .sort((a, b) => b.mutualCount - a.mutualCount || b.friendCount - a.friendCount).slice(0, 6);
        const recent = [...others].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6);
        const popular = [...others].filter((p) => p.friendCount).sort((a, b) => b.friendCount - a.friendCount).slice(0, 6);
        return { suggested, recent, popular };
      },

      /* ---------- Widgets and links ---------- */
      async getWidgets(id) { const d = read(); return canView(d, id) ? clone(d.widgets[id] || []) : []; },
      async saveWidgets(widgets) {
        const id = requireMe();
        if (widgets.length > PF.LIMITS.widgets) throw new Error('A profile can have up to ' + PF.LIMITS.widgets + ' blocks.');
        write((d) => {
          const old = new Set((d.widgets[id] || []).map((w) => w.id));
          if (widgets.some((w) => !old.has(w.id))) logActivity(d, id, 'added_widget');
          d.widgets[id] = clone(widgets);
        });
      },
      async getSocialLinks(id) { const d = read(); return canView(d, id) ? clone(d.links[id] || []) : []; },
      async saveSocialLinks(links) { const id = requireMe(); write((d) => { d.links[id] = clone(links); }); },

      /* ---------- Friends ---------- */
      async getFriends(id) {
        const d = read();
        if (!canViewFriends(d, id)) return [];
        return friendIds(d, id).map((f) => profileOf(d, f)).filter(Boolean).sort((a, b) => a.displayName.localeCompare(b.displayName));
      },
      async getMutualFriends(id) {
        const d = read();
        return canViewFriends(d, id) ? mutualIds(d, id).map((f) => profileOf(d, f)) : [];
      },
      async getRequests() {
        requireMe();
        const d = read();
        return {
          incoming: d.requests.filter((r) => r.to === me).map((r) => ({ id: r.id, createdAt: r.createdAt, profile: profileOf(d, r.from) })),
          outgoing: d.requests.filter((r) => r.from === me).map((r) => ({ id: r.id, createdAt: r.createdAt, profile: profileOf(d, r.to) })),
        };
      },
      async sendRequest(userId) {
        requireMe();
        return write((d) => {
          const target = d.profiles[userId];
          if (!target || userId === me) throw new Error('You cannot add that person.');
          if (areFriends(d, me, userId)) return 'friends';
          if (d.requests.some((r) => r.from === userId && r.to === me)) { // they asked first: accept
            befriend(d, me, userId);
            notify(d, userId, 'friend_accept', me, null);
            return 'friends';
          }
          if (!target.allowRequests) throw new Error(target.displayName + ' is not accepting friend requests.');
          if (!d.requests.some((r) => r.from === me && r.to === userId)) {
            d.requests.push({ id: PF.uid(), from: me, to: userId, createdAt: now() });
            notify(d, userId, 'friend_request', me, null);
          }
          return 'requested';
        });
      },
      async respondRequest(requestId, accept) {
        requireMe();
        write((d) => {
          const request = d.requests.find((r) => r.id === requestId && r.to === me);
          if (!request) throw new Error('That request is no longer open.');
          d.requests = d.requests.filter((r) => r !== request);
          d.notifications.forEach((n) => { if (n.userId === me && n.type === 'friend_request' && n.actorId === request.from) n.readAt = n.readAt || now(); });
          if (accept) { befriend(d, me, request.from); notify(d, request.from, 'friend_accept', me, null); }
        });
      },
      async cancelRequest(requestId) {
        requireMe();
        write((d) => {
          const request = d.requests.find((r) => r.id === requestId && r.from === me);
          if (!request) return;
          d.requests = d.requests.filter((r) => r !== request);
          d.notifications = d.notifications.filter((n) => !(n.userId === request.to && n.actorId === me && n.type === 'friend_request' && !n.readAt));
        });
      },
      async removeFriend(userId) { requireMe(); write((d) => { delete d.friendships[pair(me, userId)]; }); },
      async wave(userId) {
        requireMe();
        write((d) => {
          if (!areFriends(d, me, userId)) throw new Error('You can only wave at friends.');
          if (d.notifications.some((n) => n.userId === userId && n.actorId === me && n.type === 'wave' && !n.readAt)) throw new Error('Your last wave has not been seen yet.');
          notify(d, userId, 'wave', me, null);
        });
      },

      /* ---------- Messages ---------- */
      async getConversations() {
        requireMe();
        const d = read();
        return d.conversations.filter((c) => c.a === me || c.b === me).map((c) => {
          const messages = d.messages.filter((m) => m.conversationId === c.id);
          const last = messages[messages.length - 1];
          const readAt = c.reads[me] || '';
          return {
            id: c.id,
            other: profileOf(d, c.a === me ? c.b : c.a),
            lastMessage: last ? { body: last.body, createdAt: last.createdAt, senderId: last.senderId, attachmentName: last.attachment?.name || '' } : null,
            unread: messages.filter((m) => m.senderId !== me && m.createdAt > readAt).length,
            sortKey: last ? last.createdAt : c.createdAt,
          };
        }).filter((c) => c.other).sort((a, b) => b.sortKey.localeCompare(a.sortKey));
      },
      async openConversation(userId) {
        requireMe();
        return write((d) => {
          const found = d.conversations.find((c) => pair(c.a, c.b) === pair(me, userId));
          if (found) return found.id;
          if (userId === me || !canMessage(d, userId)) throw new Error((d.profiles[userId]?.displayName || 'This person') + ' only accepts messages from friends.');
          const id = PF.uid();
          d.conversations.push({ id, a: me, b: userId, createdAt: now(), reads: {} });
          return id;
        });
      },
      async getMessages(conversationId) {
        requireMe();
        const d = read();
        const c = d.conversations.find((x) => x.id === conversationId && (x.a === me || x.b === me));
        if (!c) throw new Error('Conversation not found.');
        return clone(d.messages.filter((m) => m.conversationId === conversationId));
      },
      async sendMessage(conversationId, { body, file }) {
        requireMe();
        let attachment = null;
        if (file) {
          const isImage = PF.ui.IMAGE_TYPES.includes(file.type);
          const blob = isImage ? await PF.ui.prepareImage(file, 960) : file;
          if (blob.size > PF.LIMITS.localAttachmentBytes) throw new Error('Until a database is connected, attachments must be under 400 KB.');
          attachment = { name: file.name, type: blob.type || 'application/octet-stream', url: await PF.ui.readDataUrl(blob) };
        }
        const text = (body || '').trim().slice(0, PF.LIMITS.message);
        if (!text && !attachment) return;
        write((d) => {
          const c = d.conversations.find((x) => x.id === conversationId && (x.a === me || x.b === me));
          if (!c) throw new Error('Conversation not found.');
          const other = c.a === me ? c.b : c.a;
          if (!canMessage(d, other)) throw new Error('You can no longer message this person.');
          const createdAt = now();
          d.messages.push({ id: PF.uid(), conversationId, senderId: me, body: text, createdAt, attachment });
          c.reads[me] = createdAt;
          notify(d, other, 'message', me, conversationId);
        });
      },
      async markRead(conversationId) {
        requireMe();
        const d = read();
        const c = d.conversations.find((x) => x.id === conversationId);
        const unread = d.notifications.some((n) => n.userId === me && n.type === 'message' && n.entityId === conversationId && !n.readAt);
        const last = d.messages.filter((m) => m.conversationId === conversationId).pop();
        if (!c || (!unread && (!last || (c.reads[me] || '') >= last.createdAt))) return; // nothing to change
        write((data) => {
          data.conversations.find((x) => x.id === conversationId).reads[me] = now();
          data.notifications.forEach((n) => { if (n.userId === me && n.type === 'message' && n.entityId === conversationId) n.readAt = n.readAt || now(); });
        });
      },

      /* ---------- Notifications and activity ---------- */
      async getNotifications() {
        requireMe();
        const d = read();
        return d.notifications.filter((n) => n.userId === me).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 80)
          .map((n) => ({ id: n.id, type: n.type, entityId: n.entityId, createdAt: n.createdAt, read: Boolean(n.readAt), actor: profileOf(d, n.actorId) }));
      },
      async markNotificationRead(id) { requireMe(); write((d) => d.notifications.forEach((n) => { if (n.id === id && n.userId === me) n.readAt = n.readAt || now(); })); },
      async markAllRead() { requireMe(); write((d) => d.notifications.forEach((n) => { if (n.userId === me) n.readAt = n.readAt || now(); })); },
      async clearRead() { requireMe(); write((d) => { d.notifications = d.notifications.filter((n) => n.userId !== me || !n.readAt); }); },
      async getActivity() {
        requireMe();
        const d = read();
        return d.activity.filter((a) => a.actorId === me || areFriends(d, me, a.actorId))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 40)
          .map((a) => ({ id: a.id, type: a.type, createdAt: a.createdAt, actor: profileOf(d, a.actorId) }));
      },

      /* ---------- Media ---------- */
      async uploadImage(file, maxSize) {
        requireMe();
        const blob = await PF.ui.prepareImage(file, Math.min(maxSize || 1024, 1024));
        if (blob.size > 700 * 1024) throw new Error('That picture is too large to keep on this device. Try a smaller one.');
        return PF.ui.readDataUrl(blob);
      },

      async exportData() {
        const id = requireMe();
        const d = read();
        const mine = d.conversations.filter((c) => c.a === id || c.b === id).map((c) => c.id);
        return {
          profile: d.profiles[id], details: d.details[id], settings: d.settings[id], widgets: d.widgets[id], links: d.links[id],
          friends: friendIds(d, id).map((f) => d.profiles[f]?.username),
          messages: d.messages.filter((m) => mine.includes(m.conversationId)),
          notifications: d.notifications.filter((n) => n.userId === id),
        };
      },
    };
  };
})();
