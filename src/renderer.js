'use strict';

const api = window.cozy;

const audio = new Audio();
audio.preload = 'metadata';

const els = {
  app: document.getElementById('app'),
  list: document.getElementById('list'),
  art: document.getElementById('art'),
  artWrap: document.getElementById('artWrap'),
  trackTitle: document.getElementById('trackTitle'),
  trackArtist: document.getElementById('trackArtist'),
  trackAlbum: document.getElementById('trackAlbum'),
  eyebrow: document.getElementById('eyebrowText'),
  seek: document.getElementById('seek'),
  timeCurrent: document.getElementById('timeCurrent'),
  timeTotal: document.getElementById('timeTotal'),
  volume: document.getElementById('volume'),
  btnPlay: document.getElementById('btnPlay'),
  btnPrev: document.getElementById('btnPrev'),
  btnNext: document.getElementById('btnNext'),
  btnShuffle: document.getElementById('btnShuffle'),
  btnRepeat: document.getElementById('btnRepeat'),
  repeatBadge: document.getElementById('repeatBadge'),
  btnMute: document.getElementById('btnMute'),
  btnMin: document.getElementById('btnMin'),
  btnMax: document.getElementById('btnMax'),
  btnClose: document.getElementById('btnClose'),
  search: document.getElementById('search'),
  countQueue: document.getElementById('countQueue'),
  countLibrary: document.getElementById('countLibrary'),
  countPlaylists: document.getElementById('countPlaylists'),
  statusChip: document.getElementById('statusChip'),
  statusText: document.getElementById('statusText'),
  footHint: document.getElementById('footHint'),
  dropOverlay: document.getElementById('dropOverlay'),
  toast: document.getElementById('toast')
};

const bg = {
  layer: document.getElementById('bgLayer'),
  video: document.getElementById('bgVideo'),
  builtins: document.getElementById('bgBuiltins'),
  tiles: document.getElementById('bgTiles'),
  pop: document.getElementById('settingsPop'),
  btnSettings: document.getElementById('btnSettings'),
  btnPopClose: document.getElementById('btnPopClose'),
  btnAddVideo: document.getElementById('btnAddVideo'),
  dim: document.getElementById('bgDim'),
  blur: document.getElementById('bgBlur'),
  dimValue: document.getElementById('dimValue'),
  blurValue: document.getElementById('blurValue')
};

const state = {
  tracks: [],
  queue: [],
  currentId: null,
  shuffle: false,
  repeat: 'off',
  tab: 'queue',
  search: '',
  playlists: [],
  playlistId: null,
  plDraft: false,
  renaming: false,
  selection: new Set(),
  selAnchor: null,
  dragIds: null,
  dragFrom: null,
  pendingAdd: [],
  volume: 0.8,
  adding: 0,
  scrubbing: false,
  background: { mode: 'none', builtinId: 'flow', videoPath: null, dim: 0.45, blur: 0 },
  videos: [],
  spotify: {
    status: {
      clientId: '',
      connected: false,
      user: null,
      product: null,
      redirectUri: 'http://127.0.0.1:8899/callback'
    },
    loading: false,
    loadingText: '',
    error: '',
    editing: false,
    view: 'playlists',
    playlists: [],
    playlist: null,
    tracks: [],
    lastLink: ''
  }
};

let trackMap = new Map();
let saveSettingsTimer = null;
let savePlaybackTimer = null;
let savePlaylistsTimer = null;
let playlistSignature = '';
let toastTimer = null;
let lastVolume = 0.8;

/* --------------------------------------------------------------- helpers */

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  if (mins >= 60) {
    const hours = Math.floor(mins / 60);
    return hours + ':' + String(mins % 60).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
  }
  return mins + ':' + String(secs).padStart(2, '0');
}

function cover(candidate, className) {
  if (candidate && candidate.coverPath) {
    return `<img class="${className}" src="${api.mediaUrl(candidate.coverPath)}" alt="" draggable="false" />`;
  }
  const letter = (candidate && candidate.title ? candidate.title : '?').trim().charAt(0).toUpperCase();
  return `<div class="${className} cover-text">${esc(letter)}</div>`;
}

function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 3200);
}

function currentTrack() {
  return state.currentId ? trackMap.get(state.currentId) || null : null;
}

function setFill(slider, percent) {
  slider.style.setProperty('--fill', Math.max(0, Math.min(100, percent)) + '%');
}

/* ----------------------------------------------------------------- render */

function renderNowPlaying() {
  const track = currentTrack();
  els.app.classList.toggle('is-playing', !audio.paused && !!track);
  els.artWrap.classList.toggle('is-playing', !audio.paused && !!track);

  if (!track) {
    els.trackTitle.textContent = 'Nothing playing yet';
    els.trackArtist.textContent = 'Add your music to begin';
    els.trackAlbum.textContent = 'COZY PLAYER · your library, your night';
    els.eyebrow.textContent = 'NOW PLAYING';
    els.art.classList.add('is-empty');
    els.art.removeAttribute('src');
    return;
  }

  els.eyebrow.textContent = audio.paused ? 'PAUSED' : 'NOW PLAYING';
  els.trackTitle.textContent = track.title;
  els.trackArtist.textContent = track.artist;
  const albumLine = [track.album, track.year || null].filter(Boolean).join(' · ');
  els.trackAlbum.textContent = albumLine || 'Unknown album';

  if (track.coverPath) {
    const url = api.mediaUrl(track.coverPath);
    if (els.art.getAttribute('src') !== url) els.art.setAttribute('src', url);
    els.art.classList.remove('is-empty');
  } else {
    els.art.classList.add('is-empty');
    els.art.removeAttribute('src');
  }
}

function visibleTracks() {
  if (state.tab === 'queue') {
    return state.queue.map((id) => trackMap.get(id)).filter(Boolean);
  }
  if (state.tab === 'playlists' && !state.playlistId) {
    return [];
  }
  if (state.tab === 'playlists' && state.playlistId) {
    let list = playlistTracks(state.playlistId);
    const query = state.search.trim().toLowerCase();
    if (query) {
      list = list.filter((track) =>
        (track.title + ' ' + track.artist + ' ' + track.album).toLowerCase().includes(query)
      );
    }
    return list;
  }
  const query = state.search.trim().toLowerCase();
  let list = state.tracks.slice().sort((a, b) => a.title.localeCompare(b.title));
  if (query) {
    list = list.filter((track) => {
      const haystack = (track.title + ' ' + track.artist + ' ' + track.album).toLowerCase();
      return haystack.includes(query);
    });
  }
  return list;
}

function emptyMarkup() {
  if (state.tab === 'library' && state.tracks.length && state.search) {
    return `<li class="empty"><strong>No matches</strong>Nothing in your library matches “${esc(state.search)}”.</li>`;
  }
  if (state.tab === 'playlists') {
    if (state.search) {
      return `<li class="empty"><strong>No matches</strong>No track in this playlist matches “${esc(state.search)}”.</li>`;
    }
    return `<li class="empty">
      <svg viewBox="0 0 24 24"><path d="M9 18V6l11-2v12" /><circle cx="6.5" cy="18" r="2.6" /><circle cx="17.5" cy="16" r="2.6" /></svg>
      <strong>This playlist is empty</strong>
      Select songs in your library, then add them here — or drag them in once they are listed.
    </li>`;
  }
  if (state.tab === 'library') {
    return `<li class="empty">
      <svg viewBox="0 0 24 24"><path d="M9 18V6l11-2v12" /><circle cx="6.5" cy="18" r="2.6" /><circle cx="17.5" cy="16" r="2.6" /></svg>
      <strong>Your library is empty</strong>
      Add audio files or scan a folder to fill it up.
      <button class="empty-btn" data-empty="add">Add music</button>
    </li>`;
  }
  return `<li class="empty">
    <svg viewBox="0 0 24 24"><path d="M9 18V6l11-2v12" /><circle cx="6.5" cy="18" r="2.6" /><circle cx="17.5" cy="16" r="2.6" /></svg>
    <strong>The queue is waiting</strong>
    Drop a song in and let the neon glow take over.
    <button class="empty-btn" data-empty="add">Add music</button>
  </li>`;
}

function applyPanelChrome() {
  const onSpotify = state.tab === 'spotify';
  els.list.hidden = onSpotify;
  if (sp.view) sp.view.hidden = !onSpotify;
  const tools = document.querySelector('.panel-tools');
  const search = document.querySelector('.search-wrap');
  const foot = document.getElementById('panelFoot');
  if (tools) tools.hidden = onSpotify;
  if (search) search.hidden = onSpotify;
  if (foot) foot.hidden = onSpotify;
}

/* ------------------------------------------------- playlists and selection */

function playlistById(id) {
  return state.playlists.find((item) => item.id === id) || null;
}

function playlistTracks(id) {
  const list = playlistById(id);
  if (!list) return [];
  return list.trackIds.map((trackId) => trackMap.get(trackId)).filter(Boolean);
}

function totalDuration(tracks) {
  return tracks.reduce((sum, track) => sum + (Number.isFinite(track.duration) ? track.duration : 0), 0);
}

function sanitizePlaylists(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const playlists = [];
  for (const item of raw) {
    if (!item || typeof item.id !== 'string' || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 80) : 'Playlist';
    const trackIds = Array.isArray(item.trackIds)
      ? item.trackIds.filter((id) => typeof id === 'string' && trackMap.has(id))
      : [];
    playlists.push({ id: item.id, name, trackIds });
  }
  return playlists;
}

function persistPlaylists() {
  clearTimeout(savePlaylistsTimer);
  savePlaylistsTimer = setTimeout(() => {
    api.savePlaylists(state.playlists);
  }, 300);
}

