'use strict';

// Temporary updater check (deleted after use). Launches the installed build,
// asks it to check for updates, reports the updater state and screenshots the
// in-app prompt if one appears.
//   MODE=check    run one check and report
//   MODE=download click Download and report the resulting state (`ready`)
//   MODE=install  click Restart now (the app quits and installs)

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const PORT = 9337;
const mode = process.env.MODE || 'check';
const binary =
  process.env.COZY_APP_BINARY ||
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'COZY PLAYER', 'COZY PLAYER.exe');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForTargets(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const targets = await response.json();
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch (_error) {
      /* not up yet */
    }
    await sleep(400);
  }
  throw new Error('DevTools target never appeared');
}

async function main() {
  const child = spawn(binary, [`--remote-debugging-port=${PORT}`], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stderr.on('data', () => {});
  child.stdout.on('data', () => {});

  let ws;
  try {
    const target = await waitForTargets(30000);
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('CDP socket failed'));
    });

    let id = 0;
    const pending = new Map();
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        const entry = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
        else entry.resolve(message.result);
      }
    };
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const messageId = ++id;
        const timer = setTimeout(() => reject(new Error('CDP timeout ' + method)), 60000);
        pending.set(messageId, {
          resolve: (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          }
        });
        ws.send(JSON.stringify({ id: messageId, method, params }));
      });
    const evaluate = async (expression) => {
      const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (response.exceptionDetails) {
        throw new Error('Renderer exception: ' + (response.exceptionDetails.exception?.description || response.exceptionDetails.text));
      }
      return response.result.value;
    };

    await send('Runtime.enable');
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(2500);

    const version = await evaluate('window.cozy.appVersion()');
    const statusAtBoot = await evaluate('window.cozy.updates.status()');

    let state = statusAtBoot;
    if (mode === 'check') {
      state = await evaluate('window.cozy.updates.check()');
    } else if (mode === 'download') {
      await evaluate('window.cozy.updates.check()');
      await sleep(2500);
      await evaluate('document.getElementById("btnUpdateAction") && document.getElementById("btnUpdateAction").click(); true');
      for (let i = 0; i < 60; i += 1) {
        await sleep(2000);
        state = await evaluate('window.cozy.updates.status()');
        if (state.status === 'ready' || state.status === 'error') break;
      }
    } else if (mode === 'full' || mode === 'install') {
      // A restart only makes sense for an update downloaded in this session.
      await evaluate('window.cozy.updates.check()');
      await sleep(2500);
      await evaluate('document.getElementById("btnUpdateAction").click(); true');
      for (let i = 0; i < 60; i += 1) {
        await sleep(2000);
        state = await evaluate('window.cozy.updates.status()');
        if (state.status === 'ready' || state.status === 'error') break;
      }
      if (state.status !== 'ready') {
        console.log(JSON.stringify({ mode, version, state, note: 'never became ready' }, null, 2));
        return;
      }
      await sleep(800);
      await evaluate('document.getElementById("btnUpdateAction").click(); true');
      console.log(JSON.stringify({ mode, version, state, clicked: 'Restart now' }));
      await sleep(12000);
      return;
    }

    await sleep(600);
    const banner = await evaluate(`(() => {
      const bar = document.getElementById('updateBar');
      if (!bar || bar.hidden) return { visible: false };
      return {
        visible: true,
        kicker: document.getElementById('updateKicker').textContent,
        detail: document.getElementById('updateDetail').textContent,
        action: document.getElementById('btnUpdateAction').hidden ? null : document.getElementById('btnUpdateAction').textContent,
        later: document.getElementById('btnUpdateLater').hidden ? null : document.getElementById('btnUpdateLater').textContent,
        progressShown: !document.getElementById('updateTrack').hidden,
        progressWidth: document.getElementById('updateFill').style.width
      };
    })()`);

    if (banner.visible) {
      const capture = await send('Page.captureScreenshot', { format: 'jpeg', quality: 88 });
      fs.writeFileSync(path.join(root, 'smoke-update-' + mode + '.jpg'), Buffer.from(capture.data, 'base64'));
    }

    console.log(JSON.stringify({ mode, version, statusAtBoot: statusAtBoot.status, state, banner }, null, 2));
  } finally {
    try {
      ws && ws.close();
    } catch (_error) {
      /* ignore */
    }
    child.kill();
  }
}

main().catch((error) => {
  console.error('CHECK FAILED: ' + error.message);
  process.exitCode = 1;
});
