/* Friend relationships, profile cards and the Friends page. */
(function () {
  'use strict';
  const PF = window.PF;
  const h = PF.h;

  const social = (PF.social = {});

  /** Everything needed to know how the logged-in person relates to anyone else. */
  social.relations = async function () {
    const [friends, requests] = await Promise.all([PF.db.getFriends(PF.db.getUserId()), PF.db.getRequests()]);
    return {
      list: friends,
      requests,
      friends: new Set(friends.map((f) => f.id)),
      incoming: new Map(requests.incoming.map((r) => [r.profile.id, r.id])),
      outgoing: new Map(requests.outgoing.map((r) => [r.profile.id, r.id])),
    };
  };

  /** Buttons for the current relationship. onChange runs after any action. */
  social.buttons = function (profile, relations, onChange, small) {
    const cls = small ? 'small ' : '';
    const act = (label, work, opts) => PF.ui.button(label, async () => {
      await work();
      PF.app.refreshBadges();
      await onChange();
    }, opts);

    if (profile.id === PF.db.getUserId()) return [];
    if (relations.friends.has(profile.id)) {
      return [
        PF.ui.button('Message', () => social.message(profile), { class: cls, icon: 'messages' }),
        act('Remove', async () => {
          if (await PF.ui.confirm('Remove friend?', `Remove ${profile.displayName} from your friends?`, 'Remove')) await PF.db.removeFriend(profile.id);
        }, { class: cls + 'ghost', ariaLabel: 'Remove ' + profile.displayName + ' from friends' }),
      ];
    }
    if (relations.incoming.has(profile.id)) {
      const id = relations.incoming.get(profile.id);
      return [
        act('Accept', () => PF.db.respondRequest(id, true), { class: cls, icon: 'check' }),
        act('Decline', () => PF.db.respondRequest(id, false), { class: cls + 'ghost' }),
      ];
    }
    if (relations.outgoing.has(profile.id)) {
      return [act('Cancel request', () => PF.db.cancelRequest(relations.outgoing.get(profile.id)), { class: cls + 'ghost' })];
    }
    if (!profile.allowRequests) return [h('span', { class: 'hint' }, 'Not accepting requests')];
    return [act('Add friend', async () => {
      const result = await PF.db.sendRequest(profile.id);
      PF.ui.toast(result === 'friends' ? 'You are now friends!' : 'Friend request sent.');
    }, { class: cls, icon: 'userPlus' })];
  };

  social.message = async function (profile) {
    const id = await PF.db.openConversation(profile.id);
    PF.nav.go('messages/' + id);
  };

  social.profileHref = (profile) => '#/u/' + encodeURIComponent(profile.username);

  /** Only offered with a database: without one, a link would open a separate, empty copy. */
  social.inviteButton = function () {
    if (PF.db.mode !== 'supabase') return null;
    return PF.ui.button('Copy invite link', () => PF.ui.copy(location.href.split('#')[0], 'Invite link copied. Send it to a friend.', 'Your invite link'), { icon: 'share' });
  };

  social.userCard = function (profile, relations, onChange) {
    const mutual = profile.mutualCount;
    return h('article', { class: 'user-card glass' },
      h('a', { href: social.profileHref(profile), 'aria-label': 'Open ' + profile.displayName + '’s profile' }, PF.ui.avatar(profile)),
      h('a', { class: 'name', href: social.profileHref(profile) }, profile.displayName),
      h('span', { class: 'handle' }, '@' + profile.username),
      mutual ? h('span', { class: 'hint' }, mutual + (mutual === 1 ? ' mutual friend' : ' mutual friends')) : null,
      h('div', { class: 'btn-row' }, social.buttons(profile, relations, onChange, true)));
  };

  PF.views.friends = async function (root, params, context) {
    let tab = params.tab === 'requests' ? 'requests' : 'friends';
    let relations;
    let mutual = new Map();
    let filter = '';

    async function load() {
      relations = await social.relations();
      const counts = await Promise.all(relations.list.map((f) => PF.db.getMutualFriends(f.id)));
      mutual = new Map(relations.list.map((f, i) => [f.id, counts[i].length]));
    }

    const body = h('div', {});
    const tabs = h('div', { class: 'tabs', role: 'tablist' });
    const reload = async () => { await load(); if (context.alive()) draw(); };

    function drawList() {
      if (tab === 'friends') {
        const q = filter.toLowerCase();
        const list = relations.list.filter((f) => !q || f.displayName.toLowerCase().includes(q) || f.username.includes(q));
        body.replaceChildren(list.length
          ? h('div', { class: 'card-grid' }, list.map((f) => social.userCard({ ...f, mutualCount: mutual.get(f.id) }, relations, reload)))
          : PF.ui.empty(filter ? 'No friends match that search.' : 'No friends yet.', filter ? null
            : h('div', { class: 'btn-row' }, PF.ui.button('Find people', () => PF.nav.go('explore')), social.inviteButton())));
        return;
      }
      const section = (title, requests, empty) => h('section', { class: 'glass card' },
        h('h2', {}, title),
        requests.length ? requests.map((r) => h('div', { class: 'row' },
          h('a', { href: social.profileHref(r.profile) }, PF.ui.avatar(r.profile)),
          h('div', { class: 'grow' }, h('a', { class: 'truncate', href: social.profileHref(r.profile) }, r.profile.displayName),
            h('span', { class: 'handle' }, '@' + r.profile.username + ' · ' + PF.ui.ago(r.createdAt))),
          h('div', { class: 'btn-row' }, social.buttons(r.profile, relations, reload, true)))) : PF.ui.empty(empty));
      body.replaceChildren(h('div', { class: 'page', style: { 'padding-top': '0' } },
        section('Received', relations.requests.incoming, 'No requests waiting.'),
        section('Sent', relations.requests.outgoing, 'You have no pending requests.')));
    }

    function draw() {
      const tabButton = (id, label) => h('button', {
        type: 'button', role: 'tab', 'aria-selected': String(tab === id),
        on: { click: () => { tab = id; history.replaceState(null, '', id === 'requests' ? '#/friends/requests' : '#/friends'); draw(); } },
      }, label);
      tabs.replaceChildren(tabButton('friends', `Friends (${relations.list.length})`), tabButton('requests', `Requests (${relations.requests.incoming.length})`));
      search.hidden = tab !== 'friends';
      drawList();
    }

    const search = h('input', { class: 'input', type: 'search', placeholder: 'Search your friends', 'aria-label': 'Search your friends', on: { input: (e) => { filter = e.target.value; drawList(); } } });

    const addInput = h('input', { class: 'input', placeholder: 'Add by username', 'aria-label': 'Add a friend by username', maxlength: '25', style: { width: '220px' } });
    const addForm = h('form', { class: 'btn-row' }, addInput, PF.ui.button('Send request', null, { type: 'submit', icon: 'userPlus' }));
    addForm.addEventListener('submit', (event) => {
      event.preventDefault();
      PF.ui.run(addForm.querySelector('button'), async () => {
        const name = addInput.value.trim().replace(/^@/, '').toLowerCase();
        if (!name) return;
        const person = await PF.db.getProfileByUsername(name);
        if (!person || person.id === PF.db.getUserId()) throw new Error('No one else has the username @' + name + '.');
        const result = await PF.db.sendRequest(person.id);
        PF.ui.toast(result === 'friends' ? 'You are now friends!' : 'Friend request sent to ' + person.displayName + '.');
        addInput.value = '';
        PF.app.refreshBadges();
        await reload();
      });
    });

    await load();
    if (!context.alive()) return;
    root.replaceChildren(h('div', { class: 'page' },
      h('div', { class: 'page-head' }, h('h1', { class: 'page-title fade-text' }, 'Friends'), addForm),
      tabs, search, body));
    draw();
    return { onEvent: reload };
  };
})();
