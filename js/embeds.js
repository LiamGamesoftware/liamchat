/* Turns pasted links into official YouTube, TikTok and Spotify embeds, always with a plain-link fallback. */
(function () {
  'use strict';
  const PF = window.PF;

  const onDomain = (host, domain) => host === domain || host.endsWith('.' + domain);

  const embeds = (PF.embeds = {});

  /** Returns { provider, url, embedUrl?, kind?, height?, note? } or null if the text is not a web link. */
  embeds.parse = function (input) {
    const href = PF.typedUrl ? PF.typedUrl(input) : '';
    if (!href) return null;
    const url = new URL(href);
    const host = url.hostname.toLowerCase();
    const parts = url.pathname.split('/').filter(Boolean);
    const link = { provider: 'link', url: href };
    const YT_ID = /^[A-Za-z0-9_-]{11}$/;

    if (onDomain(host, 'youtube.com') || host === 'youtu.be' || onDomain(host, 'youtube-nocookie.com')) {
      let id = null;
      if (host === 'youtu.be') id = parts[0];
      else if (parts[0] === 'watch') id = url.searchParams.get('v');
      else if (['shorts', 'embed', 'live'].includes(parts[0])) id = parts[1];
      if (id && YT_ID.test(id)) {
        return { provider: 'YouTube', url: href, kind: 'video', embedUrl: 'https://www.youtube-nocookie.com/embed/' + id };
      }
      const list = url.searchParams.get('list');
      if (list && /^[A-Za-z0-9_-]{10,64}$/.test(list)) {
        return { provider: 'YouTube', url: href, kind: 'video', embedUrl: 'https://www.youtube-nocookie.com/embed/videoseries?list=' + list };
      }
      return { ...link, provider: 'YouTube' };
    }

    if (onDomain(host, 'tiktok.com')) {
      const at = parts.indexOf('video');
      const id = at >= 0 ? parts[at + 1] : parts[0] === 'player' || parts[0] === 'embed' ? parts[parts.length - 1] : null;
      if (id && /^\d{8,25}$/.test(id)) {
        return { provider: 'TikTok', url: href, kind: 'tiktok', embedUrl: 'https://www.tiktok.com/player/v1/' + id };
      }
      return { ...link, provider: 'TikTok', note: 'Short TikTok links can’t be embedded. Paste the full address that contains /video/.' };
    }

    if (host === 'open.spotify.com') {
      const rest = parts[0] && (parts[0].startsWith('intl-') || parts[0] === 'embed') ? parts.slice(1) : parts;
      const [type, id] = rest;
      if (['track', 'album', 'playlist', 'artist', 'episode', 'show'].includes(type) && /^[A-Za-z0-9]{10,40}$/.test(id || '')) {
        return { provider: 'Spotify', url: href, kind: 'audio', height: type === 'track' || type === 'episode' ? 152 : 352, embedUrl: `https://open.spotify.com/embed/${type}/${id}` };
      }
      return { ...link, provider: 'Spotify' };
    }
    return link;
  };

  /** Renders an embed (if possible) followed by a normal link. */
  embeds.render = function (input, title) {
    const h = PF.h;
    const info = embeds.parse(input);
    if (!info) return h('p', { class: 'widget-empty' }, 'That link is not a valid web address.');
    const box = h('div', {});
    if (info.embedUrl) {
      box.append(h('iframe', {
        class: 'embed-frame ' + info.kind,
        src: info.embedUrl,
        title: title || info.provider + ' player',
        loading: 'lazy',
        height: info.height ? String(info.height) : undefined,
        allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen; clipboard-write',
        referrerpolicy: 'strict-origin-when-cross-origin',
      }));
    } else if (info.note) {
      box.append(h('p', { class: 'widget-empty' }, info.note));
    }
    box.append(h('a', { class: 'embed-fallback', href: info.url, target: '_blank', rel: 'noopener noreferrer' },
      PF.icon('external'), info.provider === 'link' ? info.url : 'Open on ' + info.provider));
    return box;
  };
})();
