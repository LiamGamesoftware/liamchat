/* Moderation: reporting, the admin console, bans, verification, the site notice and the suspended-account screen. */
(function () {
  'use strict';
  const PF = window.PF;
  const h = PF.h;

  const mod = (PF.mod = {});
  const reasonLabel = (key) => (PF.REPORT_REASONS.find(([id]) => id === key) || [key, key])[1];

  /* ---------- Reporting (any signed-in person) ---------- */
  mod.report = function ({ profile, video }) {
    const reason = h('select', { 'aria-label': 'Reason' }, PF.REPORT_REASONS.map(([id, label]) => h('option', { value: id }, label)));
    const details = h('textarea', { rows: 3, maxlength: String(PF.LIMITS.reportDetails), placeholder: 'Anything that helps the team understand (optional)', 'aria-label': 'Details' });
    PF.ui.modal({
      title: video ? 'Report this video' : 'Report ' + profile.displayName,
      content: h('div', { class: 'stack' },
        h('p', { class: 'hint' }, 'Reports go to the ' + PF.appName + ' admins. The person is not told who reported them. Private messages can’t be reported or read here.'),
        h('label', { class: 'field' }, h('span', {}, 'Reason'), reason),
        h('label', { class: 'field' }, h('span', {}, 'Details'), details)),
      actions: (close) => [
        PF.ui.button('Cancel', close, { class: 'ghost' }),
        PF.ui.button('Send report', async () => {
          await PF.db.report({ userId: profile.id, videoId: video ? video.id : null, reason: reason.value, details: details.value });
          close();
          PF.ui.toast('Thank you. The admins will take a look.');
        }, { icon: 'flag' }),
      ],
    });
  };

  /* ---------- Admin actions, shared by the console and by profiles ---------- */
  mod.ban = function (profile, done) {
    const reason = h('textarea', { rows: 3, maxlength: String(PF.LIMITS.banReason), placeholder: 'Reason (the person sees this)', 'aria-label': 'Reason for the ban' });
    PF.ui.modal({
      title: 'Ban @' + profile.username + '?',
      content: h('div', { class: 'stack' },
        h('p', {}, 'They are signed out straight away and cannot sign in again. Their profile, videos and comments are hidden from everyone except admins. Their private messages stay private. You can lift the ban at any time.'),
        h('label', { class: 'field' }, h('span', {}, 'Reason'), reason)),
      actions: (close) => [
        PF.ui.button('Cancel', close, { class: 'ghost' }),
        PF.ui.button('Ban account', async () => {
          await PF.db.adminBan(profile.id, reason.value);
          close();
          PF.ui.toast('@' + profile.username + ' was banned.');
          if (done) await done();
        }, { class: 'danger', icon: 'ban' }),
      ],
    });
  };

  mod.unban = async function (profile, done) {
    if (!(await PF.ui.confirm('Lift the ban?', '@' + profile.username + ' can sign in again and their content becomes visible again.', 'Unban'))) return;
    await PF.db.adminUnban(profile.id);
    PF.ui.toast('@' + profile.username + ' was unbanned.');
    if (done) await done();
  };

  mod.setVerified = async function (profile, verified, done) {
    await PF.db.adminSetVerified(profile.id, verified);
    PF.ui.toast(verified ? profile.displayName + ' is now verified.' : 'Verification removed from ' + profile.displayName + '.');
    if (done) await done();
  };

  mod.setAdmin = async function (profile, makeAdmin, done) {
    const ok = await PF.ui.confirm(makeAdmin ? 'Make @' + profile.username + ' an admin?' : 'Remove admin rights?',
      makeAdmin ? 'Admins can ban people, verify accounts, remove videos and comments, and post site notices. Only do this for people you trust.' : '@' + profile.username + ' will no longer be able to use the admin tools.',
      makeAdmin ? 'Make admin' : 'Remove admin');
    if (!ok) return;
    await PF.db.adminSetAdmin(profile.id, makeAdmin);
    PF.ui.toast(makeAdmin ? '@' + profile.username + ' is now an admin.' : 'Admin rights removed.');
    if (done) await done();
  };

  mod.removeVideo = function (video, done) {
    const reason = h('input', { class: 'input', maxlength: String(PF.LIMITS.banReason), placeholder: 'Reason (kept in the admin log)', 'aria-label': 'Reason for removing the video' });
    PF.ui.modal({
      title: 'Remove this video?',
      content: h('div', { class: 'stack' }, h('p', {}, 'The video, its likes and its comments are deleted. ' + video.owner.displayName + ' gets a notification.'), reason),
      actions: (close) => [
        PF.ui.button('Cancel', close, { class: 'ghost' }),
        PF.ui.button('Remove video', async () => {
          await PF.db.adminRemoveVideo(video.id, reason.value);
          close();
          PF.ui.toast('Video removed.');
          if (done) await done();
        }, { class: 'danger', icon: 'trash' }),
      ],
    });
  };

  /** Admin tools for one profile (opened from the profile page). */
  mod.userTools = function (profile, done) {
    const box = h('div', { class: 'stack' });
    const modal = PF.ui.modal({ title: 'Admin tools for @' + profile.username, content: box });
    const redraw = async () => {
      const fresh = await PF.db.getProfile(profile.id);
      if (!fresh) { modal.close(); return; }
      Object.assign(profile, fresh);
      if (done) await done();
      draw();
    };
    function draw() {
      const me = PF.db.getUserId();
      box.replaceChildren(...[
        h('div', { class: 'chips' }, profile.isAdmin ? h('span', { class: 'chip' }, 'Admin') : null, profile.verified ? h('span', { class: 'chip' }, 'Verified') : null, profile.banned ? h('span', { class: 'chip bad' }, 'Banned') : null),
        h('div', { class: 'btn-row' },
          PF.ui.button(profile.verified ? 'Remove verified badge' : 'Verify account', () => mod.setVerified(profile, !profile.verified, redraw), { icon: 'verified', class: 'ghost' }),
          profile.banned
            ? PF.ui.button('Unban', () => mod.unban(profile, redraw), { icon: 'unlock', class: 'ghost' })
            : profile.isAdmin || profile.id === me ? null : PF.ui.button('Ban account', () => { modal.close(); mod.ban(profile, done); }, { icon: 'ban', class: 'danger' }),
          profile.id === me ? null : PF.ui.button(profile.isAdmin ? 'Remove admin' : 'Make admin', () => mod.setAdmin(profile, !profile.isAdmin, redraw), { icon: 'userCog', class: 'ghost' })),
        profile.isAdmin && !profile.banned ? h('p', { class: 'hint' }, 'Admins can’t be banned. Remove admin rights first.') : null,
      ].filter(Boolean));
    }
    draw();
  };

  /* ---------- Site notice banner ---------- */
  let noticeCache = { at: 0, value: null };
  mod.notice = async function (force) {
    if (!force && Date.now() - noticeCache.at < 60000) return noticeCache.value;
    try {
      const notice = await PF.db.getNotice();
      noticeCache = { at: Date.now(), value: notice.body ? notice : null };
    } catch {
      noticeCache = { at: Date.now(), value: null };
    }
    return noticeCache.value;
  };

  mod.banner = async function () {
    const notice = await mod.notice();
    if (!notice) return null;
    const key = 'pf-notice-' + (notice.updatedAt || notice.body.length);
    try { if (sessionStorage.getItem(key)) return null; } catch { /* storage can be blocked */ }
    const banner = h('div', { class: 'site-notice glass', role: 'status' }, PF.icon('megaphone'), h('span', { class: 'grow' }, notice.body),
      PF.ui.iconButton('x', 'Dismiss notice', () => { banner.remove(); try { sessionStorage.setItem(key, '1'); } catch { /* ignore */ } }));
    return banner;
  };

  /* ---------- Suspended account screen ---------- */
  mod.bannedScreen = async function (root) {
    const ban = await PF.db.getMyBan().catch(() => null);
    root.replaceChildren(h('div', { class: 'auth' }, PF.ui.logo(),
      h('div', { class: 'auth-card glass card' },
        h('h1', {}, 'This account is suspended'),
        h('p', {}, 'An admin has suspended your ' + PF.appName + ' account, so you can’t post, message or use the site right now.'),
        ban && ban.reason ? h('p', { class: 'ban-reason' }, h('strong', {}, 'Reason: '), ban.reason) : null,
        h('p', { class: 'hint' }, 'If you think this is a mistake, contact the people who run this site.'),
        PF.ui.button('Log out', () => PF.app.logout(), { icon: 'logout' }))));
  };

  /* ---------- The admin console ---------- */
  const ACTIONS = {
    verify: 'verified', unverify: 'removed the verified badge from', ban: 'banned', unban: 'unbanned', make_admin: 'made an admin',
    remove_admin: 'removed admin rights from', remove_video: 'removed a video by', remove_comment: 'removed a comment by',
    report_resolved: 'resolved a report about', report_dismissed: 'dismissed a report about', report_open: 'reopened a report about',
    set_notice: 'posted the site notice', clear_notice: 'cleared the site notice',
  };

  PF.views.admin = async function (root, params, context) {
    if (!PF.me || !PF.me.isAdmin) {
      root.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'glass card' }, PF.ui.empty('The admin console is only for admins.', PF.ui.button('Back to Home', () => PF.nav.go('home'))))));
      return;
    }
    const TABS = [['overview', 'Overview'], ['reports', 'Reports'], ['people', 'People'], ['log', 'Activity']];
    let tab = TABS.some(([id]) => id === params.tab) ? params.tab : 'overview';
    const body = h('div', {});
    const tabs = h('div', { class: 'tabs', role: 'tablist' });
    let stats = null;
    let reportStatus = 'open';
    let query = '';
    let filter = 'all';

    const person = (p, extra) => h('div', { class: 'row' },
      p.ghost ? PF.ui.avatar(p) : h('a', { href: PF.social.profileHref(p) }, PF.ui.avatar(p)),
      h('div', { class: 'grow' }, p.ghost ? PF.ui.name(p) : h('a', { href: PF.social.profileHref(p) }, PF.ui.name(p)), h('span', { class: 'handle' }, p.ghost ? 'account no longer exists' : '@' + p.username)),
      extra);

    function drawTabs() {
      tabs.replaceChildren(...TABS.map(([id, label]) => h('button', {
        type: 'button', role: 'tab', 'aria-selected': String(tab === id),
        on: { click: () => { tab = id; history.replaceState(null, '', '#/admin/' + id); drawTabs(); PF.ui.run(null, draw); } },
      }, label + (id === 'reports' && stats && stats.openReports ? ' (' + stats.openReports + ')' : ''))));
    }

    async function loadStats() { stats = await PF.db.adminStats(); drawTabs(); }

    /* Overview */
    async function overview() {
      await loadStats();
      const tile = (label, value) => h('div', { class: 'stat glass' }, h('strong', {}, String(value)), h('span', {}, label));
      const notice = await PF.db.getNotice();
      const text = h('textarea', { rows: 3, maxlength: String(PF.LIMITS.notice), placeholder: 'Shown at the top of every page until you clear it. Maintenance, rules, good news…', 'aria-label': 'Site notice' }, notice.body);
      text.value = notice.body;
      body.replaceChildren(
        h('div', { class: 'stats' }, tile('People', stats.users), tile('Verified', stats.verified), tile('Banned', stats.banned), tile('Admins', stats.admins), tile('Videos', stats.videos), tile('Open reports', stats.openReports)),
        h('section', { class: 'glass card' }, h('h2', { class: 'fade-text' }, 'Site notice'),
          h('p', { class: 'hint' }, 'A short message every signed-in person sees at the top of the page. People can dismiss it for their visit.'),
          text,
          h('div', { class: 'btn-row', style: { 'margin-top': '10px' } },
            PF.ui.button('Publish notice', async () => { await PF.db.adminSetNotice(text.value); await mod.notice(true); PF.ui.toast(text.value.trim() ? 'Notice published.' : 'Notice cleared.'); }, { icon: 'megaphone' }),
            PF.ui.button('Clear', async () => { await PF.db.adminSetNotice(''); text.value = ''; await mod.notice(true); PF.ui.toast('Notice cleared.'); }, { class: 'ghost' }))),
        h('section', { class: 'glass card' }, h('h2', { class: 'fade-text' }, 'What admins can do'),
          h('ul', { class: 'plain-list' },
            h('li', {}, 'Verify accounts, which adds the blue check next to their name.'),
            h('li', {}, 'Ban and unban accounts. A ban signs the person out and hides their profile, videos and comments.'),
            h('li', {}, 'Review reports, remove videos and comments, and make other people admins.'),
            h('li', {}, 'Every admin action is written to the Activity log.'),
            h('li', {}, 'Admins cannot read anyone’s private messages. Those are only visible to the people in each chat.'))));
    }

    /* Reports */
    async function reports() {
      const list = await PF.db.adminReports(reportStatus);
      await loadStats();
      const filterRow = h('div', { class: 'btn-row' }, [['open', 'Open'], ['resolved', 'Resolved'], ['dismissed', 'Dismissed']].map(([id, label]) =>
        PF.ui.button(label, () => { reportStatus = id; return draw(); }, { class: 'small' + (reportStatus === id ? '' : ' ghost') })));
      const item = (r) => {
        const settle = (status) => async () => { await PF.db.adminResolveReport(r.id, status); await draw(); };
        return h('article', { class: 'glass card report' },
          h('div', { class: 'report-head' }, h('span', { class: 'chip' }, reasonLabel(r.reason)), h('span', { class: 'handle' }, PF.ui.ago(r.createdAt) + ' · reported by ' + (r.reporter.ghost ? 'a removed account' : '@' + r.reporter.username))),
          person(r.target, r.target.banned && !r.target.ghost ? h('span', { class: 'chip bad' }, 'Banned') : null),
          r.details ? h('p', { class: 'body-text' }, '“' + r.details + '”') : null,
          r.video ? h('a', { class: 'row', href: '#/v/' + encodeURIComponent(r.video.id) }, PF.icon('film'), h('span', { class: 'grow truncate' }, r.video.caption || 'Video without a caption'), h('span', { class: 'handle' }, 'Watch')) : null,
          reportStatus === 'open' ? h('div', { class: 'btn-row' },
            r.video ? PF.ui.button('Remove video', () => mod.removeVideo({ id: r.video.id, owner: r.target, caption: r.video.caption }, draw), { class: 'small danger', icon: 'trash' }) : null,
            !r.target.ghost && !r.target.banned && !r.target.isAdmin ? PF.ui.button('Ban account', () => mod.ban(r.target, draw), { class: 'small danger', icon: 'ban' }) : null,
            PF.ui.button('Mark resolved', settle('resolved'), { class: 'small', icon: 'check' }),
            PF.ui.button('Dismiss', settle('dismissed'), { class: 'small ghost' }))
            : h('div', { class: 'btn-row' }, PF.ui.button('Reopen', settle('open'), { class: 'small ghost', icon: 'rotate' })));
      };
      body.replaceChildren(filterRow, ...(list.length ? list.map(item) : [h('div', { class: 'glass card' }, PF.ui.empty(reportStatus === 'open' ? 'No open reports. Nice and quiet.' : 'Nothing here.'))]));
    }

    /* People */
    async function people() {
      const me = PF.db.getUserId();
      const results = h('div', { class: 'glass card' });
      const search = h('input', { class: 'input', type: 'search', placeholder: 'Search by name or username', 'aria-label': 'Search people', value: query });
      const chooser = h('select', { 'aria-label': 'Show', value: filter }, [['all', 'Everyone'], ['verified', 'Verified'], ['admins', 'Admins'], ['banned', 'Banned']].map(([id, label]) => h('option', { value: id }, label)));
      chooser.value = filter;
      async function find() {
        const rows = await PF.db.adminUsers({ query, filter, limit: 40 });
        const reload = async () => { await find(); };
        results.replaceChildren(...(rows.length ? rows.map(({ profile: p, ban }) => h('div', { class: 'admin-person' },
          person(p, h('div', { class: 'chips' }, p.isAdmin ? h('span', { class: 'chip' }, 'Admin') : null, p.banned ? h('span', { class: 'chip bad' }, 'Banned') : null)),
          ban && ban.reason ? h('p', { class: 'hint' }, 'Ban reason: ' + ban.reason) : null,
          h('div', { class: 'btn-row' },
            PF.ui.button(p.verified ? 'Unverify' : 'Verify', () => mod.setVerified(p, !p.verified, reload), { class: 'small ghost', icon: 'verified' }),
            p.banned ? PF.ui.button('Unban', () => mod.unban(p, reload), { class: 'small ghost', icon: 'unlock' })
              : !p.isAdmin && p.id !== me ? PF.ui.button('Ban', () => mod.ban(p, reload), { class: 'small danger', icon: 'ban' }) : null,
            p.id !== me ? PF.ui.button(p.isAdmin ? 'Remove admin' : 'Make admin', () => mod.setAdmin(p, !p.isAdmin, reload), { class: 'small ghost', icon: 'userCog' }) : h('span', { class: 'hint' }, 'This is you'))))
          : [PF.ui.empty('No one matches.')]));
      }
      const run = PF.ui.debounce(() => PF.ui.run(null, find), 250);
      search.addEventListener('input', () => { query = search.value; run(); });
      chooser.addEventListener('change', () => { filter = chooser.value; PF.ui.run(null, find); });
      body.replaceChildren(h('div', { class: 'btn-row nowrap' }, search, chooser), results);
      await find();
    }

    /* Activity log */
    async function log() {
      const entries = await PF.db.adminLog();
      body.replaceChildren(h('section', { class: 'glass card' }, entries.length ? entries.map((e) => h('div', { class: 'row' },
        e.admin ? PF.ui.avatar(e.admin) : PF.icon('log'),
        h('div', { class: 'grow' },
          h('span', {}, (e.admin ? e.admin.displayName : 'An admin') + ' ' + (ACTIONS[e.action] || e.action) + (e.target ? ' ' + (e.target.ghost ? 'a removed account' : '@' + e.target.username) : '')),
          e.detail ? h('span', { class: 'handle' }, '“' + e.detail + '”') : null,
          h('span', { class: 'handle' }, new Date(e.createdAt).toLocaleString()))))
        : PF.ui.empty('Nothing has been done yet.')));
    }

    async function draw() {
      if (!context.alive()) return;
      await ({ overview, reports, people, log }[tab])();
    }

    root.replaceChildren(h('div', { class: 'page admin' },
      h('div', { class: 'page-head' }, h('h1', { class: 'page-title fade-text' }, 'Admin console')), tabs, body, h('span', { hidden: true })));
    body.append(PF.ui.spinner());
    drawTabs();
    try { await loadStats(); } catch (error) { PF.ui.error(error); }
    await draw();
    return { onEvent: () => (tab === 'reports' ? reports() : null) };
  };
})();
