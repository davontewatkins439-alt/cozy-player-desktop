# COZY PLAYER

A neon-purple desktop music player for Windows. It plays your own audio files, keeps a queue and
your own playlists, runs animated video or CSS backgrounds behind the player, and can pull in
Spotify playlists (by sign-in or by pasting a public link) to match against the files you own.

Electron app, no bundler: plain HTML/CSS/JS in `src/`, the main process in `electron/`.

## What it does

- **Library** — add individual audio files, scan folders, or drop files onto the window. Tags and
  cover art are read with `music-metadata` and cached locally.
- **Playback** — play/pause, next/previous, seek, volume, shuffle, repeat one/all, media-session
  keys, and keyboard shortcuts (Space, arrows, `M`).
- **Queue and playlists** — edit the queue (reorder by dragging, remove, add tracks), multi-select
  with Ctrl/Shift-click, and create playlists you can reorder, rename and keep across restarts.
- **Backgrounds** — four built-in animated neon scenes, or your own MP4 clips with dim/blur controls.
- **Spotify** — either connect your account with your own Spotify app (OAuth + PKCE, no client
  secret) to browse your playlists, or just paste a playlist/track link to list its songs without
  any account. Songs that exist in your library get a purple play button, and an imported list can
  be queued or saved as a local playlist in one click.

Spotify's free accounts cannot stream inside other apps, so Spotify tracks open in Spotify itself;
COZY PLAYER plays your local copies.

## Requirements

- Windows 10 or 11 (the packaging target is Windows NSIS; the code itself is cross-platform except
  for the window styling)
- Node.js 20+ and npm

## Install and run in development

```bash
npm install
npm start
```

`npm start` launches Electron with the app from source. Restart it after changing files in `src/`
or `electron/` — there is no hot reload.

If Electron's binary was skipped during install (some npm configurations block install scripts),
fetch it once:

```bash
node node_modules/electron/install.js
```

## Build the Windows installer

```bash
npm run dist
```

This regenerates the app icon, packages the app with electron-builder and writes the installer to
`dist/COZY-PLAYER-Setup-1.0.8.exe`. Use `npm run pack` for an unpacked build in
`dist/win-unpacked/` when you just want to try the packaged app.

The icon is rendered from `build/icon-source.webp` into `build/icon.png` by `npm run icon`, which
`npm run dist` runs for you.

The installer is not code-signed, so Windows SmartScreen will warn on first run ("unknown
publisher"). Signing requires a code-signing certificate configured in the `build` block of
`package.json`.

## Spotify setup (optional)

### Free for everyone: links

Paste a public **playlist, album, artist or track** link and its songs show up for matching. It
reads Spotify's public embed data, so there is no account, Client ID, token, Premium or sign-in
involved — the same for you and for anyone you send the installer to.

- Paste several links at once, separated by spaces: they are merged into one list and a song that
  appears in two of them is only shown once.
- Every imported link is remembered in **Saved links**, so your playlists reopen with one click
  after a restart. The ✕ next to one forgets it; local data stays in `library.json`.
- Up to 10 links per paste, and the embed player reports the first 100 songs of a long playlist.

### Account sign-in (needs Premium, enforced by Spotify)

Connecting your account needs a free Spotify app of your own:

1. Create an app at <https://developer.spotify.com/dashboard>.
2. Add this exact Redirect URI: `http://127.0.0.1:8899/callback`.
3. Open **Settings → User Management** and add the Spotify account you sign in with (name and the
   email on that account).
4. Copy the app's **Client ID** into the Spotify tab and press Connect.

While the sign-in waits for approval the panel offers **Cancel**, which releases the loopback port
(`8899`) straight away, so the next attempt can start without restarting the app.

This is the one part that cannot be made free. A newly created app runs in development mode, which
Spotify limits to five people and which requires the app owner to hold Premium; an account that is
not in User Management can log in, but every API call is then refused with 403. Opening the app to
everybody else needs a quota extension that Spotify grants only to registered organisations, so no
code change here can remove it. Pasting a link has none of those limits.

Scopes used: `playlist-read-private`, `playlist-read-collaborative`, `user-library-read`,
`user-read-private`. The authorisation code is exchanged on the loopback interface; no client secret
is stored. Session tokens are kept in the app's local data file (see below) on this machine only.

## Updates

The packaged app checks this repository's releases about twelve seconds after launch and every four
hours after that, using `electron-updater` with the GitHub provider (no token, no account). Nothing
is downloaded until you say so: the player shows a panel with the new version and a **Download**
button, then offers **Restart now** once the file is ready. Choosing "When I quit" installs it the
next time you close the app. The Background settings panel shows the running version and a
**Check for updates** button.

Every release needs three assets for this to work, all produced by `npm run dist`: the installer,
`latest.yml` and the `.exe.blockmap`. The updater reads `latest.yml` from the newest non-prerelease
release, so publish it alongside the installer or existing installs will never see the version.
Development builds (`npm start`) report updates as disabled, because they have no `app-update.yml`.

## Where your data lives

Everything is stored in `%APPDATA%\COZY PLAYER\`:

- `library.json` — library index, queue, playlists, settings and the Spotify session
- `covers/` — cached cover art
- `backgrounds/` — imported background videos

Removing a track in the app only changes the index; your audio files are never deleted.

## Checks

```bash
node scripts/test-spotify.js
node scripts/smoke.js
```

`test-spotify.js` exercises the OAuth plumbing, link parsing and API mapping against a mocked
`fetch` — no account needed. `smoke.js` launches the app over the Chrome DevTools Protocol and
drives an end-to-end run (import, playback, ranges, playlists, Spotify tab, backgrounds), then
cleans up after itself. It accepts `COZY_APP_BINARY=<path>` to test a packaged build and
`COZY_LIVE_LINK=<spotify url>` to also exercise a real public link (needs network).

## Layout

```
electron/   main process: window, media protocol, store, IPC, Spotify client
src/        renderer: markup, styles and all UI logic
scripts/    icon generation, Spotify tests, end-to-end smoke run
build/      icon source and generated icons used by the installer
```
