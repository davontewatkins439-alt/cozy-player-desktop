'use strict';

// Update check against the project's GitHub releases (electron-updater reads
// latest.yml from the newest release). Downloading is always user-initiated:
// the app only tells the renderer what is available and waits to be told to
// download or to restart.

const { app } = require('electron');
const { autoUpdater } = require('electron-updater');

const FIRST_CHECK_DELAY = 12 * 1000;
const CHECK_EVERY = 4 * 60 * 60 * 1000;

const state = {
  status: 'idle',
  current: app.getVersion(),
  latest: null,
  percent: 0,
  message: ''
};

let publish = () => {};
let firstTimer = null;
let repeatTimer = null;

function snapshot() {
  return { ...state, current: app.getVersion() };
}

function emit(patch) {
  Object.assign(state, patch);
  try {
    publish(snapshot());
  } catch (_error) {
    /* a renderer that went away must not break the updater */
  }
  return snapshot();
}

function readableError(error) {
  const text = String((error && error.message) || error || 'Unknown error');
  if (/net::|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN/i.test(text)) {
    return 'Could not reach GitHub. Check your connection and try again.';
  }
  return text;
}

function init(handler) {
  publish = typeof handler === 'function' ? handler : () => {};

  if (!app.isPackaged) {
    // A dev build has no app-update.yml and would only throw.
    emit({ status: 'disabled', message: 'Updates are off in development builds.' });
    return snapshot();
  }

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.autoRunAppAfterInstall = true;

  autoUpdater.on('checking-for-update', () => emit({ status: 'checking', message: '' }));
  autoUpdater.on('update-available', (info) => emit({ status: 'available', latest: info && info.version ? info.version : null }));
  autoUpdater.on('update-not-available', () => emit({ status: 'current', latest: null, percent: 0 }));
  autoUpdater.on('download-progress', (progress) =>
    emit({ status: 'downloading', percent: Math.round((progress && progress.percent) || 0) })
  );
  autoUpdater.on('update-downloaded', (info) =>
    emit({ status: 'ready', latest: (info && info.version) || state.latest, percent: 100 })
  );
  autoUpdater.on('error', (error) => emit({ status: 'error', message: readableError(error) }));

  firstTimer = setTimeout(() => {
    check();
  }, FIRST_CHECK_DELAY);
  if (typeof firstTimer.unref === 'function') firstTimer.unref();

  repeatTimer = setInterval(() => {
    check();
  }, CHECK_EVERY);
  if (typeof repeatTimer.unref === 'function') repeatTimer.unref();

  return snapshot();
}

async function check() {
  if (!app.isPackaged) return snapshot();
  if (state.status === 'downloading') return snapshot();
  try {
    await autoUpdater.checkForUpdates();
  } catch (error) {
    emit({ status: 'error', message: readableError(error) });
  }
  return snapshot();
}

async function download() {
  if (!app.isPackaged) return snapshot();
  if (state.status === 'downloading' || state.status === 'ready') return snapshot();
  emit({ status: 'downloading', percent: 0 });
  try {
    await autoUpdater.downloadUpdate();
  } catch (error) {
    emit({ status: 'error', message: readableError(error) });
  }
  return snapshot();
}

function install() {
  if (!app.isPackaged) return { installing: false, reason: 'development build' };
  try {
    // Silent, because the NSIS installer is assisted and an interactive run
    // would stop at its wizard. isForceRunAfter starts the new version again.
    // Called synchronously so a refusal surfaces here instead of vanishing.
    autoUpdater.quitAndInstall(true, true);
  } catch (error) {
    const message = readableError(error);
    emit({ status: 'error', message });
    return { installing: false, reason: message };
  }
  return { installing: true };
}

module.exports = { init, check, download, install, snapshot };
