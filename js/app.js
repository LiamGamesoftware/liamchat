/* Start-up, session changes, unread badges and live events. */
(function () {
  'use strict';
  const PF = window.PF;
  const h = PF.h;

  const app = (PF.app = {});

  app.refreshBadges = PF.ui.debounce(async () => {
    if (!PF.db.getUserId()) return PF.nav.setBadges({});
    try {
      const [conversations, notifications, requests] = await Promise.all([PF.db.getConversations(), PF.db.getNotifications(), PF.db.getRequests()]);
      PF.nav.setBadges({
        messages: conversations.reduce((sum, c) => sum + c.unread, 0),
        notifications: notifications.filter((n) => !n.read).length,
        friends: requests.incoming.length,
      });
    } catch (error) {
      console.warn('Could not refresh badges:', error.message);
    }
  }, 120);

  app.onLogin = function () {
    PF.nav.render();
    app.refreshBadges();
  };

  app.afterLogout = function () {
    PF.nav.setBadges({});
    PF.nav.go('login');
  };

  app.logout = async function () {
    try {
      await PF.db.signOut();
      app.afterLogout();
    } catch (error) {
      PF.ui.error(error);
    }
  };

  function chooseNewPassword() {
    const input = h('input', { type: 'password', autocomplete: 'new-password' });
    PF.ui.modal({
      title: 'Choose a new password',
      keep: true, // signing in from the email link redraws the page, which must not close this
      content: h('label', { class: 'field' }, h('span', {}, 'New password (8+ characters)'), input),
      actions: (close) => PF.ui.button('Save password', async () => {
        if (input.value.length < 8) throw new Error('Use at least 8 characters.');
        await PF.db.updatePassword(input.value);
        close();
        PF.ui.toast('Password changed.');
      }),
    });
  }

  async function onEvent(event) {
    if (event.type === 'password-recovery') return chooseNewPassword();
    if (event.type === 'auth') return app.onLogin();
    // Local mode: the account may have been removed or erased from another tab.
    if (event.type === 'sync' && PF.db.getUserId() && !(await PF.db.getProfile(PF.db.getUserId()))) return app.logout();
    app.refreshBadges();
    PF.nav.notify(event);
  }

  async function start() {
    PF.theme.applyApp();
    const failure = new URLSearchParams(location.hash.replace(/^#\/?/, '')).get('error_description');
    try {
      PF.db = PF.createDb();
      await PF.db.init((event) => { onEvent(event).catch(PF.ui.error); });
    } catch (error) {
      document.getElementById('app').replaceChildren(h('div', { class: 'auth' }, PF.ui.logo(),
        h('div', { class: 'auth-card glass card' }, h('h1', {}, PF.appName + ' could not start'), h('p', {}, error.message),
          PF.ui.button('Try again', () => location.reload()))));
      return;
    }
    document.body.dataset.mode = PF.db.mode;
    PF.nav.mount();
    await PF.nav.render();
    app.refreshBadges();
    if (failure) PF.ui.toast(failure, 'error');
  }

  start();
})();