function newPlaylistId() {
  return 'pl-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

function createPlaylist(name) {
  const clean = String(name || '').trim().slice(0, 80);
  if (!clean) {
    toast('Give the playlist a name first');
    return null;
  }
  const list = { id: newPlaylistId(), name: clean, trackIds: [] };
  state.playlists.push(list);
  state.plDraft = false;

  const pending = state.pendingAdd;
  state.pendingAdd = [];
  if (pending && pending.length) {
    for (const trackId of pending) {
      if (trackMap.has(trackId) && !list.trackIds.includes(trackId)) list.trackIds.push(trackId);
    }
    state.selection.clear();
  }

  persistPlaylists();
  renderList();
  toast('Created “' + clean + '”');
  return list;
}

function renamePlaylist(id, name) {
  const list = playlistById(id);
  const clean = String(name || '').trim().slice(0, 80);
  if (!list || !clean) return;
  list.name = clean;
  state.renaming = false;
  persistPlaylists();
  renderList();
  toast('Renamed to “' + clean + '”');
}

function deletePlaylist(id) {
  const list = playlistById(id);
  if (!list) return;
  const ok = window.confirm('Delete “' + list.name + '”?\n\nYour audio files stay in your library.');
  if (!ok) return;
  state.playlists = state.playlists.filter((item) => item.id !== id);
  if (state.playlistId === id) state.playlistId = null;
  persistPlaylists();
  renderList();
  toast('Playlist deleted');
}

function addToPlaylist(id, trackIds) {
  const list = playlistById(id);
  if (!list || !trackIds || !trackIds.length) return;
  let added = 0;
  for (const trackId of trackIds) {
    if (!trackMap.has(trackId) || list.trackIds.includes(trackId)) continue;
    list.trackIds.push(trackId);
    added += 1;
  }
  if (!added) {
    toast('Already in “' + list.name + '”');
    return;
  }
  persistPlaylists();
  renderList();
  toast('Added ' + added + (added === 1 ? ' track' : ' tracks') + ' to “' + list.name + '”');
}

function removeFromPlaylist(playlistId, trackId) {
  const list = playlistById(playlistId);
  if (!list) return;
  list.trackIds = list.trackIds.filter((id) => id !== trackId);
  persistPlaylists();
  renderList();
}

function addToQueue(trackIds) {
  const added = (trackIds || []).filter((id) => trackMap.has(id) && !state.queue.includes(id));
  if (!added.length) {
    toast('Already in the queue');
    return;
  }
  state.queue.push(...added);
  persistPlayback();
  renderList();
  toast('Added ' + added.length + (added.length === 1 ? ' track' : ' tracks') + ' to the queue');
}

function removeFromQueue(trackId) {
  state.queue = state.queue.filter((id) => id !== trackId);
  persistPlayback();
  renderList();
}

function playPlaylist(id) {
  const tracks = playlistTracks(id);
  if (!tracks.length) {
    toast('This playlist is empty');
    return;
  }
  state.queue = tracks.map((track) => track.id);
  persistPlayback();
  playById(state.queue[0]);
  renderList();
}

function selectedIdsInView() {
  return visibleTracks()
    .map((track) => track.id)
    .filter((id) => state.selection.has(id));
}

function clearSelection() {
  if (!state.selection.size) return;
  state.selection.clear();
  state.selAnchor = null;
  renderList();
}

function toggleSelection(id) {
  if (state.selection.has(id)) state.selection.delete(id);
  else state.selection.add(id);
  state.selAnchor = id;
  renderList();
}

function selectRange(id) {
  const ids = visibleTracks().map((track) => track.id);
  const to = ids.indexOf(id);
  if (to === -1) return;
  const rawFrom = state.selAnchor ? ids.indexOf(state.selAnchor) : to;
  const from = rawFrom === -1 ? to : rawFrom;
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  for (let index = start; index <= end; index += 1) state.selection.add(ids[index]);
  state.selAnchor = id;
  renderList();
}

// Moves the dragged ids in front of (or behind) a target id, keeping the rest put.
function moveIds(list, ids, targetId, placeAfter) {
  const moving = ids.filter((id) => list.includes(id));
  const incoming = ids.filter((id) => !list.includes(id) && trackMap.has(id));
  if (!moving.length && !incoming.length) return list;
  const rest = list.filter((id) => !moving.includes(id));
  let index = targetId ? rest.indexOf(targetId) : -1;
  if (index === -1) index = rest.length;
  else if (placeAfter) index += 1;
  return rest.slice(0, index).concat(moving, incoming, rest.slice(index));
}

function trackRowMarkup(track) {
  const isCurrent = track.id === state.currentId;
  const selected = state.selection.has(track.id);
  const mode = state.tab === 'queue' ? 'queue' : state.tab === 'playlists' ? 'playlist' : 'library';
  const removeAct = mode === 'queue' ? 'dequeue' : mode === 'playlist' ? 'unfollow' : 'remove';
  const removeTitle =
    mode === 'queue'
      ? 'Remove from queue'
      : mode === 'playlist'
        ? 'Remove from this playlist'
        : 'Remove from COZY PLAYER';
  const showQueue = mode !== 'queue';
  const draggable = mode !== 'library';
  return `<li class="row${isCurrent ? ' is-current' : ''}${selected ? ' is-selected' : ''}${showQueue ? ' has-add' : ''}" data-id="${esc(track.id)}" draggable="${draggable}">
    ${cover(track, 'row-art')}
    <div class="row-meta">
      <span class="row-title">${esc(track.title)}</span>
      <span class="row-sub">${esc(track.artist)}${track.album && track.album !== 'Unknown album' ? ' · ' + esc(track.album) : ''}</span>
    </div>
    <span class="row-dur">${formatTime(track.duration)}</span>
    ${showQueue ? `<button class="row-btn row-add" data-act="queue" title="Add to queue" aria-label="Add to queue"><svg viewBox="0 0 12 12"><path d="M6 2.5v7M2.5 6h7" /></svg></button>` : ''}
    <button class="row-btn" data-act="${removeAct}" title="${removeTitle}" aria-label="${removeTitle}">
      <svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" /></svg>
    </button>
  </li>`;
}

function playlistRowMarkup(list) {
  const tracks = playlistTracks(list.id);
  return `<li class="row pl-row" data-playlist="${esc(list.id)}" draggable="false">
    <div class="row-art cover-text pl-icon">${esc(list.name.charAt(0).toUpperCase())}</div>
    <div class="row-meta">
      <span class="row-title">${esc(list.name)}</span>
      <span class="row-sub">${tracks.length ? tracks.length + (tracks.length === 1 ? ' track' : ' tracks') + ' · ' + formatTime(totalDuration(tracks)) : 'Empty playlist'}</span>
    </div>
    <span class="row-dur"></span>
    <button class="row-btn" data-act="rename-playlist" title="Rename playlist" aria-label="Rename playlist">
      <svg viewBox="0 0 12 12"><path d="M8 1.8l2.2 2.2-6 6H2V8z" /></svg>
    </button>
    <button class="row-btn" data-act="delete-playlist" title="Delete playlist" aria-label="Delete playlist">
      <svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" /></svg>
    </button>
  </li>`;
}

function playlistDraftMarkup() {
  return `<li class="pl-draft">
    <input id="plNameInput" class="pl-name-input" placeholder="Playlist name" maxlength="60" spellcheck="false" autocomplete="off" />
    <button class="pl-chip" data-act="create-playlist">Create</button>
    <button class="pl-chip pl-chip-ghost" data-act="cancel-playlist">Cancel</button>
  </li>`;
}

function playlistHeaderMarkup(list) {
  const tracks = playlistTracks(list.id);
  const renaming = state.renaming;
  return `<li class="pl-head">
    <div class="pl-head-top">
      <button class="pl-back" data-act="back-playlists">‹ Playlists</button>
      ${
        renaming
          ? `<input id="plRenameInput" class="pl-name-input" value="${esc(list.name)}" maxlength="60" spellcheck="false" />`
          : `<span class="pl-title">${esc(list.name)}</span>`
      }
    </div>
    <div class="pl-head-meta">
      <span class="pl-sub">${tracks.length} ${tracks.length === 1 ? 'track' : 'tracks'} · ${formatTime(totalDuration(tracks))}</span>
      ${
        renaming
          ? '<button class="pl-chip" data-act="save-rename">Save</button><button class="pl-chip pl-chip-ghost" data-act="cancel-rename">Cancel</button>'
          : '<button class="pl-chip" data-act="play-playlist">Play all</button><button class="pl-chip pl-chip-ghost" data-act="rename-playlist">Rename</button><button class="pl-chip pl-chip-ghost pl-danger" data-act="delete-playlist">Delete</button>'
      }
    </div>
  </li>`;
}

function renderPlaylistIndex() {
  const query = state.search.trim().toLowerCase();
  const lists = state.playlists.filter((list) => !query || list.name.toLowerCase().includes(query));

  let html = state.plDraft
    ? playlistDraftMarkup()
    : `<li class="pl-new-row"><button class="pl-new" data-act="new-playlist">
        <svg viewBox="0 0 12 12"><path d="M6 2.5v7M2.5 6h7" /></svg>New playlist
      </button></li>`;

  if (!lists.length) {
    html += query
      ? `<li class="empty"><strong>No matches</strong>No playlist is called “${esc(state.search)}”.</li>`
      : `<li class="empty">
          <svg viewBox="0 0 24 24"><path d="M9 18V6l11-2v12" /><circle cx="6.5" cy="18" r="2.6" /><circle cx="17.5" cy="16" r="2.6" /></svg>
          <strong>No playlists yet</strong>
          Make one, then add songs from your library with Ctrl+click.
        </li>`;
  } else {
    html += lists.map(playlistRowMarkup).join('');
  }

  setListHtml(html);
  if (state.plDraft) {
    const input = document.getElementById('plNameInput');
    if (input) input.focus();
  }
}

// Rebuilding rows must not move the list under the pointer.
function setListHtml(html) {
  const scrollTop = els.list.scrollTop;
  els.list.innerHTML = html;
  els.list.scrollTop = scrollTop;
}

function renderSelectionBar() {
  const bar = document.getElementById('selBar');
  if (!bar) return;
  const count = state.selection.size;
  const show = count > 0 && state.tab !== 'spotify';
  bar.hidden = !show;
  if (!show) return;

  document.getElementById('selCount').textContent = count + ' selected';
  const select = document.getElementById('selPlaylist');
  const signature = state.playlists.map((list) => list.id + ':' + list.name).join('|');
  if (signature !== playlistSignature) {
    playlistSignature = signature;
    const previous = select.value;
    select.innerHTML =
      '<option value="">Add to playlist…</option>' +
      state.playlists.map((list) => `<option value="${esc(list.id)}">${esc(list.name)}</option>`).join('') +
      '<option value="__new">New playlist…</option>';
    if (previous && state.playlists.some((list) => list.id === previous)) select.value = previous;
  }
}

function updatePanelTools() {
  const onPlaylists = state.tab === 'playlists';
  const toggle = (id, hidden) => {
    const el = document.getElementById(id);
    if (el) el.hidden = hidden;
  };
  toggle('btnAddFiles', onPlaylists);
  toggle('btnAddFolder', onPlaylists);
  toggle('btnClear', onPlaylists);
  toggle('btnNewPlaylist', !onPlaylists);
}

function setTab(tab) {
  state.tab = tab;
  state.playlistId = null;
  state.plDraft = false;
  state.renaming = false;
  state.selection.clear();
  state.selAnchor = null;
  document.querySelectorAll('.tab').forEach((other) => other.classList.toggle('is-active', other.dataset.tab === tab));
  renderList();
  persistSettings();
  if (tab === 'spotify') {
    renderSpotify();
    if (state.spotify.status.connected && !state.spotify.playlists.length) loadSpotifyPlaylists();
  }
}

function renderList() {
  applyPanelChrome();
  updatePanelTools();
  els.countQueue.textContent = String(state.queue.length);
  els.countLibrary.textContent = String(state.tracks.length);
  els.countPlaylists.textContent = String(state.playlists.length);
  renderSelectionBar();

  if (state.tab === 'spotify') return;

  if (state.tab === 'playlists' && !state.playlistId) {
    renderPlaylistIndex();
    return;
  }

  const tracks = visibleTracks();
  let html = '';

  if (state.tab === 'playlists' && state.playlistId) {
    const list = playlistById(state.playlistId);
    if (list) html += playlistHeaderMarkup(list);
  }

  html += tracks.length ? tracks.map(trackRowMarkup).join('') : emptyMarkup();
  setListHtml(html);

  if (state.renaming) {
    const input = document.getElementById('plRenameInput');
    if (input) {
      input.focus();
      input.select();
    }
  }
}

function renderTransport() {
  els.btnShuffle.classList.toggle('active', state.shuffle);
  els.btnRepeat.classList.toggle('active', state.repeat !== 'off');
  els.repeatBadge.hidden = state.repeat !== 'one';
  els.btnRepeat.title = 'Repeat ' + state.repeat;

  const percent = state.volume * 100;
  els.volume.value = String(Math.round(percent));
  setFill(els.volume, percent);
  els.app.classList.toggle('is-muted', audio.muted || state.volume === 0);
  els.volume.disabled = false;

  if (!state.scrubbing) updateSeekUi();
}

function updateSeekUi() {
  const duration = Number.isFinite(audio.duration) ? audio.duration : (currentTrack()?.duration || 0);
  const position = audio.currentTime || 0;
  const percent = duration > 0 ? (position / duration) * 100 : 0;
  els.seek.value = String(Math.round(percent * 10));
  setFill(els.seek, percent);
  els.timeCurrent.textContent = formatTime(position);
  els.timeTotal.textContent = formatTime(duration);
}

function renderAll() {
  renderNowPlaying();
  renderList();
  renderTransport();
  els.app.classList.toggle('is-playing', !audio.paused && !!currentTrack());
}

/* --------------------------------------------------------------- playback */

function persistPlayback() {
  clearTimeout(savePlaybackTimer);
  savePlaybackTimer = setTimeout(() => {
    api.savePlayback({ queue: state.queue, currentId: state.currentId });
  }, 350);
}

function persistSettings() {
  clearTimeout(saveSettingsTimer);
  saveSettingsTimer = setTimeout(() => {
    api.saveSettings({
      volume: state.volume,
      shuffle: state.shuffle,
      repeat: state.repeat,
      tab: state.tab,
      background: state.background
    });
  }, 400);
}

function updateMediaSession(track) {
  if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
  if (!track) {
    navigator.mediaSession.metadata = null;
    return;
  }
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album,
      artwork: track.coverPath ? [{ src: api.mediaUrl(track.coverPath), sizes: '512x512', type: 'image/jpeg' }] : []
    });
  } catch (_error) {
    /* ignore */
  }
}

