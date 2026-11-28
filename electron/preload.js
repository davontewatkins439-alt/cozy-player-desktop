'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('cozy', {
  platform: process.platform,
  mediaUrl: (filePath) => 'cozy-media://local/?path=' + encodeURIComponent(filePath),

  loadLibrary: () => ipcRenderer.invoke('library:load'),
  addFiles: () => ipcRenderer.invoke('library:add-files'),
  addFolder: () => ipcRenderer.invoke('library:add-folder'),
  addPaths: (paths) => ipcRenderer.invoke('library:add-paths', paths),
  removeTrack: (id) => ipcRenderer.invoke('library:remove', id),
  clearLibrary: () => ipcRenderer.invoke('library:clear'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  savePlayback: (state) => ipcRenderer.invoke('player:save-state', state),
  savePlaylists: (playlists) => ipcRenderer.invoke('playlists:save', playlists),
  revealFile: (filePath) => ipcRenderer.invoke('shell:reveal', filePath),
  listBackgrounds: () => ipcRenderer.invoke('backgrounds:list'),
  addBackground: () => ipcRenderer.invoke('backgrounds:add'),
  removeBackground: (filePath) => ipcRenderer.invoke('backgrounds:remove', filePath),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch (_error) {
      return null;
    }
  },

  appVersion: () => ipcRenderer.invoke('app:version'),

  updates: {
    status: () => ipcRenderer.invoke('update:status'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    onStatus: (callback) => subscribe('update:status', callback)
  },

  onTrackAdded: (callback) => subscribe('library:added', callback),
  onProgress: (callback) => subscribe('library:progress', callback),

  spotify: {
    status: () => ipcRenderer.invoke('spotify:status'),
    connect: (clientId) => ipcRenderer.invoke('spotify:connect', clientId),
    cancelConnect: () => ipcRenderer.invoke('spotify:cancel-connect'),
    disconnect: () => ipcRenderer.invoke('spotify:disconnect'),
    playlists: () => ipcRenderer.invoke('spotify:playlists'),
    playlistTracks: (id) => ipcRenderer.invoke('spotify:playlist-tracks', id),
    importLink: (link) => ipcRenderer.invoke('spotify:import-link', link),
    importLinks: (text) => ipcRenderer.invoke('spotify:import-links', text),
    links: () => ipcRenderer.invoke('spotify:links'),
    removeLink: (uri) => ipcRenderer.invoke('spotify:remove-link', uri),
    openTrack: (payload) => ipcRenderer.invoke('spotify:open-track', payload),
    openDashboard: () => ipcRenderer.invoke('spotify:open-dashboard')
  },

  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    onMaximizeChange: (callback) => subscribe('window:maximized', callback)
  }
});
