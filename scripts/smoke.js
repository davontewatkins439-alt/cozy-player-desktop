'use strict';

// End-to-end smoke test: launches the real app, drives it over the Chrome
// DevTools Protocol, imports a generated WAV, plays it, and screenshots the
// window. Run with: node scripts/smoke.js

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const electronBinary = require('electron');
const PORT = 9333;
const shotPath = path.join(root, 'smoke-shot.png');
const wavPath = path.join(os.tmpdir(), 'cozy-smoke-tone.wav');
const wavTwoPath = path.join(os.tmpdir(), 'cozy-smoke-tone-two.wav');

function writeWav(file, seconds = 6, frequency = 440, tags = {}) {
  const sampleRate = 44100;
  const channels = 1;
  const bits = 16;
  const samples = Math.floor(sampleRate * seconds);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const envelope = Math.min(1, i / 4410) * Math.min(1, (samples - i) / 4410);
    const value = Math.round(Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 7000 * envelope);
    data.writeInt16LE(value, i * 2);
  }

  const fmt = Buffer.alloc(24);
  fmt.write('fmt ', 0);
  fmt.writeUInt32LE(16, 4);
  fmt.writeUInt16LE(1, 8);
  fmt.writeUInt16LE(channels, 10);
  fmt.writeUInt32LE(sampleRate, 12);
  fmt.writeUInt32LE((sampleRate * channels * bits) / 8, 16);
  fmt.writeUInt16LE((channels * bits) / 8, 20);
  fmt.writeUInt16LE(bits, 22);

  const dataChunk = Buffer.alloc(8);
  dataChunk.write('data', 0);
  dataChunk.writeUInt32LE(data.length, 4);

  // RIFF LIST/INFO tags so metadata parsing is exercised end to end.
  const info = (id, text) => {
    const payload = Buffer.from(text + '\0', 'utf8');
    const padded = payload.length % 2 === 0 ? payload : Buffer.concat([payload, Buffer.alloc(1)]);
    const head = Buffer.alloc(8);
    head.write(id, 0);
    head.writeUInt32LE(payload.length, 4);
    return Buffer.concat([head, padded]);
  };
  const infoBody = Buffer.concat([
    Buffer.from('INFO', 'ascii'),
    info('INAM', tags.title || 'Smoke Test Song'),
    info('IART', tags.artist || 'Neon Test Artist'),
    info('IPRD', tags.album || 'Night Drive LP')
  ]);
  const listHead = Buffer.alloc(8);
  listHead.write('LIST', 0);
  listHead.writeUInt32LE(infoBody.length, 4);

  const body = Buffer.concat([fmt, dataChunk, data, listHead, infoBody]);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(4 + body.length, 4);
  riff.write('WAVE', 8, 'ascii');

  fs.writeFileSync(file, Buffer.concat([riff, body]));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const results = {};
let evaluateApi = null;

async function waitForTargets(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const targets = await response.json();
      const page = targets.find((target) => target.type === 'page' && target.webSocketDebuggerUrl);
      if (page) return page;
    } catch (_error) {
      /* not listening yet */
    }
    await sleep(400);
  }
  throw new Error('DevTools target never appeared');
}

