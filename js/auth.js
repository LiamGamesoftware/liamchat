/* Log in and registration screens (and the logged-out half of account handling). */
(function () {
  'use strict';
  const PF = window.PF;
  const h = PF.h;

  const field = (label, attrs) => h('label', { class: 'field' }, h('span', {}, label), h('input', attrs));

  function form(fields, submitLabel, onSubmit) {
    const error = h('p', { class: 'error-text', role: 'alert' });
    const button = h('button', { class: 'btn', type: 'submit' }, submitLabel);
    const node = h('form', { novalidate: true }, fields, error, button);
    node.addEventListener('submit', async (event) => {
      event.preventDefault();
      error.textContent = '';
      button.disabled = true;
      try {
        const values = Object.fromEntries(new FormData(node));
        await onSubmit(values);
      } catch (e) {
        error.textContent = e.message;
      } finally {
        button.disabled = false;
      }
    });
    return node;
  }

  function checkNames(values) {
    const displayName = values.displayName.trim();
    const username = values.username.trim().replace(/^@/, '').toLowerCase();
    if (!displayName) throw new Error('Please enter a display name.');
    if (PF.usernameError(username)) throw new Error(PF.usernameError(username));
    return { displayName, username };
  }

  const nameFields = () => [
    field('Display name', { name: 'displayName', autocomplete: 'nickname', maxlength: String(PF.LIMITS.displayName), placeholder: 'Your name' }),
    field('Username', { name: 'username', autocomplete: 'username', maxlength: '25', placeholder: 'your_name', autocapitalize: 'none', spellcheck: 'false' }),
  ];

  const enter = () => { PF.app.onLogin(); };

  /** No database yet: accounts live in this browser only, and the screen says so. */
  function localLogin(register, accounts) {
    const notice = h('p', { class: 'hint' }, 'This site isn’t connected to a database yet, so accounts stay on this device and other people can’t see them.');
    if (register || !accounts.length) {
      return [
        notice,
        form(nameFields(), 'Create account', async (values) => { await PF.db.signUp(checkNames(values)); enter(); }),
        accounts.length ? h('a', { href: '#/login' }, 'Already made one here? Log in') : null,
      ];
    }
    const select = h('select', { 'aria-label': 'Account on this device' }, accounts.map((a) => h('option', { value: a.id }, `${a.displayName} (@${a.username})`)));
    return [
      notice,
      h('div', { class: 'field' }, select),
      PF.ui.button('Log in', async () => { await PF.db.signIn({ userId: select.value }); enter(); }),
      h('a', { href: '#/register' }, 'Create another account'),
    ];
  }

  function realLogin(register) {
    if (register) {
      return [
        form([
          nameFields(),
          field('Email', { name: 'email', type: 'email', autocomplete: 'email' }),
          field('Password (8+ characters)', { name: 'password', type: 'password', autocomplete: 'new-password' }),
        ], 'Create account', async (values) => {
          const names = checkNames(values);
          if (!/^\S+@\S+\.\S+$/.test(values.email)) throw new Error('Please enter a valid email address.');
          if (values.password.length < 8) throw new Error('Use at least 8 characters for your password.');
          const result = await PF.db.signUp({ ...names, email: values.email.trim(), password: values.password });
          if (!result.needsConfirmation) return enter();
          PF.ui.modal({ title: 'Check your email', content: h('p', {}, 'Open the confirmation link we sent to ' + values.email + ', then log in. If nothing arrives, you may already have an account.'), actions: (close) => PF.ui.button('OK', () => { close(); PF.nav.go('login'); }) });
        }),
        h('a', { href: '#/login' }, 'Already have an account? Log in'),
      ];
    }
    const email = field('Email', { name: 'email', type: 'email', autocomplete: 'email' });
    return [
      form([email, field('Password', { name: 'password', type: 'password', autocomplete: 'current-password' })], 'Log in', async (values) => {
        if (!values.email || !values.password) throw new Error('Enter your email and password.');
        await PF.db.signIn({ email: values.email.trim(), password: values.password });
        enter();
      }),
      h('button', {
        type: 'button', class: 'hint', on: {
          click: () => PF.ui.run(null, async () => {
            const address = email.querySelector('input').value.trim();
            if (!address) throw new Error('Type your email above first.');
            await PF.db.resetPassword(address);
            PF.ui.toast('If that account exists, a reset link is on its way.');
          }),
        },
      }, 'Forgot password?'),
      h('a', { href: '#/register' }, 'New here? Create an account'),
    ];
  }

  PF.views.auth = async function (root, params) {
    const register = params.mode === 'register';
    const local = PF.db.mode === 'local';
    const accounts = local ? await PF.db.localAccounts() : [];
    const creating = register || (local && !accounts.length);
    const content = local ? localLogin(register, accounts) : realLogin(register);
    root.replaceChildren(h('div', { class: 'auth' }, PF.ui.logo(),
      h('div', { class: 'auth-card glass card' }, h('h1', {}, creating ? 'Make your corner' : 'Welcome back'), content)));
  };
})();