function loadTrack(track, autoplay) {
  if (!track) return;
  state.currentId = track.id;
  audio.src = api.mediaUrl(track.path);
  audio.load();
  updateMediaSession(track);
  renderAll();
  persistPlayback();

  if (autoplay) {
    audio.play().catch((error) => toast('Could not play this track: ' + error.message));
  }
}

function playById(id) {
  const track = trackMap.get(id);
  if (!track) return;
  if (!state.queue.includes(id)) {
    state.queue.push(id);
    persistPlayback();
  }
  if (id === state.currentId && audio.src) {
    audio.play().catch(() => {});
    return;
  }
  loadTrack(track, true);
}

function togglePlay() {
  const track = currentTrack();
  if (!track) {
    if (state.queue.length) playById(state.queue[0]);
    else toast('Add some music first');
    return;
  }
  if (audio.paused) audio.play().catch((error) => toast('Playback failed: ' + error.message));
  else audio.pause();
}

function nextTrack(automatic) {
  const queue = state.queue;
  if (!queue.length) return;

  if (automatic && state.repeat === 'one') {
    audio.currentTime = 0;
    audio.play().catch(() => {});
    return;
  }

  const index = queue.indexOf(state.currentId);
  let nextId = null;

  if (state.shuffle && queue.length > 1) {
    const pool = queue.filter((id) => id !== state.currentId);
    nextId = pool[Math.floor(Math.random() * pool.length)];
  } else if (index === -1) {
    nextId = queue[0];
  } else if (index + 1 < queue.length) {
    nextId = queue[index + 1];
  } else if (!automatic || state.repeat === 'all') {
    nextId = queue[0];
  }

  if (!nextId) {
    audio.pause();
    audio.currentTime = 0;
    renderAll();
    return;
  }

  playById(nextId);
}

function previousTrack() {
  if (audio.currentTime > 3) {
    audio.currentTime = 0;
    return;
  }
  const queue = state.queue;
  if (!queue.length) return;
  const index = queue.indexOf(state.currentId);
  let prevId;
  if (state.shuffle && queue.length > 1) {
    const pool = queue.filter((id) => id !== state.currentId);
    prevId = pool[Math.floor(Math.random() * pool.length)];
  } else if (index > 0) {
    prevId = queue[index - 1];
  } else {
    prevId = queue[queue.length - 1];
  }
  playById(prevId);
}

function cycleRepeat() {
  state.repeat = state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off';
  renderTransport();
  persistSettings();
  if (state.repeat === 'one') toast('Repeat this track');
  else if (state.repeat === 'all') toast('Repeat the queue');
  else toast('Repeat off');
}

function toggleShuffle() {
  state.shuffle = !state.shuffle;
  renderTransport();
  persistSettings();
  toast(state.shuffle ? 'Shuffle on' : 'Shuffle off');
}

function setVolume(value) {
  const clamped = Math.max(0, Math.min(1, value));
  state.volume = clamped;
  if (clamped > 0) {
    lastVolume = clamped;
    audio.muted = false;
  }
  audio.volume = clamped;
  renderTransport();
  persistSettings();
}

/* ------------------------------------------------------------------ add */

function mergeTrack(track) {
  if (!track || !track.id) return false;
  if (trackMap.has(track.id)) return false;
  state.tracks.push(track);
  trackMap.set(track.id, track);
  localIndex = null;
  if (!state.queue.includes(track.id)) state.queue.push(track.id);
  return true;
}

function beginAdd() {
  state.adding += 1;
  els.statusChip.hidden = false;
  els.statusText.textContent = 'Reading tags…';
  [document.getElementById('btnAddFiles'), document.getElementById('btnAddFolder'), document.getElementById('btnAddHero'), document.getElementById('btnFolderHero')]
    .forEach((button) => button && (button.disabled = true));
}

function endAdd() {
  state.adding = Math.max(0, state.adding - 1);
  if (state.adding > 0) return;
  els.statusChip.hidden = true;
  [document.getElementById('btnAddFiles'), document.getElementById('btnAddFolder'), document.getElementById('btnAddHero'), document.getElementById('btnFolderHero')]
    .forEach((button) => button && (button.disabled = false));
}

async function afterAdd(result) {
  const added = result && Array.isArray(result.added) ? result.added : [];
  if (added.length) {
    for (const track of added) mergeTrack(track);
    if (!state.currentId) loadTrack(added[0], false);
    renderAll();
    persistPlayback();
    toast(added.length === 1 ? 'Added “' + added[0].title + '”' : 'Added ' + added.length + ' tracks');
  } else if (result && result.found === 0) {
    toast('No playable audio files found');
  }
}

async function addFiles() {
  beginAdd();
  try {
    const result = await api.addFiles();
    await afterAdd(result);
  } catch (error) {
    toast('Could not add files: ' + error.message);
  } finally {
    endAdd();
  }
}

async function addFolder() {
  beginAdd();
  try {
    const result = await api.addFolder();
    await afterAdd(result);
  } catch (error) {
    toast('Could not scan folder: ' + error.message);
  } finally {
    endAdd();
  }
}

