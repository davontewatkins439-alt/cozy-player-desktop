'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const { shell } = require('electron');

const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const API_BASE = 'https://api.spotify.com/v1';
const DASHBOARD_URL = 'https://developer.spotify.com/dashboard';
const REDIRECT_PORT = 8899;
const REDIRECT_URI = 'http://127.0.0.1:' + REDIRECT_PORT + '/callback';
const EMBED_BASE = 'https://open.spotify.com/embed';
// Spotify serves the public embed player to browsers; this keeps that path.
const EMBED_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SCOPES = [
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-library-read',
  'user-read-private'
];

// The sign-in currently waiting for a callback, so it can be cancelled.
let activeCallback = null;

const session = {
  clientId: '',
  accessToken: null,
  refreshToken: null,
  expiresAt: 0,
  user: null
};

let notifyChange = () => {};

function configure(saved) {
  if (!saved || typeof saved !== 'object') return;
  session.clientId = typeof saved.clientId === 'string' ? saved.clientId : '';
  session.accessToken = typeof saved.accessToken === 'string' ? saved.accessToken : null;
  session.refreshToken = typeof saved.refreshToken === 'string' ? saved.refreshToken : null;
  session.expiresAt = Number.isFinite(saved.expiresAt) ? saved.expiresAt : 0;
  session.user = saved.user && typeof saved.user === 'object' ? saved.user : null;
}

function snapshot() {
  return {
    clientId: session.clientId,
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    expiresAt: session.expiresAt,
    user: session.user
  };
}

function onSessionChange(handler) {
  notifyChange = typeof handler === 'function' ? handler : () => {};
}

function status() {
  return {
    clientId: session.clientId,
    connected: Boolean(session.refreshToken),
    user: session.user,
    product: session.user ? session.user.product || null : null,
    redirectUri: REDIRECT_URI
  };
}

function base64url(buffer) {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function createPkce() {
  const verifier = base64url(crypto.randomBytes(64));
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function resultPage(message, detail) {
  return (
    '<!doctype html><html><head><meta charset="utf-8"><title>COZY PLAYER</title><style>' +
    'html,body{height:100%;margin:0;background:#050208;color:#efe9fb;font-family:"Segoe UI",system-ui,sans-serif;display:grid;place-items:center}' +
    '.card{text-align:center;padding:42px 54px;border-radius:18px;border:1px solid rgba(192,132,252,.45);background:rgba(19,9,31,.85);box-shadow:0 0 60px rgba(176,38,255,.28)}' +
    'h1{font-size:15px;letter-spacing:.28em;text-transform:uppercase;margin:0 0 10px;color:#c084fc}' +
    'p{margin:0;color:#a6abbb;font-size:13px;line-height:1.6}</style></head><body><div class="card">' +
    '<h1>' + message + '</h1><p>' + detail + '</p></div></body></html>'
  );
}

function createCallbackServer(expectedState) {
  let settled = false;
  let timer = null;

  // Stops accepting connections and releases the loopback port right away, so
  // an abandoned sign-in never blocks the next attempt.
  const stopListening = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    server.close();
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  };

  let resolveResult;
  let rejectResult;
  const result = new Promise((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  result.catch(() => {});

  let resolveListening;
  let rejectListening;
  const listening = new Promise((resolve, reject) => {
    resolveListening = resolve;
    rejectListening = reject;
  });
  listening.catch(() => {});

  const server = http.createServer((request, response) => {
    let url;
    try {
      url = new URL(request.url, REDIRECT_URI);
    } catch (_error) {
      response.writeHead(400);
      response.end();
      return;
    }
    if (url.pathname !== '/callback') {
      response.writeHead(404);
      response.end();
      return;
    }

    const finish = (ok, payload) => {
      if (settled) return;
      settled = true;
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        Connection: 'close'
      });
      response.end(
        ok
          ? resultPage('Spotify connected', 'You can close this tab and return to COZY PLAYER.')
          : resultPage('Spotify sign-in failed', String(payload && payload.message ? payload.message : payload))
      );
      stopListening();
      if (ok) resolveResult(payload);
      else rejectResult(payload);
    };

    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    const returnedState = url.searchParams.get('state');

    if (error) {
      finish(false, new Error('Spotify sign-in was cancelled or denied (' + error + ')'));
      return;
    }
    if (!code) {
      finish(false, new Error('Spotify did not return an authorization code'));
      return;
    }
    if (!returnedState || returnedState !== expectedState) {
      finish(false, new Error('Spotify sign-in security check failed (state mismatch)'));
      return;
    }
    finish(true, code);
  });

  server.on('listening', () => resolveListening());

  server.on('error', (error) => {
    if (settled) return;
    settled = true;
    const friendly =
      error.code === 'EADDRINUSE'
        ? new Error('Port ' + REDIRECT_PORT + ' is busy. Close other COZY PLAYER windows and try again.')
        : new Error('Could not start the Spotify sign-in listener: ' + error.message);
    rejectListening(friendly);
    rejectResult(friendly);
  });

  server.listen(REDIRECT_PORT, '127.0.0.1');

  timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    stopListening();
    rejectResult(new Error('Timed out waiting for Spotify sign-in. Try again.'));
  }, 5 * 60 * 1000);
  if (typeof timer.unref === 'function') timer.unref();

  // User gave up: reject the pending wait and hand the port back immediately.
  const cancel = (message) => {
    if (settled) return false;
    settled = true;
    stopListening();
    rejectResult(new Error(message || 'Spotify sign-in cancelled.'));
    return true;
  };

  return { listening, result, cancel };
}

