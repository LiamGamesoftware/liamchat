/* Explore: search, suggestions, newest and most connected profiles. */
(function () {
  'use strict';
  const PF = window.PF;
  const h = PF.h;

  PF.views.explore = async function (root, params, context) {
    const results = h('div', { 'aria-live': 'polite' });
    let query = '';
    let run = 0;

    async function load() {
      const mine = ++run;
      const relations = await PF.social.relations();
      const found = query ? await PF.db.searchProfiles(query) : await PF.db.discover();
      if (!context.alive() || mine !== run) return; // a newer search has started
      const grid = (people) => h('div', { class: 'card-grid' }, people.map((p) => PF.social.userCard(p, relations, load)));
      const section = (title, people) => (people.length ? h('section', {}, h('h2', { class: 'section-title fade-text' }, title), grid(people)) : null);

      if (query) {
        results.replaceChildren(found.length ? grid(found) : PF.ui.empty(`Nobody found for “${query}”.`));
      } else {
        const sections = [section('Suggested for you', found.suggested), section('Recently joined', found.recent), section('Popular', found.popular)].filter(Boolean);
        results.className = 'stack';
        const nobody = PF.db.mode === 'local' ? 'No one else has an account on this device yet.' : 'No one else is here yet.';
        results.replaceChildren(...(sections.length ? sections : [PF.ui.empty(nobody, PF.social.inviteButton())]));
      }
      if (query) results.className = '';
    }

    const search = h('input', { class: 'input', type: 'search', placeholder: 'Search by name or @username', 'aria-label': 'Search people', autocomplete: 'off' });
    const later = PF.ui.debounce(() => load().catch(PF.ui.error), 250);
    search.addEventListener('input', () => { query = search.value.trim(); later(); });

    await load();
    if (!context.alive()) return;
    root.replaceChildren(h('div', { class: 'page' }, h('h1', { class: 'page-title fade-text' }, 'Explore'), search, results));
    return { onEvent: load };
  };
})();
