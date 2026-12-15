/* Private one-to-one messages: conversation sidebar, history, composer and attachments. */
(function () {
  'use strict';
  const PF = window.PF;
  const h = PF.h;

  const isPhone = () => window.matchMedia('(max-width: 760px)').matches;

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

    const sideList = h('div', { class: 'convo-list' });
    const phoneList = h('div', { class: 'convo-list' });

    function newConversation() {
      PF.ui.run(null, async () => {
        const friends = await PF.db.getFriends(me);
        PF.ui.modal({
          title: 'New message',
          content: friends.length
            ? h('div', {}, friends.map((friend) => h('button', {
              type: 'button', class: 'row', style: { width: '100%', 'text-align': 'left' },
              on: { click: () => PF.ui.run(null, async () => { PF.ui.closeDialogs(); await PF.social.message(friend); }) },
            }, PF.ui.avatar(friend), h('span', { class: 'grow' }, h('span', {}, friend.displayName), h('span', { class: 'handle' }, '@' + friend.username)))))
            : PF.ui.empty('Add some friends first.', PF.ui.button('Find people', () => { PF.ui.closeDialogs(); PF.nav.go('explore'); })),
        });
      });
    }

    function drawList(container) {
      container.replaceChildren(...conversations.map((c) => {
        const last = c.lastMessage;
        const preview = last ? (last.senderId === me ? 'You: ' : '') + (last.body || last.attachmentName) : 'No messages yet';
        return h('button', {
          type: 'button', class: 'convo glass', 'aria-current': String(c.id === activeId),
          on: { click: () => PF.nav.go('messages/' + c.id) },
        },
        PF.ui.avatar(c.other),
        h('span', { class: 'text' }, h('span', { class: 'truncate fade-text' }, c.other.displayName), h('span', { class: 'preview truncate' }, preview)),
        c.unread ? h('span', { class: 'dot', role: 'img', 'aria-label': c.unread + ' unread' }) : null);
      }));
      container.append(h('button', { type: 'button', class: 'convo convo-new glass', on: { click: newConversation } },
        h('span', { class: 'plus' }, PF.icon('plus')), h('span', { class: 'text' }, 'New message')));
    }

    function drawLists() {
      drawList(sideList);
      drawList(phoneList);
    }

    function attachmentNode(a) {
      if (PF.ui.IMAGE_TYPES.includes(a.type) && PF.safeImage(a.url)) {
        return h('a', { href: a.url.startsWith('data:') ? undefined : a.url, target: '_blank', rel: 'noopener noreferrer' }, h('img', { src: PF.safeImage(a.url), alt: a.name }));
      }
      const href = /^(https?:|data:)/.test(a.url) ? a.url : undefined;
      return h('a', { class: 'file-chip', href, download: a.name, target: '_blank', rel: 'noopener noreferrer' }, PF.icon('file'), a.name || 'Attachment');
    }

    function drawMessages(messages, other, forceScroll) {
      const next = messages.map((m) => m.id).join();
      if (next === signature && !forceScroll) return;
      signature = next;
      const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 140;
      const nodes = [];
      let previous = null;
      for (const m of messages) {
        const day = new Date(m.createdAt).toDateString();
        const newDay = !previous || new Date(previous.createdAt).toDateString() !== day;
        if (newDay) nodes.push(h('div', { class: 'day' }, PF.ui.day(m.createdAt)));
        const mine = m.senderId === me;
        const grouped = !newDay && previous.senderId === m.senderId && new Date(m.createdAt) - new Date(previous.createdAt) < 5 * 60000;
        nodes.push(h('div', { class: 'msg' + (mine ? ' mine' : '') },
          grouped ? h('span', { class: 'sr-only' }, (mine ? 'You' : other.displayName) + ', ' + PF.ui.clock(m.createdAt))
            : h('div', { class: 'msg-head' }, h('span', { class: 'fade-text' }, (mine ? 'You' : other.displayName.split(' ')[0]) + ':'), h('time', { datetime: m.createdAt }, PF.ui.clock(m.createdAt))),
          h('div', { class: 'bubble glass' },
            m.attachment ? attachmentNode(m.attachment) : null,
            m.body ? h('div', { class: 'body' }, m.body) : null)));
        previous = m;
      }
      log.replaceChildren(...(nodes.length ? nodes : [h('p', { class: 'chat-empty' }, 'Say hello to ' + other.displayName + '.')]));
      if (forceScroll || nearBottom) log.scrollTop = log.scrollHeight;
    }

    async function loadThread(forceScroll) {
      const conversation = conversations.find((c) => c.id === activeId);
      if (!conversation || !log) return;
      const messages = await PF.db.getMessages(activeId);
      if (!context.alive()) return;
      drawMessages(messages, conversation.other, forceScroll);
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
          conversations = await PF.db.getConversations();
          drawLists();
          await loadThread(true);
          text.focus();
        });
      });
      return [preview, form];
    }

    context.sideExtra.replaceChildren(sideList);
    drawLists();

    const active = conversations.find((c) => c.id === activeId);
    if (active) {
      document.body.classList.add('chat-open');
      log = h('div', { class: 'message-log', role: 'log', 'aria-live': 'polite', tabindex: '0', 'aria-label': 'Message history' });
      const back = PF.ui.iconButton('back', 'Back to conversations', () => PF.nav.go('messages'), 'back');
      root.replaceChildren(h('div', { class: 'chat' },
        h('div', { class: 'chat-head' }, back,
          h('a', { href: PF.social.profileHref(active.other), title: 'View profile' }, PF.ui.avatar(active.other), h('span', { class: 'truncate' }, active.other.displayName))),
        log, composer()));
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
          PF.db.mode === 'supabase' ? h('p', { class: 'hint' }, 'Other members can’t see your conversations.') : null,
          PF.ui.button('Start a conversation', newConversation, { icon: 'plus' }))));
    }

    async function refresh() {
      conversations = await PF.db.getConversations();
      if (!context.alive()) return;
      drawLists();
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
