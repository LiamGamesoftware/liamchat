/* Themes: the app-wide look (Settings) and each profile's own look (profile editor). */
(function () {
  'use strict';
  const PF = window.PF;
  const h = PF.h;

  const APP_KEY = 'portfolio_app_theme';

  const theme = (PF.theme = {});

  theme.DEFAULT = { accent: '#6900ff', bg: '#080011' };
  theme.PRESETS = [
    ['Purple', '#6900ff', '#080011'], ['Ocean', '#0067e6', '#000a16'], ['Rose', '#c9006b', '#12000a'],
    ['Forest', '#008a55', '#00100a'], ['Ember', '#b84a00', '#100600'], ['Graphite', '#52527a', '#09090f'],
  ].map(([name, accent, bg]) => ({ name, accent, bg }));
  theme.CARDS = [['glass', 'Glass'], ['solid', 'Solid'], ['outline', 'Outline'], ['clear', 'Clear']];
  theme.CORNERS = [['round', 'Round'], ['soft', 'Soft'], ['square', 'Square']];
  theme.WIDTHS = [['normal', 'Normal'], ['wide', 'Wide']];

  /** Accepts #rrggbb only, and darkens colours that would make the light text unreadable. */
  theme.color = function (value, maxLuminance) {
    if (!/^#[0-9a-f]{6}$/i.test(value || '')) return '';
    let rgb = [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));
    const luminance = (c) => {
      const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    while (luminance(rgb) > maxLuminance) rgb = rgb.map((v) => Math.floor(v * 0.9));
    return '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
  };

  const oneOf = (value, options) => (options.some(([id]) => id === value) ? value : options[0][0]);

  theme.clean = function (value) {
    const t = value || {};
    return {
      accent: theme.color(t.accent, 0.3),
      bg: theme.color(t.bg, 0.05),
      bgImage: PF.safeImage(t.bgImage),
      card: oneOf(t.card, theme.CARDS),
      corners: oneOf(t.corners, theme.CORNERS),
      width: oneOf(t.width, theme.WIDTHS),
    };
  };

  theme.getApp = function () {
    try { return { ...theme.DEFAULT, ...JSON.parse(localStorage.getItem(APP_KEY) || '{}') }; }
    catch { return { ...theme.DEFAULT }; }
  };
  theme.setApp = function (patch) {
    const next = { ...theme.getApp(), ...patch };
    try { localStorage.setItem(APP_KEY, JSON.stringify(next)); } catch { /* private window */ }
    theme.applyApp(next);
  };
  theme.applyApp = function (value) {
    const t = value || theme.getApp();
    const root = document.documentElement.style;
    root.setProperty('--accent', theme.color(t.accent, 0.3) || theme.DEFAULT.accent);
    root.setProperty('--bg', theme.color(t.bg, 0.05) || theme.DEFAULT.bg);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.color(t.bg, 0.05) || theme.DEFAULT.bg);
    // body.className is managed by the router, so only toggle this one class.
    if (document.body) document.body.classList.toggle('reduce-motion', Boolean(t.reduceMotion));
  };

  /** A profile with no colours of its own shows the viewer's app theme. */
  theme.applyProfile = function (value) {
    const t = theme.clean(value);
    const style = document.body.style;
    if (t.accent) style.setProperty('--accent', t.accent); else style.removeProperty('--accent');
    if (t.bg) style.setProperty('--bg', t.bg); else style.removeProperty('--bg');
    const backdrop = document.getElementById('backdrop');
    backdrop.classList.toggle('has-image', Boolean(t.bgImage));
    if (t.bgImage) backdrop.style.setProperty('--bg-image', 'url("' + t.bgImage + '")');
    else backdrop.style.removeProperty('--bg-image');
  };
  theme.clearProfile = () => theme.applyProfile(null);

  theme.swatches = function (current, onPick) {
    const row = h('div', { class: 'swatches' });
    theme.PRESETS.forEach((preset) => {
      const button = h('button', {
        type: 'button', class: 'swatch', title: preset.name, 'aria-label': preset.name + ' theme',
        'aria-pressed': String(preset.accent === current.accent && preset.bg === current.bg),
        style: { background: `linear-gradient(135deg, ${preset.accent} 50%, ${preset.bg} 50%)` },
      });
      button.addEventListener('click', () => {
        row.querySelectorAll('.swatch').forEach((s) => s.setAttribute('aria-pressed', String(s === button)));
        onPick(preset);
      });
      row.append(button);
    });
    return row;
  };
})();
