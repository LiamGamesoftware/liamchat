/* Shared rules and the choice of data adapter (Supabase, or this device only). */
(function () {
  'use strict';
  const PF = window.PF;

  PF.adapters = {};

  PF.LIMITS = {
    displayName: 40, bio: 600, message: 4000, widgets: 30, links: 20, galleryImages: 12, buttons: 12,
    imageBytes: 5 * 1024 * 1024, attachmentBytes: 10 * 1024 * 1024, localAttachmentBytes: 400 * 1024,
    groupName: 60, groupMembers: 30, caption: 500, comment: 500, reportDetails: 500, notice: 300, banReason: 300,
    videoBytes: 45 * 1024 * 1024, videoSeconds: 180,
  };

  /** The name shown in the app (page title, headings). Change it with "appName" in config/config.js. */
  PF.appName = String((window.PORTFOLIO_CONFIG || {}).appName || 'liamchat').trim() || 'liamchat';

  /** Stands in for a person whose account is suspended or gone, wherever old content still mentions them. */
  PF.GHOST = Object.freeze({
    id: '', username: 'suspended', displayName: 'Suspended account', avatarUrl: '', ghost: true, verified: false, isAdmin: false,
    banned: true, friendCount: 0, followerCount: 0, followingCount: 0, visibility: 'friends', createdAt: '',
  });

  PF.VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'];

  PF.REPORT_REASONS = [
    ['spam', 'Spam or scam'], ['harassment', 'Harassment or bullying'], ['inappropriate', 'Inappropriate content'],
    ['impersonation', 'Pretending to be someone else'], ['other', 'Something else'],
  ];

  PF.PLATFORMS = {
    youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram', x: 'X', discord: 'Discord', spotify: 'Spotify',
    twitch: 'Twitch', reddit: 'Reddit', github: 'GitHub', snapchat: 'Snapchat', website: 'Website',
  };

  PF.PREFS = [
    ['friendRequests', 'Friend requests'],
    ['accepts', 'Accepted friend requests'],
    ['messages', 'New messages'],
    ['other', 'Follows, videos, groups, waves and other activity'],
  ];

  PF.uid = function () {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0'));
    return [hex.slice(0, 4), hex.slice(4, 6), hex.slice(6, 8), hex.slice(8, 10), hex.slice(10)].map((p) => p.join('')).join('-');
  };

  /** Returns a normalised http(s) URL, or '' for anything else (javascript:, data:, garbage). */
  PF.safeUrl = function (value) {
    try {
      const url = new URL(String(value || '').trim());
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
    } catch {
      return '';
    }
  };

  /** Like safeUrl, but lets people type "youtube.com/..." without https://. */
  PF.typedUrl = function (value) {
    const text = String(value || '').trim();
    if (!text || /\s/.test(text)) return '';
    const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(text);
    if (!hasScheme && !/^[^/]+\.[a-z]{2,}(\/|$|\?)/i.test(text)) return '';
    return PF.safeUrl(hasScheme ? text : 'https://' + text);
  };

  PF.safeImage = function (value) {
    if (typeof value !== 'string') return '';
    if (/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(value)) return value;
    return PF.safeUrl(value);
  };

  PF.usernameError = function (name) {
    return /^[a-z0-9_]{3,24}$/.test(name) ? '' : 'Usernames are 3–24 characters: a–z, 0–9 and underscores.';
  };

  PF.defaultWidgets = () => [
    { id: PF.uid(), type: 'description', size: 'full', config: { title: 'Description' } },
    { id: PF.uid(), type: 'friends', size: 'full', config: { title: 'Friends' } },
    { id: PF.uid(), type: 'socials', size: 'full', config: { title: 'Socials', style: 'icons' } },
  ];

  /** A secret or service_role key must never be in a web page. */
  function isSecretKey(key) {
    if (key.startsWith('sb_secret_')) return true;
    try {
      return JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).role === 'service_role';
    } catch {
      return false;
    }
  }

  PF.createDb = function () {
    const config = window.PORTFOLIO_CONFIG || {};
    const url = String(config.supabaseUrl || '').trim();
    const key = String(config.supabaseKey || '').trim();
    if (!url && !key) return PF.adapters.local();
    if (!url || !key) throw new Error('config/config.js needs both supabaseUrl and supabaseKey (or neither, to run on this device only).');
    if (isSecretKey(key)) {
      throw new Error('config/config.js contains a SECRET Supabase key. Remove it, revoke that key in the Supabase dashboard, and use the publishable key instead.');
    }
    return PF.adapters.supabase({ url: url.replace(/\/+$/, ''), key });
  };
})();