async function removeTrack(id) {
  const wasCurrent = state.currentId === id;
  state.tracks = state.tracks.filter((track) => track.id !== id);
  state.queue = state.queue.filter((queued) => queued !== id);
  for (const list of state.playlists) {
    list.trackIds = list.trackIds.filter((trackId) => trackId !== id);
  }
  state.selection.delete(id);
  trackMap.delete(id);
  localIndex = null;

  if (wasCurrent) {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    state.currentId = null;
    updateMediaSession(null);
    if (state.queue.length) loadTrack(trackMap.get(state.queue[0]), false);
  }

  await api.removeTrack(id);
  persistPlaylists();
  renderAll();
  persistPlayback();
  toast('Removed from library');
}

async function clearLibrary() {
  if (!state.tracks.length) return;
  const ok = window.confirm('Clear the COZY PLAYER library?\n\nYour files on disk are not touched.');
  if (!ok) return;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  state.tracks = [];
  state.queue = [];
  state.currentId = null;
  state.playlists = [];
  state.selection.clear();
  trackMap = new Map();
  localIndex = null;
  await api.clearLibrary();
  persistPlaylists();
  renderAll();
  updateMediaSession(null);
  toast('Library cleared');
}

/* ----------------------------------------------------------------- boot */

async function boot() {
  api.onTrackAdded((payload) => {
    if (!payload || !payload.track) return;
    const isNew = mergeTrack(payload.track);
    if (isNew) {
      renderAll();
      if (!audio.src) loadTrack(payload.track, false);
    }
    if (payload.total) els.statusText.textContent = 'Reading tags ' + payload.done + '/' + payload.total;
  });

  api.onProgress((payload) => {
    if (!payload) return;
    if (payload.phase === 'start') {
      els.statusText.textContent = 'Reading 0/' + payload.total;
    } else if (payload.phase === 'progress') {
      els.statusText.textContent = 'Reading ' + payload.done + '/' + payload.total;
    }
  });

  // Wire the audio element before anything can play.
  audio.addEventListener('play', () => {
    els.eyebrow.textContent = 'NOW PLAYING';
    els.app.classList.add('is-playing');
    els.artWrap.classList.add('is-playing');
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
  });
  audio.addEventListener('pause', () => {
    els.eyebrow.textContent = currentTrack() ? 'PAUSED' : 'NOW PLAYING';
    els.app.classList.remove('is-playing');
    els.artWrap.classList.remove('is-playing');
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
  });
  audio.addEventListener('timeupdate', updateSeekUi);
  audio.addEventListener('durationchange', updateSeekUi);
  audio.addEventListener('loadedmetadata', updateSeekUi);
  audio.addEventListener('ended', () => nextTrack(true));
  audio.addEventListener('error', () => {
    const track = currentTrack();
    if (!track) return;
    toast('Skipped “' + track.title + '” — this format could not be played');
    setTimeout(() => nextTrack(true), 900);
  });

  const data = await api.loadLibrary();
  const settings = data.settings || {};

  state.tracks = Array.isArray(data.tracks) ? data.tracks : [];
  trackMap = new Map(state.tracks.map((track) => [track.id, track]));
  state.playlists = sanitizePlaylists(data.playlists);
  state.shuffle = Boolean(settings.shuffle);
  state.repeat = settings.repeat === 'all' || settings.repeat === 'one' ? settings.repeat : 'off';
  state.tab =
    settings.tab === 'library' || settings.tab === 'playlists' ? settings.tab : 'queue';
  state.volume = Number.isFinite(settings.volume) ? Math.max(0, Math.min(1, settings.volume)) : 0.8;
  lastVolume = state.volume || 0.8;

  audio.volume = state.volume;

  try {
    const spotifyStatus = await api.spotify.status();
    if (spotifyStatus && spotifyStatus.ok && spotifyStatus.data) state.spotify.status = spotifyStatus.data;
  } catch (_error) {
    /* Spotify is optional */
  }

  state.background = normalizeBackground(settings.background);
  try {
    state.videos = (await api.listBackgrounds()) || [];
  } catch (_error) {
    state.videos = [];
  }
  if (
    state.background.mode === 'video' &&
    (!state.background.videoPath || !state.videos.some((video) => video.path === state.background.videoPath))
  ) {
    state.background = { ...state.background, mode: 'none', videoPath: null };
  }
  applyBackground();

  const validIds = new Set(state.tracks.map((track) => track.id));
  const savedQueue = Array.isArray(data.queue) ? data.queue.filter((id) => validIds.has(id)) : [];
  state.queue = savedQueue.length ? savedQueue : state.tracks.map((track) => track.id);
  for (const id of state.queue) {
    if (!validIds.has(id)) continue;
  }

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.classList.toggle('is-active', tab.dataset.tab === state.tab);
  });
  if (state.tab === 'spotify') renderSpotify();
  els.footHint.textContent = state.tracks.length
    ? state.tracks.length + ' tracks in library'
    : 'Drop audio files on the window to add them';

  if (data.currentId && trackMap.has(data.currentId)) {
    loadTrack(trackMap.get(data.currentId), false);
  } else if (state.queue.length) {
    loadTrack(trackMap.get(state.queue[0]), false);
  }

  renderAll();
}

/* --------------------------------------------------------------- spotify */

const SP_SPOTIFY_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.4"/><path d="M7.4 9.4c3-.9 6.3-.6 9.1.9"/><path d="M8.1 12.4c2.4-.7 5-.5 7.2.7"/><path d="M8.8 15.3c1.8-.5 3.7-.3 5.3.5"/></svg>';

const sp = {
  view: document.getElementById('spotifyView'),
  content: document.getElementById('spContent')
};

let localIndex = null;

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function localForTrack(track) {
  if (!track) return null;
  if (!localIndex) {
    localIndex = new Map();
    for (const item of state.tracks) {
      const key = normalizeText(item.title);
      if (!key) continue;
      if (!localIndex.has(key)) localIndex.set(key, []);
      localIndex.get(key).push(item);
    }
  }
  const candidates = localIndex.get(normalizeText(track.name));
  if (!candidates || !candidates.length) return null;
  const artist = normalizeText(String(track.artists || '').split(',')[0]);
  if (!artist) return candidates[0];
  const exact = candidates.find((item) => {
    const localArtist = normalizeText(item.artist);
    return localArtist && (localArtist.includes(artist) || artist.includes(localArtist));
  });
  if (exact) return exact;
  // Untagged files carry no artist to compare, so only a unique title match is safe.
  const untagged = candidates.filter((item) => {
    const localArtist = normalizeText(item.artist);
    return !localArtist || localArtist === 'unknown artist';
  });
  return untagged.length === 1 ? untagged[0] : null;
}

function spotifyArt(image, label) {
  if (image && /^https:\/\//.test(image)) {
    return '<span class="sp-art"><img src="' + esc(image) + '" alt="" draggable="false" /></span>';
  }
  return '<span class="sp-art">' + esc(String(label || '?').slice(0, 1).toUpperCase()) + '</span>';
}

function spotifyConnectCard() {
  const s = state.spotify;
  const needsSetup = !s.status.clientId || s.editing;
  const uri = s.status.redirectUri || 'http://127.0.0.1:8899/callback';

  const setup =
    '<ol class="sp-steps">' +
    '<li>Create a (free) app in the Spotify developer dashboard.</li>' +
    '<li>Paste this exact Redirect URI into the app settings:' +
    '<input class="sp-uri" readonly value="' + esc(uri) + '" spellcheck="false" /></li>' +
    '<li>Open <b>Settings → User Management</b> and add the Spotify account you will sign in with (its name and the email on that account).</li>' +
    "<li>Copy the app's <b>Client ID</b> and paste it below.</li>" +
    '</ol>' +
    '<input id="spClientInput" class="sp-input" placeholder="Spotify Client ID" spellcheck="false" autocomplete="off" value="' +
    esc(s.status.clientId || '') + '" />';

  return (
    '<div class="sp-card">' +
    '<div class="sp-hero">' + SP_SPOTIFY_ICON + '</div>' +
    '<h3>Play Spotify playlists</h3>' +
    '<p class="sp-lead">Paste a public playlist or track link — no account, no sign-in, works for everybody.</p>' +
    spotifyLinkField() +
    '<div class="sp-or"><span>or sign in with your own Spotify app</span></div>' +
    '<p class="sp-lead">' +
    (needsSetup
      ? 'Your own playlists and Liked Songs need an app you create yourself.'
      : 'Your Client ID is saved. Sign in to load your playlists.') +
    '</p>' +
    (needsSetup ? setup : '') +
    (s.error ? '<p class="sp-error">' + esc(s.error) + '</p>' : '') +
    '<div class="sp-actions">' +
    '<button class="sp-primary" data-sp-action="connect">Connect Spotify</button>' +
    (needsSetup
      ? '<button class="sp-ghost" data-sp-action="dashboard">Dashboard</button>'
      : '<button class="sp-ghost" data-sp-action="edit">Change Client ID</button>') +
    '</div>' +
    '<p class="sp-note">Spotify only lets five people use a personal app, the app owner needs Premium, and every account must be added in User Management — otherwise Spotify answers with 403. The link box above has none of those limits. Tracks open in Spotify itself, and your Client ID and tokens stay on this computer.</p>' +
    '</div>'
  );
}

function spotifyAccountHeader() {
  const s = state.spotify;
  const user = s.status.user || {};
  return (
    '<div class="sp-account">' +
    spotifyArt(user.image, user.name) +
    '<span class="sp-account-meta"><strong>' + esc(user.name || 'Spotify') + '</strong><span>' +
    (s.status.product === 'premium' ? 'Premium' : 'Free account') +
    '</span></span>' +
    '<button class="sp-link" data-sp-action="refresh">Refresh</button>' +
    '<button class="sp-link" data-sp-action="disconnect">Sign out</button>' +
    '</div>'
  );
}

function spotifyPlaylistRow(playlist) {
  const count = Number.isFinite(playlist.trackCount) ? playlist.trackCount + ' tracks' : 'Your saved music';
  return (
    '<button class="sp-row" data-sp-playlist="' + esc(playlist.id) + '">' +
    spotifyArt(playlist.image, playlist.name) +
    '<span class="sp-meta"><span class="sp-name">' + esc(playlist.name) + '</span>' +
    '<span class="sp-sub">' + esc(count) + '</span></span>' +
    '<svg class="sp-chev" viewBox="0 0 12 12"><path d="M4.5 2.5L8 6l-3.5 3.5"/></svg>' +
    '</button>'
  );
}

