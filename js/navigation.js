/* App shell (side rail, mobile bars) and the hash router. */
(function () {
  'use strict';
  const PF = window.PF;
  const h = PF.h;

  const ITEMS = [
    ['home', 'Home', 'home'], ['explore', 'Explore', 'explore'], ['friends', 'Friends', 'friends'],
    ['messages', 'Messages', 'messages'], ['notifications', 'Notifications', 'bell'],
    ['profile', 'My Profile', 'user'], ['settings', 'Settings', 'settings'],
  ];

  PF.views = {};
  const nav = (PF.nav = {});

  let elements = null;
  let current = null; // { token, handlers }
  let token = 0;
  let pendingHash = '';

  nav.go = function (path) {
    const hash = '#/' + path;
    if (location.hash === hash) nav.render();
    else location.hash = hash;
  };

  /** The admin link is only in the side rail (phones reach it from Settings) and only appears for admins. */
  function navLinks(tabbar) {
    const items = tabbar ? ITEMS : [...ITEMS, ['admin', 'Admin', 'shield']];
    return items.map(([route, label, icon]) =>
      h('a', { class: 'nav-item', href: '#/' + route, dataset: { nav: route }, title: label, hidden: route === 'admin' },
        PF.icon(icon), h('span', { class: 'nav-label' }, label), h('span', { class: 'badge', hidden: true, dataset: { badge: route } })));
  }

  /** Who is signed in right now, including whether they are an admin. */
  nav.refreshMe = async function () {
    const id = PF.db.getUserId();
    PF.me = id ? await PF.db.getProfile(id).catch(() => null) : null;
    const admin = Boolean(PF.me && PF.me.isAdmin && !PF.me.banned);
    document.querySelectorAll('[data-nav="admin"]').forEach((item) => { item.hidden = !admin; });
  };

  function logoutButton(className) {
    const button = h('button', { type: 'button', class: className, 'aria-label': 'Log out', title: 'Log out' }, PF.icon('logout', { gradient: className === 'logout' }));
    button.addEventListener('click', () => PF.app.logout());
    return button;
  }

  function localBadge() {
    if (PF.db.mode !== 'local') return null;
    return h('button', { type: 'button', class: 'local-badge', on: { click: explainLocal } }, 'This device only');
  }

  function explainLocal() {
    PF.ui.modal({
      title: 'Not connected to a database yet',
      content: h('div', {},
        h('p', {}, 'Accounts, friends and messages are saved only in this browser. Other people can’t see them, and clearing site data erases them.'),
        h('p', { class: 'hint' }, 'If this is your site, add your Supabase address and publishable key to config/config.js so people can sign up and find each other. The README walks you through it.')),
      actions: (close) => PF.ui.button('Got it', close),
    });
  }

  nav.mount = function () {
    const app = document.getElementById('app');
    const sideExtra = h('div', { class: 'side-extra' });
    const main = h('main', { class: 'main', id: 'main', tabindex: '-1' });
    const rail = h('aside', { class: 'rail' }, PF.ui.logo(), h('nav', { class: 'nav', 'aria-label': 'Main' }, navLinks()), sideExtra, logoutButton('logout'));
    const badge = localBadge();
    const topbar = h('header', { class: 'topbar' }, PF.ui.logo(), h('div', { class: 'right' }, localBadge(), logoutButton('icon-btn')));
    const tabbar = h('nav', { class: 'tabbar', 'aria-label': 'Main' }, navLinks(true));
    const skip = h('a', { class: 'skip', href: '#main', on: { click: (e) => { e.preventDefault(); main.focus(); } } }, 'Skip to content');
    app.replaceChildren(skip, rail, topbar, main, tabbar);
    if (badge) { badge.classList.add('floating'); app.append(badge); }
    elements = { main, sideExtra };
    window.addEventListener('hashchange', nav.render);
  };

  nav.setBadges = function (counts) {
    document.querySelectorAll('[data-badge]').forEach((badge) => {
      const count = counts[badge.dataset.badge] || 0;
      badge.hidden = !count;
      badge.textContent = count > 99 ? '99+' : String(count);
      badge.setAttribute('aria-label', count + ' new');
    });
  };

  function parse() {
    const [name = '', ...rest] = location.hash.replace(/^#\/?/, '').split('/').map((part) => {
      try { return decodeURIComponent(part); } catch { return part; }
    });
    return { name, arg: rest[0] || '' };
  }

  function resolve({ name, arg }) {
    if (!PF.db.getUserId()) {
      if (name === 'login' || name === 'register') return { view: 'auth', params: { mode: name }, route: 'auth' };
      pendingHash = name ? location.hash : '';
      return { redirect: 'login' };
    }
    if (name === 'login' || name === 'register' || !name) {
      const target = pendingHash.replace(/^#\/?/, '') || 'home';
      pendingHash = '';
      return { redirect: target };
    }
    if (name === 'u' && arg) return { view: 'profile', params: { username: arg }, route: 'profile', nav: '' };
    if (name === 'profile') return { view: 'profile', params: { edit: arg === 'edit' }, route: 'profile', nav: 'profile' };
    if (name === 'messages') return { view: 'messages', params: { conversationId: arg }, route: 'messages', nav: 'messages' };
    if (name === 'admin') return { view: 'admin', params: { tab: arg }, route: 'admin', nav: 'admin' };
    if (name === 'v' && arg) return { view: 'video', params: { id: arg }, route: 'video', nav: 'home' };
    if (name === 'settings') return { view: 'settings', params: { section: arg }, route: 'settings', nav: 'settings' };
    if (['home', 'explore', 'friends', 'notifications'].includes(name)) return { view: name, params: { tab: arg }, route: name, nav: name };
    return { redirect: 'home' };
  }

  nav.render = async function () {
    const target = resolve(parse());
    if (target.redirect) {
      history.replaceState(null, '', '#/' + target.redirect);
      return nav.render();
    }
    const myToken = ++token;
    if (current?.handlers?.destroy) current.handlers.destroy();
    current = { token: myToken, handlers: null };
    PF.ui.closeDialogs();
    PF.theme.clearProfile();

    document.body.dataset.route = target.route;
    document.body.classList.remove('editing', 'chat-open');
    elements.sideExtra.replaceChildren();
    document.querySelectorAll('.nav-item').forEach((item) => {
      if (item.dataset.nav === target.nav) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });

    const view = h('div', { class: 'view' }, PF.ui.spinner());
    elements.main.replaceChildren(view);
    window.scrollTo(0, 0);
    document.title = PF.appName;

    const context = { sideExtra: elements.sideExtra, alive: () => myToken === token };
    try {
      if (target.view !== 'auth') {
        await nav.refreshMe();
        if (!context.alive()) return;
        if (PF.me && PF.me.banned) {
          document.body.dataset.route = 'auth'; // hides the side rail and tab bar
          await PF.mod.bannedScreen(view);
          return;
        }
        if (target.route !== 'messages') {
          const banner = await PF.mod.banner();
          if (banner && context.alive()) elements.main.prepend(banner);
        }
      }
      const handlers = await PF.views[target.view](view, target.params, context);
      if (context.alive()) current.handlers = handlers || null;
      else if (handlers?.destroy) handlers.destroy();
    } catch (error) {
      console.error(error);
      if (context.alive()) {
        view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'glass card' },
          PF.ui.empty(error.message || 'This page could not be loaded.', PF.ui.button('Try again', () => nav.render())))));
      }
    }
  };

  /** Lets the visible view react to new data (live messages, notifications, other tabs). */
  nav.notify = function (event) {
    if (current?.handlers?.onEvent) Promise.resolve(current.handlers.onEvent(event)).catch(PF.ui.error);
  };
})();
