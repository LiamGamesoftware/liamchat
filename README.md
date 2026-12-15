# Portfolio

A social platform where everyone gets their own customisable space: a profile built from
blocks, friends, private messages, notifications and links to their other accounts.

Plain HTML, CSS and JavaScript. No framework, no build step, no Node.js. It runs on
GitHub Pages, with a free [Supabase](https://supabase.com) project as the backend.

The site starts completely empty: no sample accounts, friends, messages or posts.

## Before you share it: connect Supabase

Until `config/config.js` is filled in, the site runs **on this device only**. Accounts are
saved in each visitor's own browser, so people cannot see or message each other. That is
fine for trying the design, not for real users.

### 1. Create the database

1. Create a new project at [supabase.com](https://supabase.com).
2. Open **SQL Editor**, paste all of `database/schema.sql`, press **Run**.
3. Do the same with `database/policies.sql`. Run it second: it adds the security rules,
   the server functions, the two file-storage buckets and live updates.

Use a new project. The script only creates a profile for people who sign up *after* it has run.

### 2. Add your two values

Open your project's **Connect** dialog, copy the project URL and the **publishable** key,
and put them in `config/config.js`:

```js
window.PORTFOLIO_CONFIG = {
  supabaseUrl: 'https://YOUR-PROJECT.supabase.co',
  supabaseKey: 'sb_publishable_...'
};
```

Both are meant to be public. **Never** use a secret key (`sb_secret_...`) or a
`service_role` key: it bypasses every security rule. The app refuses to start with one.

### 3. Sort out email, or nobody else can sign up

Supabase's built-in email sender only delivers to members of your own Supabase team, and
only 2 messages an hour. New projects also require people to confirm their email. Pick one:

- **Quick start:** Authentication → Sign In / Providers → Email → turn **Confirm email** off.
  People can sign up straight away, but addresses are not verified, and
  "Forgot password?" emails still will not reach them.
- **Proper setup (do this for a real launch):** connect your own email service under
  Authentication → Emails → SMTP, and leave confirmation on.
  See [Supabase's SMTP guide](https://supabase.com/docs/guides/auth/auth-smtp).

## Put it on GitHub Pages

1. Create a GitHub repository (public, if you are on a free GitHub plan).
2. Upload the *contents* of this folder, so that `index.html` is at the top level.
3. In the repository: **Settings → Pages → Build and deployment → Deploy from a branch**,
   choose `main` and `/ (root)`, then save.
4. After a minute or two the site is at `https://YOURNAME.github.io/REPOSITORY/`.
5. In Supabase: **Authentication → URL Configuration**. Set **Site URL** to that address
   and add the same address under **Redirect URLs**. Confirmation and password-reset
   links go there.

## Check it works

The Supabase connection has not been run against a live project yet, so do this once
before inviting anyone. Use two different browsers (or one normal and one private window):

- [ ] Create an account in each
- [ ] Upload a profile picture and add a block; reload and check they are still there
- [ ] Find the other account in Explore, send a friend request, accept it
- [ ] Send a message and an attachment each way; it should appear without reloading
- [ ] Set one profile to "Only my friends" and look at it from a third, new account
- [ ] Delete a test account in Settings

If something fails, open the browser's developer console (F12) and copy the red error.

## Run it on your computer

Double-click `index.html`, or, for YouTube and other embeds to work, serve the folder:

```
python3 -m http.server 8000
```

then open `http://localhost:8000`. (Add that address to Supabase's Redirect URLs if you
want email links to work locally.)

## What needs Supabase

| Feature | This device only | With Supabase |
| --- | --- | --- |
| Profiles, blocks, themes, social links, embeds | Yes, in your browser | Yes, visible to others |
| Accounts | Name and username, no password | Email and password |
| Friends, messages, notifications | Only between accounts in the same browser | Between real people |
| Live updates | Between tabs | Between devices |
| Uploads | Small files in the browser (attachments under 400 KB) | Cloud storage (images 5 MB, attachments 10 MB) |

## Before you invite lots of people

Things this version does **not** have. Decide whether you need them:

- **No block, report or moderation tools.** You can remove a friend, limit messages to
  friends and stop accepting requests. To remove someone from the site, delete them
  under Authentication → Users in Supabase.
- **No rate limiting** of requests, messages or uploads beyond what Supabase applies.
- **Hiding from Explore is not secrecy.** Names, usernames and pictures are visible to
  anyone signed in.
- **Profile images are reachable by link** by anyone who has the address. Message
  attachments are private to the two people in the conversation.
- **You can read the database**, including messages (they are not end-to-end encrypted).
  Tell your users, and check what privacy rules apply where you and they live.
- **Free Supabase projects pause** after a week of low activity. You can
  [resume them](https://supabase.com/docs/guides/platform/free-project-pausing.md)
  from the dashboard.

## Files

```
index.html            the single page
config/config.js      your Supabase URL and publishable key
css/                  style, components, responsive
js/
  app.js              start-up and live events
  navigation.js       page routing and the sidebar
  auth.js             sign up and log in
  profiles.js         profile view and editor
  widgets.js          the profile blocks
  customization.js    themes and card styles
  friends.js  messages.js  notifications.js  home.js  explore.js  settings.js
  embeds.js           YouTube, TikTok and Spotify players
  database.js         shared limits, and which backend to use
  db-supabase.js      the Supabase backend
  db-local.js         the this-device-only backend
database/             schema.sql, then policies.sql
```

## Security

Row Level Security is on for every table. People can change only their own profile,
blocks, links and settings. Messages can be read only by the two people in the
conversation. Friendships, requests, conversations and notifications can be created only
through server functions that check who is asking. User text is always inserted as text,
never as HTML, and links must start with `http://` or `https://`.

## Credits

- Interface icons: [Lucide](https://lucide.dev), ISC licence (see `assets/icons/LICENSE-lucide.txt`).
- Brand icons: [Simple Icons](https://simpleicons.org), CC0. Brand names and logos belong to
  their owners and are used only to label links.
- [supabase-js](https://github.com/supabase/supabase-js), MIT licence, loaded from jsDelivr
  (pinned version with an integrity check) only when Supabase is configured.