function spotifyTrackRow(track, index) {
  const local = localForTrack(track);
  const localButton = local
    ? '<button class="sp-local" data-sp-local="' + esc(local.id) + '" title="Play your library copy"><svg viewBox="0 0 10 10"><path d="M3 2l5 3-5 3z"/></svg></button>'
    : '';
  return (
    '<div class="sp-track" data-sp-track="' + index + '" title="Open in Spotify">' +
    spotifyArt(track.image, track.name) +
    '<span class="sp-meta"><span class="sp-name">' + esc(track.name) + '</span>' +
    '<span class="sp-sub">' + esc(track.artists) + '</span></span>' +
    localButton +
    '<span class="sp-dur">' + formatTime(track.duration) + '</span>' +
    '</div>'
  );
}

function spotifySavedLinks() {
  const saved = state.spotify.savedLinks;
  if (!Array.isArray(saved) || !saved.length) return '';
  return (
    '<div class="sp-saved">' +
    '<span class="sp-saved-label">Saved links</span>' +
    saved
      .slice(0, 12)
      .map(
        (link) =>
          '<div class="sp-saved-row">' +
          '<button class="sp-saved-open" data-sp-saved="' + esc(link.uri) + '">' +
          '<span class="sp-saved-name">' + esc(link.title || link.uri) + '</span>' +
          '<span class="sp-saved-meta">' +
          esc(String(link.count || 0)) +
          ' tracks · ' +
          esc(link.kind || 'link') +
          '</span>' +
          '</button>' +
          '<button class="sp-saved-forget" data-sp-forget="' + esc(link.uri) + '" aria-label="Remove saved link">' +
          '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 2.6l6.8 6.8M9.4 2.6l-6.8 6.8" /></svg>' +
          '</button>' +
          '</div>'
      )
      .join('') +
    '</div>'
  );
}

function spotifyLinkField() {
  const s = state.spotify;
  return (
    '<div class="sp-import">' +
    '<label class="sp-import-label" for="spLinkInput">Paste Spotify links</label>' +
    '<div class="sp-import-row">' +
    '<input id="spLinkInput" class="sp-input" placeholder="Playlist, album, artist or track" spellcheck="false" autocomplete="off" value="' +
    esc(s.lastLink) +
    '" />' +
    '<button class="sp-primary" data-sp-action="import-link">Show songs</button>' +
    '</div>' +
    '<p class="sp-hint">One or more links, separated by spaces. No account, no sign-in, no Premium.</p>' +
    spotifySavedLinks() +
    '</div>'
  );
}

function spotifyTracksView() {
  const s = state.spotify;
  let matched = 0;
  const localIds = [];
  for (const track of s.tracks) {
    const local = localForTrack(track);
    if (!local) continue;
    matched += 1;
    if (!localIds.includes(local.id)) localIds.push(local.id);
  }

  let html = s.status.connected ? spotifyAccountHeader() : '';
  html +=
    '<div class="sp-back"><button data-sp-action="back">' +
    (s.status.connected ? '‹ Playlists' : '‹ Spotify') +
    '</button><span>' +
    esc(s.playlist ? s.playlist.name : 'Tracks') +
    '</span></div>';
  html +=
    '<div class="sp-actions sp-match-actions">' +
    '<button class="sp-primary" data-sp-action="link-queue"' +
    (localIds.length ? '' : ' disabled') +
    '>Queue ' +
    localIds.length +
    (localIds.length === 1 ? ' match' : ' matches') +
    '</button>' +
    '<button class="sp-ghost" data-sp-action="link-save"' +
    (localIds.length ? '' : ' disabled') +
    '>Save as playlist</button>' +
    '</div>';
  html +=
    '<p class="sp-footnote">' +
    matched +
    ' of ' +
    s.tracks.length +
    ' tracks match your library' +
    (s.playlist && s.playlist.truncated ? ' · Spotify lists the first ' + s.tracks.length : '') +
    '</p>';
  html += s.tracks.length
    ? s.tracks.map(spotifyTrackRow).join('')
    : '<p class="sp-footnote">No playable tracks in this list.</p>';
  html +=
    '<p class="sp-footnote">Tracks open in Spotify. A purple play button means the same song is in your local library.</p>';
  return html;
}

function renderSpotify() {
  if (!sp.content) return;
  const s = state.spotify;

  if (s.loading) {
    sp.content.innerHTML =
      '<div class="sp-loading"><span class="spinner"></span>' + esc(s.loadingText || 'Loading…') + '</div>' +
      (s.canCancel
        ? '<div class="sp-actions"><button class="sp-ghost sp-cancel" data-sp-action="cancel-connect">Cancel</button></div>'
        : '');
    return;
  }

  if (s.view === 'tracks') {
    sp.content.innerHTML = spotifyTracksView();
    return;
  }

  if (!s.status.connected) {
    sp.content.innerHTML = spotifyConnectCard();
    return;
  }

  let html = spotifyAccountHeader() + spotifyLinkField();
  if (s.error) html += '<p class="sp-error">' + esc(s.error) + '</p>';
  html += s.playlists.length
    ? s.playlists.map(spotifyPlaylistRow).join('')
    : '<p class="sp-footnote">No playlists found on this account.</p>';
  sp.content.innerHTML = html;
}

async function spotifyData(promise) {
  const result = await promise;
  if (!result || !result.ok) throw new Error((result && result.error) || 'Spotify request failed');
  return result.data;
}

async function loadSpotifyPlaylists() {
  const s = state.spotify;
  s.loading = true;
  s.loadingText = 'Loading your playlists…';
  s.view = 'playlists';
  s.playlist = null;
  s.error = '';
  renderSpotify();
  try {
    s.playlists = await spotifyData(api.spotify.playlists());
  } catch (error) {
    s.error = error.message;
  } finally {
    s.loading = false;
    renderSpotify();
  }
}

async function openSpotifyPlaylist(id) {
  const s = state.spotify;
  s.loading = true;
  s.loadingText = 'Loading tracks…';
  s.error = '';
  renderSpotify();
  try {
    const tracks = await spotifyData(api.spotify.playlistTracks(id));
    s.tracks = tracks;
    s.playlist = s.playlists.find((item) => item.id === id) || { name: 'Playlist' };
    s.view = 'tracks';
  } catch (error) {
    s.error = error.message;
  } finally {
    s.loading = false;
    renderSpotify();
  }
}

function linkMatchIds() {
  const ids = [];
  for (const track of state.spotify.tracks) {
    const local = localForTrack(track);
    if (local && !ids.includes(local.id)) ids.push(local.id);
  }
  return ids;
}

function queueLinkMatches() {
  const ids = linkMatchIds();
  if (!ids.length) {
    toast('None of those tracks are in your library');
    return;
  }

  const missing = ids.filter((id) => !state.queue.includes(id));
  if (!missing.length) {
    toast(ids.length === 1 ? 'That match is already in the queue' : 'All ' + ids.length + ' matches are already in the queue');
    return;
  }

  state.queue.push(...missing);
  persistPlayback();
  renderList();
  toast(
    ids.length === 1
      ? 'Queued that match'
      : 'Queued ' + missing.length + ' of ' + ids.length + ' matches'
  );
}

function saveLinkAsPlaylist() {
  const ids = linkMatchIds();
  if (!ids.length) {
    toast('None of those tracks are in your library');
    return;
  }

  const source = (state.spotify.playlist && state.spotify.playlist.name) || 'Spotify import';
  let name = source.slice(0, 80);
  if (state.playlists.some((list) => list.name === name)) {
    let index = 2;
    while (state.playlists.some((list) => list.name === source.slice(0, 74) + ' (' + index + ')')) index += 1;
    name = source.slice(0, 74) + ' (' + index + ')';
  }

  const list = { id: newPlaylistId(), name, trackIds: ids };
  state.playlists.push(list);
  persistPlaylists();

  setTab('playlists');
  state.playlistId = list.id;
  renderList();
  toast('Saved ' + ids.length + (ids.length === 1 ? ' track' : ' tracks') + ' as “' + name + '”');
}

async function importSpotifyLink(source) {
  const input = document.getElementById('spLinkInput');
  const s = state.spotify;
  const text = (typeof source === 'string' ? source.trim() : '') || (input ? input.value.trim() : '') || s.lastLink;
  if (!text) {
    toast('Paste a Spotify link first');
    return;
  }

  s.lastLink = text;
  s.loading = true;
  s.loadingText = 'Reading those Spotify links…';
  s.error = '';
  renderSpotify();

  try {
    const data = await spotifyData(api.spotify.importLinks(text));
    s.tracks = data.tracks;
    s.playlist = { id: '', name: data.title, truncated: Boolean(data.truncated) };
    if (Array.isArray(data.saved)) s.savedLinks = data.saved;
    s.view = 'tracks';
    if (Array.isArray(data.problems) && data.problems.length) {
      toast('Skipped ' + data.problems.length + ' link' + (data.problems.length === 1 ? '' : 's'));
    }
  } catch (error) {
    s.error = error.message;
  } finally {
    s.loading = false;
    renderSpotify();
  }
}

async function forgetSpotifyLink(uri) {
  try {
    const result = await api.spotify.removeLink(uri);
    state.spotify.savedLinks = result && result.ok ? result.data : state.spotify.savedLinks;
    renderSpotify();
    toast('Removed that saved link');
  } catch (error) {
    toast('Could not remove that link: ' + error.message);
  }
}

