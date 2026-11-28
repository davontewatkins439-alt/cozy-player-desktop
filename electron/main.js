'use strict';

const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  protocol,
  screen,
  shell,
  Menu
} = require('electron');

const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const spotify = require('./spotify');
const updater = require('./updater');

const APP_NAME = 'COZY PLAYER';

const AUDIO_EXTENSIONS = [
  '.mp3',
  '.m4a',
  '.m4b',
  '.aac',
  '.flac',
  '.wav',
  '.ogg',
  '.oga',
  '.opus',
  '.aif',
  '.aiff'
];

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);

const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.m4v', '.mov', '.ogv'];

const MIME_TYPES = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.m4b': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.aif': 'audio/aiff',
  '.aiff': 'audio/aiff',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
};

app.setName(APP_NAME);
app.setAppUserModelId('com.cozyplayer.app');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'cozy-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true
    }
  }
]);

let mainWindow = null;
let store = null;

/* ------------------------------------------------------------------ store */

function dataDir() {
  return app.getPath('userData');
}

function libraryFile() {
  return path.join(dataDir(), 'library.json');
}

function coversDir() {
  return path.join(dataDir(), 'covers');
}

function backgroundsDir() {
  return path.join(dataDir(), 'backgrounds');
}

function emptyStore() {
  return {
    version: 1,
    tracks: [],
    playlists: [],
    queue: [],
    spotifyLinks: [],
    currentId: null,
    settings: {
      volume: 0.8,
      shuffle: false,
      repeat: 'off',
      tab: 'queue',
      bounds: null,
      background: {
        mode: 'none',
        builtinId: 'flow',
        videoPath: null,
        dim: 0.45,
        blur: 0
      },
      spotify: {
        clientId: '',
        accessToken: null,
        refreshToken: null,
        expiresAt: 0,
        user: null
      }
    }
  };
}

function loadStore() {
  try {
    const raw = fs.readFileSync(libraryFile(), 'utf8');
    const parsed = JSON.parse(raw);
    const base = emptyStore();
    return {
      ...base,
      ...parsed,
      tracks: Array.isArray(parsed.tracks) ? parsed.tracks : [],
      playlists: Array.isArray(parsed.playlists) ? parsed.playlists : [],
      queue: Array.isArray(parsed.queue) ? parsed.queue : [],
      spotifyLinks: Array.isArray(parsed.spotifyLinks) ? parsed.spotifyLinks : [],
      settings: { ...base.settings, ...(parsed.settings || {}) }
    };
  } catch (_error) {
    return emptyStore();
  }
}

let writeChain = Promise.resolve();

function persist() {
  const payload = JSON.stringify(store, null, 2);
  writeChain = writeChain
    .then(async () => {
      await fsp.mkdir(dataDir(), { recursive: true });
      const tmp = libraryFile() + '.tmp';
      await fsp.writeFile(tmp, payload, 'utf8');
      await fsp.rename(tmp, libraryFile());
    })
    .catch((error) => console.error('[cozy] store write failed:', error.message));
  return writeChain;
}

/* -------------------------------------------------------------- metadata */

function trackId(filePath) {
  return crypto.createHash('sha1').update(filePath.toLowerCase()).digest('hex').slice(0, 16);
}

function coverExtension(picture) {
  const format = String(picture.format || '').toLowerCase();
  if (format.includes('png')) return '.png';
  if (format.includes('webp')) return '.webp';
  if (format.includes('gif')) return '.gif';
  return '.jpg';
}

async function saveCover(id, picture) {
  const target = path.join(coversDir(), id + coverExtension(picture));
  try {
    await fsp.access(target);
    return target;
  } catch (_error) {
    /* not cached yet */
  }
  await fsp.mkdir(coversDir(), { recursive: true });
  const data = picture.data instanceof Uint8Array ? picture.data : Buffer.from(picture.data || []);
  await fsp.writeFile(target, data);
  return target;
}