// Waits for the loopback port, then yields the authorization code.
async function startCallbackServer(expectedState) {
  const callback = createCallbackServer(expectedState);
  await callback.listening;
  return callback.result;
}

async function spotifyFetch(url, options) {
  const withTimeout =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? { ...options, signal: AbortSignal.timeout(15000) }
      : options;
  try {
    return await fetch(url, withTimeout);
  } catch (error) {
    if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new Error('Spotify did not respond. Check your connection and try again.');
    }
    throw error;
  }
}

async function tokenRequest(body) {
  const response = await spotifyFetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString()
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error_description || data.error || 'Spotify token request failed (' + response.status + ')');
  }
  applyTokens(data);
  return data;
}

function applyTokens(data) {
  if (data.access_token) session.accessToken = data.access_token;
  if (data.refresh_token) session.refreshToken = data.refresh_token;
  const ttl = Number(data.expires_in) || 3600;
  session.expiresAt = Date.now() + Math.max(60, ttl - 60) * 1000;
  notifyChange();
}

async function ensureToken() {
  if (!session.refreshToken) throw new Error('Not connected to Spotify');
  if (session.accessToken && Date.now() < session.expiresAt) return;
  try {
    await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: session.refreshToken,
      client_id: session.clientId
    });
  } catch (error) {
    // A revoked or expired refresh token is terminal: clear it so the panel
    // returns to the connect card instead of failing forever.
    if (/invalid_grant|revoked/i.test(String(error.message))) {
      disconnect();
      throw new Error('Your Spotify session expired. Connect again.');
    }
    throw error;
  }
}

