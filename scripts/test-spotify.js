'use strict';

// Verifies the Spotify OAuth plumbing that does not need a real account:
// PKCE derivation, the loopback callback handshake and state validation.
// Run: node scripts/test-spotify.js

const assert = require('node:assert');
const crypto = require('node:crypto');

const spotify = require('../electron/spotify.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const watchdog = setTimeout(() => {
  console.error('TIMEOUT: test hung after 25s');
  process.exit(2);
}, 25000);

const step = (name) => console.log('-> ' + name);

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  };
}

function embedHtml(entity) {
  return (
    '<html><body><script id="__NEXT_DATA__" type="application/json">' +
    JSON.stringify({ props: { pageProps: { state: { data: { entity } } } } }) +
    '</script></body></html>'
  );
}

function htmlResponse(html, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => html };
}

function mockFetch(handler) {
  const original = global.fetch;
  global.fetch = async (url, options) => handler(String(url), options || {});
  return () => {
    global.fetch = original;
  };
}

function fakeSession(overrides = {}) {
  spotify.configure({
    clientId: 'a'.repeat(32),
    refreshToken: 'refresh-token',
    accessToken: 'access-1',
    expiresAt: Date.now() + 3600 * 1000,
    user: { id: 'u1', name: 'Tester', product: 'free', image: null },
    ...overrides
  });
}
const b64url = (buffer) =>
  buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function main() {
  // --- PKCE ---
  const pkce = spotify.createPkce();
  assert.ok(pkce.verifier.length >= 43 && pkce.verifier.length <= 128, 'verifier length');
  assert.ok(!/[+/=]/.test(pkce.verifier), 'verifier is base64url');
  assert.strictEqual(
    pkce.challenge,
    b64url(crypto.createHash('sha256').update(pkce.verifier).digest()),
    'challenge is S256 of the verifier'
  );
  console.log('PASS pkce');

  // --- callback accepts a matching state ---
  step('start callback server');
  const waiting = spotify.startCallbackServer('state-ok');
  await sleep(300);
  step('fetch callback');
  const response = await fetch('http://127.0.0.1:8899/callback?code=code-123&state=state-ok');
  step('callback responded');
  const html = await response.text();
  assert.strictEqual(response.status, 200, 'callback returns 200');
  assert.ok(html.includes('Spotify connected'), 'confirmation page rendered');
  assert.strictEqual(await waiting, 'code-123', 'authorization code resolved');
  console.log('PASS callback accepts valid state');

  // --- callback rejects a mismatched state ---
  const rejected = assert.rejects(
    spotify.startCallbackServer('expected-state'),
    /state mismatch/,
    'state mismatch rejected'
  );
  await sleep(300);
  await fetch('http://127.0.0.1:8899/callback?code=nope&state=attacker');
  await rejected;
  console.log('PASS callback rejects bad state');

  // --- callback reports a denied authorization ---
  const denied = assert.rejects(
    spotify.startCallbackServer('s'),
    /cancelled or denied/,
    'denied authorization rejected'
  );
  await sleep(300);
  await fetch('http://127.0.0.1:8899/callback?error=access_denied&state=s');
  await denied;
  console.log('PASS callback handles denial');

  // --- busy port produces a readable error ---
  const first = spotify.startCallbackServer('one');
  first.catch(() => {});
  await sleep(300);
  await assert.rejects(
    spotify.createCallbackServer('fast').listening,
    /Port 8899 is busy/,
    'listening rejects before any browser is opened'
  );
  const second = spotify.startCallbackServer('two').catch((error) => error);
  const busy = await second;
  assert.ok(busy instanceof Error && /Port 8899 is busy/.test(busy.message), 'busy port message');
  await fetch('http://127.0.0.1:8899/callback?error=access_denied&state=one').catch(() => {});
  console.log('PASS busy port message');

  // --- cancelling a pending sign-in frees the port for an immediate retry ---
  const cancellable = spotify.createCallbackServer('cancel-me');
  await cancellable.listening;
  const cancelledResult = assert.rejects(
    cancellable.result,
    /sign-in cancelled/i,
    'cancel rejects the pending wait'
  );
  assert.strictEqual(cancellable.cancel(), true, 'cancel reports that it acted');
  await cancelledResult;
  assert.strictEqual(cancellable.cancel(), false, 'cancelling twice is a no-op');
  const rebound = spotify.createCallbackServer('after-cancel');
  await rebound.listening; // would reject with EADDRINUSE if the port were still held
  await fetch('http://127.0.0.1:8899/callback?code=code-after&state=after-cancel');
  assert.strictEqual(await rebound.result, 'code-after', 'the port is reusable straight after a cancel');
  console.log('PASS cancel frees the callback port');

  // --- paste-a-link import: no Client ID, no token ---
  let linkRestore = null;
  const sampleTrackId = '4uLU6hMCjMI75M1A2tKUQC';
  const samplePlaylistId = '37i9dQZF1DXcBWIGoYBM5M';
  assert.strictEqual(
    spotify.parseSpotifyLink('https://open.spotify.com/playlist/' + samplePlaylistId + '?si=abcd1234').id,
    samplePlaylistId,
    'share links with tracking params parse'
  );
  assert.strictEqual(
    spotify.parseSpotifyLink('https://open.spotify.com/intl-de/track/' + sampleTrackId).kind,
    'track',
    'localised links parse'
  );
  assert.strictEqual(
    spotify.parseSpotifyLink('spotify:playlist:' + samplePlaylistId).uri,
    'spotify:playlist:' + samplePlaylistId,
    'URIs parse'
  );
  const albumLink = spotify.parseSpotifyLink('https://open.spotify.com/album/' + samplePlaylistId);
  assert.strictEqual(albumLink.kind, 'album', 'album links import without Premium or an account');
  assert.strictEqual(spotify.parseSpotifyLink('spotify:artist:' + samplePlaylistId).kind, 'artist');
  assert.throws(() => spotify.parseSpotifyLink('not a link'), /does not look like/);
  console.log('PASS link parsing');

  spotify.disconnect();
  linkRestore = mockFetch((url) => {
    assert.ok(url.includes('/embed/playlist/' + samplePlaylistId), 'the public embed page is fetched');
    return htmlResponse(
      embedHtml({
        type: 'playlist',
        title: 'Chill Mix',
        trackList: [
          {
            uri: 'spotify:track:' + sampleTrackId,
            title: 'Never Gonna Give You Up',
            subtitle: 'Rick Astley',
            duration: 213573
          },
          { uri: 'spotify:track:7x8f9AbCdEfGhIjKlMnOpQ', title: 'No Duration', subtitle: 'Someone', duration: null }
        ]
      })
    );
  });
  try {
    const list = await spotify.importLink('https://open.spotify.com/playlist/' + samplePlaylistId);
    assert.strictEqual(list.title, 'Chill Mix');
    assert.strictEqual(list.tracks.length, 2, 'every listed track is mapped');
    assert.strictEqual(list.tracks[0].name, 'Never Gonna Give You Up');
    assert.strictEqual(list.tracks[0].artists, 'Rick Astley');
    assert.strictEqual(list.tracks[0].duration, 214, 'duration converts to seconds');
    assert.strictEqual(list.tracks[0].uri, 'spotify:track:' + sampleTrackId);
    assert.strictEqual(list.tracks[0].url, 'https://open.spotify.com/track/' + sampleTrackId);
    assert.strictEqual(list.tracks[1].duration, 0, 'missing duration is 0');
    assert.strictEqual(list.truncated, false);
    console.log('PASS link playlist mapping');
  } finally {
    linkRestore();
  }

  linkRestore = mockFetch(() =>
    htmlResponse(
      embedHtml({
        type: 'track',
        title: 'Never Gonna Give You Up',
        artists: [{ name: 'Rick Astley' }],
        duration: 213573,
        uri: 'spotify:track:' + sampleTrackId
      })
    )
  );
  try {
    const single = await spotify.importLink('spotify:track:' + sampleTrackId);
    assert.strictEqual(single.tracks.length, 1, 'a track link yields one row');
    assert.strictEqual(single.tracks[0].artists, 'Rick Astley', 'track artists come from the artist list');
    console.log('PASS link track mapping');
  } finally {
    linkRestore();
  }

  linkRestore = mockFetch(() =>
    htmlResponse(
      embedHtml({
        type: 'playlist',
        title: 'Huge',
        trackList: Array.from({ length: 100 }, (_, index) => ({
          uri: 'spotify:track:' + String(index).padStart(22, '0'),
          title: 'Track ' + index,
          subtitle: 'Artist',
          duration: 1000
        }))
      })
    )
  );
  try {
    const long = await spotify.importLink('https://open.spotify.com/playlist/' + samplePlaylistId);
    assert.strictEqual(long.truncated, true, 'a 100-entry list is flagged as truncated');
    console.log('PASS link truncation flag');
  } finally {
    linkRestore();
  }

  linkRestore = mockFetch((url) => {
    if (url.includes('/album/')) {
      return htmlResponse(
        embedHtml({
          type: 'album',
          name: 'Emotion (Deluxe)',
          trackList: [
            { uri: 'spotify:track:' + 'a'.repeat(22), title: 'Run Away With Me', subtitle: 'Carly Rae Jepsen', duration: 251000 },
            { uri: 'spotify:track:' + 'b'.repeat(22), title: 'Emotion', subtitle: 'Carly Rae Jepsen', duration: 200000 }
          ]
        })
      );
    }
    return htmlResponse(
      embedHtml({
        type: 'artist',
        name: 'Carly Rae Jepsen',
        trackList: [
          { uri: 'spotify:track:' + 'b'.repeat(22), title: 'Emotion', subtitle: 'Carly Rae Jepsen', duration: 200000 },
          { uri: 'spotify:track:' + 'c'.repeat(22), title: 'Call Me Maybe', subtitle: 'Carly Rae Jepsen', duration: 193000 }
        ]
      })
    );
  });
  try {
    const album = await spotify.importLink('https://open.spotify.com/album/' + 'a'.repeat(22));
    assert.strictEqual(album.tracks.length, 2, 'album links list their songs');
    assert.strictEqual(album.title, 'Emotion (Deluxe)');

    const merged = await spotify.importLinks(
      'https://open.spotify.com/album/' + 'a'.repeat(22) + '  https://open.spotify.com/artist/' + 'e'.repeat(22)
    );
    assert.strictEqual(merged.links.length, 2, 'both links are recorded');
    assert.strictEqual(merged.tracks.length, 3, 'a song shared by both links appears once');
    assert.strictEqual(merged.title, '2 Spotify links');
    assert.deepStrictEqual(merged.problems, []);
    console.log('PASS multi-link import');
  } finally {
    linkRestore();
  }

  linkRestore = mockFetch(() => htmlResponse('<html><body>no data</body></html>'));
  try {
    await assert.rejects(
      spotify.importLink('https://open.spotify.com/playlist/' + samplePlaylistId),
      /did not include a track list/,
      'a page without embedded data is reported'
    );
    console.log('PASS link missing data');
  } finally {
    linkRestore();
  }

  linkRestore = mockFetch(() => htmlResponse('', 404));
  try {
    await assert.rejects(
      spotify.importLink('https://open.spotify.com/playlist/' + samplePlaylistId),
      /could not find that link/,
      'a dead link is explained'
    );
    console.log('PASS link not found');
  } finally {
    linkRestore();
  }

  // --- Spotify deep-link targets ---
  const trackId = '4uLU6hMCjMI75M1A2tKUQC';
  const appTarget = spotify.resolveOpenTarget({
    uri: 'spotify:track:' + trackId,
    url: 'https://open.spotify.com/track/' + trackId
  });
  assert.strictEqual(appTarget.uri, 'spotify:track:' + trackId, 'URI uses spotify:track:<id>');
  assert.ok(!appTarget.uri.includes(':track/'), 'URI does not use the slash form');
  assert.strictEqual(appTarget.httpsUrl, 'https://open.spotify.com/track/' + trackId);

  const fallback = spotify.resolveOpenTarget({ uri: 'spotify:track:' + trackId });
  assert.strictEqual(
    fallback.httpsUrl,
    'https://open.spotify.com/track/' + trackId,
    'web URL is derived from the id'
  );

  const slashForm = spotify.resolveOpenTarget({ uri: 'spotify:track/' + trackId });
  assert.strictEqual(slashForm.uri, null, 'slash form is not treated as a desktop URI');
  assert.strictEqual(slashForm.httpsUrl, '', 'slash form yields no link');
  console.log('PASS deep-link targets');

  assert.ok(!spotify.SCOPES.includes('user-read-email'), 'unused email scope removed');
  console.log('PASS scopes');

  await testPlaylistMapping();
  await testTrackMapping();
  await testApiErrorPaths();

  // --- token state helpers ---
  spotify.configure({ clientId: 'abc123abc123abc123abc123abc12345', refreshToken: 'refresh', accessToken: 'access', expiresAt: Date.now() + 60000, user: { name: 'Test', product: 'free' } });
  const status = spotify.status();
  assert.strictEqual(status.connected, true);
  assert.strictEqual(status.product, 'free');
  assert.strictEqual(status.redirectUri, 'http://127.0.0.1:8899/callback');

  spotify.disconnect();
  assert.strictEqual(spotify.status().connected, false, 'disconnect clears session');
  console.log('PASS session state');
}

