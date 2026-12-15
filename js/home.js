/* Home: a calm starting point. No ranked feed, just people and what is new. */
(function () {
  'use strict';
  const PF = window.PF;
  const h = PF.h;

  const ACTIONS = {
    joined: 'joined Portfolio',
    updated_profile: 'updated their profile',
    added_widget: 'added something new to their page',
    new_friend: 'made a new friend',
  };
  const MINE = {
    joined: 'You joined Portfolio',
    updated_profile: 'You updated your profile',
    added_widget: 'You added something to your page',
    new_friend: 'You made a new friend',
  };

  const card = (title, children, moreHref, moreLabel) => h('section', { class: 'glass card' },
    h('h2', { class: 'fade-text' }, title), children,
    moreHref ? h('p', { style: { 'margin-top': '10px' } }, h('a', { href: moreHref }, moreLabel)) : null);

  PF.views.home = async function (root, params, context) {
    async function load() {
      const me = PF.db.getUserId();
      const [profile, conversations, notifications, activity, discovered, relations] = await Promise.all([
        PF.db.getProfile(me), PF.db.getConversations(), PF.db.getNotifications(), PF.db.getActivity(), PF.db.discover(), PF.social.relations(),
      ]);
      if (!context.alive()) return;

      const recent = conversations.filter((c) => c.lastMessage).slice(0, 3);
      const friendActivity = activity.filter((a) => a.actor && a.actor.id !== me).slice(0, 5);
      const myActivity = activity.filter((a) => a.actor && a.actor.id === me).slice(0, 4);

      const somebodyElse = discovered.recent.length > 0;
      const start = relations.list.length ? null : h('section', { class: 'glass card' },
        h('h2', { class: 'fade-text' }, somebodyElse ? 'Add your first friend' : 'It’s quiet so far'),
        h('p', {}, somebodyElse ? 'Friends can see each other’s updates and send messages.'
          : PF.db.mode === 'local' ? 'No one else has an account on this device yet. Make your page your own in the meantime.'
          : 'You’re one of the first here. Invite people you know, and make your page your own.'),
        h('div', { class: 'btn-row', style: { 'margin-top': '10px' } },
          somebodyElse ? PF.ui.button('Find people', () => PF.nav.go('explore'), { icon: 'userPlus' }) : null,
          PF.social.inviteButton()));

      const activityRow = (a, text) => h('a', { class: 'row', href: PF.social.profileHref(a.actor) },
        PF.ui.avatar(a.actor), h('span', { class: 'grow' }, h('span', {}, text), h('span', { class: 'handle' }, PF.ui.ago(a.createdAt))));

      root.replaceChildren(h('div', { class: 'page' },
        h('section', { class: 'glass card hero' },
          PF.ui.avatar(profile),
          h('div', {}, h('h1', { class: 'fade-text' }, 'Welcome, ' + profile.displayName.split(' ')[0]), h('span', { class: 'handle' }, '@' + profile.username)),
          h('div', { class: 'btn-row' },
            PF.ui.button('My profile', () => PF.nav.go('profile'), { icon: 'user' }),
            PF.ui.button('Edit it', () => PF.nav.go('profile/edit'), { class: 'ghost', icon: 'pencil' }))),
        start,
        h('div', { class: 'home-grid' },
          card('Recent messages', recent.length
            ? recent.map((c) => h('a', { class: 'row', href: '#/messages/' + c.id },
              PF.ui.avatar(c.other),
              h('span', { class: 'grow' }, h('span', { class: 'truncate' }, c.other.displayName),
                h('span', { class: 'handle truncate' }, (c.lastMessage.senderId === me ? 'You: ' : '') + (c.lastMessage.body || c.lastMessage.attachmentName))),
              c.unread ? h('span', { class: 'dot', role: 'img', 'aria-label': 'Unread' }) : null))
            : PF.ui.empty('No messages yet.'), '#/messages', 'Open messages'),
          card('Notifications', notifications.length ? notifications.slice(0, 4).map(PF.notes.row) : PF.ui.empty('Nothing new.'), '#/notifications', 'See all'),
          card('Friend activity', friendActivity.length
            ? friendActivity.map((a) => activityRow(a, a.actor.displayName + ' ' + (ACTIONS[a.type] || 'did something')))
            : PF.ui.empty('When your friends change their pages, it shows here.')),
          card('Your recent activity', myActivity.length
            ? myActivity.map((a) => activityRow(a, MINE[a.type] || 'You did something'))
            : PF.ui.empty('Nothing yet. Try editing your profile.'))),
        discovered.suggested.length ? h('section', {},
          h('h2', { class: 'section-title fade-text' }, 'People you might like'),
          h('div', { class: 'card-grid' }, discovered.suggested.slice(0, 4).map((p) => PF.social.userCard(p, relations, load)))) : null));
    }
    await load();
    return { onEvent: load };
  };
})();
