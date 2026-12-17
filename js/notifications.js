/* Notifications page, plus the row used on Home. */
(function () {
  'use strict';
  const PF = window.PF;
  const h = PF.h;

  const notes = (PF.notes = {});

  notes.describe = function (n) {
    const name = n.actor?.displayName || 'Someone';
    const profile = n.actor ? PF.social.profileHref(n.actor) : '#/home';
    switch (n.type) {
      case 'friend_request': return { text: name + ' sent you a friend request', href: '#/friends/requests' };
      case 'friend_accept': return { text: name + ' accepted your friend request', href: profile };
      case 'message': return { text: 'New message from ' + name, href: '#/messages/' + (n.entityId || '') };
      case 'wave': return { text: name + ' waved at you', href: profile };
      case 'follow': return { text: name + ' started following you', href: profile };
      case 'group_add': return { text: name + ' added you to a group chat', href: '#/messages/' + (n.entityId || '') };
      case 'video_like': return { text: name + ' liked your video', href: '#/v/' + (n.entityId || '') };
      case 'video_comment': return { text: name + ' commented on your video', href: '#/v/' + (n.entityId || '') };
      case 'verified': return { text: 'Your account was verified. You now have the check next to your name.', href: '#/profile' };
      case 'video_removed': return { text: 'An admin removed one of your videos for breaking the rules.', href: '#/home' };
      default: return { text: 'New activity from ' + name, href: profile };
    }
  };

  notes.row = function (n) {
    const info = notes.describe(n);
    return h('a', {
      class: 'row', href: info.href,
      on: { click: () => { if (!n.read) PF.db.markNotificationRead(n.id).then(PF.app.refreshBadges).catch(PF.ui.error); } },
    },
    PF.ui.avatar(n.actor),
    h('span', { class: 'grow' }, h('span', {}, info.text), h('span', { class: 'handle' }, PF.ui.ago(n.createdAt))),
    n.read ? null : h('span', { class: 'dot', role: 'img', 'aria-label': 'Unread' }));
  };

  PF.views.notifications = async function (root, params, context) {
    const list = h('section', { class: 'glass card' });
    const actions = h('div', { class: 'btn-row' });

    async function load() {
      const [items, relations] = await Promise.all([PF.db.getNotifications(), PF.social.relations()]);
      if (!context.alive()) return;
      const done = async () => { PF.app.refreshBadges(); await load(); };
      actions.replaceChildren(
        PF.ui.button('Mark all as read', async () => { await PF.db.markAllRead(); await done(); }, { class: 'small', icon: 'check' }),
        PF.ui.button('Clear read', async () => { await PF.db.clearRead(); await done(); }, { class: 'small ghost', icon: 'trash' }));
      actions.querySelectorAll('button')[0].disabled = !items.some((n) => !n.read);
      actions.querySelectorAll('button')[1].disabled = !items.some((n) => n.read);

      if (!items.length) {
        list.replaceChildren(PF.ui.empty('You are all caught up.'));
        return;
      }
      list.replaceChildren(...items.map((n) => {
        const pending = n.type === 'friend_request' && n.actor && relations.incoming.has(n.actor.id);
        const row = notes.row(n);
        const extra = pending
          ? h('div', { class: 'btn-row' }, PF.social.buttons(n.actor, relations, done, true))
          : n.read ? null : PF.ui.button('Mark read', async () => { await PF.db.markNotificationRead(n.id); await done(); }, { class: 'small ghost' });
        return h('div', { class: 'row' }, h('div', { class: 'grow' }, row), extra);
      }));
    }

    await load();
    if (!context.alive()) return;
    root.replaceChildren(h('div', { class: 'page' },
      h('div', { class: 'page-head' }, h('h1', { class: 'page-title fade-text' }, 'Notifications'), actions), list));
    return { onEvent: load };
  };
})();