async function testPlaylistMapping() {
  fakeSession();
  const calls = [];
  const restore = mockFetch((url) => {
    calls.push(url);
    return jsonResponse({
      items: [
        {
          id: 'p1',
          name: 'Night Drive',
          tracks: { total: 12 },
          images: [{ url: 'https://i.scdn.co/image/abc' }],
          owner: { display_name: 'Sam' }
        },
        { id: 'p2', name: 'Bare minimum' },
        null
      ]
    });
  });

  try {
    const playlists = await spotify.listPlaylists();
    assert.strictEqual(playlists.length, 3, 'Liked Songs plus the two valid playlists');
    assert.deepStrictEqual(
      { id: playlists[0].id, name: playlists[0].name },
      { id: '__liked__', name: 'Liked Songs' },
      'Liked Songs is first'
    );
    assert.deepStrictEqual(
      {
        id: playlists[1].id,
        name: playlists[1].name,
        trackCount: playlists[1].trackCount,
        image: playlists[1].image,
        owner: playlists[1].owner
      },
      {
        id: 'p1',
        name: 'Night Drive',
        trackCount: 12,
        image: 'https://i.scdn.co/image/abc',
        owner: 'Sam'
      },
      'full playlist maps every field'
    );
    assert.strictEqual(playlists[2].trackCount, null, 'missing tracks.total becomes null');
    assert.strictEqual(playlists[2].image, null, 'missing images becomes null');
    assert.strictEqual(playlists[2].owner, '', 'missing owner becomes empty');
    assert.ok(calls[0].includes('/me/playlists?limit=50'), 'requests the playlists endpoint');
    console.log('PASS playlist mapping');
  } finally {
    restore();
  }
}

