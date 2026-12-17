/* The profile page: viewing, editing, previewing and autosaving. */
(function () {
  'use strict';
  const PF = window.PF;
  const h = PF.h;

  const copyLink = (profile) => PF.ui.copy(location.href.split('#')[0] + PF.social.profileHref(profile), 'Profile link copied.', 'Your profile link');

  PF.views.profile = async function (root, params, context) {
    const me = PF.db.getUserId();
    const profile = params.username ? await PF.db.getProfileByUsername(params.username) : await PF.db.getProfile(me);
    if (!context.alive()) return;
    if (!profile) {
      root.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'glass card' },
        PF.ui.empty('There is no profile with that username.', PF.ui.button('Explore people', () => PF.nav.go('explore'))))));
      return;
    }
    const isOwner = profile.id === me;

    let details, widgets, links, friends, mutual, relations, userVideos;
    async function load() {
      [details, widgets, links, friends, mutual, relations, userVideos] = await Promise.all([
        PF.db.getDetails(profile.id),
        PF.db.getWidgets(profile.id),
        PF.db.getSocialLinks(profile.id),
        PF.db.getFriends(profile.id),
        isOwner ? [] : PF.db.getMutualFriends(profile.id),
        isOwner ? null : PF.social.relations(),
        PF.db.getUserVideos(profile.id),
      ]);
      // Counts and badges can change while the page is open (someone follows you, an admin verifies you).
      const fresh = await PF.db.getProfile(profile.id);
      if (fresh) Object.assign(profile, { followerCount: fresh.followerCount, followingCount: fresh.followingCount, verified: fresh.verified, isAdmin: fresh.isAdmin, banned: fresh.banned, friendCount: fresh.friendCount });
    }
    await load();
    if (!context.alive()) return;

    let mode = 'view'; // view | edit | preview
    let previewAs = 'friend';
    let drawer = null;
    let dragging = null;
    let profileEl, actionsEl, gridEl, statsEl;

    /* ---------- Autosave ---------- */
    const status = h('span', { class: 'save-status', role: 'status' }, 'Changes save automatically');
    const onState = (state) => {
      const failed = state instanceof Error;
      status.classList.toggle('failed', failed);
      status.textContent = failed ? 'Not saved: ' + state.message : state === 'saving' ? 'Saving…' : 'All changes saved';
      if (failed) PF.ui.error(state);
    };
    let profilePatch = {};
    const savers = {
      widgets: PF.ui.autosave(() => PF.db.saveWidgets(widgets), onState),
      details: PF.ui.autosave(() => PF.db.updateDetails({ bio: details.bio, theme: details.theme }), onState),
      links: PF.ui.autosave(() => PF.db.saveSocialLinks(links), onState),
      profile: PF.ui.autosave(async () => {
        const patch = profilePatch;
        profilePatch = {};
        await PF.db.updateProfile(patch);
      }, onState, 700),
    };
    const flush = () => Promise.all(Object.values(savers).map((s) => s.flush()));
    const saveProfile = (patch) => { Object.assign(profilePatch, patch); Object.assign(profile, patch); savers.profile.schedule(); };

    /* ---------- What the blocks need ---------- */
    function blockContext() {
      const owner = isOwner && mode !== 'preview';
      return {
        profile, details, friends, mutual, links, videos: userVideos, isOwner: owner,
        setBio(value) { details.bio = value; savers.details.schedule(); redraw('description'); },
        setLinks(value) { links = value; savers.links.schedule(); redraw('socials'); },
      };
    }

    /* ---------- Widgets ---------- */
    function changed(widget) {
      savers.widgets.schedule();
      redraw(widget.type, widget.id);
    }

    function redraw(type, id) {
      widgets.filter((w) => (id ? w.id === id : w.type === type)).forEach((widget) => {
        const old = gridEl.querySelector(`[data-id="${CSS.escape(widget.id)}"]`);
        const next = block(widget);
        if (old && next) old.replaceWith(next);
      });
      fitStrips();
    }

    function move(from, to) {
      if (to < 0 || to >= widgets.length || from === to) return;
      const [widget] = widgets.splice(from, 1);
      widgets.splice(to, 0, widget);
      savers.widgets.schedule();
      drawGrid();
    }

    function tools(widget) {
      const index = widgets.indexOf(widget);
      const name = PF.widgets.types[widget.type].label;
      const grip = PF.ui.iconButton('grip', 'Drag to move ' + name, null, 'grip');
      grip.addEventListener('pointerdown', () => { grip.closest('.widget').draggable = true; });
      grip.addEventListener('pointerup', () => { grip.closest('.widget').draggable = false; });
      const focusAgain = (label) => gridEl.querySelector(`[data-id="${CSS.escape(widget.id)}"] [aria-label="${label}"]`)?.focus();
      return h('div', { class: 'widget-tools', role: 'toolbar', 'aria-label': name + ' controls' },
        grip,
        PF.ui.iconButton('up', 'Move up', () => { move(index, index - 1); focusAgain('Move up'); }),
        PF.ui.iconButton('down', 'Move down', () => { move(index, index + 1); focusAgain('Move down'); }),
        PF.ui.iconButton('width', widget.size === 'half' ? 'Make full width' : 'Make half width', () => {
          widget.size = widget.size === 'half' ? 'full' : 'half';
          savers.widgets.schedule();
          drawGrid();
        }),
        PF.ui.iconButton('pencil', 'Edit ' + name, () => PF.widgets.openEditor(widget, blockContext(), () => changed(widget))),
        PF.ui.iconButton('trash', 'Remove ' + name, async () => {
          if (!(await PF.ui.confirm('Remove block?', `Remove the “${widget.config.title || name}” block from your profile?`, 'Remove'))) return;
          widgets.splice(widgets.indexOf(widget), 1);
          savers.widgets.schedule();
          drawGrid();
        }));
    }

    function block(widget) {
      const node = PF.widgets.render(widget, blockContext());
      if (!node || mode !== 'edit') return node;
      node.prepend(tools(widget));
      node.addEventListener('dragstart', (event) => {
        dragging = widget.id;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', widget.id);
        node.classList.add('dragging');
      });
      node.addEventListener('dragend', () => { dragging = null; node.draggable = false; node.classList.remove('dragging'); });
      node.addEventListener('dragover', (event) => { if (dragging && dragging !== widget.id) { event.preventDefault(); node.classList.add('drop-target'); } });
      node.addEventListener('dragleave', () => node.classList.remove('drop-target'));
      node.addEventListener('drop', (event) => {
        event.preventDefault();
        const from = widgets.findIndex((w) => w.id === dragging);
        if (from >= 0) move(from, widgets.indexOf(widget));
      });
      return node;
    }

    function fitStrips() {
      requestAnimationFrame(() => root.querySelectorAll('.friend-strip').forEach((strip) => {
        const update = () => strip.classList.toggle('overflowing', strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 8);
        strip.onscroll = update;
        update();
      }));
    }

    function drawGrid() {
      const blocks = widgets.map(block).filter(Boolean);
      gridEl.replaceChildren(...blocks);
      if (!blocks.length) {
        gridEl.append(h('section', { class: 'widget glass full' }, PF.ui.empty(isOwner && mode !== 'preview' ? 'Your page is empty. Press the pencil, then “Add block”.' : 'Nothing here yet.')));
      }
      fitStrips();
    }

    /* ---------- Header ---------- */
    function header() {
      let avatar = PF.ui.avatar(profile);
      if (mode === 'edit') {
        const button = h('button', { type: 'button', class: 'avatar', 'aria-label': 'Change profile picture', title: 'Change profile picture' }, ...avatar.childNodes);
        button.addEventListener('click', () => PF.ui.run(button, changePicture));
        avatar = button;
      }
      const chat = h('button', { type: 'button', class: 'chat-btn glass', 'aria-label': isOwner ? 'Open my messages' : 'Send a message to ' + profile.displayName, title: isOwner ? 'Messages' : 'Message' }, PF.icon('messages', { gradient: true }));
      chat.addEventListener('click', () => PF.ui.run(chat, async () => {
        if (mode === 'preview') return PF.ui.toast('Visitors use this button to send you a message.');
        if (isOwner) return PF.nav.go('messages');
        await PF.social.message(profile);
      }));
      return [avatar, h('div', { class: 'name-pill glass' },
        h('div', { class: 'names' }, h('h1', { class: 'fade-text' }, PF.ui.name(profile)), h('span', { class: 'handle' }, '@' + profile.username)),
        chat)];
    }

    async function changePicture() {
      const [file] = await PF.ui.pickFiles(PF.ui.IMAGE_TYPES.join(','));
      if (!file) return;
      saveProfile({ avatarUrl: await PF.db.uploadImage(file, 512) });
      await savers.profile.flush();
      drawHeader();
      if (drawer) openDesign();
    }

    function drawHeader() {
      const [avatar, pill] = header();
      profileEl.querySelector(':scope > .avatar').replaceWith(avatar);
      profileEl.querySelector(':scope > .name-pill').replaceWith(pill);
    }

    function drawStats() {
      const stat = (number, label, onClick) => h('button', { type: 'button', class: 'stat-link', on: { click: () => PF.ui.run(null, onClick) } },
        h('strong', {}, String(number)), h('span', {}, label));
      const canSee = isOwner || profile.showFriends || (relations && relations.friends.has(profile.id));
      statsEl.replaceChildren(...[
        stat(profile.followerCount || 0, (profile.followerCount || 0) === 1 ? 'follower' : 'followers', async () => PF.social.peopleModal('Followers', await PF.db.getFollowers(profile.id), 'No followers yet.')),
        stat(profile.followingCount || 0, 'following', async () => PF.social.peopleModal('Following', await PF.db.getFollowing(profile.id), 'Not following anyone yet.')),
        canSee ? stat(friends.length, friends.length === 1 ? 'friend' : 'friends', async () => PF.social.peopleModal('Friends', friends, 'No friends yet.')) : null,
      ].filter(Boolean));
    }

    function drawActions() {
      const buttons = [];
      if (!isOwner) {
        buttons.push(...PF.social.buttons(profile, relations, refresh, true).filter((b) => b.textContent !== 'Message'));
        if (relations.friends.has(profile.id)) {
          buttons.unshift(PF.ui.button('Wave', async () => { await PF.db.wave(profile.id); PF.ui.toast('You waved at ' + profile.displayName + '.'); }, { class: 'small', icon: 'wave' }));
        }
        buttons.push(PF.ui.button('Report', () => PF.mod.report({ profile }), { class: 'small ghost', icon: 'flag', ariaLabel: 'Report ' + profile.displayName }));
        if (PF.me && PF.me.isAdmin) buttons.push(PF.ui.button('Admin', () => PF.mod.userTools(profile, refresh), { class: 'small ghost', icon: 'shield', ariaLabel: 'Admin tools for ' + profile.displayName }));
      }
      actionsEl.replaceChildren(...buttons);
    }

    async function refresh() {
      await load();
      if (!context.alive()) return;
      draw();
    }

    /* ---------- Design panel ---------- */
    function closeDesign() {
      drawer?.remove();
      drawer = null;
    }

    function setTheme(patch) {
      details.theme = { ...details.theme, ...patch };
      const clean = PF.theme.clean(details.theme);
      PF.theme.applyProfile(details.theme);
      Object.assign(profileEl.dataset, { card: clean.card, corners: clean.corners, width: clean.width });
      savers.details.schedule();
      fitStrips();
    }

    function openDesign() {
      const scroll = drawer?.scrollTop || 0;
      closeDesign();
      const t = PF.theme.clean(details.theme);
      const app = PF.theme.getApp();
      const shown = { accent: t.accent || app.accent, bg: t.bg || app.bg };
      const color = (label, key) => h('label', { class: 'toggle' }, h('span', {}, label),
        h('input', { type: 'color', value: shown[key], 'aria-label': label, on: { input: (e) => setTheme({ [key]: e.target.value }) } }));
      const select = (label, key, options) => {
        const el = h('select', { value: t[key] }, options.map(([id, text]) => h('option', { value: id }, text)));
        el.addEventListener('change', () => setTheme({ [key]: el.value }));
        return h('label', { class: 'field' }, h('span', {}, label), el);
      };
      const usernameError = h('span', { class: 'error-text', role: 'alert' });
      const bgAddress = h('input', { class: 'input', placeholder: 'or paste an image address', 'aria-label': 'Background image address', inputmode: 'url' });

      const nameInput = h('input', { value: profile.displayName, maxlength: String(PF.LIMITS.displayName), on: { input: (e) => {
        const value = e.target.value.trim();
        if (!value) return;
        saveProfile({ displayName: value });
        profileEl.querySelector('.name-pill .name-text').textContent = value;
      } } });
      const userInput = h('input', { value: profile.username, maxlength: '24', autocapitalize: 'none', spellcheck: 'false', on: { change: (e) => PF.ui.run(null, async () => {
        const value = e.target.value.trim().replace(/^@/, '').toLowerCase();
        usernameError.textContent = PF.usernameError(value);
        if (usernameError.textContent || value === profile.username) return;
        if (!(await PF.db.usernameAvailable(value))) { usernameError.textContent = 'That username is taken.'; return; }
        saveProfile({ username: value });
        profileEl.querySelector('.name-pill .handle').textContent = '@' + value;
      }) } });
      const bio = h('textarea', { value: details.bio, maxlength: String(PF.LIMITS.bio), rows: 4, on: { input: (e) => blockContext().setBio(e.target.value) } });

      drawer = h('aside', { class: 'drawer', 'aria-label': 'Design your profile' },
        h('div', { class: 'modal-head' }, h('h2', {}, 'Design'), PF.ui.iconButton('x', 'Close design panel', closeDesign)),
        h('div', { class: 'btn-row' },
          PF.ui.button('Upload picture', changePicture, { icon: 'image' }),
          profile.avatarUrl ? PF.ui.button('Remove', () => { saveProfile({ avatarUrl: '' }); drawHeader(); openDesign(); }, { class: 'ghost' }) : null),
        h('label', { class: 'field' }, h('span', {}, 'Display name'), nameInput),
        h('label', { class: 'field' }, h('span', {}, 'Username'), userInput, usernameError),
        h('label', { class: 'field' }, h('span', {}, 'Biography'), bio),
        h('div', { class: 'field' }, h('span', {}, 'Themes'), PF.theme.swatches(shown, (preset) => { setTheme({ accent: preset.accent, bg: preset.bg }); openDesign(); })),
        h('div', {}, color('Accent colour', 'accent'), color('Background colour', 'bg')),
        h('div', { class: 'field' }, h('span', {}, 'Background image'),
          h('div', { class: 'btn-row' },
            PF.ui.button('Upload', async () => {
              const [file] = await PF.ui.pickFiles(PF.ui.IMAGE_TYPES.join(','));
              if (!file) return;
              setTheme({ bgImage: await PF.db.uploadImage(file, 1920) });
              openDesign();
            }, { icon: 'image' }),
            t.bgImage ? PF.ui.button('Remove', () => { setTheme({ bgImage: '' }); openDesign(); }, { class: 'ghost' }) : null),
          bgAddress,
          PF.ui.button('Use address', () => {
            const url = PF.typedUrl(bgAddress.value);
            if (!url) throw new Error('Paste the full address of an image.');
            setTheme({ bgImage: url });
            openDesign();
          }, { class: 'ghost small' })),
        select('Card style', 'card', PF.theme.CARDS),
        select('Corners', 'corners', PF.theme.CORNERS),
        select('Page width', 'width', PF.theme.WIDTHS),
        PF.ui.button('Reset to default look', () => {
          details.theme = {};
          setTheme({});
          openDesign();
        }, { class: 'ghost' }));
      document.body.append(drawer);
      drawer.scrollTop = scroll;
    }

    function addBlock() {
      PF.ui.modal({
        title: 'Add a block',
        content: h('div', { class: 'picker' }, PF.widgets.catalog.map(([type, label, icon, title]) => {
          const taken = PF.widgets.types[type].unique && widgets.some((w) => w.type === type);
          return h('button', {
            type: 'button', disabled: taken, title: taken ? 'Already on your profile' : label,
            on: { click: () => {
              if (widgets.length >= PF.LIMITS.widgets) return PF.ui.toast('A profile can have up to ' + PF.LIMITS.widgets + ' blocks.', 'error');
              const widget = PF.widgets.create(type, title);
              widgets.push(widget);
              PF.ui.closeDialogs();
              savers.widgets.schedule();
              drawGrid();
              gridEl.lastElementChild?.scrollIntoView({ block: 'center', behavior: 'smooth' });
              PF.widgets.openEditor(widget, blockContext(), () => changed(widget));
            } },
          }, PF.icon(icon), label);
        })),
      });
    }

    async function setMode(next) {
      if (next !== 'edit') closeDesign();
      mode = next;
      await flush();
      if (next === 'view') await load();
      if (context.alive()) draw();
    }

    function editBar() {
      if (mode === 'preview') {
        const chooser = h('select', { class: 'input', style: { width: 'auto' }, 'aria-label': 'Preview as', value: previewAs },
          h('option', { value: 'friend' }, 'as a friend sees it'), h('option', { value: 'public' }, 'as everyone else sees it'));
        chooser.addEventListener('change', () => { previewAs = chooser.value; draw(); });
        return h('div', { class: 'edit-bar glass' }, h('span', {}, 'Preview'), chooser, PF.ui.button('Back to editing', () => setMode('edit'), { icon: 'pencil' }));
      }
      return h('div', { class: 'edit-bar glass', role: 'toolbar', 'aria-label': 'Profile editor' },
        status,
        PF.ui.button('Add block', addBlock, { icon: 'plus', class: 'small' }),
        PF.ui.button('Design', () => (drawer ? closeDesign() : openDesign()), { icon: 'palette', class: 'small' }),
        PF.ui.button('Preview', () => setMode('preview'), { icon: 'eye', class: 'small ghost' }),
        PF.ui.button('Share', () => copyLink(profile), { icon: 'share', class: 'small ghost' }),
        PF.ui.button('Done', () => setMode('view'), { icon: 'check', class: 'small' }));
    }

    /* ---------- Page ---------- */
    function draw() {
      document.body.classList.toggle('editing', mode === 'edit');
      PF.theme.applyProfile(details?.theme);
      document.title = profile.displayName + ' · ' + PF.appName;
      const look = PF.theme.clean(details?.theme);
      const hidden = !details || (mode === 'preview' && previewAs === 'public' && profile.visibility === 'friends');

      gridEl = h('div', { class: 'widgets' });
      actionsEl = h('div', { class: 'profile-actions' });
      statsEl = h('div', { class: 'profile-stats' });
      profileEl = h('div', { class: 'profile', dataset: { card: look.card, corners: look.corners, width: look.width } }, header(), statsEl, actionsEl, gridEl);

      let fab = null;
      if (isOwner && mode === 'view') {
        fab = h('button', { type: 'button', class: 'fab', 'aria-label': 'Edit my profile', title: 'Edit profile', on: { click: () => setMode('edit') } }, PF.icon('pencil', { gradient: true }));
      }
      root.replaceChildren(...[mode === 'view' ? null : editBar(), profileEl, fab].filter(Boolean));
      drawActions();
      drawStats();
      if (hidden) {
        gridEl.append(h('section', { class: 'widget glass full' }, PF.ui.empty(`Only ${profile.displayName}’s friends can see the rest of this profile.`)));
      } else drawGrid();
    }

    draw();
    if (params.edit && isOwner) setMode('edit');

    const onResize = PF.ui.debounce(fitStrips, 150);
    const onHide = () => { flush(); };
    window.addEventListener('resize', onResize);
    window.addEventListener('pagehide', onHide);

    return {
      async onEvent() {
        if (isOwner || mode !== 'view') return;
        const before = [...relations.friends, ...relations.incoming.keys(), ...relations.outgoing.keys()].join();
        const next = await PF.social.relations();
        if ([...next.friends, ...next.incoming.keys(), ...next.outgoing.keys()].join() !== before) await refresh();
      },
      destroy() {
        flush();
        closeDesign();
        window.removeEventListener('resize', onResize);
        window.removeEventListener('pagehide', onHide);
      },
    };
  };
})();