async function readTrack(filePath) {
  const id = trackId(filePath);
  const ext = path.extname(filePath);
  const track = {
    id,
    path: filePath,
    fileName: path.basename(filePath),
    title: path.basename(filePath, ext),
    artist: 'Unknown artist',
    album: 'Unknown album',
    duration: 0,
    year: null,
    coverPath: null,
    addedAt: Date.now()
  };

  try {
    const stat = await fsp.stat(filePath);
    track.size = stat.size;
  } catch (_error) {
    return track;
  }

  try {
    const musicMetadata = await import('music-metadata');
    const parsed = await musicMetadata.parseFile(filePath, {
      duration: true,
      skipCovers: false
    });
    const common = parsed.common || {};

    if (common.title && String(common.title).trim()) track.title = String(common.title).trim();
    const artist = common.artist || (Array.isArray(common.artists) ? common.artists[0] : null);
    if (artist && String(artist).trim()) track.artist = String(artist).trim();
    if (common.album && String(common.album).trim()) track.album = String(common.album).trim();
    if (common.year) track.year = common.year;
    if (parsed.format && Number.isFinite(parsed.format.duration)) {
      track.duration = parsed.format.duration;
    }

    const picture = Array.isArray(common.picture) ? common.picture[0] : null;
    if (picture && picture.data && picture.data.length) {
      try {
        track.coverPath = await saveCover(id, picture);
      } catch (error) {
        console.warn('[cozy] cover write failed:', error.message);
      }
    }
  } catch (error) {
    console.warn('[cozy] metadata parse failed for', filePath, '-', error.message);
  }

  return track;
}

/* ----------------------------------------------------------- file walking */

async function walkDirectory(dir, out, depth) {
  if (depth > 12) return;
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (_error) {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '$RECYCLE.BIN') continue;
      await walkDirectory(full, out, depth + 1);
    } else if (entry.isFile()) {
      if (AUDIO_EXTENSIONS.includes(path.extname(entry.name).toLowerCase())) out.push(full);
    }
  }
}

async function collectAudioFiles(inputs) {
  const files = [];
  for (const input of inputs) {
    if (typeof input !== 'string' || !input) continue;
    try {
      const stat = await fsp.stat(input);
      if (stat.isDirectory()) {
        await walkDirectory(input, files, 0);
      } else if (AUDIO_EXTENSIONS.includes(path.extname(input).toLowerCase())) {
        files.push(input);
      }
    } catch (_error) {
      /* skip unreadable entry */
    }
  }
  const seen = new Set();
  return files.filter((file) => {
    const key = file.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function importFiles(inputs, sender) {
  const files = await collectAudioFiles(inputs);
  const known = new Set(store.tracks.map((track) => track.path.toLowerCase()));
  const fresh = files.filter((file) => !known.has(file.toLowerCase()));

  if (!fresh.length) {
    return { added: [], found: files.length, skipped: files.length, duration: 0 };
  }

  const send = (channel, payload) => {
    if (sender && !sender.isDestroyed()) sender.send(channel, payload);
  };

  send('library:progress', { phase: 'start', done: 0, total: fresh.length });

  const added = [];
  let cursor = 0;
  let done = 0;

  async function worker() {
    while (cursor < fresh.length) {
      const file = fresh[cursor++];
      const track = await readTrack(file);
      done += 1;
      if (track) {
        added.push(track);
        known.add(track.path.toLowerCase());
        send('library:added', { track, done, total: fresh.length });
      } else {
        send('library:progress', { phase: 'progress', done, total: fresh.length });
      }
    }
  }

  const workers = Math.min(4, fresh.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));

  added.sort((a, b) => a.path.localeCompare(b.path));
  store.tracks.push(...added);
  await persist();

  send('library:progress', { phase: 'done', done, total: fresh.length });
  return { added, found: files.length, skipped: files.length - fresh.length, duration: done };
}

/* -------------------------------------------------------------- protocol */

async function handleMediaRequest(request) {
  try {
    const url = new URL(request.url);
    const rawPath = url.searchParams.get('path');
    if (!rawPath) return new Response('Missing path', { status: 400 });

    const filePath = path.resolve(rawPath);
    const ext = path.extname(filePath).toLowerCase();
    if (!AUDIO_EXTENSIONS.includes(ext) && !IMAGE_EXTENSIONS.has(ext) && !VIDEO_EXTENSIONS.includes(ext)) {
      return new Response('Unsupported media type', { status: 415 });
    }

    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) return new Response('Not a file', { status: 404 });

    const headers = {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*'
    };

    const range = request.headers.get('range');
    if (range) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      if (match) {
        let start = match[1] ? Number.parseInt(match[1], 10) : 0;
        let end = match[2] ? Number.parseInt(match[2], 10) : stat.size - 1;
        if (!Number.isFinite(start)) start = 0;
        if (!Number.isFinite(end) || end >= stat.size) end = stat.size - 1;
        if (start > end || start >= stat.size) {
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': 'bytes */' + stat.size }
          });
        }
        const stream = fs.createReadStream(filePath, { start, end });
        return new Response(Readable.toWeb(stream), {
          status: 206,
          headers: {
            ...headers,
            'Content-Length': String(end - start + 1),
            'Content-Range': 'bytes ' + start + '-' + end + '/' + stat.size
          }
        });
      }
    }

    return new Response(Readable.toWeb(fs.createReadStream(filePath)), {
      status: 200,
      headers: { ...headers, 'Content-Length': String(stat.size) }
    });
  } catch (error) {
    return new Response('Media unavailable: ' + error.message, { status: 404 });
  }
}

