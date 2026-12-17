/*
 * Local mode: used only while config/config.js has no Supabase details.
 * Everything is kept in this browser (text in localStorage, videos in IndexedDB), starting completely empty.
 * It follows the same rules as database/policies.sql, but it is NOT a server:
 * nothing is shared with other people or devices, and "admin" only means admin of this browser's copy.
 * The first account created on a device is its admin, so every admin tool can be tried out.
 */
(function () {
  'use strict';
  const PF = window.PF;

  const DATA_KEY = 'portfolio_local_v1';
  const SESSION_KEY = 'portfolio_local_session';
  const SIX_HOURS = 6 * 3600 * 1000;

  /* ---------- Video files: too big for localStorage, so they live in IndexedDB ---------- */
  const files = (() => {
    let opening = null;
    const open = () => opening || (opening = new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('This browser cannot keep videos on this device (is private browsing on?).'));
      const request = indexedDB.open('portfolio_local_media', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('videos');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => { opening = null; reject(new Error('Could not open video storage on this device.')); };
    }));
    const run = async (mode, action) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction('videos', mode);
        const request = action(transaction.objectStore('videos'));
        transaction.oncomplete = () => resolve(request ? request.result : undefined);
        transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error('Could not save the video on this device.'));
      });
    };
    return {
      put: (id, blob) => run('readwrite', (store) => store.put(blob, id)),
      get: (id) => run('readonly', (store) => store.get(id)),
      remove: (id) => run('readwrite', (store) => store.delete(id)).catch(() => {}),
    };
  })();
  const objectUrls = new Map();
  async function videoUrl(id) {
    if (objectUrls.has(id)) return objectUrls.get(id);
    const blob = await files.get(id);
    if (!blob) return '';
    const url = URL.createObjectURL(blob);
    objectUrls.set(id, url);
    return url;
  }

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

    const emptyData = () => ({
      profiles: {}, details: {}, settings: {}, widgets: {}, links: {}, friendships: {}, requests: [], conversations: [], messages: [],
      notifications: [], activity: [], follows: {}, videos: [], comments: [], reports: [], bans: {}, adminLog: [],
      notice: { body: '', updatedAt: '' },
    });

    /** Fills in anything a version of this file from before groups, follows, videos or admins did not store. */
    function migrate(d) {
      const fresh = emptyData();
      for (const key of Object.keys(fresh)) if (d[key] === undefined) d[key] = fresh[key];
      for (const p of Object.values(d.profiles)) {
        p.verified = Boolean(p.verified); p.isAdmin = Boolean(p.isAdmin); p.banned = Boolean(p.banned);
      }
      d.conversations.forEach((c) => {
        if (c.members) return;
        const joined = c.createdAt || new Date().toISOString();
        c.kind = 'direct'; c.name = '';
        c.members = {
          [c.a]: { role: 'member', joinedAt: joined, visibleFrom: joined, lastReadAt: (c.reads || {})[c.a] || joined, hidden: false },
          [c.b]: { role: 'member', joinedAt: joined, visibleFrom: joined, lastReadAt: (c.reads || {})[c.b] || joined, hidden: false },
        };
        delete c.a; delete c.b; delete c.reads;
      });
      d.messages.forEach((m) => { if (!m.kind) m.kind = 'text'; });
      return d;
    }

    function read() {
      const raw = local.get(DATA_KEY);
      if (raw) {
        try { return migrate(JSON.parse(raw)); } catch { /* corrupted: start over */ }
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
    const isAdmin = (d) => Boolean(d.profiles[me]?.isAdmin && !d.profiles[me]?.banned);
    const requireAdmin = (d) => { if (!isAdmin(d)) throw new Error('Admins only.'); };
    const requireActive = (d) => {
      requireMe();
      if (d.profiles[me]?.banned) throw new Error('Your account has been suspended.');
    };
    const areFriends = (d, a, b) => Boolean(d.friendships[pair(a, b)]);
    const friendIds = (d, id) => Object.keys(d.friendships).map((k) => k.split('|')).filter((p) => p.includes(id)).map((p) => (p[0] === id ? p[1] : p[0]));
    const followerIds = (d, id) => Object.keys(d.follows).map((k) => k.split('|')).filter(([, to]) => to === id).map(([from]) => from);
    const followingIds = (d, id) => Object.keys(d.follows).map((k) => k.split('|')).filter(([from]) => from === id).map(([, to]) => to);
    const isFollowing = (d, from, to) => Boolean(d.follows[from + '|' + to]);
    const canView = (d, owner) => {
      const p = d.profiles[owner];
      if (!p) return false;
      return owner === me || isAdmin(d) || (!p.banned && (p.visibility === 'public' || areFriends(d, me, owner)));
    };
    const canViewFriends = (d, owner) => owner === me || (canView(d, owner) && d.profiles[owner]?.showFriends);
    const canMessage = (d, other) => Boolean(d.profiles[other] && !d.profiles[other].banned && (d.profiles[other].allowMessages === 'everyone' || areFriends(d, me, other)));
    /** A profile as this person is allowed to see it. Suspended accounts vanish for everyone but admins and themselves. */
    const profileOf = (d, id) => {
      const p = d.profiles[id];
      if (!p || (p.banned && id !== me && !isAdmin(d))) return null;
      return { ...clone(p), friendCount: friendIds(d, id).length, followerCount: followerIds(d, id).length, followingCount: followingIds(d, id).length };
    };
    const profileOrGhost = (d, id) => profileOf(d, id) || PF.GHOST;
    const mutualIds = (d, other) => friendIds(d, me).filter((id) => areFriends(d, id, other));
    const mutualCount = (d, other) => (d.profiles[other]?.showFriends ? mutualIds(d, other).length : 0);
    const alive = (d, id) => d.profiles[id] && !d.profiles[id].banned;

    const GROUPED = ['message', 'follow', 'video_like', 'video_comment', 'verified'];
    function notify(d, userId, type, actorId, entityId) {
      const pref = { friend_request: 'friendRequests', friend_accept: 'accepts', message: 'messages' }[type] || 'other';
      if (userId === actorId || !d.settings[userId]?.[pref]) return;
      if (GROUPED.includes(type)) { // repeats collapse into the one unread notification
        const old = d.notifications.find((n) => n.userId === userId && n.type === type && !n.readAt && (n.entityId || null) === (entityId || null) &&
          (type === 'message' || n.actorId === actorId));
        if (old) { old.createdAt = now(); old.actorId = actorId; return; }
      }
      d.notifications.push({ id: PF.uid(), userId, actorId, type, entityId: entityId || null, createdAt: now(), readAt: null });
    }

    function logActivity(d, actorId, type) {
      const recent = Date.now() - SIX_HOURS;
      if (['updated_profile', 'new_video'].includes(type) && d.activity.some((a) => a.actorId === actorId && a.type === type && Date.parse(a.createdAt) > recent)) return;
      d.activity.push({ id: PF.uid(), actorId, type, createdAt: now() });
      d.activity = d.activity.slice(-200);
    }

    function logAdmin(d, action, targetId, detail) {
      d.adminLog.push({ id: PF.uid(), adminId: me, action, targetId: targetId || null, detail: detail || '', createdAt: now() });
      d.adminLog = d.adminLog.slice(-500);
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
        showFriends: true, discoverable: true, verified: false, isAdmin: Object.keys(d.profiles).length === 0, banned: false, createdAt: now(),
      };
      d.details[id] = { bio: '', theme: {} };
      d.settings[id] = { friendRequests: true, accepts: true, messages: true, other: true };
      d.widgets[id] = PF.defaultWidgets();
      d.links[id] = [];
    }

    /* ---------- Chats ---------- */
    const member = (c, id) => c.members[id];
    const directKey = (a, b) => pair(a, b);
    const findDirect = (d, a, b) => d.conversations.find((c) => c.kind === 'direct' && c.members[a] && c.members[b]);
    const visibleMessages = (d, c, id) => {
      const m = member(c, id || me);
      return m ? d.messages.filter((x) => x.conversationId === c.id && x.createdAt >= m.visibleFrom) : [];
    };
    function ownedConversation(d, id) {
      const c = d.conversations.find((x) => x.id === id && x.members[me]);
      if (!c) throw new Error('Conversation not found.');
      return c;
    }
    const mayPost = (d, c) => c.kind === 'group' || Object.keys(c.members).some((id) => id !== me && canMessage(d, id));

    function pushMessage(d, c, senderId, kind, body, attachment) {
      const createdAt = now();
      const message = { id: PF.uid(), conversationId: c.id, senderId, kind, body, createdAt, attachment: attachment || null };
      d.messages.push(message);
      c.lastMessageAt = createdAt;
      Object.values(c.members).forEach((m) => { m.hidden = false; });
      if (kind === 'text') {
        if (c.members[senderId]) c.members[senderId].lastReadAt = createdAt;
        Object.keys(c.members).filter((id) => id !== senderId).forEach((id) => notify(d, id, 'message', senderId, c.id));
      }
      return message;
    }

    /** Mirrors the database trigger: a direct chat ends with either person, an empty group goes, a group always keeps an admin. */
    function afterMemberRemoved(d, c) {
      const ids = Object.keys(c.members);
      if (c.kind === 'direct' || !ids.length) {
        d.conversations = d.conversations.filter((x) => x.id !== c.id);
        d.messages = d.messages.filter((m) => m.conversationId !== c.id);
      } else if (!ids.some((id) => c.members[id].role === 'admin')) {
        ids.sort((a, b) => c.members[a].joinedAt.localeCompare(c.members[b].joinedAt) || a.localeCompare(b));
        c.members[ids[0]].role = 'admin';
      }
    }

    function friendsOnly(d, ids) {
      ids.forEach((id) => { if (!areFriends(d, me, id) || !alive(d, id)) throw new Error('You can only add your friends to a group.'); });
    }
    const names = (d, ids) => ids.map((id) => d.profiles[id].displayName).sort((a, b) => a.localeCompare(b)).join(', ');

    /* ---------- Videos ---------- */
    const videoVisible = (d, v) => canView(d, v.ownerId);
    async function videoShape(d, v) {
      return {
        id: v.id, ownerId: v.ownerId, owner: profileOrGhost(d, v.ownerId), caption: v.caption, url: await videoUrl(v.id), thumbUrl: v.thumb || '',
        mime: v.mime, sizeBytes: v.sizeBytes, duration: v.duration, likeCount: v.likes.length,
        commentCount: d.comments.filter((c) => c.videoId === v.id).length, liked: v.likes.includes(me), createdAt: v.createdAt,
      };
    }
    function visibleVideo(d, id) {
      const v = d.videos.find((x) => x.id === id);
      if (!v || !videoVisible(d, v)) throw new Error('Video not found.');
      return v;
    }

    function signInAs(id) {
      me = id;
      session.set(SESSION_KEY, id);
      local.set(SESSION_KEY, id);
    }

    function removeAccountData(d, id) {
      d.videos.filter((v) => v.ownerId === id).forEach((v) => files.remove(v.id));
      d.videos = d.videos.filter((v) => v.ownerId !== id);
      d.videos.forEach((v) => { v.likes = v.likes.filter((u) => u !== id); });
      const liveVideos = new Set(d.videos.map((v) => v.id));
      d.comments = d.comments.filter((c) => c.userId !== id && liveVideos.has(c.videoId));
      d.reports = d.reports.filter((r) => r.reporterId !== id && r.targetId !== id);
      delete d.bans[id];
      Object.keys(d.follows).filter((k) => k.split('|').includes(id)).forEach((k) => delete d.follows[k]);
      delete d.profiles[id]; delete d.details[id]; delete d.settings[id]; delete d.widgets[id]; delete d.links[id];
      Object.keys(d.friendships).filter((k) => k.split('|').includes(id)).forEach((k) => delete d.friendships[k]);
      d.requests = d.requests.filter((r) => r.from !== id && r.to !== id);
      d.messages = d.messages.filter((m) => m.senderId !== id);
      d.conversations.filter((c) => c.members[id]).forEach((c) => { delete c.members[id]; afterMemberRemoved(d, c); });
      d.notifications = d.notifications.filter((n) => n.userId !== id && n.actorId !== id);
      d.activity = d.activity.filter((a) => a.actorId !== id);
      d.adminLog.forEach((l) => { if (l.adminId === id) l.adminId = null; if (l.targetId === id) l.targetId = null; });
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
        const d = read();
        if (!d.profiles[userId]) throw new Error('That account no longer exists on this device.');
        if (d.profiles[userId].banned) throw new Error('This account has been suspended.' + (d.bans[userId]?.reason ? ' Reason: ' + d.bans[userId].reason : ''));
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
        write((d) => removeAccountData(d, id));
        await this.signOut();
      },
      async eraseLocalData() {
        const d = read();
        d.videos.forEach((v) => files.remove(v.id));
        local.remove(DATA_KEY);
        await this.signOut();
      },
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
          requireActive(d);
          if (patch.username !== undefined) {
            const error = PF.usernameError(patch.username);
            if (error) throw new Error(error);
            if (Object.values(d.profiles).some((p) => p.username === patch.username && p.id !== id)) throw new Error('That username is taken.');
          }
          if (patch.displayName !== undefined && !patch.displayName.trim()) throw new Error('Your display name cannot be empty.');
          const allowed = ['username', 'displayName', 'avatarUrl', 'visibility', 'allowRequests', 'allowMessages', 'showFriends', 'discoverable'];
          Object.assign(d.profiles[id], Object.fromEntries(Object.entries(patch).filter(([k]) => allowed.includes(k))));
          if (patch.displayName !== undefined || patch.avatarUrl !== undefined || patch.username !== undefined) logActivity(d, id, 'updated_profile');
        });
      },
      async updateDetails(patch) {
        const id = requireMe();
        write((d) => { requireActive(d); Object.assign(d.details[id], clone(patch)); logActivity(d, id, 'updated_profile'); });
      },
      async getSettings() { return clone(read().settings[requireMe()]); },
      async updateSettings(patch) { const id = requireMe(); write((d) => { requireActive(d); Object.assign(d.settings[id], patch); }); },
      async getMyBan() {
        const d = read();
        const ban = d.bans[requireMe()];
        return ban ? { reason: ban.reason, createdAt: ban.createdAt } : null;
      },

      async searchProfiles(query) {
        requireMe();
        const d = read();
        const q = query.trim().replace(/^@/, '').toLowerCase();
        return Object.values(d.profiles)
          .filter((p) => p.id !== me && !p.banned && ((p.discoverable && (p.username.includes(q) || p.displayName.toLowerCase().includes(q))) || p.username === q))
          .slice(0, 40).map((p) => profileOf(d, p.id));
      },
      async discover() {
        requireMe();
        const d = read();
        const others = Object.values(d.profiles).filter((p) => p.id !== me && p.discoverable && !p.banned).map((p) => profileOf(d, p.id));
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
          requireActive(d);
          const old = new Set((d.widgets[id] || []).map((w) => w.id));
          if (widgets.some((w) => !old.has(w.id))) logActivity(d, id, 'added_widget');
          d.widgets[id] = clone(widgets);
        });
      },
      async getSocialLinks(id) { const d = read(); return canView(d, id) ? clone(d.links[id] || []) : []; },
      async saveSocialLinks(links) { const id = requireMe(); write((d) => { requireActive(d); d.links[id] = clone(links); }); },

      /* ---------- Friends ---------- */
      async getFriends(id) {
        const d = read();
        if (!canViewFriends(d, id)) return [];
        return friendIds(d, id).map((f) => profileOf(d, f)).filter((p) => p && !p.banned).sort((a, b) => a.displayName.localeCompare(b.displayName));
      },
      async getMutualFriends(id) {
        const d = read();
        return canViewFriends(d, id) ? mutualIds(d, id).map((f) => profileOf(d, f)).filter((p) => p && !p.banned) : [];
      },
      async getRequests() {
        requireMe();
        const d = read();
        return {
          incoming: d.requests.filter((r) => r.to === me).map((r) => ({ id: r.id, createdAt: r.createdAt, profile: profileOrGhost(d, r.from) })),
          outgoing: d.requests.filter((r) => r.from === me).map((r) => ({ id: r.id, createdAt: r.createdAt, profile: profileOrGhost(d, r.to) })),
        };
      },
      async sendRequest(userId) {
        requireMe();
        return write((d) => {
          requireActive(d);
          const target = d.profiles[userId];
          if (!target || userId === me || target.banned) throw new Error('You cannot add that person.');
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
          requireActive(d);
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
          requireActive(d);
          if (!areFriends(d, me, userId)) throw new Error('You can only wave at friends.');
          if (d.notifications.some((n) => n.userId === userId && n.actorId === me && n.type === 'wave' && !n.readAt)) throw new Error('Your last wave has not been seen yet.');
          notify(d, userId, 'wave', me, null);
        });
      },

      /* ---------- Following ---------- */
      async follow(userId) {
        requireMe();
        write((d) => {
          requireActive(d);
          const target = d.profiles[userId];
          if (!target || userId === me || target.banned) throw new Error('You cannot follow that person.');
          if (target.visibility !== 'public' && !areFriends(d, me, userId)) throw new Error(target.displayName + ' shares with friends only. Send a friend request instead.');
          if (!isFollowing(d, me, userId)) {
            d.follows[me + '|' + userId] = now();
            notify(d, userId, 'follow', me, null);
          }
        });
      },
      async unfollow(userId) { requireMe(); write((d) => { delete d.follows[me + '|' + userId]; }); },
      async isFollowing(userId) { requireMe(); return isFollowing(read(), me, userId); },
      async getFollowers(id) {
        const d = read();
        if (!canViewFriends(d, id)) return [];
        return followerIds(d, id).map((f) => profileOf(d, f)).filter((p) => p && !p.banned);
      },
      async getFollowing(id) {
        const d = read();
        if (!canViewFriends(d, id)) return [];
        return followingIds(d, id).map((f) => profileOf(d, f)).filter((p) => p && !p.banned);
      },

      /* ---------- Messages: direct chats and groups ---------- */
      async getConversations() {
        requireMe();
        const d = read();
        return d.conversations.filter((c) => c.members[me] && !c.members[me].hidden).map((c) => {
          const messages = visibleMessages(d, c);
          const last = messages[messages.length - 1];
          const readAt = c.members[me].lastReadAt || '';
          const people = Object.keys(c.members).map((id) => ({ profile: profileOf(d, id), role: c.members[id].role }))
            .filter((x) => x.profile).sort((a, b) => c.members[a.profile.id].joinedAt.localeCompare(c.members[b.profile.id].joinedAt) || a.profile.displayName.localeCompare(b.profile.displayName))
            .map((x) => ({ ...x.profile, role: x.role }));
          return {
            id: c.id, kind: c.kind, name: c.name, myRole: c.members[me].role, members: people,
            other: c.kind === 'direct' ? people.find((p) => p.id !== me) || PF.GHOST : null,
            lastMessage: last ? { body: last.body, createdAt: last.createdAt, senderId: last.senderId, kind: last.kind, attachmentName: last.attachment?.name || '' } : null,
            unread: messages.filter((m) => m.kind === 'text' && m.senderId !== me && m.createdAt > readAt).length,
            sortKey: c.lastMessageAt || c.createdAt,
          };
        }).sort((a, b) => b.sortKey.localeCompare(a.sortKey));
      },
      async openConversation(userId) {
        requireMe();
        return write((d) => {
          requireActive(d);
          if (!userId || userId === me || !alive(d, userId)) throw new Error('You cannot message that person.');
          let c = findDirect(d, me, userId);
          if (!c) {
            if (!canMessage(d, userId)) throw new Error((d.profiles[userId]?.displayName || 'This person') + ' only accepts messages from friends.');
            const t = now();
            c = { id: PF.uid(), kind: 'direct', name: '', key: directKey(me, userId), createdBy: me, createdAt: t, lastMessageAt: t, members: {} };
            [me, userId].forEach((id) => { c.members[id] = { role: 'member', joinedAt: t, visibleFrom: t, lastReadAt: t, hidden: false }; });
            d.conversations.push(c);
          }
          c.members[me].hidden = false;
          return c.id;
        });
      },
      async createGroup(name, memberIds) {
        requireMe();
        return write((d) => {
          requireActive(d);
          const label = String(name || '').trim();
          if (!label || label.length > PF.LIMITS.groupName) throw new Error('Give the group a name (up to ' + PF.LIMITS.groupName + ' characters).');
          const others = [...new Set(memberIds)].filter((id) => id && id !== me);
          if (others.length < 1) throw new Error('Pick at least one friend.');
          if (others.length > PF.LIMITS.groupMembers - 1) throw new Error('A group can have up to ' + PF.LIMITS.groupMembers + ' people.');
          friendsOnly(d, others);
          const t = now();
          const c = { id: PF.uid(), kind: 'group', name: label, createdBy: me, createdAt: t, lastMessageAt: t, members: {} };
          c.members[me] = { role: 'admin', joinedAt: t, visibleFrom: t, lastReadAt: t, hidden: false };
          others.forEach((id) => { c.members[id] = { role: 'member', joinedAt: t, visibleFrom: t, lastReadAt: t, hidden: false }; });
          d.conversations.push(c);
          pushMessage(d, c, me, 'system', 'created the group with ' + names(d, others));
          others.forEach((id) => notify(d, id, 'group_add', me, c.id));
          return c.id;
        });
      },
      async addGroupMembers(conversationId, memberIds) {
        requireMe();
        write((d) => {
          requireActive(d);
          const c = d.conversations.find((x) => x.id === conversationId && x.kind === 'group' && x.members[me]);
          if (!c) throw new Error('Group not found.');
          const fresh = [...new Set(memberIds)].filter((id) => id && !c.members[id]);
          if (!fresh.length) throw new Error('Those people are already in the group.');
          friendsOnly(d, fresh);
          if (Object.keys(c.members).length + fresh.length > PF.LIMITS.groupMembers) throw new Error('A group can have up to ' + PF.LIMITS.groupMembers + ' people.');
          const t = now();
          fresh.forEach((id) => { c.members[id] = { role: 'member', joinedAt: t, visibleFrom: t, lastReadAt: t, hidden: false }; });
          pushMessage(d, c, me, 'system', 'added ' + names(d, fresh));
          fresh.forEach((id) => notify(d, id, 'group_add', me, c.id));
        });
      },
      async removeGroupMember(conversationId, userId) {
        requireMe();
        write((d) => {
          const c = d.conversations.find((x) => x.id === conversationId && x.kind === 'group');
          if (!c || c.members[me]?.role !== 'admin') throw new Error('Only a group admin can remove people.');
          if (userId === me) throw new Error('Use "Leave group" to leave.');
          if (!c.members[userId]) throw new Error('That person is not in the group.');
          const name = d.profiles[userId]?.displayName || 'a member';
          delete c.members[userId];
          afterMemberRemoved(d, c);
          pushMessage(d, c, me, 'system', 'removed ' + name);
        });
      },
      async leaveGroup(conversationId) {
        requireMe();
        write((d) => {
          const c = d.conversations.find((x) => x.id === conversationId && x.kind === 'group' && x.members[me]);
          if (!c) throw new Error('Group not found.');
          pushMessage(d, c, me, 'system', 'left the group');
          delete c.members[me];
          afterMemberRemoved(d, c);
        });
      },
      async renameGroup(conversationId, name) {
        requireMe();
        write((d) => {
          requireActive(d);
          const label = String(name || '').trim();
          if (!label || label.length > PF.LIMITS.groupName) throw new Error('Give the group a name (up to ' + PF.LIMITS.groupName + ' characters).');
          const c = d.conversations.find((x) => x.id === conversationId && x.kind === 'group' && x.members[me]);
          if (!c) throw new Error('Group not found.');
          c.name = label;
          pushMessage(d, c, me, 'system', 'renamed the group to "' + label + '"');
        });
      },
      async deleteGroup(conversationId) {
        requireMe();
        write((d) => {
          const c = d.conversations.find((x) => x.id === conversationId && x.kind === 'group');
          if (!c || c.members[me]?.role !== 'admin') throw new Error('Only a group admin can delete the group.');
          d.conversations = d.conversations.filter((x) => x !== c);
          d.messages = d.messages.filter((m) => m.conversationId !== c.id);
        });
      },
      /** Removes a direct chat from my list and clears my copy of it. The other person keeps theirs. */
      async deleteChat(conversationId) {
        requireMe();
        write((d) => {
          const c = d.conversations.find((x) => x.id === conversationId && x.kind === 'direct' && x.members[me]);
          if (!c) throw new Error('Chat not found. To remove a group, leave it.');
          const t = now();
          Object.assign(c.members[me], { hidden: true, visibleFrom: t, lastReadAt: t });
          d.notifications.forEach((n) => { if (n.userId === me && n.type === 'message' && n.entityId === c.id) n.readAt = n.readAt || t; });
        });
      },
      async deleteMessage(messageId) {
        requireMe();
        write((d) => {
          const m = d.messages.find((x) => x.id === messageId && x.senderId === me && x.kind === 'text');
          if (!m) throw new Error('You can only delete your own messages.');
          d.messages = d.messages.filter((x) => x !== m);
        });
      },
      async getMessages(conversationId) {
        requireMe();
        const d = read();
        const c = ownedConversation(d, conversationId);
        return clone(visibleMessages(d, c));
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
          requireActive(d);
          const c = ownedConversation(d, conversationId);
          if (!mayPost(d, c)) throw new Error('You can no longer message this person.');
          pushMessage(d, c, me, 'text', text, attachment);
        });
      },
      async markRead(conversationId) {
        requireMe();
        const d = read();
        const c = d.conversations.find((x) => x.id === conversationId && x.members[me]);
        if (!c) return;
        const unread = d.notifications.some((n) => n.userId === me && n.type === 'message' && n.entityId === conversationId && !n.readAt);
        const last = visibleMessages(d, c).filter((m) => m.kind === 'text').pop();
        if (!unread && (!last || (c.members[me].lastReadAt || '') >= last.createdAt)) return; // nothing to change
        write((data) => {
          data.conversations.find((x) => x.id === conversationId).members[me].lastReadAt = now();
          data.notifications.forEach((n) => { if (n.userId === me && n.type === 'message' && n.entityId === conversationId) n.readAt = n.readAt || now(); });
        });
      },

      /* ---------- Videos ---------- */
      async postVideo({ file, caption, duration, thumb }) {
        const id = requireMe();
        if (!PF.VIDEO_TYPES.includes(file.type)) throw new Error('Please choose an MP4, WebM or MOV video.');
        if (file.size > PF.LIMITS.videoBytes) throw new Error('Videos must be ' + Math.round(PF.LIMITS.videoBytes / 1048576) + ' MB or smaller.');
        if (!(duration > 0) || duration > PF.LIMITS.videoSeconds) throw new Error('Videos can be up to ' + PF.LIMITS.videoSeconds / 60 + ' minutes long.');
        const videoId = PF.uid();
        const preview = thumb ? await PF.ui.readDataUrl(thumb) : '';
        requireActive(read()); // fail early, before the big file is saved
        await files.put(videoId, file);
        try {
          write((d) => {
            requireActive(d);
            d.videos.push({
              id: videoId, ownerId: id, caption: String(caption || '').trim().slice(0, PF.LIMITS.caption), mime: file.type, sizeBytes: file.size,
              duration: Math.round(duration * 100) / 100, thumb: preview, likes: [], createdAt: now(),
            });
            logActivity(d, id, 'new_video');
          });
        } catch (error) {
          await files.remove(videoId);
          throw error;
        }
        const d = read();
        return videoShape(d, d.videos.find((v) => v.id === videoId));
      },
      async getVideoFeed(tab, before, maxRows) {
        requireMe();
        const d = read();
        const limit = Math.min(Math.max(maxRows || 8, 1), 20);
        const mine = (v) => {
          const owner = d.profiles[v.ownerId];
          if (tab === 'discover') return owner.discoverable || v.ownerId === me;
          return v.ownerId === me || areFriends(d, me, v.ownerId) || isFollowing(d, me, v.ownerId);
        };
        const rows = d.videos.filter((v) => d.profiles[v.ownerId] && videoVisible(d, v) && mine(v) && (!before || v.createdAt < before))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
        return Promise.all(rows.map((v) => videoShape(d, v)));
      },
      async getVideo(id) {
        requireMe();
        const d = read();
        const v = d.videos.find((x) => x.id === id);
        return v && videoVisible(d, v) ? videoShape(d, v) : null;
      },
      async getUserVideos(ownerId) {
        requireMe();
        const d = read();
        if (!canView(d, ownerId)) return [];
        return Promise.all(d.videos.filter((v) => v.ownerId === ownerId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 60).map((v) => videoShape(d, v)));
      },
      async likeVideo(id, liked) {
        requireMe();
        return write((d) => {
          requireActive(d);
          const v = visibleVideo(d, id);
          const has = v.likes.includes(me);
          if (liked && !has) { v.likes.push(me); notify(d, v.ownerId, 'video_like', me, v.id); }
          if (!liked && has) v.likes = v.likes.filter((u) => u !== me);
          return v.likes.length;
        });
      },
      async getComments(videoId) {
        requireMe();
        const d = read();
        visibleVideo(d, videoId);
        return d.comments.filter((c) => c.videoId === videoId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-200)
          .map((c) => ({ id: c.id, videoId, userId: c.userId, author: profileOrGhost(d, c.userId), body: c.body, createdAt: c.createdAt }));
      },
      async addComment(videoId, body) {
        requireMe();
        const text = String(body || '').trim();
        if (!text) throw new Error('Write something first.');
        if (text.length > PF.LIMITS.comment) throw new Error('Comments can be up to ' + PF.LIMITS.comment + ' characters.');
        write((d) => {
          requireActive(d);
          const v = visibleVideo(d, videoId);
          d.comments.push({ id: PF.uid(), videoId, userId: me, body: text, createdAt: now() });
          notify(d, v.ownerId, 'video_comment', me, v.id);
        });
      },
      async deleteComment(commentId) {
        requireMe();
        write((d) => {
          requireActive(d);
          const c = d.comments.find((x) => x.id === commentId);
          const v = c && d.videos.find((x) => x.id === c.videoId);
          if (!c || (c.userId !== me && v?.ownerId !== me)) return;
          d.comments = d.comments.filter((x) => x !== c);
        });
      },
      async deleteVideo(id) {
        requireMe();
        write((d) => {
          requireActive(d);
          const v = d.videos.find((x) => x.id === id && x.ownerId === me);
          if (!v) throw new Error('Video not found.');
          d.videos = d.videos.filter((x) => x !== v);
          d.comments = d.comments.filter((c) => c.videoId !== id);
        });
        await files.remove(id);
      },

      /* ---------- Reports and admin tools ---------- */
      async report({ userId, videoId, reason, details }) {
        requireMe();
        write((d) => {
          requireActive(d);
          if (userId === me) throw new Error('You cannot report yourself.');
          if (!d.profiles[userId] || !canView(d, userId)) throw new Error('Account not found.');
          if (videoId && !d.videos.some((v) => v.id === videoId && v.ownerId === userId)) throw new Error('Video not found.');
          if (!PF.REPORT_REASONS.some(([key]) => key === reason)) throw new Error('Choose a reason.');
          if (d.reports.filter((r) => r.reporterId === me && r.status === 'open').length >= 20) throw new Error('You already have many open reports. Please wait until they are reviewed.');
          if (d.reports.some((r) => r.reporterId === me && r.targetId === userId && (r.videoId || null) === (videoId || null) && r.status === 'open')) return;
          d.reports.push({ id: PF.uid(), reporterId: me, targetId: userId, videoId: videoId || null, reason, details: String(details || '').trim().slice(0, PF.LIMITS.reportDetails), status: 'open', handledBy: null, handledAt: null, createdAt: now() });
        });
      },
      async getNotice() { requireMe(); const d = read(); return { body: d.notice.body || '', updatedAt: d.notice.updatedAt || '' }; },
      async adminStats() {
        requireMe();
        const d = read();
        requireAdmin(d);
        const people = Object.values(d.profiles);
        return {
          users: people.length, banned: people.filter((p) => p.banned).length, verified: people.filter((p) => p.verified).length,
          admins: people.filter((p) => p.isAdmin).length, videos: d.videos.length, openReports: d.reports.filter((r) => r.status === 'open').length,
        };
      },
      async adminUsers({ query, filter, limit } = {}) {
        requireMe();
        const d = read();
        requireAdmin(d);
        const q = String(query || '').trim().toLowerCase();
        return Object.values(d.profiles)
          .filter((p) => (!q || p.username.toLowerCase().includes(q) || p.displayName.toLowerCase().includes(q)) &&
            ({ banned: p.banned, verified: p.verified, admins: p.isAdmin }[filter] ?? true))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, Math.min(limit || 30, 100))
          .map((p) => ({ profile: profileOf(d, p.id), ban: d.bans[p.id] ? { reason: d.bans[p.id].reason, createdAt: d.bans[p.id].createdAt } : null }));
      },
      async adminSetVerified(userId, verified) {
        requireMe();
        write((d) => {
          requireAdmin(d);
          const p = d.profiles[userId];
          if (!p) throw new Error('Account not found.');
          if (p.verified === Boolean(verified)) return;
          p.verified = Boolean(verified);
          logAdmin(d, verified ? 'verify' : 'unverify', userId);
          if (verified) notify(d, userId, 'verified', me, null);
        });
      },
      async adminBan(userId, reason) {
        requireMe();
        write((d) => {
          requireAdmin(d);
          const p = d.profiles[userId];
          if (!p) throw new Error('Account not found.');
          if (userId === me) throw new Error('You cannot ban yourself.');
          if (p.isAdmin) throw new Error('Admins cannot ban other admins. Remove their admin rights first.');
          const why = String(reason || '').trim().slice(0, PF.LIMITS.banReason);
          p.banned = true;
          d.bans[userId] = { reason: why, bannedBy: me, createdAt: now() };
          d.reports.forEach((r) => { if (r.targetId === userId && r.status === 'open') Object.assign(r, { status: 'resolved', handledBy: me, handledAt: now() }); });
          logAdmin(d, 'ban', userId, why);
        });
      },
      async adminUnban(userId) {
        requireMe();
        write((d) => {
          requireAdmin(d);
          if (!d.profiles[userId]) throw new Error('Account not found.');
          d.profiles[userId].banned = false;
          delete d.bans[userId];
          logAdmin(d, 'unban', userId);
        });
      },
      async adminSetAdmin(userId, makeAdmin) {
        requireMe();
        write((d) => {
          requireAdmin(d);
          const p = d.profiles[userId];
          if (!p) throw new Error('Account not found.');
          if (makeAdmin && p.banned) throw new Error('Unban this account before making it an admin.');
          if (!makeAdmin && p.isAdmin && Object.values(d.profiles).filter((x) => x.isAdmin && !x.banned).length <= 1) throw new Error('There must always be at least one admin.');
          if (p.isAdmin === Boolean(makeAdmin)) return;
          p.isAdmin = Boolean(makeAdmin);
          logAdmin(d, makeAdmin ? 'make_admin' : 'remove_admin', userId);
        });
      },
      async adminRemoveVideo(videoId, reason) {
        requireMe();
        write((d) => {
          requireAdmin(d);
          const v = d.videos.find((x) => x.id === videoId);
          if (!v) throw new Error('Video not found.');
          d.reports.forEach((r) => { if (r.videoId === videoId && r.status === 'open') Object.assign(r, { status: 'resolved', handledBy: me, handledAt: now() }); });
          d.videos = d.videos.filter((x) => x !== v);
          d.comments = d.comments.filter((c) => c.videoId !== videoId);
          notify(d, v.ownerId, 'video_removed', me, null);
          logAdmin(d, 'remove_video', v.ownerId, String(reason || '').trim().slice(0, PF.LIMITS.banReason));
        });
        await files.remove(videoId);
      },
      async adminRemoveComment(commentId) {
        requireMe();
        write((d) => {
          requireAdmin(d);
          const c = d.comments.find((x) => x.id === commentId);
          if (!c) throw new Error('Comment not found.');
          d.comments = d.comments.filter((x) => x !== c);
          logAdmin(d, 'remove_comment', c.userId);
        });
      },
      async adminReports(status) {
        requireMe();
        const d = read();
        requireAdmin(d);
        return d.reports.filter((r) => r.status === (status || 'open')).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100).map((r) => {
          const v = r.videoId && d.videos.find((x) => x.id === r.videoId);
          return {
            id: r.id, reason: r.reason, details: r.details, status: r.status, createdAt: r.createdAt,
            reporter: profileOrGhost(d, r.reporterId), target: profileOrGhost(d, r.targetId),
            video: v ? { id: v.id, caption: v.caption, thumbUrl: v.thumb || '' } : null,
          };
        });
      },
      async adminResolveReport(reportId, status) {
        requireMe();
        write((d) => {
          requireAdmin(d);
          const r = d.reports.find((x) => x.id === reportId);
          if (!r) throw new Error('Report not found.');
          Object.assign(r, { status, handledBy: status === 'open' ? null : me, handledAt: status === 'open' ? null : now() });
          logAdmin(d, 'report_' + status, r.targetId);
        });
      },
      async adminSetNotice(body) {
        requireMe();
        write((d) => {
          requireAdmin(d);
          const text = String(body || '').trim().slice(0, PF.LIMITS.notice);
          d.notice = { body: text, updatedBy: me, updatedAt: now() };
          logAdmin(d, text ? 'set_notice' : 'clear_notice', null, text);
        });
      },
      async adminLog() {
        requireMe();
        const d = read();
        requireAdmin(d);
        return [...d.adminLog].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100).map((l) => ({
          id: l.id, action: l.action, detail: l.detail, createdAt: l.createdAt,
          admin: l.adminId ? profileOrGhost(d, l.adminId) : null, target: l.targetId ? profileOrGhost(d, l.targetId) : null,
        }));
      },

      /* ---------- Notifications and activity ---------- */
      async getNotifications() {
        requireMe();
        const d = read();
        return d.notifications.filter((n) => n.userId === me).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 80)
          .map((n) => ({ id: n.id, type: n.type, entityId: n.entityId, createdAt: n.createdAt, read: Boolean(n.readAt), actor: profileOrGhost(d, n.actorId) }));
      },
      async markNotificationRead(id) { requireMe(); write((d) => d.notifications.forEach((n) => { if (n.id === id && n.userId === me) n.readAt = n.readAt || now(); })); },
      async markAllRead() { requireMe(); write((d) => d.notifications.forEach((n) => { if (n.userId === me) n.readAt = n.readAt || now(); })); },
      async clearRead() { requireMe(); write((d) => { d.notifications = d.notifications.filter((n) => n.userId !== me || !n.readAt); }); },
      async getActivity() {
        requireMe();
        const d = read();
        return d.activity.filter((a) => (a.actorId === me || areFriends(d, me, a.actorId)) && profileOf(d, a.actorId))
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
        const mine = d.conversations.filter((c) => c.members[id]).map((c) => c.id);
        return {
          profile: d.profiles[id], details: d.details[id], settings: d.settings[id], widgets: d.widgets[id], links: d.links[id],
          friends: friendIds(d, id).map((f) => d.profiles[f]?.username),
          following: followingIds(d, id).map((f) => d.profiles[f]?.username),
          videos: d.videos.filter((v) => v.ownerId === id).map(({ thumb, ...rest }) => rest),
          comments: d.comments.filter((c) => c.userId === id),
          messages: d.messages.filter((m) => mine.includes(m.conversationId) && visibleMessages(d, d.conversations.find((c) => c.id === m.conversationId)).includes(m)),
          notifications: d.notifications.filter((n) => n.userId === id),
        };
      },
    };
  };
})();
