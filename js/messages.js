/* Private messages: direct chats and group chats (sidebar, history, composer, attachments, deleting). */
(function () {
  'use strict';
  const PF = window.PF;
  const h = PF.h;

  const isPhone = () => window.matchMedia('(max-width: 760px)').matches;

  PF.chat = {
    title: (c) => (c.kind === 'group' ? c.name : c.other.displayName),
    avatar(c) {
      if (c.kind !== 'group') return PF.ui.avatar(c.other);
      return h('span', { class: 'avatar group-avatar' }, PF.icon('group'));
    },
  };

  /** A list of friends with tick boxes. Returns { node, chosen() }. */
  function friendPicker(friends, emptyText) {
    const boxes = new Map();
    const node = friends.length
      ? h('div', { class: 'pick-list' }, friends.map((friend) => {
        const box = h('input', { type: 'checkbox', value: friend.id });
        boxes.set(friend.id, box);
        return h('label', { class: 'row pick' }, box, PF.ui.avatar(friend),
          h('span', { class: 'grow' }, PF.ui.name(friend), h('span', { class: 'handle' }, '@' + friend.username)));
      }))
      : PF.ui.empty(emptyText);
    return { node, chosen: () => [...boxes].filter(([, box]) => box.checked).map(([id]) => id) };
  }

  PF.views.messages = async function (root, params, context) {
    const me = PF.db.getUserId();
    let conversations = await PF.db.getConversations();
    if (!context.alive()) return;

    let activeId = params.conversationId;
    if (!activeId && !isPhone() && conversations.length) {
      activeId = conversations[0].id;
      history.replaceState(null, '', '#/messages/' + activeId);
    }
    let pending = null; // attachment waiting to be sent
    let signature = '';
    let log = null;
    let head = null;
    const people = new Map(); // names of people who sent messages, including those who have since left a group
    const rememberPeople = () => conversations.forEach((c) => (c.members || []).forEach((m) => people.set(m.id, m)));
    rememberPeople();

    const sideList = h('div', { class: 'convo-list' });
    const phoneList = h('div', { class: 'convo-list' });
    const current = () => conversations.find((c) => c.id === activeId);

    async function reloadConversations() {
      conversations = await PF.db.getConversations();
      rememberPeople();
      if (context.alive()) drawLists();
    }

    /* ---------- Starting chats ---------- */
    function newConversation() {
      PF.ui.run(null, async () => {
        const friends = await PF.db.getFriends(me);
        PF.ui.modal({
          title: 'New message',
          content: friends.length
            ? h('div', {}, friends.map((friend) => h('button', {
              type: 'button', class: 'row', style: { width: '100%', 'text-align': 'left' },
              on: { click: () => PF.ui.run(null, async () => { PF.ui.closeDialogs(); await PF.social.message(friend); }) },
            }, PF.ui.avatar(friend), h('span', { class: 'grow' }, PF.ui.name(friend), h('span', { class: 'handle' }, '@' + friend.username)))))
            : PF.ui.empty('Add some friends first.', PF.ui.button('Find people', () => { PF.ui.closeDialogs(); PF.nav.go('explore'); })),
        });
      });
    }

    function newGroup() {
      PF.ui.run(null, async () => {
        const friends = await PF.db.getFriends(me);
        const name = h('input', { class: 'input', maxlength: String(PF.LIMITS.groupName), placeholder: 'Group name', 'aria-label': 'Group name' });
        const picker = friendPicker(friends, 'Groups are made from your friends. Add some friends first.');
        PF.ui.modal({
          title: 'New group chat',
          content: h('div', { class: 'stack' }, name,
            h('p', { class: 'hint' }, 'Pick friends to add (up to ' + (PF.LIMITS.groupMembers - 1) + '). Everyone in a group can read everything said after they join.'), picker.node),
          actions: (close) => [
            PF.ui.button('Cancel', close, { class: 'ghost' }),
            PF.ui.button('Create group', async () => {
              const ids = picker.chosen();
              if (!name.value.trim()) { name.focus(); throw new Error('Give the group a name.'); }
              if (!ids.length) throw new Error('Pick at least one friend.');
              const id = await PF.db.createGroup(name.value.trim(), ids);
              close();
              await reloadConversations();
              PF.app.refreshBadges();
              PF.nav.go('messages/' + id);
            }, { icon: 'group' }),
          ],
        });
      });
    }

    /* ---------- Group details ---------- */
    function groupInfo() {
      const box = h('div', { class: 'stack' });
      const modal = PF.ui.modal({ title: 'Group details', content: box });

      async function changed(message) {
        await reloadConversations();
        if (message) PF.ui.toast(message);
        if (!current()) { modal.close(); PF.nav.go('messages'); return; }
        drawHead();
        await loadThread(true);
        render();
      }

      async function render() {
        const c = current();
        if (!c) return;
        const admin = c.myRole === 'admin';
        const nameInput = h('input', { class: 'input', value: c.name, maxlength: String(PF.LIMITS.groupName), 'aria-label': 'Group name' });
        const rename = h('form', { class: 'btn-row nowrap' }, nameInput, PF.ui.button('Rename', null, { type: 'submit', class: 'ghost' }));
        rename.addEventListener('submit', (event) => {
          event.preventDefault();
          if (nameInput.value.trim() === c.name) return;
          PF.ui.run(rename.querySelector('button'), async () => { await PF.db.renameGroup(c.id, nameInput.value); await changed('Group renamed.'); });
        });

        const members = h('div', {}, c.members.map((m) => h('div', { class: 'row' },
          h('a', { href: PF.social.profileHref(m), on: { click: () => modal.close() } }, PF.ui.avatar(m)),
          h('div', { class: 'grow' }, PF.ui.name(m), h('span', { class: 'handle' }, '@' + m.username + (m.id === me ? ' · you' : ''))),
          m.role === 'admin' ? h('span', { class: 'chip' }, 'Admin') : null,
          admin && m.id !== me
            ? PF.ui.button('Remove', async () => {
              if (!(await PF.ui.confirm('Remove from group?', 'Remove ' + m.displayName + ' from “' + c.name + '”?', 'Remove'))) return;
              await PF.db.removeGroupMember(c.id, m.id);
              await changed(m.displayName + ' was removed.');
            }, { class: 'small ghost', ariaLabel: 'Remove ' + m.displayName + ' from the group' })
            : null)));

        const addBox = h('div', {});
        const friends = (await PF.db.getFriends(me)).filter((f) => !c.members.some((m) => m.id === f.id));
        const picker = friendPicker(friends, c.members.length >= PF.LIMITS.groupMembers ? 'This group is full.' : 'All of your friends are already in this group.');
        addBox.append(picker.node);
        if (friends.length && c.members.length < PF.LIMITS.groupMembers) {
          addBox.append(PF.ui.button('Add to group', async () => {
            const ids = picker.chosen();
            if (!ids.length) throw new Error('Tick the friends you want to add.');
            await PF.db.addGroupMembers(c.id, ids);
            await changed('Added to the group.');
          }, { icon: 'userPlus', class: 'add-members' }));
        }

        const danger = [
          PF.ui.button('Leave group', async () => {
            if (!(await PF.ui.confirm('Leave this group?', 'You will stop receiving its messages and can only come back if a member adds you. Your past messages stay in the group.', 'Leave'))) return;
            await PF.db.leaveGroup(c.id);
            modal.close();
            await reloadConversations();
            PF.app.refreshBadges();
            PF.nav.go('messages');
            PF.ui.toast('You left the group.');
          }, { class: 'danger', icon: 'logout' }),
          admin ? PF.ui.button('Delete group', async () => {
            if (!(await PF.ui.confirm('Delete this group for everyone?', 'All messages in “' + c.name + '” will be deleted for every member. This cannot be undone.', 'Delete group'))) return;
            await PF.db.deleteGroup(c.id);
            modal.close();
            await reloadConversations();
            PF.nav.go('messages');
            PF.ui.toast('Group deleted.');
          }, { class: 'danger', icon: 'trash' }) : null,
        ];

        box.replaceChildren(
          h('section', {}, h('h3', {}, 'Name'), rename),
          h('section', {}, h('h3', {}, 'Members (' + c.members.length + '/' + PF.LIMITS.groupMembers + ')'), members),
          h('section', {}, h('h3', {}, 'Add friends'), addBox),
          h('div', { class: 'btn-row' }, danger));
      }
      render().catch(PF.ui.error);
    }

    /* ---------- The list ---------- */
    function previewOf(c) {
      const last = c.lastMessage;
      if (!last) return c.kind === 'group' ? 'New group' : 'No messages yet';
      const who = (id) => (id === me ? 'You' : (people.get(id)?.displayName || 'Someone').split(' ')[0]);
      if (last.kind === 'system') return who(last.senderId) + ' ' + last.body;
      const text = last.body || last.attachmentName;
      return c.kind === 'group' || last.senderId === me ? who(last.senderId) + ': ' + text : text;
    }

    function drawList(container) {
      container.replaceChildren(...conversations.map((c) => h('button', {
        type: 'button', class: 'convo glass', 'aria-current': String(c.id === activeId),
        on: { click: () => PF.nav.go('messages/' + c.id) },
      },
      PF.chat.avatar(c),
      h('span', { class: 'text' }, h('span', { class: 'truncate fade-text' }, PF.chat.title(c)), h('span', { class: 'preview truncate' }, previewOf(c))),
      c.unread ? h('span', { class: 'dot', role: 'img', 'aria-label': c.unread + ' unread' }) : null)));
      container.append(
        h('button', { type: 'button', class: 'convo convo-new glass', on: { click: newConversation } },
          h('span', { class: 'plus' }, PF.icon('plus')), h('span', { class: 'text' }, 'New message')),
        h('button', { type: 'button', class: 'convo convo-new glass', on: { click: newGroup } },
          h('span', { class: 'plus' }, PF.icon('group')), h('span', { class: 'text' }, 'New group')));
    }

    function drawLists() {
      drawList(sideList);
      drawList(phoneList);
    }

    /* ---------- The thread ---------- */
    function attachmentNode(a) {
      if (PF.ui.IMAGE_TYPES.includes(a.type) && PF.safeImage(a.url)) {
        return h('a', { href: a.url.startsWith('data:') ? undefined : a.url, target: '_blank', rel: 'noopener noreferrer' }, h('img', { src: PF.safeImage(a.url), alt: a.name }));
      }
      const href = /^(https?:|data:)/.test(a.url) ? a.url : undefined;
      return h('a', { class: 'file-chip', href, download: a.name, target: '_blank', rel: 'noopener noreferrer' }, PF.icon('file'), a.name || 'Attachment');
    }

    const personName = (id) => (id === me ? 'You' : people.get(id)?.displayName || 'Someone');

    function deleteOwnMessage(message) {
      return PF.ui.button('', async () => {
        if (!(await PF.ui.confirm('Delete this message?', 'It will be removed for everyone in this chat.', 'Delete'))) return;
        await PF.db.deleteMessage(message.id);
        await loadThread(false);
        await reloadConversations();
      }, { class: 'msg-delete icon-only', icon: 'trash', ariaLabel: 'Delete this message' });
    }

    function drawMessages(messages, conversation, forceScroll) {
      const next = messages.map((m) => m.id).join();
      if (next === signature && !forceScroll) return;
      signature = next;
      const group = conversation.kind === 'group';
      const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 140;
      const nodes = [];
      let previous = null;
      for (const m of messages) {
        const day = new Date(m.createdAt).toDateString();
        const newDay = !previous || new Date(previous.createdAt).toDateString() !== day;
        if (newDay) nodes.push(h('div', { class: 'day' }, PF.ui.day(m.createdAt)));
        if (m.kind === 'system') {
          nodes.push(h('div', { class: 'sys-line' }, h('span', {}, personName(m.senderId) + ' ' + m.body)));
          previous = null;
          continue;
        }
        const mine = m.senderId === me;
        const grouped = !newDay && previous && previous.kind !== 'system' && previous.senderId === m.senderId && new Date(m.createdAt) - new Date(previous.createdAt) < 5 * 60000;
        const who = mine ? 'You' : personName(m.senderId);
        nodes.push(h('div', { class: 'msg' + (mine ? ' mine' : '') },
          grouped ? h('span', { class: 'sr-only' }, who + ', ' + PF.ui.clock(m.createdAt))
            : h('div', { class: 'msg-head' }, h('span', { class: 'fade-text' }, (mine || !group ? who.split(' ')[0] : who) + ':'), h('time', { datetime: m.createdAt }, PF.ui.clock(m.createdAt))),
          h('div', { class: 'bubble glass' },
            m.attachment ? attachmentNode(m.attachment) : null,
            m.body ? h('div', { class: 'body' }, m.body) : null,
            mine ? deleteOwnMessage(m) : null)));
        previous = m;
      }
      const empty = group ? 'Say hello to the group.' : 'Say hello to ' + conversation.other.displayName + '.';
      log.replaceChildren(...(nodes.length ? nodes : [h('p', { class: 'chat-empty' }, empty)]));
      if (forceScroll || nearBottom) log.scrollTop = log.scrollHeight;
    }

    async function loadThread(forceScroll) {
      const conversation = current();
      if (!conversation || !log) return;
      const messages = await PF.db.getMessages(activeId);
      if (!context.alive()) return;
      // People who have left a group still have their name on the messages they sent.
      for (const id of new Set(messages.map((m) => m.senderId))) {
        if (!people.has(id)) {
          const profile = await PF.db.getProfile(id).catch(() => null);
          if (profile) people.set(id, profile);
        }
      }
      drawMessages(messages, conversation, forceScroll);
      if (document.visibilityState === 'visible') {
        await PF.db.markRead(activeId);
        if (conversation.unread) {
          conversation.unread = 0;
          drawLists();
        }
        PF.app.refreshBadges();
      }
    }

    function composer() {
      const preview = h('div', { class: 'attachment-preview', hidden: true });
      const text = h('textarea', { rows: 1, maxlength: String(PF.LIMITS.message), 'aria-label': 'Message', placeholder: 'Write a message' });
      const setFile = (file) => {
        pending = file;
        preview.hidden = !file;
        preview.replaceChildren(...(file ? [PF.icon('file'), h('span', { class: 'truncate' }, file.name), PF.ui.iconButton('x', 'Remove attachment', () => setFile(null))] : []));
      };
      const clip = PF.ui.iconButton('clip', 'Attach a file', async () => {
        const [file] = await PF.ui.pickFiles('');
        if (file) setFile(file);
        text.focus();
      });
      const send = h('button', { type: 'submit', class: 'round glass strong', 'aria-label': 'Send message', title: 'Send' }, PF.icon('send', { gradient: true }));
      const form = h('form', { class: 'composer' }, h('div', { class: 'composer-pill glass strong' }, clip, text), send);
      const resize = () => { text.style.height = 'auto'; text.style.height = text.scrollHeight + 'px'; };
      text.addEventListener('input', resize);
      text.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
      });
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (send.disabled) return;
        const body = text.value.trim();
        const file = pending;
        if (!body && !file) return text.focus();
        PF.ui.run(send, async () => {
          await PF.db.sendMessage(activeId, { body, file });
          text.value = '';
          resize();
          setFile(null);
          await reloadConversations();
          await loadThread(true);
          text.focus();
        });
      });
      return [preview, form];
    }

    async function deleteChat() {
      const c = current();
      if (!c) return;
      const ok = await PF.ui.confirm('Delete this chat?',
        'It disappears from your list and your copy of the messages is cleared. ' + c.other.displayName + ' keeps their copy, and a new message from either of you starts the chat again from that point.', 'Delete chat');
      if (!ok) return;
      await PF.db.deleteChat(c.id);
      await reloadConversations();
      PF.app.refreshBadges();
      PF.nav.go('messages');
      PF.ui.toast('Chat deleted.');
    }

    function drawHead() {
      const c = current();
      if (!c || !head) return;
      const back = PF.ui.iconButton('back', 'Back to conversations', () => PF.nav.go('messages'), 'back');
      if (c.kind === 'group') {
        head.replaceChildren(back,
          h('button', { type: 'button', class: 'head-link', title: 'Group details', on: { click: groupInfo } },
            PF.chat.avatar(c), h('span', { class: 'truncate' }, c.name), h('span', { class: 'hint count' }, c.members.length + ' people')),
          h('span', { class: 'grow' }),
          PF.ui.iconButton('group', 'Group details', groupInfo));
      } else {
        head.replaceChildren(back,
          h('a', { href: PF.social.profileHref(c.other), title: 'View profile' }, PF.ui.avatar(c.other), PF.ui.name(c.other, 'truncate')),
          h('span', { class: 'grow' }),
          PF.ui.iconButton('trash', 'Delete this chat', () => PF.ui.run(null, deleteChat)));
      }
    }

    context.sideExtra.replaceChildren(sideList);
    drawLists();

    const active = current();
    if (active) {
      document.body.classList.add('chat-open');
      log = h('div', { class: 'message-log', role: 'log', 'aria-live': 'polite', tabindex: '0', 'aria-label': 'Message history' });
      head = h('div', { class: 'chat-head' });
      root.replaceChildren(h('div', { class: 'chat' }, head, log, composer()));
      drawHead();
      await loadThread(true);
      if (!isPhone()) root.querySelector('textarea')?.focus();
    } else if (activeId) {
      root.replaceChildren(h('div', { class: 'chat' }, h('div', { class: 'chat-empty' },
        h('p', {}, 'That conversation is not available.'), PF.ui.button('All messages', () => PF.nav.go('messages')))));
    } else {
      root.replaceChildren(
        h('div', { class: 'mobile-convos' }, conversations.length ? null : h('p', { class: 'chat-empty' }, 'No conversations yet.'), phoneList),
        h('div', { class: 'chat', hidden: isPhone() }, h('div', { class: 'chat-empty' },
          h('p', {}, conversations.length ? 'Pick a conversation, or start a new one.' : 'No conversations yet.'),
          PF.db.mode === 'supabase' ? h('p', { class: 'hint' }, 'Only the people in a chat can read it.') : null,
          h('div', { class: 'btn-row center' },
            PF.ui.button('New message', newConversation, { icon: 'plus' }),
            PF.ui.button('New group', newGroup, { icon: 'group', class: 'ghost' })))));
    }

    async function refresh() {
      const wasThere = Boolean(current());
      await reloadConversations();
      if (!context.alive()) return;
      // Deleted the group elsewhere, or was removed from it: leave the empty chat screen.
      if (activeId && wasThere && !current()) return PF.nav.go('messages');
      if (current()) drawHead();
      await loadThread(false);
    }
    const onVisible = () => { if (document.visibilityState === 'visible') loadThread(false).catch(PF.ui.error); };
    document.addEventListener('visibilitychange', onVisible);

    return {
      onEvent: refresh,
      destroy() { document.removeEventListener('visibilitychange', onVisible); },
    };
  };
})();
