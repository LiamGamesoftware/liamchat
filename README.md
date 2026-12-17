# liamchat

A social platform where everyone gets their own customisable space: a profile built from
<<<<<<< Updated upstream
blocks, friends, private messages, notifications and links to their other accounts.
=======
blocks, friends and followers, direct and group chats, short videos, notifications and links
to their other accounts. It has verified badges and admin accounts that can ban people,
verify people and moderate videos.

Plain HTML, CSS and JavaScript. No framework, no build step, no Node.js. It runs on
GitHub Pages, with a free [Supabase](https://supabase.com) project as the backend.

The site starts completely empty: no sample accounts, friends, messages or posts.

The name on screen comes from `appName` in `config/config.js`. The logo is
`assets/images/logo.svg`; replace that file to change it.

## Before you share it: connect Supabase

Until `config/config.js` is filled in, the site runs **on this device only**. Accounts are
saved in each visitor's own browser, so people cannot see or message each other. That is
fine for trying the design, not for real users.

### 1. Create the database

1. Create a new project at [supabase.com](https://supabase.com).
2. Open **SQL Editor**, paste all of `database/schema.sql`, press **Run**.
3. Do the same with `database/policies.sql`. Run it second: it adds the security rules,
   the server functions, the three file-storage buckets and live updates.

Use a new project. The script only creates a profile for people who sign up *after* it has run.

**Moving from an earlier version?** The simplest way is a brand-new Supabase project. If you
must keep the project, run `database/reset.sql` first (it **deletes everything** this app
stored), then `schema.sql`, then `policies.sql`.

### 2. Add your two values

Open your project's **Connect** dialog, copy the project URL and the **publishable** key,
and put them in `config/config.js`:

```js
window.PORTFOLIO_CONFIG = {
  appName: 'liamchat',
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

### 4. Make yourself the first admin

Admins cannot be created from the website, on purpose: that would let anyone make themselves
one. Sign up on your site first, then open **SQL Editor** in Supabase and run this with your
own username:

```sql
update public.profiles set is_admin = true where username = 'yourusername';
```

Reload the site. An **Admin** link appears in the side menu (on phones: Settings → Admin
console). From there you can make other people admins too.

## Put it on GitHub Pages

1. Create a GitHub repository (public, if you are on a free GitHub plan).
2. Upload the *contents* of this folder, so that `index.html` is at the top level.
3. In the repository: **Settings → Pages → Build and deployment → Deploy from a branch**,
   choose `main` and `/ (root)`, then save.
4. After a minute or two the site is at `https://YOURNAME.github.io/REPOSITORY/`.
5. In Supabase: **Authentication → URL Configuration**. Set **Site URL** to that address
   and add the same address under **Redirect URLs**. Confirmation and password-reset
   links go there.

## What people can do

- **Profiles** built from blocks (text, gallery, links, embeds, projects, a **Videos** block…),
  with themes, colours and backgrounds.
- **Friends** (requests, unfriend) and **following** (anyone with a public profile; friends-only
  profiles can be followed once you are friends). Counts and lists on every profile.
- **Messages:** direct chats and **group chats** (up to 30 people, made from your friends).
  Group admins can rename, add, remove and delete the group; anyone can leave. You can delete
  your own messages, and delete a chat from your list (the other person keeps their copy).
- **Videos** on Home, like Instagram's feed: **Following** and **Discover** tabs, plays when
  it fills the screen, tap to pause, double-tap to like, comments, report, delete your own.
  MP4, WebM or MOV, up to 45 MB and 3 minutes.
- **Verified badge:** a real icon (not a text symbol) next to names everywhere.
- **Reports:** anyone can report a person or a video.

### What admins can do

Open **Admin** in the side menu:

- **Overview:** counts, and a **site notice** shown at the top of every page.
- **Reports:** resolve, dismiss, remove the video, or ban the account.
- **People:** search and filter; **verify / unverify**, **ban / unban** (with a reason the person
  sees), **make / remove admin**.
- **Activity:** a log of everything admins did.

A ban signs the person out immediately, stops them signing in, and hides their profile, videos and
comments from everyone but admins. Admins cannot ban other admins or themselves, and there is always
at least one admin. **Admins cannot read private messages**: those are visible only to the people in
each chat.

## Check it works

The Supabase connection has not been run against a live project yet (the database rules were tested
on a local PostgreSQL, and the app was tested end to end in **this device only** mode), so do this once
before inviting anyone. Use two different browsers (or one normal and one private window):

- [ ] Create an account in each, then make the first one an admin (step 4 above)
- [ ] Upload a profile picture and add a block; reload and check they are still there
- [ ] Find the other account in Explore, send a friend request, accept it
- [ ] Send a message and an attachment each way; it should appear without reloading
- [ ] Make a group chat with a third account; rename it, leave it, delete it
- [ ] Follow someone; check the follower count and the notification
- [ ] Post a short video; watch it from the other account, like it and comment
- [ ] Report the video from the second account; remove it in the Admin console
- [ ] Verify the second account and look for the badge; ban a third account and check it is signed out
- [ ] Set one profile to "Only my friends" and look at it from a new account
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
| Friends, following, direct and group chats, notifications | Only between accounts in the same browser | Between real people |
| Videos, likes, comments | Saved in the browser (IndexedDB) | Cloud storage, visible to others |
| Video links you can share | No | Yes |
| Admin accounts, bans, reports, verification | The first account made on a device is an admin | Admins set in the SQL editor (step 4) |
| Real bans (blocked sign-in) | No: the ban only applies inside this browser's copy of the site | Yes |
| Live updates | Between tabs | Between devices |
| Uploads | Small files in the browser (attachments under 400 KB) | Cloud storage (images 5 MB, attachments 10 MB, videos 45 MB) |

## Before you invite lots of people

Things to know, and things this version does **not** have:

- **Videos are the heaviest thing on the site.** The free Supabase plan includes 1 GB of file
  storage, a 50 MB cap per file (which is why videos are limited to 45 MB) and a few GB of
  downloads a month. Every view of a video counts as a download, so a popular video can use
  the allowance quickly. Watch Supabase's Usage page, and consider upgrading if people post
  and watch a lot.
- **Videos and profile pictures are reachable by link** by anyone who has the address, even if
  that person is not signed in. Message attachments are private to the people in the chat.
- **Moderation is manual.** There is no automatic filtering of videos, captions or comments,
  and no appeal process. Direct and group messages cannot be reported or reviewed.
- **No rate limiting** of requests, messages or uploads beyond what Supabase applies (reports and
  group sizes are capped in the database).
- **Hiding from Explore is not secrecy.** Names, usernames and pictures are visible to
  anyone signed in.
- **You can read the database**, including messages (they are not end-to-end encrypted).
  Tell your users, and check what privacy rules apply where you and they live.
- **Free Supabase projects pause** after a week of low activity. You can
  [resume them](https://supabase.com/docs/guides/platform/free-project-pausing.md)
  from the dashboard.

## Files

```
index.html            the single page
config/config.js      your Supabase URL, publishable key and the site name
assets/images/logo.svg  the logo
css/                  style, components, community (videos, admin, groups), responsive
js/
  app.js              start-up and live events
  navigation.js       page routing and the sidebar
  auth.js             sign up and log in
  profiles.js         profile view and editor
  widgets.js          the profile blocks
  customization.js    themes and card styles
  friends.js          friends, following and the Friends page
  messages.js         direct and group chats
  videos.js           the video feed, posting and comments
  admin.js            reporting, the admin console, bans and the site notice
  notifications.js  home.js  explore.js  settings.js
  embeds.js           YouTube, TikTok and Spotify players
  database.js         shared limits, and which backend to use
  db-supabase.js      the Supabase backend
  db-local.js         the this-device-only backend
database/             schema.sql, then policies.sql (reset.sql only to start over)
```

## Security

Row Level Security is on for every table. People can change only their own profile, blocks, links
and settings. Chats can be read only by the people in them (and only from when they joined).
Friendships, follows, group changes, likes, reports and notifications can be created only through
server functions that check who is asking. The verified, admin and banned flags have no write
permission for the website at all: only admin functions (which check that the caller is an admin
and write to the activity log) can change them. A banned account is also blocked from writing
anything through the database itself, not just hidden by the screens. User text is always
inserted as text, never as HTML, and links must start with `http://` or `https://`.

## Credits

- Interface icons: [Lucide](https://lucide.dev), ISC licence (see `assets/icons/LICENSE-lucide.txt`).
- Brand icons: [Simple Icons](https://simpleicons.org), CC0. Brand names and logos belong to
  their owners and are used only to label links.
- [supabase-js](https://github.com/supabase/supabase-js), MIT licence, loaded from jsDelivr
  (pinned version with an integrity check) only when Supabase is configured.
>>>>>>> Stashed changes