async function testTrackMapping() {
  fakeSession();
  const calls = [];
  const payload = {
    items: [
      {
        track: {
          id: 't1',
          name: 'Glow',
          artists: [{ name: 'Aria' }, { name: 'Nova' }],
          album: { name: 'After Hours', images: [{ url: 'https://i.scdn.co/image/t1' }] },
          duration_ms: 215000
        }
      },
      {
        added_at: '2026-01-01T00:00:00Z',
        track: {
          id: 't2',
          name: 'Minimal',
          artists: [],
          album: null,
          duration_ms: null
        }
      },
      { track: null },
      { track: { id: null, name: 'Local file', artists: [] } },
      { name: 'Unwrapped track', id: 't3', artists: [{ name: 'Solo' }], album: { name: 'X', images: [] }, duration_ms: 1000 }
    ]
  };

  const restore = mockFetch((url) => {
    calls.push(url);
    return jsonResponse(payload);
  });

  try {
    const tracks = await spotify.playlistTracks('abc123');
    assert.ok(calls[0].includes('/playlists/abc123/tracks?limit=100'), 'requests playlist tracks');
    assert.strictEqual(tracks.length, 3, 'null/local tracks are dropped');

    assert.deepStrictEqual(tracks[0], {
      id: 't1',
      name: 'Glow',
      artists: 'Aria, Nova',
      album: 'After Hours',
      image: 'https://i.scdn.co/image/t1',
      duration: 215,
      url: 'https://open.spotify.com/track/t1',
      uri: 'spotify:track:t1'
    });

    assert.strictEqual(tracks[1].artists, '', 'missing artists becomes empty string');
    assert.strictEqual(tracks[1].album, '', 'missing album becomes empty string');
    assert.strictEqual(tracks[1].image, null, 'missing album art becomes null');
    assert.strictEqual(tracks[1].duration, 0, 'missing duration becomes 0');
    assert.strictEqual(tracks[1].uri, 'spotify:track:t2', 'URI keeps the colon form');

    assert.strictEqual(tracks[2].id, 't3', 'unwrapped track objects also map');
    assert.strictEqual(tracks[2].image, null, 'empty image array becomes null');

    await spotify.playlistTracks('__liked__');
    assert.ok(calls[1].includes('/me/tracks?limit=50'), 'liked songs uses the saved-tracks endpoint');
    console.log('PASS track mapping');
  } finally {
    restore();
  }
}