async function connectSpotify() {
  const input = document.getElementById('spClientInput');
  const s = state.spotify;
  const clientId = (input ? input.value.trim() : '') || s.status.clientId;
  if (!clientId) {
    toast('Paste your Spotify Client ID first');
    return;
  }

  s.editing = false;
  s.error = '';
  s.loading = true;
  s.canCancel = true;
  s.loadingText = 'Approve access in the Spotify window that just opened…';
  renderSpotify();

  try {
    const status = await spotifyData(api.spotify.connect(clientId));
    s.status = status;
    s.loading = false;
    s.canCancel = false;
    await loadSpotifyPlaylists();
    toast('Connected to Spotify');
  } catch (error) {
    s.loading = false;
    s.canCancel = false;
    s.status = { ...s.status, clientId };
    // Cancelling is a user action, not a failure: return to the card quietly.
    s.error = /sign-in cancelled/i.test(error.message) ? '' : error.message;
    renderSpotify();
  }
}

async function cancelSpotifyConnect() {
  const s = state.spotify;
  if (!s.canCancel) return;
  s.canCancel = false;
  s.loadingText = 'Cancelling Spotify sign-in…';
  renderSpotify();
  try {
    const result = await api.spotify.cancelConnect();
    const wasWaiting = Boolean(result && result.ok && result.data && result.data.cancelled);
    if (!wasWaiting && s.loading) {
      // Cancel landed before the listener existed; keep the option rather than
      // stranding the spinner with no way out.
      s.canCancel = true;
      s.loadingText = 'Approve access in the Spotify window that just opened…';
      renderSpotify();
    }
  } catch (_error) {
    // The pending connect reports its own outcome; nothing to do here.
  }
}

async function openSpotifyTrack(index) {
  const track = state.spotify.tracks[Number(index)];
  if (!track) return;
  try {
    await spotifyData(api.spotify.openTrack({ url: track.url, uri: track.uri }));
    toast('Opening “' + track.name + '” in Spotify');
  } catch (error) {
    toast(error.message);
  }
}

if (sp.content) {
  sp.content.addEventListener('click', async (event) => {
    const uriField = event.target.closest('.sp-uri');
    if (uriField) {
      uriField.select();
      return;
    }

    const forgetEl = event.target.closest('[data-sp-forget]');
    if (forgetEl) {
      forgetSpotifyLink(forgetEl.dataset.spForget);
      return;
    }

    const savedEl = event.target.closest('[data-sp-saved]');
    if (savedEl) {
      importSpotifyLink(savedEl.dataset.spSaved);
      return;
    }

    const actionEl = event.target.closest('[data-sp-action]');
    if (actionEl) {
      const action = actionEl.dataset.spAction;
      if (action === 'connect') {
        connectSpotify();
      } else if (action === 'cancel-connect') {
        cancelSpotifyConnect();
      } else if (action === 'import-link') {
        importSpotifyLink();
      } else if (action === 'link-queue') {
        queueLinkMatches();
      } else if (action === 'link-save') {
        saveLinkAsPlaylist();
      } else if (action === 'dashboard') {
        api.spotify
          .openDashboard()
          .then((result) => {
            if (result && result.ok === false) toast(result.error || 'Could not open the Spotify dashboard');
          })
          .catch(() => toast('Could not open the Spotify dashboard'));
      } else if (action === 'edit') {
        state.spotify.editing = true;
        state.spotify.error = '';
        renderSpotify();
      } else if (action === 'disconnect') {
        try {
          state.spotify.status = await spotifyData(api.spotify.disconnect());
        } catch (_error) {
          state.spotify.status = { ...state.spotify.status, connected: false, user: null };
        }
        state.spotify.playlists = [];
        state.spotify.tracks = [];
        state.spotify.playlist = null;
        state.spotify.view = 'playlists';
        state.spotify.error = '';
        renderSpotify();
        toast('Signed out of Spotify');
      } else if (action === 'refresh') {
        loadSpotifyPlaylists();
      } else if (action === 'back') {
        state.spotify.view = 'playlists';
        state.spotify.playlist = null;
        state.spotify.error = '';
        renderSpotify();
      }
      return;
    }

    const playlistEl = event.target.closest('[data-sp-playlist]');
    if (playlistEl) {
      openSpotifyPlaylist(playlistEl.dataset.spPlaylist);
      return;
    }

    const localEl = event.target.closest('[data-sp-local]');
    if (localEl) {
      event.stopPropagation();
      playById(localEl.dataset.spLocal);
      return;
    }

    const trackEl = event.target.closest('[data-sp-track]');
    if (trackEl) openSpotifyTrack(trackEl.dataset.spTrack);
  });

  sp.content.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target && event.target.id === 'spLinkInput') {
      event.preventDefault();
      importSpotifyLink();
    }
  });
}

/* ----------------------------------------------------------- backgrounds */

const BUILTINS = [
  { id: 'flow', name: 'Neon Flow', art: 'tile-flow' },
  { id: 'bars', name: 'Visualizer', art: 'tile-bars' },
  { id: 'orbit', name: 'Orbit', art: 'tile-orbit' },
  { id: 'grid', name: 'Horizon', art: 'tile-grid' }
];

function normalizeBackground(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const mode = source.mode === 'builtin' || source.mode === 'video' ? source.mode : 'none';
  const builtinId = BUILTINS.some((item) => item.id === source.builtinId) ? source.builtinId : 'flow';
  const dim = Number.isFinite(source.dim) ? Math.max(0, Math.min(0.9, source.dim)) : 0.45;
  const blur = Number.isFinite(source.blur) ? Math.max(0, Math.min(30, source.blur)) : 0;
  return {
    mode,
    builtinId,
    videoPath: typeof source.videoPath === 'string' && source.videoPath ? source.videoPath : null,
    dim,
    blur
  };
}

function builtinMarkup(id) {
  if (id === 'flow') {
    return ['b1', 'b2', 'b3', 'b4'].map((name) => '<span class="blob ' + name + '"></span>').join('');
  }
  if (id === 'bars') {
    let bars = '';
    for (let index = 0; index < 46; index += 1) {
      const duration = (1.05 + ((index * 7) % 10) * 0.11).toFixed(2);
      const delay = (-(index * 0.09)).toFixed(2);
      bars += '<i style="animation-duration:' + duration + 's;animation-delay:' + delay + 's"></i>';
    }
    return bars;
  }
  if (id === 'orbit') {
    return '<span class="ring r3"></span><span class="ring r2"></span><span class="ring r1"></span><span class="core"></span>';
  }
  return '<span class="sun"></span><span class="floor"></span>';
}

function applyBackground() {
  const background = state.background;
  const active = background.mode === 'builtin' || (background.mode === 'video' && !!background.videoPath);

  els.app.classList.toggle('has-bg', active);
  bg.layer.classList.toggle('is-visible', active);
  bg.layer.classList.toggle('has-blur', background.blur > 0);
  document.documentElement.style.setProperty('--bg-dim', String(background.dim));
  document.documentElement.style.setProperty('--bg-blur', background.blur + 'px');

  if (background.mode === 'video' && background.videoPath) {
    const url = api.mediaUrl(background.videoPath);
    if (bg.video.getAttribute('src') !== url) {
      bg.video.classList.remove('is-ready');
      bg.video.setAttribute('src', url);
      bg.video.load();
    }
    bg.video.style.display = 'block';
    bg.video.play().catch(() => {
      /* autoplay refusal is harmless, the poster-free layer stays dark */
    });
    bg.builtins.dataset.variant = '';
    bg.builtins.className = 'bg-builtins';
    bg.builtins.innerHTML = '';
  } else {
    bg.video.pause();
    bg.video.classList.remove('is-ready');
    bg.video.removeAttribute('src');
    bg.video.style.display = 'none';

    if (background.mode === 'builtin') {
      if (bg.builtins.dataset.variant !== background.builtinId || !bg.builtins.firstChild) {
        bg.builtins.dataset.variant = background.builtinId;
        bg.builtins.className = 'bg-builtins variant-' + background.builtinId;
        bg.builtins.innerHTML = builtinMarkup(background.builtinId);
      }
    } else {
      bg.builtins.dataset.variant = '';
      bg.builtins.className = 'bg-builtins';
      bg.builtins.innerHTML = '';
    }
  }

  const dimPercent = Math.round(background.dim * 100);
  const blurPx = Math.round(background.blur);
  bg.dim.value = String(dimPercent);
  bg.blur.value = String(blurPx);
  bg.dimValue.textContent = dimPercent + '%';
  bg.blurValue.textContent = blurPx + 'px';
  setFill(bg.dim, dimPercent);
  setFill(bg.blur, (blurPx / 30) * 100);

  syncTileActive();
}

function tileMarkup(tile) {
  let art;
  if (tile.mode === 'none') {
    art = '<span class="tile-art tile-none"><svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="7" /><path d="M4 16L16 4" /></svg></span>';
  } else if (tile.mode === 'video') {
    art = '<span class="tile-art tile-video"><svg viewBox="0 0 20 20"><rect x="2.5" y="4.5" width="15" height="11" rx="2" /><path d="M8.4 8L12.6 10.2 8.4 12.4z" /></svg></span>';
  } else {
    art = '<span class="tile-art ' + tile.art + '"></span>';
  }

  const remove = tile.removable
    ? '<button class="tile-del" data-del="' + esc(tile.path) + '" title="Delete this video" aria-label="Delete this video"><svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" /></svg></button>'
    : '';

  return '<div class="tile-wrap"><button class="bg-tile' + (tile.active ? ' is-active' : '') + '" data-mode="' + tile.mode + '" data-id="' + esc(tile.id || '') + '" data-path="' + esc(tile.path || '') + '" title="' + esc(tile.name) + '">' + art + '<span class="tile-name">' + esc(tile.name) + '</span></button>' + remove + '</div>';
}

function syncTileActive() {
  const active = state.background;
  bg.tiles.querySelectorAll('.bg-tile').forEach((tile) => {
    const mode = tile.dataset.mode;
    const isActive =
      (mode === 'none' && active.mode === 'none') ||
      (mode === 'builtin' && active.mode === 'builtin' && tile.dataset.id === active.builtinId) ||
      (mode === 'video' && active.mode === 'video' && tile.dataset.path === active.videoPath);
    tile.classList.toggle('is-active', isActive);
  });
}