async function apiGet(pathname, retry) {
  await ensureToken();
  const response = await spotifyFetch(API_BASE + pathname, {
    headers: {
      Authorization: 'Bearer ' + session.accessToken,
      'Content-Type': 'application/json'
    }
  });

  if (response.status === 401 && retry !== false) {
    session.accessToken = null;
    await ensureToken();
    return apiGet(pathname, false);
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = (data && data.error && data.error.message) || 'Spotify request failed (' + response.status + ')';
    if (response.status === 429) {
      const retryAfter =
        response.headers && typeof response.headers.get === 'function'
          ? response.headers.get('retry-after')
          : null;
      throw new Error(
        retryAfter
          ? 'Spotify is rate limiting requests. Retry in ' + retryAfter + ' seconds.'
          : 'Spotify is rate limiting requests. Wait a moment and retry.'
      );
    }
    if (response.status === 403) {
      // Spotify has already answered with its own reason; repeat it verbatim so
      // the panel is not guessing. Sign-in succeeds and only data calls fail.
      if (/premium subscription required for the owner/i.test(message)) {
        throw new Error(
          'Signed in, but Spotify refused this request: "' +
            message +
            '" That block is on Spotify\'s side and only an active Premium subscription on the app owner lifts it. Pasting Spotify links needs no Premium.'
        );
      }
      // A dev-mode app lets anyone log in, then refuses every API call until
      // the account is allowlisted. Say what actually fixes it.
      if (/not registered|developer dashboard|user management|not approved/i.test(message)) {
        throw new Error(
          'Spotify refused this request: this account is not allowed to use your app. Add it under Settings → User Management in the Spotify dashboard, then connect again.'
        );
      }
      throw new Error(
        'Spotify refused this request (' +
          message +
          '). Personal apps need the owner on Spotify Premium and every account added under User Management.'
      );
    }
    throw new Error(message);
  }
  return data;
}

function mapImage(images) {
  return Array.isArray(images) && images.length ? images[0].url : null;
}

async function connect(clientIdInput) {
  const clientId = String(clientIdInput || session.clientId || '').trim();
  if (!/^[A-Za-z0-9]{16,64}$/.test(clientId)) {
    throw new Error('That does not look like a Spotify Client ID (32 letters and digits).');
  }

  const pkce = createPkce();
  const authState = base64url(crypto.randomBytes(16));
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    code_challenge_method: 'S256',
    code_challenge: pkce.challenge,
    state: authState,
    scope: SCOPES.join(' ')
  });

  // Bind the loopback port first: never send the user through consent when
  // the callback could not be received.
  const callback = createCallbackServer(authState);
  await callback.listening;
  activeCallback = callback;

  session.clientId = clientId;
  notifyChange();

  try {
    await shell.openExternal(AUTHORIZE_URL + '?' + params.toString());

    const code = await callback.result;

    await tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: pkce.verifier
    });

    const me = await apiGet('/me');
    session.user = {
      id: me.id,
      name: me.display_name || me.id || 'Spotify user',
      product: me.product || 'free',
      image: mapImage(me.images)
    };
    notifyChange();
    return status();
  } finally {
    if (activeCallback === callback) activeCallback = null;
  }
}

// Abandon a sign-in that is still waiting for the browser, freeing the port.
function cancelConnect() {
  if (!activeCallback) return { cancelled: false };
  const cancelled = activeCallback.cancel('Spotify sign-in cancelled.');
  activeCallback = null;
  return { cancelled };
}

function disconnect() {
  session.accessToken = null;
  session.refreshToken = null;
  session.expiresAt = 0;
  session.user = null;
  notifyChange();
  return status();
}

// A 200 response with the wrong shape must fail loudly and readably instead of
// throwing a TypeError somewhere in the mapping.
function readItems(payload, what) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Spotify returned an unreadable response for ' + what);
  }
  if (payload.error && typeof payload.error === 'object') {
    throw new Error(payload.error.message || 'Spotify returned an error for ' + what);
  }
  if (!Array.isArray(payload.items)) {
    throw new Error('Spotify returned an unexpected response shape for ' + what + ' (no items list)');
  }
  return payload.items;
}

async function listPlaylists() {
  const data = await apiGet('/me/playlists?limit=50');
  const items = readItems(data, 'playlists')
    .filter(Boolean)
    .map((playlist) => ({
      id: playlist.id,
      name: playlist.name,
      trackCount: playlist.tracks && Number.isFinite(playlist.tracks.total) ? playlist.tracks.total : null,
      image: mapImage(playlist.images),
      owner: playlist.owner ? playlist.owner.display_name : ''
    }));

  items.unshift({ id: '__liked__', name: 'Liked Songs', trackCount: null, image: null, owner: 'You' });
  return items;
}

