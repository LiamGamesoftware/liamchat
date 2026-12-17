/* Small shared helpers: DOM building, dialogs, toasts, avatars, time and image handling. */
(function () {
  'use strict';
  const PF = (window.PF = window.PF || {});

  function append(node, children) {
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child instanceof Node ? child : String(child));
    }
  }

  /** DOM builder. Strings always become text nodes, so user content is never parsed as HTML. */
  PF.h = function (tag, attrs, ...children) {
    const node = document.createElement(tag);
    let value;
    for (const [key, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (key === 'class') node.className = v;
      else if (key === 'on') Object.entries(v).forEach(([ev, fn]) => node.addEventListener(ev, fn));
      else if (key === 'dataset') Object.assign(node.dataset, v);
      else if (key === 'style') Object.entries(v).forEach(([k, val]) => node.style.setProperty(k, val));
      else if (key === 'value') value = v;
      else if (key in node && typeof v !== 'string') node[key] = v;
      else node.setAttribute(key, v === true ? '' : v);
    }
    append(node, children);
    if (value !== undefined) node.value = value; // after children, so <select> works
    return node;
  };
  const h = PF.h;

  const openDialogs = [];
  const ui = (PF.ui = {});

  ui.toast = function (message, type) {
    let host = document.querySelector('.toasts');
    if (!host) document.body.append((host = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' })));
    const toast = h('div', { class: 'toast' + (type === 'error' ? ' error' : '') }, message);
    host.append(toast);
    setTimeout(() => toast.remove(), type === 'error' ? 6000 : 3200);
  };

  ui.error = function (error) {
    console.debug(error); // the message is shown to the person; the stack is for developers
    ui.toast((error && error.message) || 'Something went wrong.', 'error');
  };

  /** Runs an async action for a button: disables it meanwhile and reports errors. */
  ui.run = async function (button, action) {
    if (button) button.disabled = true;
    try {
      return await action();
    } catch (error) {
      ui.error(error);
    } finally {
      if (button) button.disabled = false;
    }
  };

  ui.button = function (label, onClick, opts) {
    opts = opts || {};
    const button = h('button', { type: opts.type || 'button', class: 'btn ' + (opts.class || ''), 'aria-label': opts.ariaLabel },
      opts.icon ? PF.icon(opts.icon) : null, label);
    if (onClick) button.addEventListener('click', () => ui.run(button, () => onClick(button)));
    return button;
  };

  ui.iconButton = function (icon, label, onClick, extraClass) {
    const button = h('button', { type: 'button', class: 'icon-btn ' + (extraClass || ''), 'aria-label': label, title: label }, PF.icon(icon));
    if (onClick) button.addEventListener('click', (event) => onClick(event, button));
    return button;
  };

  ui.modal = function ({ title, content, actions, onClose, keep }) {
    const previous = document.activeElement;
    const overlay = h('div', { class: 'overlay' });
    const close = () => {
      if (!overlay.isConnected) return;
      overlay.remove();
      openDialogs.splice(openDialogs.indexOf(entry), 1);
      document.removeEventListener('keydown', onKey, true);
      if (onClose) onClose();
      if (previous && previous.isConnected) previous.focus();
    };
    const entry = { close, keep };
    const dialog = h('div', { class: 'modal glass', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'modal-head' }, h('h2', {}, title), ui.iconButton('x', 'Close', close)),
      content,
      actions ? h('div', { class: 'modal-actions' }, actions(close)) : null);
    const onKey = (event) => {
      if (openDialogs[openDialogs.length - 1] !== entry) return;
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (event.key === 'Tab') { // keep keyboard focus inside the dialog
        const items = [...dialog.querySelectorAll('button,input,select,textarea,a[href]')].filter((el) => !el.disabled && el.offsetParent !== null);
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    overlay.addEventListener('pointerdown', (event) => { if (event.target === overlay) close(); });
    document.addEventListener('keydown', onKey, true);
    overlay.append(dialog);
    document.body.append(overlay);
    openDialogs.push(entry);
    const focusTarget = dialog.querySelector('input,textarea,select') || dialog.querySelector('button');
    if (focusTarget) focusTarget.focus();
    return { close, el: dialog };
  };

  /** Copies text, or shows it to copy by hand where the browser won't allow that. */
  ui.copy = async function (text, done, title) {
    try {
      await navigator.clipboard.writeText(text);
      ui.toast(done);
    } catch {
      ui.modal({ title, content: h('input', { class: 'input', readonly: true, value: text, 'aria-label': title, on: { focus: (e) => e.target.select() } }) });
    }
  };

  /* Called on every page change; dialogs marked "keep" stay open. */
  ui.closeDialogs = () => openDialogs.filter((d) => !d.keep).forEach((d) => d.close());

  ui.confirm = function (title, message, okLabel) {
    return new Promise((resolve) => {
      let answer = false;
      ui.modal({
        title,
        content: h('p', {}, message),
        actions: (close) => [
          ui.button('Cancel', () => close(), { class: 'ghost' }),
          ui.button(okLabel || 'OK', () => { answer = true; close(); }),
        ],
        onClose: () => resolve(answer),
      });
    });
  };

  const SILHOUETTE = '<svg viewBox="0 0 100 100" aria-hidden="true"><circle class="silhouette" cx="50" cy="31" r="19"/>' +
    '<path class="silhouette" d="M17 92V78c0-13 10-23 23-23h20c13 0 23 10 23 23v14c0 2-1 3-3 3H20c-2 0-3-1-3-3Z"/></svg>';

  ui.avatar = function (profile) {
    const box = h('span', { class: 'avatar' });
    const url = profile && PF.safeImage(profile.avatarUrl);
    if (url) box.append(h('img', { src: url, alt: '', loading: 'lazy' }));
    else box.innerHTML = SILHOUETTE;
    return box;
  };

  ui.spinner = () => h('div', { class: 'spinner', role: 'status', 'aria-label': 'Loading' });

  ui.empty = (text, action) => h('div', { class: 'empty' }, h('p', {}, text), action || null);

  /** The logo picture (assets/images/logo.svg). Replace that one file to change it everywhere. */
  ui.logo = function () {
    return h('a', { class: 'logo', href: '#/home', 'aria-label': PF.appName + ' home' },
      h('img', { src: 'assets/images/logo.svg', alt: PF.appName, draggable: false }));
  };

  /** The verified checkmark: a real icon (not a text symbol), with a text alternative for screen readers. */
  ui.verifiedBadge = function (profile) {
    if (!profile || !profile.verified) return null;
    const badge = h('span', { class: 'verified', role: 'img', 'aria-label': 'Verified account', title: 'Verified account' }, PF.icon('verified'));
    return badge;
  };

  /** A name followed by the verified checkmark, if there is one. */
  ui.name = function (profile, className) {
    return h('span', { class: 'name-line ' + (className || '') }, h('span', { class: 'name-text' }, profile.displayName), ui.verifiedBadge(profile));
  };

  /* ---------- Time ---------- */
  ui.clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  ui.day = function (iso) {
    const date = new Date(iso), today = new Date();
    const diff = Math.round((new Date(today.toDateString()) - new Date(date.toDateString())) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    return date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  };
  ui.ago = function (iso) {
    const seconds = Math.max(0, (Date.now() - new Date(iso)) / 1000);
    if (seconds < 60) return 'just now';
    if (seconds < 3600) return Math.floor(seconds / 60) + ' min ago';
    if (seconds < 86400) return Math.floor(seconds / 3600) + ' h ago';
    if (seconds < 7 * 86400) return Math.floor(seconds / 86400) + ' d ago';
    return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
  };

  ui.debounce = function (fn, ms) {
    let timer;
    return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
  };

  /**
   * Debounced saver used for autosave. Saves never overlap; flush() saves immediately.
   * onState receives 'saving', 'saved' or an Error.
   */
  ui.autosave = function (save, onState, delay) {
    let timer = null, dirty = false, running = null;
    const run = () => {
      clearTimeout(timer);
      timer = null;
      if (running) return running;
      running = (async () => {
        while (dirty) {
          dirty = false;
          onState('saving');
          try { await save(); onState('saved'); }
          catch (error) { onState(error); }
        }
        running = null;
      })();
      return running;
    };
    return {
      schedule() { dirty = true; clearTimeout(timer); timer = setTimeout(run, delay || 500); },
      flush() { return dirty ? run() : running || Promise.resolve(); },
    };
  };

  /* ---------- Files ---------- */
  ui.pickFiles = function (accept, multiple) {
    return new Promise((resolve) => {
      const input = h('input', { type: 'file', accept: accept || '', multiple: Boolean(multiple), style: { display: 'none' } });
      input.addEventListener('change', () => { resolve([...input.files]); input.remove(); });
      input.addEventListener('cancel', () => { resolve([]); input.remove(); });
      document.body.append(input);
      input.click();
    });
  };

  ui.readDataUrl = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read that file.'));
    reader.readAsDataURL(blob);
  });

  ui.IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

  /** Checks an image and shrinks it so uploads stay small. Animated GIFs are kept as they are. */
  ui.prepareImage = async function (file, maxSize) {
    if (!ui.IMAGE_TYPES.includes(file.type)) throw new Error('Please choose a PNG, JPEG, WebP or GIF image.');
    if (file.size > 20 * 1024 * 1024) throw new Error('That image is larger than 20 MB.');
    if (file.type === 'image/gif') {
      if (file.size > PF.LIMITS.imageBytes) throw new Error('GIFs must be 5 MB or smaller.');
      return file;
    }
    const url = URL.createObjectURL(file);
    try {
      const image = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('That image could not be opened.'));
        img.src = url;
      });
      const scale = Math.min(1, (maxSize || 1280) / Math.max(image.width, image.height));
      const canvas = h('canvas', { width: Math.max(1, Math.round(image.width * scale)), height: Math.max(1, Math.round(image.height * scale)) });
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      const encode = (type) => new Promise((resolve) => canvas.toBlob(resolve, type, 0.84));
      let blob = await encode('image/webp');
      if (!blob || blob.type !== 'image/webp') blob = await encode(file.type === 'image/png' ? 'image/png' : 'image/jpeg');
      return blob;
    } finally {
      URL.revokeObjectURL(url);
    }
  };
})();