async function testApiErrorPaths() {
  // 401 -> refresh -> retry with the new token
  fakeSession();
  let apiCalls = 0;
  let tokenCalls = 0;
  const seen = [];
  let restore = mockFetch((url, options) => {
    if (url.includes('accounts.spotify.com/api/token')) {
      tokenCalls += 1;
      return jsonResponse({ access_token: 'access-2', expires_in: 3600 });
    }
    apiCalls += 1;
    seen.push(options.headers.Authorization);
    if (apiCalls === 1) return jsonResponse({ error: { message: 'The access token expired' } }, 401);
    return jsonResponse({ items: [] });
  });
  try {
    const playlists = await spotify.listPlaylists();
    assert.strictEqual(tokenCalls, 1, 'refreshes once on 401');
    assert.strictEqual(apiCalls, 2, 'retries the request once');
    assert.strictEqual(seen[1], 'Bearer access-2', 'retry uses the refreshed token');
    assert.strictEqual(playlists.length, 1, 'only Liked Songs for an empty account');
    console.log('PASS 401 refresh and retry');
  } finally {
    restore();
  }

  // 403
  fakeSession();
  restore = mockFetch(() => jsonResponse({ error: { message: 'Forbidden' } }, 403));
  try {
    await assert.rejects(spotify.listPlaylists(), /refused this request/, '403 is explained');
    console.log('PASS 403 message');
  } finally {
    restore();
  }

  // 403 from Spotify's owner-Premium rule repeats Spotify's own reason
  fakeSession();
  restore = mockFetch(() =>
    jsonResponse({ error: { message: 'Active premium subscription required for the owner of the app.' } }, 403)
  );
  try {
    await assert.rejects(spotify.listPlaylists(), /Active premium subscription required for the owner/, 'the owner-Premium reason is quoted');
    console.log('PASS 403 owner premium message');
  } finally {
    restore();
  }

  // 429
  fakeSession();
  restore = mockFetch(() => jsonResponse({ error: { message: 'rate limited' } }, 429));
  try {
    await assert.rejects(spotify.playlistTracks('p1'), /rate limiting/, '429 is explained');
    console.log('PASS 429 message');
  } finally {
    restore();
  }

  // 429 with Retry-After tells the user how long to wait
  fakeSession();
  restore = mockFetch(() => ({
    ok: false,
    status: 429,
    headers: { get: (name) => (String(name).toLowerCase() === 'retry-after' ? '7' : null) },
    json: async () => ({ error: { message: 'rate limited' } })
  }));
  try {
    await assert.rejects(spotify.playlistTracks('p1'), /Retry in 7 seconds/, 'Retry-After is included');
    console.log('PASS retry-after');
  } finally {
    restore();
  }

  // A revoked refresh token clears the session instead of looping on failures
  fakeSession({ accessToken: null, expiresAt: 0 });
  restore = mockFetch(() => jsonResponse({ error: 'invalid_grant', error_description: 'Refresh token revoked' }, 400));
  try {
    await assert.rejects(spotify.listPlaylists(), /session expired/i, 'revoked token explains itself');
    assert.strictEqual(spotify.status().connected, false, 'revoked token disconnects');
    console.log('PASS revoked token');
  } finally {
    restore();
  }

  // 200 with a body that is not a list
  fakeSession();
  restore = mockFetch(() => jsonResponse({ items: { not: 'a list' } }));
  try {
    await assert.rejects(spotify.listPlaylists(), /unexpected response shape/, 'wrong items shape is reported');
    await assert.rejects(spotify.playlistTracks('p1'), /unexpected response shape/, 'wrong items shape reported for tracks');
    console.log('PASS response shape guard');
  } finally {
    restore();
  }

  // 200 with an error object instead of data
  fakeSession();
  restore = mockFetch(() => jsonResponse({ error: { message: 'Something specific went wrong' } }));
  try {
    await assert.rejects(spotify.listPlaylists(), /Something specific went wrong/, 'error payload is surfaced');
    console.log('PASS embedded error payload');
  } finally {
    restore();
  }

  // Unreadable body (JSON parse failure)
  fakeSession();
  restore = mockFetch(() => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new Error('Unexpected token < in JSON');
    }
  }));
  try {
    await assert.rejects(spotify.listPlaylists(), /unexpected response shape|unreadable/, 'bad JSON is reported');
    console.log('PASS unreadable body');
  } finally {
    restore();
  }

  // No session -> clear error, no network call
  spotify.disconnect();
  let called = false;
  restore = mockFetch(() => {
    called = true;
    return jsonResponse({ items: [] });
  });
  try {
    await assert.rejects(spotify.listPlaylists(), /Not connected to Spotify/, 'signed-out request is refused');
    assert.strictEqual(called, false, 'no network call when signed out');
    console.log('PASS signed-out guard');
  } finally {
    restore();
  }
}

main()
  .then(() => {
    clearTimeout(watchdog);
    process.exit(0);
  })
  .catch((error) => {
    console.error('FAILED:', error.message);
    process.exit(1);
  });