function parseSpotifyLink(input) {
  const raw = String(input || '').trim();
  if (!raw) throw new Error('Paste a Spotify playlist, album, artist or track link first');

  const uriMatch = raw.match(/^spotify:(playlist|track|album|artist):([A-Za-z0-9]{22})$/i);
  if (uriMatch) {
    const kind = uriMatch[1].toLowerCase();
    return { kind, id: uriMatch[2], uri: 'spotify:' + kind + ':' + uriMatch[2] };
  }

  const urlMatch = raw.match(
    /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(playlist|track|album|artist)\/([A-Za-z0-9]{22})(?:[/?#].*)?$/i
  );
  if (urlMatch) {
    const kind = urlMatch[1].toLowerCase();
    return { kind, id: urlMatch[2], uri: 'spotify:' + kind + ':' + urlMatch[2] };
  }

  throw new Error('That does not look like a Spotify playlist, album, artist or track link.');
}

const MAX_LINKS_PER_PASTE = 10;

function splitSpotifyLinks(text) {
  return String(text || '')
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

// Imports one or many links without an account: the same public embed pages
// back playlists, albums, artists and single tracks.
async function importLinks(text) {
  const parts = splitSpotifyLinks(text);
  if (!parts.length) throw new Error('Paste a Spotify playlist, album, artist or track link first');

  const unique = Array.from(new Set(parts)).slice(0, MAX_LINKS_PER_PASTE);
  const links = [];
  const tracks = [];
  const seen = new Set();
  const problems = [];

  for (const part of unique) {
    try {
      const parsed = parseSpotifyLink(part);
      const result = await importLink(part);
      links.push({
        uri: parsed.uri,
        kind: parsed.kind,
        id: parsed.id,
        title: result.title,
        count: result.tracks.length
      });
      for (const track of result.tracks) {
        if (!track || !track.id || seen.has(track.id)) continue;
        seen.add(track.id);
        tracks.push(track);
      }
    } catch (error) {
      problems.push(error.message);
    }
  }

  if (!tracks.length) {
    throw new Error(problems.length ? problems[0] : 'Those links had no playable tracks.');
  }

  return {
    links,
    tracks,
    problems,
    truncated: tracks.length >= 100,
    title: links.length === 1 ? links[0].title : links.length + ' Spotify links'
  };
}

function extractNextData(html) {
  const match = String(html || '').match(
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/
  );
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch (_error) {
    return null;
  }
}

// The embed player carries the same track list the web player shows, so links
// can be read without an account, a Client ID or any token.
function mapEmbedTrack(item) {
  const uri = item && typeof item.uri === 'string' ? item.uri : '';
  const id = uri.indexOf('spotify:track:') === 0 ? uri.slice('spotify:track:'.length) : '';
  return {
    id,
    name: item.title || item.name || 'Unknown track',
    artists: item.subtitle || item.artists || '',
    album: '',
    image: null,
    duration: Number.isFinite(item.duration) ? Math.round(item.duration / 1000) : 0,
    url: id ? 'https://open.spotify.com/track/' + id : '',
    uri: id ? 'spotify:track:' + id : ''
  };
}

function mapTrack(track) {
  if (!track || !track.id) return null;
  return {
    id: track.id,
    name: track.name,
    artists: (track.artists || []).map((artist) => artist.name).join(', '),
    album: track.album ? track.album.name : '',
    image: track.album ? mapImage(track.album.images) : null,
    duration: track.duration_ms ? Math.round(track.duration_ms / 1000) : 0,
    url: 'https://open.spotify.com/track/' + track.id,
    uri: 'spotify:track:' + track.id
  };
}

async function importLink(input) {
  const link = parseSpotifyLink(input);
  const response = await spotifyFetch(EMBED_BASE + '/' + link.kind + '/' + link.id, {
    headers: { 'User-Agent': EMBED_UA, 'Accept-Language': 'en' }
  });
  if (response.status === 404) {
    throw new Error('Spotify could not find that link. Check that it opens in a browser.');
  }
  if (!response.ok) {
    throw new Error('Spotify would not return that page (' + response.status + '). Try again in a moment.');
  }

  const page = extractNextData(await response.text());
  const entity =
    page && page.props && page.props.pageProps && page.props.pageProps.state && page.props.pageProps.state.data
      ? page.props.pageProps.state.data.entity
      : null;
  if (!entity) throw new Error('Spotify did not include a track list in that page.');

  if (entity.type === 'track') {
    const artists = (Array.isArray(entity.artists) ? entity.artists : [])
      .map((artist) => artist && artist.name)
      .filter(Boolean)
      .join(', ');
    const track = mapEmbedTrack({
      uri: entity.uri,
      title: entity.title || entity.name,
      subtitle: artists,
      duration: entity.duration
    });
    if (!track.id) throw new Error('Spotify did not return that track.');
    return { title: track.name, truncated: false, tracks: [track] };
  }

  const tracks = (Array.isArray(entity.trackList) ? entity.trackList : []).map(mapEmbedTrack).filter((item) => item.id);
  if (!tracks.length) throw new Error('That link has no playable tracks.');
  return {
    title: entity.title || entity.name || 'Spotify playlist',
    // The embed player stops at 100 entries on long playlists.
    truncated: tracks.length >= 100,
    tracks
  };
}

async function playlistTracks(playlistId) {
  const id = String(playlistId || '');
  const path =
    id === '__liked__'
      ? '/me/tracks?limit=50'
      : '/playlists/' + encodeURIComponent(id) + '/tracks?limit=100';

  const data = await apiGet(path);
  const rows = readItems(data, 'playlist tracks').map((item) =>
    mapTrack(item && item.track ? item.track : item)
  );
  return rows.filter(Boolean);
}

// Spotify URIs are scheme-prefixed: spotify:track:<id>. Anything else is not a
// URI the desktop app understands, so it must fall back to the web link.
function resolveOpenTarget(payload) {
  const target = payload && typeof payload === 'object' ? payload : { url: String(payload || '') };
  const rawUri = typeof target.uri === 'string' ? target.uri : '';
  const match = /^spotify:track:([A-Za-z0-9]+)$/.exec(rawUri);
  const uri = match ? 'spotify:track:' + match[1] : null;
  const httpsUrl =
    (typeof target.url === 'string' && target.url) ||
    (match ? 'https://open.spotify.com/track/' + match[1] : '');
  return { uri, httpsUrl };
}

async function openTrack(payload) {
  const { uri, httpsUrl } = resolveOpenTarget(payload);

  if (!httpsUrl) throw new Error('No Spotify URL to open');

  if (uri) {
    try {
      await shell.openExternal(uri);
      return { opened: 'app', url: httpsUrl };
    } catch (_error) {
      /* Spotify desktop app not installed, fall through to the web player */
    }
  }

  await shell.openExternal(httpsUrl);
  return { opened: 'web', url: httpsUrl };
}

async function openDashboard() {
  await shell.openExternal(DASHBOARD_URL);
  return { ok: true, url: DASHBOARD_URL };
}

module.exports = {
  configure,
  snapshot,
  onSessionChange,
  status,
  connect,
  cancelConnect,
  disconnect,
  listPlaylists,
  playlistTracks,
  openTrack,
  resolveOpenTarget,
  openDashboard,
  parseSpotifyLink,
  importLinks,
  mapEmbedTrack,
  importLink,
  createPkce,
  createCallbackServer,
  startCallbackServer,
  SCOPES,
  REDIRECT_URI
};