/* ---------------------------------------------------------------- window */

function restoredBounds() {
  const saved = store && store.settings && store.settings.bounds;
  if (!saved || !saved.width || !saved.height) return { width: 1200, height: 800 };
  const visible = screen.getAllDisplays().some((display) => {
    const area = display.workArea;
    return (
      saved.x < area.x + area.width - 120 &&
      saved.x + saved.width > area.x + 120 &&
      saved.y < area.y + area.height - 120 &&
      saved.y + saved.height > area.y + 120
    );
  });
  if (!visible) return { width: saved.width, height: saved.height };
  return { x: saved.x, y: saved.y, width: saved.width, height: saved.height };
}

function saveBounds() {
  if (!mainWindow || mainWindow.isDestroyed() || !store) return;
  if (mainWindow.isMinimized() || mainWindow.isMaximized() || mainWindow.isFullScreen()) return;
  const bounds = mainWindow.getBounds();
  store.settings.bounds = bounds;
  persist();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    ...restoredBounds(),
    minWidth: 900,
    minHeight: 620,
    frame: false,
    show: false,
    backgroundColor: '#050208',
    resizable: true,
    maximizable: true,
    fullscreenable: true,
    title: APP_NAME,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  });

  Menu.setApplicationMenu(null);
  mainWindow.loadFile(path.join(__dirname, '..', 'src', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (!app.isPackaged && process.argv.includes('--dev')) {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
  });

  const notifyMaximized = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('window:maximized', mainWindow.isMaximized());
  };

  mainWindow.on('maximize', notifyMaximized);
  mainWindow.on('unmaximize', notifyMaximized);
  mainWindow.on('resize', () => saveBounds());
  mainWindow.on('move', () => saveBounds());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
      if (!app.isPackaged) {
        mainWindow.webContents.toggleDevTools();
        event.preventDefault();
      }
    }
  });
}

/* ------------------------------------------------------------------- ipc */

function spotifyResult(run) {
  return async (...args) => {
    try {
      return { ok: true, data: await run(...args) };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : 'Spotify request failed' };
    }
  };
}

function persistSpotify() {
  if (!store) return;
  store.settings.spotify = spotify.snapshot();
  persist();
}