function renderTiles() {
  const active = state.background;
  const tiles = [{ mode: 'none', name: 'None', active: active.mode === 'none' }];

  for (const builtin of BUILTINS) {
    tiles.push({
      mode: 'builtin',
      id: builtin.id,
      name: builtin.name,
      art: builtin.art,
      active: active.mode === 'builtin' && active.builtinId === builtin.id
    });
  }

  for (const video of state.videos) {
    tiles.push({
      mode: 'video',
      path: video.path,
      name: video.name,
      removable: true,
      active: active.mode === 'video' && active.videoPath === video.path
    });
  }

  bg.tiles.innerHTML = tiles.map(tileMarkup).join('');
}

function setBackground(patch) {
  state.background = normalizeBackground({ ...state.background, ...patch });
  applyBackground();
  persistSettings();
}

async function refreshVideos() {
  try {
    state.videos = (await api.listBackgrounds()) || [];
  } catch (_error) {
    state.videos = [];
  }
  if (
    state.background.mode === 'video' &&
    !state.videos.some((video) => video.path === state.background.videoPath)
  ) {
    state.background = { ...state.background, mode: 'none', videoPath: null };
  }
  renderTiles();
  applyBackground();
}

function openSettings() {
  bg.pop.hidden = false;
  bg.btnSettings.classList.add('is-active');
  renderTiles();
  refreshVideos();
}

function closeSettings() {
  bg.pop.hidden = true;
  bg.btnSettings.classList.remove('is-active');
}

async function addBackgroundVideo() {
  if (bg.btnAddVideo.disabled) return;
  bg.btnAddVideo.disabled = true;
  try {
    const result = await api.addBackground();
    const items = (result && result.items) || [];
    if (items.length) {
      await refreshVideos();
      setBackground({ mode: 'video', videoPath: items[0].path });
      toast(items.length === 1 ? 'Background video added' : items.length + ' background videos added');
    }
  } catch (error) {
    toast('Could not add video: ' + error.message);
  } finally {
    bg.btnAddVideo.disabled = false;
  }
}

bg.btnSettings.addEventListener('click', (event) => {
  event.stopPropagation();
  if (bg.pop.hidden) openSettings();
  else closeSettings();
});

bg.btnPopClose.addEventListener('click', closeSettings);
bg.btnAddVideo.addEventListener('click', addBackgroundVideo);

bg.dim.addEventListener('input', () => setBackground({ dim: Number(bg.dim.value) / 100 }));
bg.blur.addEventListener('input', () => setBackground({ blur: Number(bg.blur.value) }));

bg.tiles.addEventListener('click', async (event) => {
  const removeButton = event.target.closest('[data-del]');
  if (removeButton) {
    const target = removeButton.dataset.del;
    await api.removeBackground(target);
    state.videos = state.videos.filter((video) => video.path !== target);
    if (state.background.videoPath === target) {
      state.background = { ...state.background, mode: 'none', videoPath: null };
    }
    applyBackground();
    persistSettings();
    toast('Background video deleted');
    return;
  }

  const tile = event.target.closest('.bg-tile');
  if (!tile) return;
  if (tile.dataset.mode === 'video') setBackground({ mode: 'video', videoPath: tile.dataset.path });
  else if (tile.dataset.mode === 'builtin') setBackground({ mode: 'builtin', builtinId: tile.dataset.id });
  else setBackground({ mode: 'none' });
});

document.addEventListener('click', (event) => {
  if (bg.pop.hidden) return;
  // A tile click re-renders the grid; ignore nodes that are already detached.
  if (event.target instanceof Node && !event.target.isConnected) return;
  if (bg.pop.contains(event.target) || bg.btnSettings.contains(event.target)) return;
  closeSettings();
});

bg.video.addEventListener('loadeddata', () => bg.video.classList.add('is-ready'));
bg.video.addEventListener('error', () => {
  if (state.background.mode !== 'video') return;
  toast('That video could not be played, try an H.264 MP4');
});

document.addEventListener('visibilitychange', () => {
  const hidden = document.hidden;
  els.app.classList.toggle('is-idle', hidden);
  if (hidden) bg.video.pause();
  else if (state.background.mode === 'video') bg.video.play().catch(() => {});
});

/* ------------------------------------------------------------------ ui */

els.btnPlay.addEventListener('click', togglePlay);
els.btnNext.addEventListener('click', () => nextTrack(false));
els.btnPrev.addEventListener('click', previousTrack);
els.btnShuffle.addEventListener('click', toggleShuffle);
els.btnRepeat.addEventListener('click', cycleRepeat);
els.btnMute.addEventListener('click', () => {
  if (audio.volume === 0) {
    setVolume(lastVolume || 0.7);
    return;
  }
  audio.muted = !audio.muted;
  renderTransport();
  toast(audio.muted ? 'Muted' : 'Unmuted');
});

els.seek.addEventListener('input', () => {
  state.scrubbing = true;
  const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
  const ratio = Number(els.seek.value) / 1000;
  setFill(els.seek, ratio * 100);
  if (duration > 0) {
    els.timeCurrent.textContent = formatTime(ratio * duration);
    audio.currentTime = ratio * duration;
  }
});
els.seek.addEventListener('change', () => {
  state.scrubbing = false;
  updateSeekUi();
});

els.volume.addEventListener('input', () => setVolume(Number(els.volume.value) / 100));

els.search.addEventListener('input', () => {
  state.search = els.search.value;
  renderList();
});

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => setTab(tab.dataset.tab));
});

els.list.addEventListener('click', (event) => {
  const emptyButton = event.target.closest('[data-empty="add"]');
  if (emptyButton) {
    addFiles();
    return;
  }

  // Playlist rows carry their own actions.
  const playlistRow = event.target.closest('[data-playlist]');
  if (playlistRow) {
    const playlistId = playlistRow.dataset.playlist;
    const playlistAction = event.target.closest('[data-act]');
    if (playlistAction && playlistAction.dataset.act === 'delete-playlist') {
      deletePlaylist(playlistId);
      return;
    }
    if (playlistAction && playlistAction.dataset.act === 'rename-playlist') {
      state.playlistId = playlistId;
      state.renaming = true;
      state.plDraft = false;
      renderList();
      return;
    }
    state.playlistId = playlistId;
    state.renaming = false;
    state.selection.clear();
    state.selAnchor = null;
    state.search = '';
    if (els.search) els.search.value = '';
    renderList();
    return;
  }

  const actionEl = event.target.closest('[data-act]');
  const rowEl = event.target.closest('.row[data-id]');

  if (actionEl && !rowEl) {
    const action = actionEl.dataset.act;
    if (action === 'new-playlist') {
      state.plDraft = true;
      renderList();
    } else if (action === 'cancel-playlist') {
      state.plDraft = false;
      state.pendingAdd = [];
      renderList();
    } else if (action === 'create-playlist') {
      const input = document.getElementById('plNameInput');
      createPlaylist(input ? input.value : '');
    } else if (action === 'back-playlists') {
      state.playlistId = null;
      state.renaming = false;
      state.selection.clear();
      renderList();
    } else if (action === 'delete-playlist') {
      deletePlaylist(state.playlistId);
    } else if (action === 'rename-playlist') {
      state.renaming = true;
      renderList();
    } else if (action === 'save-rename') {
      const input = document.getElementById('plRenameInput');
      renamePlaylist(state.playlistId, input ? input.value : '');
    } else if (action === 'cancel-rename') {
      state.renaming = false;
      renderList();
    } else if (action === 'play-playlist') {
      playPlaylist(state.playlistId);
    }
    return;
  }

  if (!rowEl) return;
  const id = rowEl.dataset.id;

  if (actionEl) {
    const action = actionEl.dataset.act;
    if (action === 'remove') {
      removeTrack(id);
    } else if (action === 'dequeue') {
      removeFromQueue(id);
    } else if (action === 'unfollow') {
      removeFromPlaylist(state.playlistId, id);
    } else if (action === 'queue') {
      addToQueue([id]);
    }
    return;
  }

  if (event.ctrlKey || event.metaKey) {
    toggleSelection(id);
    return;
  }
  if (event.shiftKey) {
    selectRange(id);
    return;
  }
  playById(id);
});

els.list.addEventListener('keydown', (event) => {
  if (event.target.id === 'plNameInput') {
    if (event.key === 'Enter') {
      event.preventDefault();
      createPlaylist(event.target.value);
    } else if (event.key === 'Escape') {
      state.plDraft = false;
      state.pendingAdd = [];
      renderList();
    }
  } else if (event.target.id === 'plRenameInput') {
    if (event.key === 'Enter') {
      event.preventDefault();
      renamePlaylist(state.playlistId, event.target.value);
    } else if (event.key === 'Escape') {
      state.renaming = false;
      renderList();
    }
  }
});

/* --------------------------------------------------------- selection bar */

const selBar = document.getElementById('selBar');
if (selBar) {
  selBar.addEventListener('click', (event) => {
    const button = event.target.closest('[data-sel]');
    if (!button) return;
    const action = button.dataset.sel;
    const ids = selectedIdsInView();

    if (action === 'clear') {
      clearSelection();
    } else if (action === 'queue') {
      addToQueue(ids);
    } else if (action === 'playlist') {
      const select = document.getElementById('selPlaylist');
      const value = select ? select.value : '';
      if (!value) {
        toast('Pick a playlist first');
        return;
      }
      if (value === '__new') {
        const pending = ids;
        setTab('playlists');
        state.pendingAdd = pending;
        state.plDraft = true;
        renderList();
        return;
      }
      addToPlaylist(value, ids);
    }
  });
}

/* ------------------------------------------------------------ drag order */

function clearDropMarks() {
  els.list.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach((el) => {
    el.classList.remove('drop-before', 'drop-after', 'drop-into');
  });
}