async function main() {
  writeWav(wavPath);

  const child = spawn(
    process.env.COZY_APP_BINARY || electronBinary,
    process.env.COZY_APP_BINARY ? [`--remote-debugging-port=${PORT}`] : ['.', `--remote-debugging-port=${PORT}`],
    {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );

  const stderr = [];
  child.stdout.on('data', (chunk) => process.stdout.write('[app] ' + chunk));
  child.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    stderr.push(text);
    if (!/DevTools listening|debuggerExtensionAPI/i.test(text)) process.stderr.write('[app:err] ' + text);
  });

  let ws;

  try {
    const target = await waitForTargets(30000);
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('CDP socket failed'));
    });

    let messageId = 0;
    const pending = new Map();
    const consoleErrors = [];

    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
        return;
      }
      if (message.method === 'Runtime.exceptionThrown') {
        const detail = message.params.exceptionDetails;
        consoleErrors.push(detail.exception?.description || detail.text);
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        consoleErrors.push(message.params.args.map((arg) => arg.value || arg.description).join(' '));
      }
    };

    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++messageId;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('CDP timeout for ' + method));
        }, 20000);
        pending.set(id, {
          resolve: (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          }
        });
        ws.send(JSON.stringify({ id, method, params }));
      });

    const evaluate = async (expression, awaitPromise = false) => {
      const response = await send('Runtime.evaluate', {
        expression,
        awaitPromise,
        returnByValue: true
      });
      if (response.exceptionDetails) {
        throw new Error(
          'Renderer exception: ' +
            (response.exceptionDetails.exception?.description || response.exceptionDetails.text)
        );
      }
      return response.result.value;
    };

    evaluateApi = evaluate;

    await send('Runtime.enable');
    await send('Page.enable');
    await sleep(1200);

    results.boot = await evaluate(`(() => ({
      title: document.title,
      hasBridge: typeof window.cozy === 'object',
      rows: document.querySelectorAll('#list .row').length,
      emptyState: !!document.querySelector('.empty'),
      playButton: !!document.getElementById('btnPlay'),
      windowControls: document.querySelectorAll('.window-controls .wc').length
    }))()`);

    results.import = await evaluate(
      `window.cozy.addPaths(${JSON.stringify([wavPath])})`,
      true
    );

    await sleep(1500);
    results.afterImport = await evaluate(`(() => ({
      rows: document.querySelectorAll('#list .row').length,
      title: document.getElementById('trackTitle').textContent,
      queueCount: document.getElementById('countQueue').textContent,
      libraryCount: document.getElementById('countLibrary').textContent
    }))()`);

    await evaluate(`document.getElementById('btnPlay').click()`);
    await sleep(2500);
    results.playback = await evaluate(`(() => ({
      playingClass: document.getElementById('app').classList.contains('is-playing'),
      elapsed: document.getElementById('timeCurrent').textContent,
      total: document.getElementById('timeTotal').textContent,
      seekFill: document.getElementById('seek').style.getPropertyValue('--fill')
    }))()`);

    results.audioProbe = await evaluate(
      `(async () => {
        const url = window.cozy.mediaUrl(${JSON.stringify(wavPath)});
        const a = new Audio();
        a.muted = true;
        a.src = url;
        const loaded = await new Promise((resolve) => {
          a.onerror = () => resolve('error code=' + (a.error && a.error.code) + ' ' + (a.error && a.error.message));
          a.oncanplay = () => resolve('canplay duration=' + a.duration);
          setTimeout(() => resolve('timeout readyState=' + a.readyState), 3000);
          a.load();
        });
        let started = 'n/a';
        try {
          await a.play();
          await new Promise((r) => setTimeout(r, 600));
          started = 'playing at ' + a.currentTime.toFixed(2);
        } catch (e) {
          started = 'play() failed: ' + e.name + ' ' + e.message;
        }
        return { loaded, started, toast: document.getElementById('toast').textContent };
      })()`,
      true
    );

    results.volume = await evaluate(`(() => {
      const v = document.getElementById('volume');
      v.value = '35';
      v.dispatchEvent(new Event('input'));
      document.getElementById('btnMute').click();
      const muted = document.getElementById('app').classList.contains('is-muted');
      document.getElementById('btnMute').click();
      return { muted, value: v.value };
    })()`);

    results.libraryToggle = await evaluate(`(() => {
      document.querySelector('.tab[data-tab="library"]').click();
      const rows = document.querySelectorAll('#list .row').length;
      document.getElementById('search').value = 'zzzz-no-match';
      document.getElementById('search').dispatchEvent(new Event('input'));
      const filtered = document.getElementById('list').textContent;
      document.getElementById('search').value = '';
      document.getElementById('search').dispatchEvent(new Event('input'));
      document.querySelector('.tab[data-tab="queue"]').click();
      return { rows, emptySearch: filtered.includes('No matches') };
    })()`);

    results.ranges = await evaluate(
      `(async () => {
        const url = window.cozy.mediaUrl(${JSON.stringify(wavPath)});
        const full = await fetch(url);
        const part = await fetch(url, { headers: { Range: 'bytes=100-199' } });
        return {
          fullStatus: full.status,
          fullType: full.headers.get('content-type'),
          fullBytes: (await full.arrayBuffer()).byteLength,
          rangeStatus: part.status,
          rangeHeader: part.headers.get('content-range'),
          rangeBytes: (await part.arrayBuffer()).byteLength
        };
      })()`,
      true
    );

    // --- Spotify tab: setup state renders and panel swaps correctly ---
    // Opt-in: COZY_LIVE_LINK=<spotify link> also imports a real link end to end.
    const liveLink = JSON.stringify(process.env.COZY_LIVE_LINK || '');

    // A local file tagged to match the live track link, so match actions can run.
    const liveMatchPath = path.join(os.tmpdir(), 'cozy-smoke-live-match.wav');
    if (process.env.COZY_LIVE_LINK) {
      writeWav(liveMatchPath, 6, 440, { title: 'Never Gonna Give You Up', artist: 'Rick Astley' });
      await evaluate(`window.cozy.addPaths(${JSON.stringify([liveMatchPath])})`, true);
      await sleep(1500);
      // Imports join the queue automatically; take it out so "Queue matches" has work to do.
      await evaluate(
        `(async () => {
          const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
          document.querySelector('.tab[data-tab="queue"]').click();
          await wait(300);
          const row = Array.from(document.querySelectorAll('#list .row[data-id]')).find(
            (item) => (item.querySelector('.row-title').textContent || '').includes('Never Gonna Give You Up')
          );
          if (row) row.querySelector('[data-act="dequeue"]').click();
          await wait(300);
        })()`
      );
    }

    results.spotify = await evaluate(
      `(async () => {
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const liveLink = ${liveLink};
        document.querySelector('.tab[data-tab="spotify"]').click();
        await wait(800);
        const view = document.getElementById('spotifyView');
        const input = document.getElementById('spClientInput');
        const uri = document.querySelector('.sp-uri');
        const state = {
          viewVisible: !view.hidden,
          listHidden: document.getElementById('list').hidden,
          toolsHidden: document.querySelector('.panel-tools').hidden,
          searchHidden: document.querySelector('.search-wrap').hidden,
          hasClientInput: !!input,
          hasLinkInput: !!document.getElementById('spLinkInput'),
          redirectUri: uri ? uri.value : null,
          heading: (document.querySelector('.sp-card h3') || {}).textContent || '',
          steps: document.querySelectorAll('.sp-steps li').length
        };
        const connect = document.querySelector('[data-sp-action="connect"]');
        if (connect) connect.click();
        await wait(400);
        state.emptyToast = document.getElementById('toast').textContent;
        const importBtn = document.querySelector('[data-sp-action="import-link"]');
        if (importBtn) importBtn.click();
        await wait(400);
        state.linkToast = document.getElementById('toast').textContent;
        if (liveLink) {
          document.getElementById('spLinkInput').value = liveLink;
          document.querySelector('[data-sp-action="import-link"]').click();
          const importStart = Date.now();
          while (
            Date.now() - importStart < 20000 &&
            !document.querySelector('[data-sp-track]') &&
            !document.querySelector('.sp-error')
          ) {
            await wait(250);
          }
          await wait(300);
          state.linkRows = document.querySelectorAll('[data-sp-track]').length;
          state.linkTitle = (document.querySelector('.sp-back span') || {}).textContent || '';
          state.linkNote = (document.querySelector('.sp-footnote') || {}).textContent || '';
          state.linkLocalButtons = document.querySelectorAll('[data-sp-local]').length;
          state.linkError = (document.querySelector('.sp-error') || {}).textContent || '';
          state.linkShowsLoading = !!document.querySelector('.sp-loading');
          const queueBtn = document.querySelector('[data-sp-action="link-queue"]');
          const saveBtn = document.querySelector('[data-sp-action="link-save"]');
          state.liveQueueLabel = queueBtn ? queueBtn.textContent : '';
          state.liveQueueDisabled = queueBtn ? queueBtn.disabled : null;
          const queueBefore = Number(document.getElementById('countQueue').textContent);

          if (queueBtn && !queueBtn.disabled) {
            queueBtn.click();
            await wait(700);
            state.liveQueueAfter = Number(document.getElementById('countQueue').textContent);
            state.liveQueueDelta = state.liveQueueAfter - queueBefore;
            state.liveQueueToast = document.getElementById('toast').textContent;
            queueBtn.click();
            await wait(400);
            state.liveQueueSecondToast = document.getElementById('toast').textContent;
            state.liveQueueSecondCount = Number(document.getElementById('countQueue').textContent);
            if (saveBtn) {
              saveBtn.click();
              await wait(800);
              state.livePlaylistCount = document.getElementById('countPlaylists').textContent;
              state.liveSavedName = (document.querySelector('.pl-title') || {}).textContent || '';
              state.liveSavedRows = document.querySelectorAll('#list .row[data-id]').length;
            }
          }

          document.querySelector('.tab[data-tab="spotify"]').click();
          await wait(500);
          const backAgain = document.querySelector('[data-sp-action="back"]');
          if (backAgain) {
            backAgain.click();
            await wait(400);
          }
          state.backReturnsToLinkField = !!document.getElementById('spLinkInput');
        }
        document.querySelector('.tab[data-tab="queue"]').click();
        await wait(300);
        state.queueRestored = !document.getElementById('list').hidden;
        return state;
      })()`,
      true
    );

    // --- playlists: create, multi-select, add, drag-reorder, remove, queue ---
    fs.copyFileSync(wavPath, wavTwoPath);
    await evaluate(`window.cozy.addPaths(${JSON.stringify([wavTwoPath])})`, true);
    await sleep(1200);

    results.playlists = await evaluate(
      `(async () => {
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const tab = (name) => document.querySelector('.tab[data-tab="' + name + '"]').click();
        const rows = () => Array.from(document.querySelectorAll('#list .row[data-id]'));
        const out = {};

        tab('playlists');
        await wait(250);
        document.querySelector('[data-act="new-playlist"]').click();
        await wait(200);
        const nameInput = document.getElementById('plNameInput');
        out.draftFocused = document.activeElement === nameInput;
        nameInput.value = 'Night Drive';
        nameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await wait(300);
        out.playlistCount = document.getElementById('countPlaylists').textContent;
        out.playlistNames = Array.from(document.querySelectorAll('#list .pl-row .row-title')).map((el) => el.textContent);

        tab('library');
        await wait(250);
        out.libraryRows = rows().length;
        rows()[0].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
        await wait(150);
        rows()[1].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
        await wait(200);
        out.selected = document.getElementById('selCount').textContent;
        out.barVisible = !document.getElementById('selBar').hidden;

        const select = document.getElementById('selPlaylist');
        const option = Array.from(select.options).find((item) => item.textContent === 'Night Drive');
        out.hasPlaylistOption = !!option;
        if (option) select.value = option.value;
        document.querySelector('[data-sel="playlist"]').click();
        await wait(350);
        out.addedToast = document.getElementById('toast').textContent;

        tab('playlists');
        await wait(250);
        const nightDrive = Array.from(document.querySelectorAll('#list .pl-row')).find(
          (row) => (row.querySelector('.row-title').textContent || '') === 'Night Drive'
        );
        (nightDrive || document.querySelector('#list .pl-row')).click();
        await wait(300);
        const playlistRows = rows();
        out.playlistTracks = playlistRows.length;
        out.header = (document.querySelector('.pl-title') || {}).textContent;
        out.headerMeta = (document.querySelector('.pl-sub') || {}).textContent;
        const before = playlistRows.map((row) => row.dataset.id);

        // Drag the first track below the second one.
        if (before.length > 1) {
          const dt = new DataTransfer();
          rows()[0].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
          const dropTarget = rows()[1];
          const rect = dropTarget.getBoundingClientRect();
          dropTarget.dispatchEvent(
            new DragEvent('dragover', { bubbles: true, dataTransfer: dt, clientY: rect.bottom - 2 })
          );
          dropTarget.dispatchEvent(
            new DragEvent('drop', { bubbles: true, dataTransfer: dt, clientY: rect.bottom - 2 })
          );
          await wait(350);
          const after = rows().map((row) => row.dataset.id);
          out.reordered = before[0] !== after[0] && after[0] === before[1];
        } else {
          out.reordered = 'skipped: fewer than two tracks';
        }

        rows()[0].querySelector('[data-act="unfollow"]').click();
        await wait(300);
        out.playlistTracksAfterRemove = rows().length;

        // Queue: remove a track, then add it back from the library.
        tab('queue');
        await wait(250);
        out.queueBefore = rows().length;
        rows()[0].querySelector('[data-act="dequeue"]').click();
        await wait(250);
        out.queueAfterRemove = rows().length;
        tab('library');
        await wait(200);
        rows()[0].querySelector('[data-act="queue"]').click();
        await wait(300);
        out.queueCount = document.getElementById('countQueue').textContent;

        await wait(500);
        const stored = await window.cozy.loadLibrary();
        const lists = stored.playlists || [];
        out.storedPlaylists = lists.length;
        out.storedName = lists[0] ? lists[0].name : '';
        out.storedTrackIds = lists[0] ? lists[0].trackIds.length : 0;
        return out;
      })() `,
      true
    );

    // Playlist view screenshot (header, rows, selection bar) for a visual check.
    await evaluate(`document.querySelector('.tab[data-tab="playlists"]').click()`);
    await sleep(300);
    await evaluate(`(() => { const row = document.querySelector('#list .pl-row'); if (row) row.click(); })()`);
    await sleep(350);
    const playlistShot = await send('Page.captureScreenshot', { format: 'png' });
    const playlistShotPath = path.join(__dirname, '..', 'smoke-playlists.png');
    fs.writeFileSync(playlistShotPath, Buffer.from(playlistShot.data, 'base64'));
    results.playlistShot = playlistShotPath;

    // Selection bar screenshot (library, two rows selected).
    await evaluate(`document.querySelector('.tab[data-tab="library"]').click()`);
    await sleep(250);
    await evaluate(
      `(() => {
        const select = (index) => {
          const rows = Array.from(document.querySelectorAll('#list .row[data-id]'));
          if (rows[index]) rows[index].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
        };
        select(0);
      })()`
    );
    await sleep(200);
    await evaluate(
      `(() => {
        const rows = Array.from(document.querySelectorAll('#list .row[data-id]'));
        if (rows[1]) rows[1].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      })()`
    );
    await sleep(350);
    const selectionShot = await send('Page.captureScreenshot', { format: 'png' });
    const selectionShotPath = path.join(__dirname, '..', 'smoke-selection.png');
    fs.writeFileSync(selectionShotPath, Buffer.from(selectionShot.data, 'base64'));
    results.selectionShot = selectionShotPath;

    // --- background phase: encode a real clip, add it, play it ---
    const bgDirectory = path.join(process.env.APPDATA || os.homedir(), 'COZY PLAYER', 'backgrounds');
    fs.mkdirSync(bgDirectory, { recursive: true });
    const clipPath = path.join(bgDirectory, 'smoke-clip.webm');

    const clip = await evaluate(
      `(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 480;
        canvas.height = 270;
        const ctx = canvas.getContext('2d');
        const stream = canvas.captureStream(24);
        const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
        const chunks = [];
        recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
        const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
        recorder.start();
        const start = performance.now();
        // setInterval rather than requestAnimationFrame: rAF stops when the
        // window is occluded, which would hang this fixture.
        await new Promise((resolve) => {
          const timer = setInterval(() => {
            const p = (performance.now() - start) / 1000;
            ctx.fillStyle = '#12061f';
            ctx.fillRect(0, 0, 480, 270);
            ctx.fillStyle = '#a855f7';
            ctx.beginPath();
            ctx.arc(240 + Math.sin(p * 3) * 120, 135, 52, 0, Math.PI * 2);
            ctx.fill();
            if (p >= 2) {
              clearInterval(timer);
              resolve();
            }
          }, 40);
        });
        recorder.stop();
        await stopped;
        const buffer = await new Blob(chunks, { type: 'video/webm' }).arrayBuffer();
        const bytes = new Uint8Array(buffer);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
        return { base64: btoa(binary), size: bytes.length };
      })()`,
      true
    );
    fs.writeFileSync(clipPath, Buffer.from(clip.base64, 'base64'));
    results.clip = { size: clip.size, path: clipPath };

    results.background = await evaluate(
      `(async () => {
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        document.getElementById('btnSettings').click();
        await wait(900);
        const tiles = () => Array.from(document.querySelectorAll('#bgTiles .bg-tile'));
        const videoTile = tiles().find((tile) => tile.dataset.mode === 'video');
        const builtinTiles = tiles().filter((tile) => tile.dataset.mode === 'builtin');
        const initial = { tileCount: tiles().length, hasVideoTile: !!videoTile };

        if (videoTile) {
          videoTile.click();
          await wait(1800);
        }

        const video = document.getElementById('bgVideo');
        const layer = document.getElementById('bgLayer');
        const videoState = {
          visible: layer.classList.contains('is-visible'),
          hasSrc: (video.getAttribute('src') || '').indexOf('cozy-media') !== -1,
          readyState: video.readyState,
          paused: video.paused,
          loop: video.loop,
          muted: video.muted,
          duration: Math.round(video.duration || 0),
          currentTime: Number((video.currentTime || 0).toFixed(2))
        };

        builtinTiles[0].click();
        await wait(500);
        const builtins = document.getElementById('bgBuiltins');
        const blob = builtins.querySelector('.blob');
        const builtinState = {
          variant: builtins.className,
          elements: builtins.children.length,
          animated: blob ? getComputedStyle(blob).animationName !== 'none' : false,
          videoHidden: video.style.display === 'none'
        };

        const dim = document.getElementById('bgDim');
        const blur = document.getElementById('bgBlur');
        dim.value = '70';
        dim.dispatchEvent(new Event('input', { bubbles: true }));
        blur.value = '18';
        blur.dispatchEvent(new Event('input', { bubbles: true }));
        const root = getComputedStyle(document.documentElement);
        const filterState = {
          dimVar: root.getPropertyValue('--bg-dim').trim(),
          blurVar: root.getPropertyValue('--bg-blur').trim(),
          layerBlurred: layer.classList.contains('has-blur'),
          dimLabel: document.getElementById('dimValue').textContent
        };

        return { initial, videoState, builtinState, filterState };
      })()`,
      true
    );

    await sleep(1000);
    await send('Page.reload', { ignoreCache: false });
    await sleep(2600);

    results.backgroundPersist = await evaluate(`(() => ({
      hasBg: document.getElementById('app').classList.contains('has-bg'),
      builtins: document.getElementById('bgBuiltins').className,
      dimVar: getComputedStyle(document.documentElement).getPropertyValue('--bg-dim').trim(),
      blurVar: getComputedStyle(document.documentElement).getPropertyValue('--bg-blur').trim(),
      popHidden: document.getElementById('settingsPop').hidden
    }))()`);

    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
    results.screenshot = shotPath;

    // Clean up: reset the background and library so the app starts fresh.
    results.cleanup = await evaluate(
      `(async () => {
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        document.getElementById('btnSettings').click();
        await wait(600);
        const noneTile = document.querySelector('#bgTiles .bg-tile[data-mode="none"]');
        if (noneTile) noneTile.click();
        const dim = document.getElementById('bgDim');
        dim.value = '45';
        dim.dispatchEvent(new Event('input', { bubbles: true }));
        const blur = document.getElementById('bgBlur');
        blur.value = '0';
        blur.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(700);
        document.getElementById('btnPopClose').click();
        await window.cozy.clearLibrary();
        return { mode: noneTile ? 'none' : 'missing' };
      })()`,
      true
    );
    try {
      fs.unlinkSync(clipPath);
    } catch (_error) {
      /* ignore */
    }
    results.consoleErrors = consoleErrors;
  } finally {
    try {
      if (evaluateApi) await evaluateApi('window.cozy.clearLibrary()');
    } catch (_error) {
      /* ignore cleanup failure */
    }
    try {
      if (ws) ws.close();
    } catch (_error) {
      /* ignore */
    }
    child.kill();
    await sleep(800);
    try {
      fs.unlinkSync(wavPath);
    } catch (_error) {
      /* ignore */
    }
    try {
      fs.unlinkSync(wavTwoPath);
    } catch (_error) {
      /* ignore */
    }
    try {
      fs.unlinkSync(path.join(os.tmpdir(), 'cozy-smoke-live-match.wav'));
    } catch (_error) {
      /* ignore */
    }
    if (stderr.length) {
      const noise = stderr.join('').split('\n').filter((line) => line && !/DevTools listening|debuggerExtensionAPI/.test(line));
      if (noise.length) results.appStderr = noise.slice(0, 10);
    }
  }

  console.log('\n=== RESULT ===');
  console.log(JSON.stringify(results, null, 2));
}

main()
  .catch((error) => {
    results.fatal = error.message;
    process.exitCode = 1;
  })
  .finally(() => {
    console.log('\n=== RESULT ===');
    console.log(JSON.stringify(results, null, 2));
  });
