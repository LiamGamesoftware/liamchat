/* Videos: the Instagram-style feed on Home, posting, comments, and the single-video page. */
(function () {
  'use strict';
  const PF = window.PF;
  const h = PF.h;

  const videos = (PF.videos = {});
  const PAGE = 6;

  videos.duration = (seconds) => {
    const s = Math.max(0, Math.round(Number(seconds) || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };
  const count = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'K' : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K' : String(n));
  /** Only https addresses (the Supabase bucket) and blob: addresses (this-device mode) are ever played. */
  const mediaUrl = (url) => (typeof url === 'string' && /^(https:|blob:)/.test(url) ? url : '');
  const isAdmin = () => Boolean(PF.me && PF.me.isAdmin);
  const shareHref = (video) => location.href.split('#')[0] + '#/v/' + encodeURIComponent(video.id);

  /** Sound is off until the person turns it on once; the choice then applies to every video. */
  let muted = true;
  const muteListeners = new Set();
  const setMuted = (value) => { muted = value; muteListeners.forEach((fn) => fn()); };

  /* ---------- One video ---------- */
  /** hooks: { following:Set, friends:Set, onRemoved(video), onFollow(profile) } */
  videos.reel = function (video, hooks) {
    hooks = hooks || {};
    const me = PF.db.getUserId();
    const owner = video.owner;
    const mine = video.ownerId === me;
    let liked = video.liked;
    let likes = video.likeCount;
    let comments = video.commentCount;

    const media = h('video', { class: 'reel-video', loop: true, preload: 'metadata', 'aria-label': (video.caption || 'Video') + ' by ' + owner.displayName });
    media.setAttribute('playsinline', '');
    media.muted = muted;
    const poster = PF.safeImage(video.thumbUrl);
    if (poster) media.poster = poster;
    const src = mediaUrl(video.url);
    if (src) media.src = src;
    const failed = h('p', { class: 'reel-failed', hidden: !!src }, 'This video could not be played. It may be missing from this browser.');

    const progress = h('span', { class: 'reel-progress' });
    const pausedMark = h('span', { class: 'reel-paused', 'aria-hidden': 'true' }, PF.icon('play'));
    const burst = h('span', { class: 'reel-burst', 'aria-hidden': 'true' }, PF.icon('heart'));

    const tap = h('button', { type: 'button', class: 'reel-tap', 'aria-label': 'Play or pause video' });
    tap.addEventListener('click', () => { if (media.paused) play(); else media.pause(); });
    tap.addEventListener('dblclick', () => like(true, true));

    function play() {
      media.muted = muted;
      const attempt = media.play();
      if (attempt) attempt.catch(() => {
        if (muted) return; // already silent, so it was not the sound that stopped it
        setMuted(true); // the browser wants a tap before it plays sound
        media.play().catch(() => {});
      });
    }
    media.addEventListener('play', () => el.classList.remove('paused'));
    media.addEventListener('pause', () => el.classList.add('paused'));
    media.addEventListener('timeupdate', () => { progress.style.width = media.duration ? (media.currentTime / media.duration) * 100 + '%' : '0'; });
    media.addEventListener('error', () => { if (media.getAttribute('src')) failed.hidden = false; });

    const muteButton = PF.ui.iconButton('volumeOff', 'Turn sound on', () => setMuted(!muted), 'reel-mute');
    const paintMute = () => {
      media.muted = muted;
      muteButton.replaceChildren(PF.icon(muted ? 'volumeOff' : 'volume'));
      muteButton.setAttribute('aria-label', muted ? 'Turn sound on' : 'Turn sound off');
      muteButton.title = muteButton.getAttribute('aria-label');
    };
    muteListeners.add(paintMute);
    paintMute();

    /* ----- Like ----- */
    const likeButton = h('button', { type: 'button', class: 'reel-action like' }, PF.icon('heart'), h('span', { class: 'count' }));
    const paintLike = () => {
      likeButton.setAttribute('aria-pressed', String(liked));
      likeButton.setAttribute('aria-label', (liked ? 'Unlike' : 'Like') + ' (' + likes + ')');
      likeButton.querySelector('.count').textContent = count(likes);
    };
    async function like(want, fromTap) {
      if (fromTap) { burst.classList.remove('go'); void burst.offsetWidth; burst.classList.add('go'); }
      if (want === liked) return;
      const before = { liked, likes };
      liked = want;
      likes = Math.max(0, likes + (want ? 1 : -1));
      paintLike();
      try {
        const result = await PF.db.likeVideo(video.id, want);
        if (typeof result === 'number') { likes = result; paintLike(); }
      } catch (error) {
        ({ liked, likes } = before);
        paintLike();
        PF.ui.error(error);
      }
    }
    likeButton.addEventListener('click', () => like(!liked));
    paintLike();

    /* ----- Comments, sharing, more ----- */
    const commentButton = h('button', { type: 'button', class: 'reel-action' }, PF.icon('comment'), h('span', { class: 'count' }));
    const paintComments = () => {
      commentButton.setAttribute('aria-label', 'Comments (' + comments + ')');
      commentButton.querySelector('.count').textContent = count(comments);
    };
    commentButton.addEventListener('click', () => videos.comments(video, (n) => { comments = n; paintComments(); }));
    paintComments();

    const actions = [likeButton, commentButton];
    if (PF.db.mode === 'supabase') {
      const share = h('button', { type: 'button', class: 'reel-action', 'aria-label': 'Copy link to this video' }, PF.icon('share'), h('span', { class: 'count' }, 'Share'));
      share.addEventListener('click', () => PF.ui.copy(shareHref(video), 'Video link copied.', 'Link to this video'));
      actions.push(share);
    }
    const more = h('button', { type: 'button', class: 'reel-action', 'aria-label': 'More options' }, PF.icon('more'), h('span', { class: 'count' }, 'More'));
    more.addEventListener('click', () => {
      const wasPlaying = !media.paused;
      media.pause();
      const row = (label, icon, fn, cls) => PF.ui.button(label, async (button) => { await fn(button); }, { icon, class: 'wide ' + (cls || 'ghost') });
      const modal = PF.ui.modal({
        title: 'Video options',
        onClose: () => { if (wasPlaying && el.isConnected) play(); },
        content: h('div', { class: 'stack' },
          owner.ghost ? null : row('View profile', 'user', () => { modal.close(); PF.nav.go('u/' + encodeURIComponent(owner.username)); }),
          mine ? row('Delete my video', 'trash', async () => {
            if (!(await PF.ui.confirm('Delete this video?', 'It will be removed for everyone, together with its likes and comments. This cannot be undone.', 'Delete video'))) return;
            await PF.db.deleteVideo(video.id);
            modal.close();
            PF.ui.toast('Video deleted.');
            if (hooks.onRemoved) hooks.onRemoved(video); else PF.nav.go('home');
          }, 'danger') : null,
          !mine && !owner.ghost ? row('Report video', 'flag', () => { modal.close(); PF.mod.report({ profile: owner, video }); }) : null,
          !mine && isAdmin() ? row('Remove video (admin)', 'shield', () => { modal.close(); PF.mod.removeVideo(video, () => { if (hooks.onRemoved) hooks.onRemoved(video); else PF.nav.go('home'); }); }, 'danger') : null),
      });
    });
    actions.push(more);

    /* ----- Who posted it ----- */
    const canFollow = !mine && !owner.ghost && hooks.following && !hooks.following.has(owner.id) &&
      (owner.visibility === 'public' || (hooks.friends && hooks.friends.has(owner.id)));
    const followButton = canFollow ? PF.ui.button('Follow', async (button) => {
      await PF.db.follow(owner.id);
      hooks.following.add(owner.id);
      if (hooks.onFollow) hooks.onFollow(owner);
      button.remove();
    }, { class: 'small reel-follow' }) : null;

    const caption = video.caption
      ? h('button', { type: 'button', class: 'reel-caption', 'aria-expanded': 'false', title: 'Show more or less' }, video.caption)
      : null;
    if (caption) caption.addEventListener('click', () => { const open = caption.classList.toggle('open'); caption.setAttribute('aria-expanded', String(open)); });

    const who = owner.ghost
      ? h('span', { class: 'reel-owner' }, PF.ui.avatar(owner), PF.ui.name(owner))
      : h('a', { class: 'reel-owner', href: PF.social.profileHref(owner) }, PF.ui.avatar(owner), PF.ui.name(owner), h('span', { class: 'reel-time' }, PF.ui.ago(video.createdAt)));

    const el = h('article', { class: 'reel paused', dataset: { id: video.id } },
      h('div', { class: 'reel-stage' },
        media, tap, pausedMark, burst, failed, muteButton,
        h('div', { class: 'reel-info' }, h('div', { class: 'reel-who' }, who, followButton), caption),
        h('div', { class: 'reel-side' }, actions),
        h('div', { class: 'reel-bar' }, progress)));

    el.playVideo = play;
    el.pauseVideo = () => media.pause();
    el.cleanup = () => { muteListeners.delete(paintMute); media.pause(); media.removeAttribute('src'); media.load(); };
    return el;
  };

  /* ---------- The feed ---------- */
  videos.feed = function (host, context) {
    let tab = 'following';
    let saved = null;
    try { saved = sessionStorage.getItem('pf-feed-tab'); } catch { /* storage can be blocked */ }
    if (saved === 'following' || saved === 'discover') tab = saved;
    let items = [];
    let reels = new Map(); // id -> element
    let exhausted = false;
    let loading = false;
    let token = 0;
    let active = null;
    let hostVisible = true;
    let relations = { following: new Set(), friends: new Set() };
    let destroyed = false;

    const scroller = h('div', { class: 'reel-feed', tabindex: '0', role: 'region', 'aria-label': 'Videos' });
    const tabs = h('div', { class: 'tabs', role: 'tablist' });
    const bar = h('div', { class: 'feed-bar' }, tabs,
      h('div', { class: 'btn-row' },
        PF.ui.iconButton('refresh', 'Refresh videos', () => PF.ui.run(null, () => load(true))),
        PF.ui.button('Post video', () => videos.upload(() => load(true)), { icon: 'upload', class: 'small' })));
    host.replaceChildren(bar, scroller);

    function drawTabs() {
      const tabButton = (id, label) => h('button', {
        type: 'button', role: 'tab', 'aria-selected': String(tab === id),
        on: { click: () => { if (tab === id) return; tab = id; try { sessionStorage.setItem('pf-feed-tab', id); } catch { /* ignore */ } drawTabs(); PF.ui.run(null, () => load(true)); } },
      }, label);
      tabs.replaceChildren(tabButton('following', 'Following'), tabButton('discover', 'Discover'));
    }

    /* Only the video that fills the feed plays, and only while Home is on screen. */
    function sync() {
      const play = hostVisible && document.visibilityState === 'visible';
      reels.forEach((el) => { if (el === active && play) el.playVideo(); else el.pauseVideo(); });
      if (active && !exhausted && !loading) {
        const index = items.findIndex((v) => v.id === active.dataset.id);
        if (index >= items.length - 2) load(false).catch(PF.ui.error);
      }
    }
    const seen = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting && entry.intersectionRatio >= 0.65) active = entry.target;
        else if (active === entry.target) active = null;
      });
      sync();
    }, { root: scroller, threshold: [0, 0.65, 1] });
    const onScreen = new IntersectionObserver((entries) => { hostVisible = entries[entries.length - 1].intersectionRatio > 0.25; sync(); }, { threshold: [0, 0.25, 0.5] });
    onScreen.observe(scroller);
    const onVisibility = () => sync();
    document.addEventListener('visibilitychange', onVisibility);

    function drawEmpty() {
      const following = tab === 'following';
      scroller.replaceChildren(h('div', { class: 'reel-empty' },
        PF.icon('film'),
        h('h3', {}, following ? 'Nothing from your people yet' : 'No videos yet'),
        h('p', {}, following ? 'Videos from friends and people you follow show up here.' : 'Be the first. Post a video and it will appear here.'),
        h('div', { class: 'btn-row center' },
          PF.ui.button('Post a video', () => videos.upload(() => load(true)), { icon: 'upload' }),
          following ? PF.ui.button('See Discover', () => { tab = 'discover'; drawTabs(); PF.ui.run(null, () => load(true)); }, { class: 'ghost' }) : null)));
    }

    function remove(video) {
      const el = reels.get(video.id);
      if (el) { seen.unobserve(el); if (active === el) active = null; el.cleanup(); el.remove(); reels.delete(video.id); }
      items = items.filter((v) => v.id !== video.id);
      if (!items.length) drawEmpty();
      sync();
    }

    const hooks = {
      get following() { return relations.following; },
      get friends() { return relations.friends; },
      onRemoved: remove,
    };

    async function load(reset) {
      if (!reset && (loading || exhausted)) return;
      const mine = ++token;
      loading = true;
      try {
        if (reset) {
          reels.forEach((el) => { seen.unobserve(el); el.cleanup(); });
          reels = new Map();
          items = [];
          exhausted = false;
          active = null;
          scroller.replaceChildren(PF.ui.spinner());
          const relation = await PF.social.relations();
          relations = { following: relation.following, friends: relation.friends };
        }
        const before = items.length ? items[items.length - 1].createdAt : null;
        const batch = await PF.db.getVideoFeed(tab, before, PAGE);
        if (destroyed || !context.alive() || mine !== token) return;
        if (batch.length < PAGE) exhausted = true;
        if (reset && !batch.length && tab === 'following' && !saved) {
          // A new person has nobody to follow yet, so start them on Discover.
          saved = 'discover';
          tab = 'discover';
          drawTabs();
          loading = false;
          return load(true);
        }
        if (reset) scroller.replaceChildren();
        const fresh = batch.filter((v) => !reels.has(v.id));
        items.push(...fresh);
        for (const video of fresh) {
          const el = videos.reel(video, hooks);
          reels.set(video.id, el);
          scroller.append(el);
          seen.observe(el);
        }
        if (reset && !items.length) drawEmpty();
        if (reset) scroller.scrollTop = 0;
      } finally {
        if (mine === token) loading = false;
      }
    }

    drawTabs();
    const showFailure = (error) => {
      if (destroyed) return;
      scroller.replaceChildren(h('div', { class: 'reel-empty' }, PF.icon('film'), h('p', {}, (error && error.message) || 'Videos could not be loaded.'),
        PF.ui.button('Try again', () => load(true).catch(showFailure))));
    };
    const first = load(true).catch(showFailure);
    return {
      ready: first,
      refresh: () => load(true).catch(showFailure),
      destroy() {
        destroyed = true;
        seen.disconnect();
        onScreen.disconnect();
        document.removeEventListener('visibilitychange', onVisibility);
        reels.forEach((el) => el.cleanup());
      },
    };
  };

  /* ---------- Posting ---------- */
  const waitFor = (el, event, ms) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    el.addEventListener(event, () => { clearTimeout(timer); resolve(); }, { once: true });
    el.addEventListener('error', () => { clearTimeout(timer); reject(new Error('unreadable')); }, { once: true });
  });

  /** Reads a video's length and grabs a cover picture from near its start. */
  async function inspect(file) {
    const url = URL.createObjectURL(file);
    const probe = h('video', { preload: 'metadata' });
    probe.muted = true;
    probe.setAttribute('playsinline', '');
    probe.src = url;
    try {
      try { await waitFor(probe, 'loadedmetadata', 10000); } catch { throw new Error('Your browser could not read that video. Try an MP4 or WebM file.'); }
      const duration = probe.duration;
      if (!Number.isFinite(duration) || duration <= 0) throw new Error('Your browser could not work out how long that video is. Try an MP4 or WebM file.');
      let thumb = null;
      try {
        probe.currentTime = Math.min(0.5, duration / 2);
        await waitFor(probe, 'seeked', 6000);
        const scale = Math.min(1, 540 / Math.max(probe.videoWidth, probe.videoHeight));
        const canvas = h('canvas', { width: Math.max(1, Math.round(probe.videoWidth * scale)), height: Math.max(1, Math.round(probe.videoHeight * scale)) });
        canvas.getContext('2d').drawImage(probe, 0, 0, canvas.width, canvas.height);
        thumb = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
      } catch { /* the cover is optional */ }
      return { duration, thumb };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  videos.upload = function (done) {
    let chosen = null;
    let info = null;
    let previewUrl = null;
    const limitMb = Math.round(PF.LIMITS.videoBytes / 1048576);

    const status = h('p', { class: 'hint', role: 'status' }, 'MP4, WebM or MOV. Up to ' + limitMb + ' MB and ' + PF.LIMITS.videoSeconds / 60 + ' minutes.');
    const preview = h('video', { class: 'upload-preview', controls: true, hidden: true });
    preview.setAttribute('playsinline', '');
    const caption = h('textarea', { rows: 3, maxlength: String(PF.LIMITS.caption), placeholder: 'Write a caption (optional)', 'aria-label': 'Caption' });
    const post = PF.ui.button('Post', null, { icon: 'upload' });
    post.disabled = true;
    const chooseButton = PF.ui.button('Choose video', async () => {
      const [file] = await PF.ui.pickFiles(PF.VIDEO_TYPES.join(',') + ',.mp4,.webm,.mov');
      if (!file) return;
      if (!file.type) file.__type = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' }[(file.name.split('.').pop() || '').toLowerCase()];
      const type = file.type || file.__type;
      if (!PF.VIDEO_TYPES.includes(type)) throw new Error('Please choose an MP4, WebM or MOV video.');
      if (file.size > PF.LIMITS.videoBytes) throw new Error('That video is ' + (file.size / 1048576).toFixed(0) + ' MB. The limit is ' + limitMb + ' MB.');
      status.textContent = 'Checking your video…';
      post.disabled = true;
      try {
        info = await inspect(file);
      } catch (error) {
        status.textContent = error.message;
        throw error;
      }
      if (info.duration > PF.LIMITS.videoSeconds) {
        status.textContent = 'That video is ' + videos.duration(info.duration) + ' long. The limit is ' + videos.duration(PF.LIMITS.videoSeconds) + '.';
        throw new Error(status.textContent);
      }
      chosen = file.type ? file : new File([file], file.name, { type });
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(chosen);
      preview.src = previewUrl;
      preview.hidden = false;
      status.textContent = chosen.name + ' · ' + videos.duration(info.duration) + ' · ' + (chosen.size / 1048576).toFixed(1) + ' MB';
      post.disabled = false;
    }, { icon: 'film', class: 'ghost' });

    const modal = PF.ui.modal({
      title: 'Post a video',
      onClose: () => { preview.pause(); if (previewUrl) URL.revokeObjectURL(previewUrl); },
      content: h('div', { class: 'stack' }, chooseButton, preview, status,
        h('label', { class: 'field' }, h('span', {}, 'Caption'), caption),
        PF.db.mode === 'supabase' ? h('p', { class: 'hint' }, 'Videos are stored in your community’s Supabase project. Anyone you let see your profile can watch them.') : h('p', { class: 'hint' }, 'Videos are saved in this browser only, because no database is connected.')),
      actions: (close) => [PF.ui.button('Cancel', close, { class: 'ghost' }), post],
    });
    post.addEventListener('click', () => PF.ui.run(post, async () => {
      if (!chosen || !info) return;
      status.textContent = 'Uploading… keep this tab open.';
      chooseButton.disabled = true;
      try {
        await PF.db.postVideo({ file: chosen, caption: caption.value, duration: info.duration, thumb: info.thumb });
      } catch (error) {
        status.textContent = 'Not posted: ' + error.message;
        throw error;
      } finally {
        chooseButton.disabled = false;
      }
      modal.close();
      PF.ui.toast('Video posted.');
      if (done) await done();
    }));
  };

  /* ---------- Comments ---------- */
  videos.comments = function (video, onCount) {
    const me = PF.db.getUserId();
    const list = h('div', { class: 'comment-list', role: 'list', 'aria-live': 'polite' });
    const input = h('textarea', { rows: 1, maxlength: String(PF.LIMITS.comment), placeholder: 'Add a comment', 'aria-label': 'Add a comment' });
    const send = h('button', { type: 'submit', class: 'round glass strong', 'aria-label': 'Post comment', title: 'Post comment' }, PF.icon('send', { gradient: true }));
    const form = h('form', { class: 'composer' }, h('div', { class: 'composer-pill glass strong' }, input), send);
    const modal = PF.ui.modal({ title: 'Comments', content: h('div', { class: 'comments' }, list, form) });

    async function load() {
      const rows = await PF.db.getComments(video.id);
      if (!modal.el.isConnected) return;
      if (onCount) onCount(rows.length);
      list.replaceChildren(...(rows.length ? rows.map((c) => {
        const own = c.userId === me;
        const canRemove = own || video.ownerId === me || isAdmin();
        return h('div', { class: 'row comment', role: 'listitem' },
          c.author.ghost ? PF.ui.avatar(c.author) : h('a', { href: PF.social.profileHref(c.author), on: { click: () => modal.close() } }, PF.ui.avatar(c.author)),
          h('div', { class: 'grow' },
            h('div', {}, PF.ui.name(c.author), h('span', { class: 'handle' }, PF.ui.ago(c.createdAt))),
            h('p', { class: 'body-text' }, c.body)),
          canRemove ? PF.ui.iconButton('trash', 'Delete comment', () => PF.ui.run(null, async () => {
            if (!(await PF.ui.confirm('Delete this comment?', 'It will be removed for everyone.', 'Delete'))) return;
            if (own || video.ownerId === me) await PF.db.deleteComment(c.id); else await PF.db.adminRemoveComment(c.id);
            await load();
          })) : null);
      }) : [h('p', { class: 'chat-empty' }, 'No comments yet. Say something kind.')]));
    }
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!input.value.trim()) return input.focus();
      PF.ui.run(send, async () => {
        await PF.db.addComment(video.id, input.value);
        input.value = '';
        await load();
        list.scrollTop = list.scrollHeight;
        input.focus();
      });
    });
    PF.ui.run(null, async () => { await load(); list.scrollTop = list.scrollHeight; input.focus(); });
  };

  /* ---------- A single video (shared links, profile grid) ---------- */
  PF.views.video = async function (root, params, context) {
    const video = await PF.db.getVideo(params.id);
    if (!context.alive()) return;
    if (!video) {
      root.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'glass card' },
        PF.ui.empty('This video is not available. It may have been removed, or it is not shared with you.', PF.ui.button('Back to Home', () => PF.nav.go('home'))))));
      return;
    }
    const relation = await PF.social.relations();
    if (!context.alive()) return;
    const el = videos.reel(video, { following: relation.following, friends: relation.friends });
    root.replaceChildren(h('div', { class: 'page single-video' },
      h('div', { class: 'btn-row' }, PF.ui.button('Back', () => (history.length > 1 ? history.back() : PF.nav.go('home')), { class: 'ghost small', icon: 'back' })),
      h('div', { class: 'reel-feed single' }, el)));
    document.title = (video.caption ? video.caption.slice(0, 50) : 'Video') + ' · ' + PF.appName;
    el.playVideo();
    return { destroy: () => el.cleanup() };
  };
})();
