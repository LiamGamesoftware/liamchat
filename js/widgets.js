/* Profile blocks ("widgets"): how each one looks, and the form that configures it. */
(function () {
  'use strict';
  const PF = window.PF;
  const h = PF.h;

  // Widget settings may come from other people, so every value is coerced and checked before use.
  const str = (value, max) => (typeof value === 'string' ? value.slice(0, max || 300) : '');
  const list = (value, max) => (Array.isArray(value) ? value.filter((v) => v && typeof v === 'object').slice(0, max) : []);
  const external = { target: '_blank', rel: 'noopener noreferrer' };
  const emptyNote = (ctx, text) => (ctx.isOwner ? h('p', { class: 'widget-empty' }, text) : null);
  const platform = (id) => (Object.prototype.hasOwnProperty.call(PF.PLATFORMS, id) ? id : 'website');
  const platformIcon = (id, opts) => PF.icon(platform(id) === 'website' ? 'globe' : platform(id), opts);
  const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

  const widgets = (PF.widgets = {});

  /* ---------- Rendering: each returns the block's content, or null when there is nothing to show ---------- */

  function renderSocials(config, ctx) {
    const links = ctx.links.map((l) => ({ ...l, url: PF.safeUrl(l.url) })).filter((l) => l.url);
    if (!links.length) return emptyNote(ctx, 'No links yet. Edit this block to connect your accounts.');
    const name = (l) => str(l.label, 40) || PF.PLATFORMS[platform(l.platform)];
    const card = (l, extra) => h('a', { class: 'link-card ' + (extra || ''), href: l.url, ...external },
      platformIcon(l.platform), h('span', {}, h('strong', {}, name(l)), h('small', { class: 'truncate' }, hostOf(l.url))));
    const icons = (items) => h('div', { class: 'social-icons' }, items.map((l) =>
      h('a', { href: l.url, ...external, 'aria-label': name(l), title: name(l) }, platformIcon(l.platform, { gradient: true }))));

    if (config.style === 'text') return h('div', { class: 'social-text' }, links.map((l) => h('a', { href: l.url, ...external }, name(l))));
    if (config.style === 'cards') return h('div', { class: 'social-cards' }, links.map((l) => card(l)));
    if (config.style === 'featured') return h('div', {}, card(links[0], 'featured'), icons(links.slice(1)));
    return icons(links);
  }

  function renderVideos(config, ctx) {
    const videos = ctx.videos || [];
    if (!videos.length) return emptyNote(ctx, 'No videos yet. Post one from your Home page and it will show up here.');
    return h('div', { class: 'video-grid' }, videos.slice(0, 12).map((v) => {
      const cover = PF.safeImage(v.thumbUrl);
      return h('a', { class: 'video-tile', href: '#/v/' + encodeURIComponent(v.id), 'aria-label': 'Watch video' + (v.caption ? ': ' + v.caption.slice(0, 80) : '') },
        cover ? h('img', { src: cover, alt: '', loading: 'lazy' }) : h('span', { class: 'video-tile-fallback' }, PF.icon('film')),
        h('span', { class: 'video-tile-meta' }, PF.icon('play'), PF.videos.duration(v.duration)),
        h('span', { class: 'video-tile-meta likes' }, PF.icon('heart'), String(v.likeCount)));
    }));
  }

  function renderFriends(config, ctx) {
    if (!ctx.friends.length) {
      if (!ctx.isOwner) return null;
      return h('p', { class: 'widget-empty' }, 'No friends yet. ', h('a', { href: '#/explore' }, 'Find people'));
    }
    const mutualNames = ctx.mutual.map((m) => m.displayName);
    const strip = h('div', { class: 'friend-strip' }, ctx.friends.map((friend) =>
      h('a', { class: 'friend-card glass strong', href: PF.social.profileHref(friend), title: '@' + friend.username },
        PF.ui.avatar(friend), h('span', { class: 'truncate fade-text' }, friend.displayName))));
    return h('div', {},
      mutualNames.length ? h('p', { class: 'mutual-line' },
        `${mutualNames.length} mutual ${mutualNames.length === 1 ? 'friend' : 'friends'}: ${mutualNames.slice(0, 3).join(', ')}${mutualNames.length > 3 ? '…' : ''}`) : null,
      strip);
  }

  function lightbox(image) {
    PF.ui.modal({ title: str(image.caption, 120) || 'Image', content: h('img', { class: 'lightbox-img', src: PF.safeImage(image.url), alt: str(image.caption, 120) }) });
  }

  function renderGallery(config, ctx) {
    const images = list(config.images, PF.LIMITS.galleryImages).filter((i) => PF.safeImage(i.url));
    if (!images.length) return emptyNote(ctx, 'No images yet.');
    const thumbs = ['small', 'medium', 'large'].includes(config.thumbs) ? config.thumbs : 'medium';
    return h('div', { class: 'gallery', dataset: { thumbs } }, images.map((image, i) =>
      h('button', { type: 'button', 'aria-label': 'View ' + (str(image.caption, 120) || 'image ' + (i + 1)), on: { click: () => lightbox(image) } },
        h('img', { src: PF.safeImage(image.url), alt: str(image.caption, 120), loading: 'lazy' }))));
  }

  function renderButtons(config, ctx) {
    const buttons = list(config.buttons, PF.LIMITS.buttons).filter((b) => PF.safeUrl(b.url) && str(b.label));
    if (!buttons.length) return emptyNote(ctx, 'No buttons yet.');
    return h('div', { class: 'link-buttons' }, buttons.map((b) => h('a', { class: 'btn', href: PF.safeUrl(b.url), ...external }, str(b.label, 60))));
  }

  function renderProject(config, ctx) {
    const image = PF.safeImage(config.image), url = PF.safeUrl(config.url), description = str(config.description, 1000);
    if (!image && !url && !description) return emptyNote(ctx, 'Show off something you made.');
    return h('div', { class: 'project' },
      image ? h('img', { class: 'cover', src: image, alt: '', loading: 'lazy' }) : null,
      description ? h('p', { class: 'body-text' }, description) : null,
      url ? h('a', { class: 'btn', href: url, ...external }, PF.icon('external'), 'View project') : null);
  }

  /* ---------- Editors ---------- */

  function input(label, value, onInput, attrs) {
    const el = h(attrs?.multiline ? 'textarea' : 'input', { value: value || '', ...attrs, multiline: undefined });
    el.addEventListener('input', () => onInput(el.value, el));
    return h('label', { class: 'field' }, h('span', {}, label), el);
  }

  function select(label, value, options, onChange) {
    const el = h('select', { value }, options.map(([id, text]) => h('option', { value: id }, text)));
    el.addEventListener('change', () => onChange(el.value));
    return h('label', { class: 'field' }, h('span', {}, label), el);
  }

  function guessPlatform(url) {
    const host = hostOf(url);
    const table = { 'youtube.com': 'youtube', 'youtu.be': 'youtube', 'tiktok.com': 'tiktok', 'instagram.com': 'instagram', 'x.com': 'x', 'twitter.com': 'x', 'discord.gg': 'discord', 'discord.com': 'discord', 'spotify.com': 'spotify', 'open.spotify.com': 'spotify', 'twitch.tv': 'twitch', 'reddit.com': 'reddit', 'github.com': 'github', 'snapchat.com': 'snapchat' };
    return table[host] || null;
  }

  /** A reorderable list of rows. rowFields(item, commit) builds the inputs for one entry. */
  function listEditor({ items, max, addLabel, blank, rowFields, commit }) {
    const host = h('div', { class: 'list-editor' });
    const draw = () => {
      const move = (i, step) => { const [item] = items.splice(i, 1); items.splice(i + step, 0, item); commit(); draw(); };
      host.replaceChildren(
        ...items.map((item, i) => h('div', { class: 'list-item' }, rowFields(item, commit),
          h('div', { class: 'btn-row' },
            PF.ui.iconButton('up', 'Move up', () => i > 0 && move(i, -1)),
            PF.ui.iconButton('down', 'Move down', () => i < items.length - 1 && move(i, 1)),
            PF.ui.iconButton('trash', 'Remove', () => { items.splice(i, 1); commit(); draw(); })))),
        PF.ui.button(addLabel, () => {
          if (items.length >= max) throw new Error('You can add up to ' + max + '.');
          items.push(blank());
          draw();
          host.querySelectorAll('.list-item')[items.length - 1].querySelector('input,select').focus();
        }, { class: 'ghost', icon: 'plus' }));
    };
    draw();
    return host;
  }

  /** Shared by the Socials block and Settings. onChange receives only the complete, valid links. */
  widgets.linksEditor = function (links, onChange) {
    const items = links.map((l) => ({ ...l, typed: l.url }));
    const commit = () => onChange(items.filter((l) => PF.typedUrl(l.typed))
      .map((l) => ({ id: l.id, platform: platform(l.platform), url: PF.typedUrl(l.typed), label: str(l.label, 40).trim() })));
    return listEditor({
      items, commit, max: PF.LIMITS.links, addLabel: 'Add link',
      blank: () => ({ id: PF.uid(), platform: 'website', typed: '', label: '' }),
      rowFields: (item) => {
        const error = h('span', { class: 'error-text', hidden: true }, 'That is not a web address yet.');
        const chooser = select('Platform', item.platform, Object.entries(PF.PLATFORMS), (v) => { item.platform = v; commit(); });
        return [
          chooser,
          input('Address', item.typed, (v) => {
            item.typed = v;
            const url = PF.typedUrl(v);
            error.hidden = !v || Boolean(url);
            const guess = url && guessPlatform(url);
            if (guess) { item.platform = guess; chooser.querySelector('select').value = guess; }
            commit();
          }, { placeholder: 'youtube.com/@yourname', inputmode: 'url' }),
          error,
          input('Label (optional)', item.label, (v) => { item.label = v; commit(); }, { maxlength: '40' }),
        ];
      },
    });
  };

  function buttonsEditor(config, changed) {
    const items = list(config.buttons, PF.LIMITS.buttons).map((b) => ({ label: str(b.label, 60), url: str(b.url, 500) }));
    const commit = () => { config.buttons = items.map((b) => ({ label: b.label, url: PF.typedUrl(b.url) || '' })); changed(); };
    return listEditor({
      items, commit, max: PF.LIMITS.buttons, addLabel: 'Add button', blank: () => ({ label: '', url: '' }),
      rowFields: (item) => [
        input('Button text', item.label, (v) => { item.label = v; commit(); }, { maxlength: '60' }),
        input('Link', item.url, (v) => { item.url = v; commit(); }, { placeholder: 'example.com', inputmode: 'url', maxlength: '500' }),
      ],
    });
  }

  function imageSource(onUrl) {
    const address = h('input', { class: 'input', placeholder: 'or paste an image address', 'aria-label': 'Image address', inputmode: 'url', style: { flex: '1', width: '60%' } });
    return h('div', { class: 'btn-row' },
      PF.ui.button('Upload', async () => {
        for (const file of await PF.ui.pickFiles(PF.ui.IMAGE_TYPES.join(','), true)) await onUrl(await PF.db.uploadImage(file));
      }, { icon: 'image' }),
      address,
      PF.ui.button('Add', async () => {
        const url = PF.typedUrl(address.value);
        if (!url) throw new Error('Paste the full address of an image.');
        await onUrl(url);
        address.value = '';
      }, { class: 'ghost' }));
  }

  function galleryEditor(config, changed) {
    const items = list(config.images, PF.LIMITS.galleryImages);
    config.images = items;
    const rows = h('div', { class: 'list-editor' });
    const draw = () => rows.replaceChildren(...items.map((image, i) => h('div', { class: 'row' },
      h('img', { class: 'thumb', src: PF.safeImage(image.url), alt: '' }),
      h('input', { class: 'input', value: str(image.caption, 120), maxlength: '120', placeholder: 'Caption', 'aria-label': 'Caption', on: { input: (e) => { image.caption = e.target.value; changed(); } } }),
      PF.ui.iconButton('trash', 'Remove image', () => { items.splice(i, 1); draw(); changed(); }))));
    draw();
    return [
      imageSource(async (url) => {
        if (items.length >= PF.LIMITS.galleryImages) throw new Error('A gallery holds up to ' + PF.LIMITS.galleryImages + ' images.');
        items.push({ url, caption: '' });
        draw();
        changed();
      }),
      rows,
      select('Picture size', config.thumbs || 'medium', [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']], (v) => { config.thumbs = v; changed(); }),
    ];
  }

  function projectEditor(config, changed) {
    const preview = h('div', { class: 'row' });
    const draw = () => preview.replaceChildren(...(PF.safeImage(config.image)
      ? [h('img', { class: 'thumb', src: PF.safeImage(config.image), alt: '' }), PF.ui.button('Remove image', () => { config.image = ''; draw(); changed(); }, { class: 'ghost small' })]
      : []));
    draw();
    return [
      input('Description', str(config.description, 1000), (v) => { config.description = v; changed(); }, { multiline: true, maxlength: '1000' }),
      input('Project link', str(config.url, 500), (v) => { config.url = PF.typedUrl(v) || ''; changed(); }, { placeholder: 'github.com/you/project', inputmode: 'url' }),
      imageSource(async (url) => { config.image = url; draw(); changed(); }),
      preview,
    ];
  }

  function embedEditor(config, changed) {
    const status = h('p', { class: 'hint', role: 'status' });
    const describe = (value) => {
      const info = PF.embeds.parse(value);
      status.textContent = !value ? 'YouTube videos and playlists, TikTok videos, and Spotify music can be embedded.'
        : !info ? 'That is not a web address yet.'
          : info.embedUrl ? `${info.provider} player ready.` : info.note || 'This site cannot be embedded, so it will show as a link.';
    };
    describe(config.url);
    return [input('Paste a link', str(config.url, 500), (v) => { config.url = v.trim(); describe(config.url); changed(); }, { placeholder: 'https://youtube.com/watch?v=…', inputmode: 'url', maxlength: '500' }), status];
  }

  /* ---------- Registry ---------- */

  const textEditor = (config, changed) => [input('Text', str(config.body, 3000), (v) => { config.body = v; changed(); }, { multiline: true, maxlength: '3000', rows: 6 })];
  const renderText = (config, ctx) => (str(config.body) ? h('p', { class: 'body-text' }, str(config.body, 3000)) : emptyNote(ctx, 'Nothing written yet.'));

  widgets.types = {
    description: {
      label: 'Description', icon: 'text', unique: true, defaults: { title: 'Description' },
      render: (config, ctx) => (ctx.details.bio ? h('p', { class: 'body-text' }, ctx.details.bio) : emptyNote(ctx, 'Tell people about yourself.')),
      edit: (config, changed, ctx) => [input('Biography', ctx.details.bio, (v) => ctx.setBio(v), { multiline: true, maxlength: String(PF.LIMITS.bio), rows: 5 })],
    },
    friends: {
      label: 'Friends', icon: 'friends', unique: true, defaults: { title: 'Friends' }, render: renderFriends,
      edit: () => [h('p', { class: 'hint' }, 'Your friends appear here automatically. Choose whether others can see them in ', h('a', { href: '#/settings/privacy' }, 'Settings → Privacy'), '.')],
    },
    videos: {
      label: 'Videos', icon: 'film', unique: true, defaults: { title: 'Videos' }, render: renderVideos,
      edit: () => [h('p', { class: 'hint' }, 'Videos you post on the Home page show up here automatically. Delete a video from its menu to remove it.')],
    },
    socials: {
      label: 'Social links', icon: 'link', unique: true, defaults: { title: 'Socials', style: 'icons' }, render: renderSocials,
      edit: (config, changed, ctx) => [
        select('Show links as', config.style || 'icons', [['icons', 'Icon buttons'], ['text', 'Text links'], ['cards', 'Social cards'], ['featured', 'Featured (first link large)']], (v) => { config.style = v; changed(); }),
        widgets.linksEditor(ctx.links, (links) => ctx.setLinks(links)),
      ],
    },
    text: { label: 'Text block', icon: 'text', defaults: { title: 'About me', body: '' }, render: renderText, edit: textEditor },
    announcement: { label: 'Announcement', icon: 'megaphone', defaults: { title: 'Announcement', body: '' }, render: renderText, edit: textEditor },
    gallery: { label: 'Image gallery', icon: 'image', defaults: { title: 'Gallery', images: [], thumbs: 'medium' }, render: renderGallery, edit: galleryEditor },
    embed: {
      label: 'Video or music', icon: 'video', defaults: { title: 'Now playing', url: '' },
      render: (config, ctx) => (str(config.url) ? PF.embeds.render(str(config.url, 500), str(config.title, 80)) : emptyNote(ctx, 'Paste a YouTube, TikTok or Spotify link.')),
      edit: embedEditor,
    },
    buttons: { label: 'Custom buttons', icon: 'button', defaults: { title: 'Links', buttons: [] }, render: renderButtons, edit: buttonsEditor },
    project: { label: 'Featured project', icon: 'project', defaults: { title: 'Featured project', description: '', url: '', image: '' }, render: renderProject, edit: projectEditor },
  };

  /** Entries in the "Add block" picker: [type, label, icon, starting title]. */
  widgets.catalog = [
    ['text', 'Text block', 'text'], ['announcement', 'Announcement', 'megaphone'], ['gallery', 'Image gallery', 'image'],
    ['embed', 'YouTube video', 'video', 'Video'], ['embed', 'TikTok video', 'video', 'TikTok'], ['embed', 'Spotify music', 'music', 'Music'],
    ['buttons', 'Custom buttons', 'button'], ['project', 'Featured project', 'project'],
    ['videos', 'Videos', 'film'], ['socials', 'Social links', 'link'], ['friends', 'Friends', 'friends'], ['description', 'Description', 'text'],
  ];

  widgets.create = function (type, title) {
    const config = JSON.parse(JSON.stringify(widgets.types[type].defaults));
    if (title) config.title = title;
    return { id: PF.uid(), type, size: 'full', config };
  };

  /** The block as a <section>, or null if a visitor would see nothing in it. */
  widgets.render = function (widget, ctx) {
    const type = widgets.types[widget.type];
    if (!type) return null;
    const config = widget.config || {};
    if (widget.type === 'friends' && !ctx.isOwner && !ctx.profile.showFriends) return null;
    const content = type.render(config, ctx);
    if (!content && !ctx.isOwner && widget.type !== 'description') return null;
    const title = str(config.title, 80);
    return h('section', { class: 'widget glass ' + (widget.size === 'half' ? 'half' : 'full'), dataset: { type: widget.type, id: widget.id } },
      title ? h('h2', { class: 'fade-text' }, widget.type === 'description' ? title + ':' : title) : null,
      content);
  };

  widgets.openEditor = function (widget, ctx, changed) {
    const type = widgets.types[widget.type];
    PF.ui.modal({
      title: 'Edit ' + type.label.toLowerCase(),
      content: h('div', { class: 'list-editor' },
        input('Block title', str(widget.config.title, 80), (v) => { widget.config.title = v; changed(); }, { maxlength: '80' }),
        type.edit(widget.config, changed, ctx)),
      actions: (close) => [h('span', { class: 'hint', style: { 'margin-right': 'auto', 'align-self': 'center' } }, 'Saves as you type'), PF.ui.button('Done', close)],
    });
  };
})();
