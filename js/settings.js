/* Settings: account, profile, appearance, privacy, notifications, connected accounts, management. */
(function () {
  'use strict';
  const PF = window.PF;
  const h = PF.h;

  const SECTIONS = [
    ['account', 'Account'], ['profile', 'Profile'], ['appearance', 'Appearance'], ['privacy', 'Privacy'],
    ['notifications', 'Notifications'], ['accounts', 'Connected accounts'], ['manage', 'Account management'],
  ];

  const saved = () => PF.ui.toast('Saved.');

  function toggle(label, checked, onChange) {
    const box = h('input', { type: 'checkbox', checked, role: 'switch' });
    box.addEventListener('change', async () => {
      box.disabled = true;
      try { await onChange(box.checked); saved(); }
      catch (error) { box.checked = !box.checked; PF.ui.error(error); }
      box.disabled = false;
    });
    return h('label', { class: 'toggle' }, h('span', {}, label), box);
  }

  function choice(label, value, options, onChange) {
    const el = h('select', { value }, options.map(([id, text]) => h('option', { value: id }, text)));
    let previous = value;
    el.addEventListener('change', async () => {
      try { await onChange(el.value); previous = el.value; saved(); }
      catch (error) { el.value = previous; PF.ui.error(error); }
    });
    return h('label', { class: 'field', style: { 'margin-bottom': '10px' } }, h('span', {}, label), el);
  }

  const panels = {
    async account(profile) {
      const update = (key, transform) => async (event) => {
        const el = event.target;
        const value = transform(el.value);
        if (value === profile[key]) return;
        try {
          if (!value) throw new Error('This cannot be empty.');
          await PF.db.updateProfile({ [key]: value });
          profile[key] = value;
          el.value = value;
          saved();
        } catch (error) {
          el.value = profile[key];
          PF.ui.error(error);
        }
      };
      const nodes = [
        h('label', { class: 'field' }, h('span', {}, 'Display name'), h('input', { value: profile.displayName, maxlength: String(PF.LIMITS.displayName), on: { change: update('displayName', (v) => v.trim()) } })),
        h('label', { class: 'field' }, h('span', {}, 'Username'), h('input', { value: profile.username, maxlength: '24', autocapitalize: 'none', spellcheck: 'false', on: { change: update('username', (v) => v.trim().replace(/^@/, '').toLowerCase()) } })),
      ];
      if (PF.db.mode === 'local') {
        nodes.push(h('p', { class: 'hint' }, 'Accounts on this device have no email or password. Once a database is connected, you can change both here.'),
          h('div', { class: 'btn-row' }, PF.ui.button('Log out', () => PF.app.logout(), { class: 'ghost', icon: 'logout' })));
        return nodes;
      }
      const email = h('input', { type: 'email', value: await PF.db.getEmail(), autocomplete: 'email' });
      const password = h('input', { type: 'password', autocomplete: 'new-password', placeholder: '8+ characters' });
      nodes.push(
        h('label', { class: 'field' }, h('span', {}, 'Email'), email),
        h('div', { class: 'btn-row' }, PF.ui.button('Change email', async () => {
          await PF.db.updateEmail(email.value.trim());
          PF.ui.toast('Check your inbox to confirm the new address.');
        }, { class: 'ghost' })),
        h('label', { class: 'field' }, h('span', {}, 'New password'), password),
        h('div', { class: 'btn-row' }, PF.ui.button('Change password', async () => {
          if (password.value.length < 8) throw new Error('Use at least 8 characters.');
          await PF.db.updatePassword(password.value);
          password.value = '';
          PF.ui.toast('Password changed.');
        }, { class: 'ghost' })));
      return nodes;
    },

    async profile(profile) {
      return [
        h('p', {}, 'Blocks, colours, background and layout are edited right on your profile, where you can see them change.'),
        h('div', { class: 'btn-row' },
          PF.ui.button('Open profile editor', () => PF.nav.go('profile/edit'), { icon: 'pencil' }),
          PF.ui.button('View my profile', () => PF.nav.go('profile'), { class: 'ghost', icon: 'eye' }),
          PF.ui.button('Reset blocks to default', async () => {
            if (!(await PF.ui.confirm('Reset your blocks?', 'This removes your custom blocks and restores Description, Friends and Socials.', 'Reset'))) return;
            await PF.db.saveWidgets(PF.defaultWidgets());
            saved();
          }, { class: 'danger' })),
      ];
    },

    async appearance() {
      const host = h('div', { class: 'list-editor' });
      const draw = () => {
        const t = PF.theme.getApp();
        const color = (label, key) => h('label', { class: 'toggle' }, h('span', {}, label),
          h('input', { type: 'color', value: t[key], on: { input: (e) => PF.theme.setApp({ [key]: e.target.value }) } }));
        host.replaceChildren(
          h('p', { class: 'hint' }, 'These change how the app looks for you in this browser. Your profile’s own colours are set in the profile editor.'),
          PF.theme.swatches(t, (preset) => { PF.theme.setApp({ accent: preset.accent, bg: preset.bg }); draw(); }),
          color('Accent colour', 'accent'),
          color('Background colour', 'bg'),
          toggle('Reduce animations', Boolean(t.reduceMotion), async (on) => PF.theme.setApp({ reduceMotion: on })),
          h('div', { class: 'btn-row' }, PF.ui.button('Back to purple', () => { PF.theme.setApp({ ...PF.theme.DEFAULT }); draw(); }, { class: 'ghost' })));
      };
      draw();
      return [host];
    },

    async privacy(profile) {
      const set = (key) => async (value) => { await PF.db.updateProfile({ [key]: value }); profile[key] = value; };
      return [
        choice('Who can see my profile page', profile.visibility, [['public', 'Everyone signed in'], ['friends', 'Only my friends']], set('visibility')),
        choice('Who can message me', profile.allowMessages, [['friends', 'Only my friends'], ['everyone', 'Everyone signed in']], set('allowMessages')),
        h('div', {},
          toggle('Accept friend requests', profile.allowRequests, set('allowRequests')),
          toggle('Show my friends on my profile', profile.showFriends, set('showFriends')),
          toggle('List me in Explore and search', profile.discoverable, set('discoverable'))),
        h('p', { class: 'hint' }, PF.db.mode === 'local'
          ? 'No database is connected, so everything is stored in this browser only.'
          : 'Your name, username and picture are always visible to signed-in people. Images you add to your profile are stored at hard-to-guess links that work for anyone who has them. Message attachments stay private.'),
      ];
    },

    async notifications() {
      const settings = await PF.db.getSettings();
      return [
        h('p', { class: 'hint' }, 'Choose what creates a notification inside ' + PF.appName + '.'),
        h('div', {}, PF.PREFS.map(([key, label]) => toggle(label, settings[key], (on) => PF.db.updateSettings({ [key]: on })))),
      ];
    },

    async accounts(profile, cleanup) {
      const [links, widgets] = await Promise.all([PF.db.getSocialLinks(profile.id), PF.db.getWidgets(profile.id)]);
      let current = links;
      const status = h('p', { class: 'hint', role: 'status' }, 'Changes save automatically.');
      const saver = PF.ui.autosave(() => PF.db.saveSocialLinks(current), (state) => {
        status.textContent = state instanceof Error ? 'Not saved: ' + state.message : state === 'saving' ? 'Saving…' : 'All changes saved.';
      }, 700);
      cleanup.push(() => saver.flush());
      const socials = widgets.find((w) => w.type === 'socials');
      return [
        socials
          ? choice('Show on my profile as', socials.config.style || 'icons', [['icons', 'Icon buttons'], ['text', 'Text links'], ['cards', 'Social cards'], ['featured', 'Featured (first link large)']], async (style) => {
            socials.config.style = style;
            await PF.db.saveWidgets(widgets);
          })
          : h('p', { class: 'hint' }, 'Your profile has no Socials block. Add one in the profile editor to show these links.'),
        PF.widgets.linksEditor(links, (next) => { current = next; saver.schedule(); }),
        status,
      ];
    },

    async manage(profile) {
      const confirmName = h('input', { autocapitalize: 'none', spellcheck: 'false', placeholder: profile.username });
      const nodes = [
        h('div', { class: 'btn-row' },
          PF.ui.button('Log out', () => PF.app.logout(), { icon: 'logout' }),
          PF.ui.button('Download my data', async () => {
            const blob = new Blob([JSON.stringify(await PF.db.exportData(), null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const link = h('a', { href: url, download: 'portfolio-data.json' });
            document.body.append(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }, { class: 'ghost', icon: 'download' })),
        h('h2', { class: 'section-title', style: { 'margin-top': '14px' } }, 'Delete account'),
        h('p', { class: 'hint' }, 'This permanently removes your profile, friends, messages and uploads. To confirm, type your username.'),
        h('label', { class: 'field' }, h('span', {}, 'Username'), confirmName),
        h('div', { class: 'btn-row' }, PF.ui.button('Delete my account', async () => {
          if (confirmName.value.trim().toLowerCase() !== profile.username) throw new Error('Type your username exactly to confirm.');
          if (!(await PF.ui.confirm('Delete your account?', 'This cannot be undone.', 'Delete forever'))) return;
          await PF.db.deleteAccount();
          PF.app.afterLogout();
          PF.ui.toast('Your account was deleted.');
        }, { class: 'danger', icon: 'trash' })),
      ];
      if (PF.db.mode === 'local') {
        nodes.push(h('h2', { class: 'section-title', style: { 'margin-top': '14px' } }, 'Data on this device'),
          h('div', { class: 'btn-row' }, PF.ui.button('Erase everything', async () => {
            if (!(await PF.ui.confirm('Erase everything?', 'Every account, message and upload saved in this browser will be deleted. This cannot be undone.', 'Erase'))) return;
            await PF.db.eraseLocalData();
            PF.app.afterLogout();
          }, { class: 'ghost' })));
      }
      return nodes;
    },
  };

  PF.views.settings = async function (root, params, context) {
    const section = panels[params.section] ? params.section : 'account';
    const profile = await PF.db.getProfile(PF.db.getUserId());
    const cleanup = [];
    const content = await panels[section](profile, cleanup);
    if (!context.alive()) return;
    root.replaceChildren(h('div', { class: 'page', style: { 'max-width': '720px' } },
      h('div', { class: 'page-head' }, h('h1', { class: 'page-title fade-text' }, 'Settings'),
        PF.me && PF.me.isAdmin ? PF.ui.button('Admin console', () => PF.nav.go('admin'), { icon: 'shield', class: 'small' }) : null),
      h('nav', { class: 'tabs', 'aria-label': 'Settings sections' }, SECTIONS.map(([id, label]) =>
        h('a', { href: '#/settings/' + id, 'aria-current': id === section ? 'page' : undefined }, label))),
      h('section', { class: 'glass card list-editor' }, h('h2', { class: 'fade-text' }, SECTIONS.find(([id]) => id === section)[1]), content)));
    return { destroy: () => cleanup.forEach((fn) => fn()) };
  };
})();