function registerIpc() {
  ipcMain.handle('library:load', () => ({
    tracks: store.tracks,
    playlists: store.playlists,
    queue: store.queue,
    currentId: store.currentId,
    settings: store.settings
  }));

  ipcMain.handle('playlists:save', async (_event, playlists) => {
    store.playlists = Array.isArray(playlists)
      ? playlists
          .filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string')
          .slice(0, 500)
          .map((item) => ({
            id: item.id.slice(0, 64),
            name: item.name.slice(0, 80),
            trackIds: Array.isArray(item.trackIds)
              ? item.trackIds.filter((id) => typeof id === 'string').slice(0, 5000)
              : []
          }))
      : [];
    await persist();
    return { ok: true };
  });

  ipcMain.handle('library:add-files', async (event) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Add music to COZY PLAYER',
      buttonLabel: 'Add to library',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: 'Audio files',
          extensions: AUDIO_EXTENSIONS.map((ext) => ext.replace('.', ''))
        },
        { name: 'All files', extensions: ['*'] }
      ]
    });
    if (result.canceled || !result.filePaths.length) {
      return { added: [], canceled: true };
    }
    return importFiles(result.filePaths, event.sender);
  });

  ipcMain.handle('library:add-folder', async (event) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Add a music folder',
      buttonLabel: 'Scan folder',
      properties: ['openDirectory', 'multiSelections']
    });
    if (result.canceled || !result.filePaths.length) {
      return { added: [], canceled: true };
    }
    return importFiles(result.filePaths, event.sender);
  });

  ipcMain.handle('library:add-paths', async (event, paths) => {
    const list = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : [];
    if (!list.length) return { added: [] };
    return importFiles(list, event.sender);
  });

  ipcMain.handle('library:remove', async (_event, id) => {
    const track = store.tracks.find((item) => item.id === id);
    store.tracks = store.tracks.filter((item) => item.id !== id);
    store.queue = store.queue.filter((trackId) => trackId !== id);
    if (store.currentId === id) store.currentId = null;
    await persist();
    if (track && track.coverPath) {
      fsp.unlink(track.coverPath).catch(() => {});
    }
    return { ok: true };
  });

  ipcMain.handle('library:clear', async () => {
    store.tracks = [];
    store.playlists = [];
    store.queue = [];
    store.currentId = null;
    await persist();
    return { ok: true };
  });

  ipcMain.handle('settings:save', async (_event, patch) => {
    if (patch && typeof patch === 'object') {
      store.settings = { ...store.settings, ...patch };
      await persist();
    }
    return { ok: true };
  });

  ipcMain.handle('player:save-state', async (_event, payload) => {
    if (!payload) return { ok: true };
    if (Array.isArray(payload.queue)) store.queue = payload.queue.filter((id) => typeof id === 'string');
    if (typeof payload.currentId === 'string' || payload.currentId === null) {
      store.currentId = payload.currentId;
    }
    await persist();
    return { ok: true };
  });

  ipcMain.handle('backgrounds:list', async () => {
    try {
      await fsp.mkdir(backgroundsDir(), { recursive: true });
      const entries = await fsp.readdir(backgroundsDir(), { withFileTypes: true });
      return entries
        .filter((entry) => entry.isFile() && VIDEO_EXTENSIONS.includes(path.extname(entry.name).toLowerCase()))
        .map((entry) => ({
          name: path.basename(entry.name, path.extname(entry.name)),
          file: entry.name,
          path: path.join(backgroundsDir(), entry.name)
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (_error) {
      return [];
    }
  });

  ipcMain.handle('backgrounds:add', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose background videos',
      buttonLabel: 'Use as background',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Video files', extensions: VIDEO_EXTENSIONS.map((ext) => ext.replace('.', '')) },
        { name: 'All files', extensions: ['*'] }
      ]
    });
    if (result.canceled || !result.filePaths.length) return { items: [] };

    await fsp.mkdir(backgroundsDir(), { recursive: true });
    const items = [];

    for (const source of result.filePaths) {
      const ext = path.extname(source).toLowerCase();
      if (!VIDEO_EXTENSIONS.includes(ext)) continue;
      const base =
        path
          .basename(source, ext)
          .replace(/[\\/:*?"<>|]/g, '-')
          .trim()
          .slice(0, 80) || 'background';

      let target = path.join(backgroundsDir(), base + ext);
      let counter = 2;
      while (fs.existsSync(target)) {
        target = path.join(backgroundsDir(), base + ' (' + counter + ')' + ext);
        counter += 1;
      }

      try {
        await fsp.copyFile(source, target);
        items.push({
          name: path.basename(target, path.extname(target)),
          file: path.basename(target),
          path: target
        });
      } catch (error) {
        console.warn('[cozy] could not copy background video:', error.message);
      }
    }

    return { items };
  });

  ipcMain.handle('backgrounds:remove', async (_event, targetPath) => {
    const dir = path.resolve(backgroundsDir());
    const resolved = path.resolve(String(targetPath || ''));
    if (!resolved.startsWith(dir + path.sep)) return { ok: false };
    try {
      await fsp.unlink(resolved);
      return { ok: true };
    } catch (_error) {
      return { ok: false };
    }
  });

  ipcMain.handle('spotify:status', () => ({ ok: true, data: spotify.status() }));

  ipcMain.handle(
    'spotify:import-link',
    spotifyResult(async (_event, link) => spotify.importLink(link))
  );

  ipcMain.handle(
    'spotify:connect',
    spotifyResult(async (_event, clientId) => {
      try {
        return await spotify.connect(clientId);
      } finally {
        // Persist the Client ID even when sign-in fails, so the user does not
        // have to paste it again on the next attempt.
        persistSpotify();
      }
    })
  );

  ipcMain.handle('spotify:cancel-connect', spotifyResult(async () => spotify.cancelConnect()));

  ipcMain.handle('spotify:disconnect', spotifyResult(async () => {
    const result = spotify.disconnect();
    persistSpotify();
    return result;
  }));

  ipcMain.handle(
    'spotify:import-links',
    spotifyResult(async (_event, text) => {
      const result = await spotify.importLinks(text);
      const saved = Array.isArray(store.spotifyLinks) ? store.spotifyLinks : [];
      for (const link of result.links) {
        const index = saved.findIndex((item) => item && item.uri === link.uri);
        if (index >= 0) saved.splice(index, 1);
        saved.unshift({ ...link, savedAt: Date.now() });
      }
      store.spotifyLinks = saved.slice(0, 40);
      await persist();
      return { ...result, saved: store.spotifyLinks };
    })
  );

  ipcMain.handle('spotify:links', spotifyResult(async () => store.spotifyLinks || []));

  ipcMain.handle(
    'spotify:remove-link',
    spotifyResult(async (_event, uri) => {
      store.spotifyLinks = (store.spotifyLinks || []).filter((item) => item && item.uri !== uri);
      await persist();
      return store.spotifyLinks;
    })
  );

  ipcMain.handle('spotify:playlists', spotifyResult(() => spotify.listPlaylists()));
  ipcMain.handle('spotify:playlist-tracks', spotifyResult((_event, id) => spotify.playlistTracks(id)));
  ipcMain.handle('spotify:open-track', spotifyResult((_event, payload) => spotify.openTrack(payload)));
  ipcMain.handle('spotify:open-dashboard', spotifyResult(() => spotify.openDashboard()));

  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('update:status', () => updater.snapshot());
  ipcMain.handle('update:check', () => updater.check());
  ipcMain.handle('update:download', () => updater.download());
  ipcMain.handle('update:install', () => updater.install());

  ipcMain.handle('shell:reveal', (_event, filePath) => {
    if (typeof filePath === 'string' && filePath) shell.showItemInFolder(filePath);
    return { ok: true };
  });

  ipcMain.handle('window:minimize', () => {
    mainWindow?.minimize();
    return { ok: true };
  });

  ipcMain.handle('window:toggle-maximize', () => {
    if (!mainWindow) return { maximized: false };
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return { maximized: mainWindow.isMaximized() };
  });

  ipcMain.handle('window:close', () => {
    mainWindow?.close();
    return { ok: true };
  });
}

/* --------------------------------------------------------------- startup */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    store = loadStore();
    spotify.configure(store.settings.spotify);
    spotify.onSessionChange(() => persistSpotify());
    protocol.handle('cozy-media', handleMediaRequest);
    registerIpc();
    createWindow();
    updater.init((updateState) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update:status', updateState);
      }
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    saveBounds();
  });
}