function endDrag() {
  state.dragIds = null;
  state.dragFrom = null;
  els.list.classList.remove('is-dragging');
  clearDropMarks();
}

els.list.addEventListener('dragstart', (event) => {
  const row = event.target.closest('.row[data-id]');
  if (!row) return;
  const id = row.dataset.id;
  const selected = selectedIdsInView();
  const ids = state.selection.has(id) && selected.length > 1 ? selected : [id];
  state.dragIds = ids;
  state.dragFrom = state.tab;
  els.list.classList.add('is-dragging');
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(ids.length));
  }
});

els.list.addEventListener('dragend', endDrag);

els.list.addEventListener('dragover', (event) => {
  if (!state.dragIds) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';

  const row = event.target.closest('.row[data-id]');
  clearDropMarks();
  if (!row) return;
  if (state.dragIds.includes(row.dataset.id)) return;

  const rect = row.getBoundingClientRect();
  row.classList.add(event.clientY > rect.top + rect.height / 2 ? 'drop-after' : 'drop-before');
});

els.list.addEventListener('dragleave', (event) => {
  if (!state.dragIds) return;
  if (!els.list.contains(event.relatedTarget)) clearDropMarks();
});

els.list.addEventListener('drop', (event) => {
  if (!state.dragIds) return;
  event.preventDefault();

  const ids = state.dragIds.slice();
  const row = event.target.closest('.row[data-id]');
  const targetId = row ? row.dataset.id : null;
  let placeAfter = false;
  if (row) {
    const rect = row.getBoundingClientRect();
    placeAfter = event.clientY > rect.top + rect.height / 2;
  }
  const tab = state.tab;
  endDrag();

  if (targetId && ids.includes(targetId)) return;

  if (tab === 'queue') {
    state.queue = moveIds(state.queue, ids, targetId, placeAfter);
    persistPlayback();
    renderList();
    return;
  }

  if (tab === 'playlists' && state.playlistId) {
    const list = playlistById(state.playlistId);
    if (!list) return;
    list.trackIds = moveIds(list.trackIds, ids, targetId, placeAfter);
    persistPlaylists();
    renderList();
  }
});

[
  ['btnAddFiles', addFiles],
  ['btnAddHero', addFiles],
  ['btnAddFolder', addFolder],
  ['btnFolderHero', addFolder]
].forEach(([id, handler]) => {
  const button = document.getElementById(id);
  if (button) button.addEventListener('click', handler);
});

document.getElementById('btnClear').addEventListener('click', clearLibrary);

els.btnMin.addEventListener('click', () => api.window.minimize());
els.btnMax.addEventListener('click', () => api.window.toggleMaximize());
els.btnClose.addEventListener('click', () => api.window.close());

api.window.onMaximizeChange((maximized) => {
  els.app.classList.toggle('is-maximized', Boolean(maximized));
});

/* ------------------------------------------------------- drag and drop */

let dragDepth = 0;

window.addEventListener('dragenter', (event) => {
  if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return;
  event.preventDefault();
  dragDepth += 1;
  els.dropOverlay.classList.add('active');
});

window.addEventListener('dragover', (event) => {
  if (event.dataTransfer) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }
});

window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) els.dropOverlay.classList.remove('active');
});

window.addEventListener('drop', async (event) => {
  event.preventDefault();
  dragDepth = 0;
  els.dropOverlay.classList.remove('active');
  const files = Array.from((event.dataTransfer && event.dataTransfer.files) || []);
  const paths = files.map((file) => api.getPathForFile(file)).filter(Boolean);
  if (!paths.length) {
    toast('Could not read the dropped files');
    return;
  }
  beginAdd();
  try {
    const result = await api.addPaths(paths);
    await afterAdd(result);
  } catch (error) {
    toast('Could not add dropped files: ' + error.message);
  } finally {
    endAdd();
  }
});

/* ------------------------------------------------------------- keyboard */

document.addEventListener('keydown', (event) => {
  const target = event.target;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
    if (event.key === 'Escape' && target.tagName !== 'SELECT') target.blur();
    return;
  }
  if (event.key === 'Escape' && state.selection.size) {
    clearSelection();
    return;
  }
  if (event.key === 'Escape' && !bg.pop.hidden) {
    closeSettings();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
    const tracks = visibleTracks();
    if (tracks.length) {
      event.preventDefault();
      tracks.forEach((track) => state.selection.add(track.id));
      renderList();
    }
    return;
  }
  if (event.code === 'Space') {
    event.preventDefault();
    togglePlay();
  } else if (event.code === 'ArrowRight') {
    event.preventDefault();
    if (event.shiftKey) nextTrack(false);
    else audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 5);
  } else if (event.code === 'ArrowLeft') {
    event.preventDefault();
    if (event.shiftKey) previousTrack();
    else audio.currentTime = Math.max(0, audio.currentTime - 5);
  } else if (event.code === 'ArrowUp') {
    event.preventDefault();
    setVolume(state.volume + 0.05);
  } else if (event.code === 'ArrowDown') {
    event.preventDefault();
    setVolume(state.volume - 0.05);
  } else if (event.key.toLowerCase() === 'm') {
    els.btnMute.click();
  }
});

/* --------------------------------------------------------- media session */

if ('mediaSession' in navigator) {
  const handlers = {
    play: () => audio.play().catch(() => {}),
    pause: () => audio.pause(),
    nexttrack: () => nextTrack(false),
    previoustrack: () => previousTrack(),
    seekto: (details) => {
      if (details && Number.isFinite(details.seekTime)) audio.currentTime = details.seekTime;
    }
  };
  for (const [action, handler] of Object.entries(handlers)) {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch (_error) {
      /* action unsupported */
    }
  }
}

/* -------------------------------------------------------------- updates */

const updateEls = {
  bar: document.getElementById('updateBar'),
  kicker: document.getElementById('updateKicker'),
  detail: document.getElementById('updateDetail'),
  track: document.getElementById('updateTrack'),
  fill: document.getElementById('updateFill'),
  action: document.getElementById('btnUpdateAction'),
  later: document.getElementById('btnUpdateLater'),
  version: document.getElementById('appVersion'),
  check: document.getElementById('btnCheckUpdates')
};

const updateView = { state: null, dismissed: null };

function unwrapUpdate(result) {
  if (!result) return null;
  return result.data && result.data.status ? result.data : result;
}

function applyUpdateState(next) {
  if (!next || !updateEls.bar) return;
  updateView.state = next;

  if (updateEls.version) {
    updateEls.version.textContent = 'COZY PLAYER v' + (next.current || '');
  }

  const status = next.status;
  const quiet = status === 'idle' || status === 'disabled' || status === 'checking' || status === 'current';
  const dismissed = updateView.dismissed === next.latest || updateView.dismissed === 'error';
  const urgent = status === 'downloading' || status === 'ready';
  if (quiet || (dismissed && !urgent)) {
    updateEls.bar.hidden = true;
    return;
  }

  let kicker = 'Update available';
  let detail = '';
  let action = 'Download';
  let showAction = true;
  let later = 'Later';
  let progress = -1;

  if (status === 'available') {
    detail =
      'COZY PLAYER v' + next.latest + ' is out — you are on v' + next.current + '. Download it now, or install it when you quit.';
  } else if (status === 'downloading') {
    kicker = 'Downloading update';
    detail = 'COZY PLAYER v' + (next.latest || '') + ' · ' + (next.percent || 0) + '%';
    action = 'Hide';
    showAction = false;
    later = 'Hide';
    progress = next.percent || 0;
  } else if (status === 'ready') {
    kicker = 'Update ready';
    detail = 'Restart to install v' + (next.latest || '') + '. Your music and playlists stay as they are.';
    action = 'Restart now';
    later = 'When I quit';
  } else if (status === 'error') {
    kicker = 'Update check failed';
    detail = next.message || 'Could not check for updates.';
    action = 'Retry';
    later = 'Dismiss';
  }

  updateEls.kicker.textContent = kicker;
  updateEls.detail.textContent = detail;
  updateEls.action.textContent = action;
  updateEls.action.hidden = !showAction;
  updateEls.later.textContent = later;
  updateEls.later.hidden = status === 'downloading';
  updateEls.track.hidden = progress < 0;
  if (progress >= 0) updateEls.fill.style.width = Math.max(0, Math.min(100, progress)) + '%';
  updateEls.bar.hidden = false;
}

if (updateEls.action) {
  updateEls.action.addEventListener('click', async () => {
    const status = updateView.state ? updateView.state.status : '';
    if (status === 'available') applyUpdateState(unwrapUpdate(await api.updates.download()));
    else if (status === 'ready') api.updates.install();
    else if (status === 'error') applyUpdateState(unwrapUpdate(await api.updates.check()));
  });
}

if (updateEls.later) {
  updateEls.later.addEventListener('click', () => {
    const status = updateView.state ? updateView.state.status : '';
    if (status === 'ready') {
      toast('The update installs the next time you quit COZY PLAYER');
    } else {
      updateView.dismissed = status === 'error' ? 'error' : updateView.state && updateView.state.latest;
    }
    updateEls.bar.hidden = true;
  });
}

if (updateEls.check) {
  updateEls.check.addEventListener('click', async () => {
    const result = unwrapUpdate(await api.updates.check());
    if (!result) return;
    if (result.status === 'current') toast('You are on the latest version (v' + result.current + ')');
    else if (result.status === 'disabled') toast(result.message || 'Updates are off in development builds');
    else applyUpdateState(result);
  });
}

if (api.spotify && api.spotify.links) {
  api.spotify
    .links()
    .then((result) => {
      if (result && result.ok) {
        state.spotify.savedLinks = result.data || [];
        renderSpotify();
      }
    })
    .catch(() => {});
}

if (api.updates) {
  api.updates
    .status()
    .then((state) => applyUpdateState(unwrapUpdate(state)))
    .catch(() => {});
  api.updates.onStatus((state) => applyUpdateState(state));
}

boot().catch((error) => {
  console.error(error);
  toast('Startup error: ' + error.message);
});
