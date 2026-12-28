'use strict';

const $ = id => document.getElementById(id);
const audio = $('audio');

// ===== Data kecil disimpan di LocalStorage =====
const load = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
};
let playlists = load('playlists', []);          // [{ name, ids: [] }]
let recent = load('recent', []);                // [id lagu]
const prefs = load('prefs', { volume: 0.8, shuffle: false, repeat: 'off' });

function saveState() {
  localStorage.setItem('playlists', JSON.stringify(playlists));
  localStorage.setItem('recent', JSON.stringify(recent));
  localStorage.setItem('prefs', JSON.stringify(prefs));
  window.scheduleSync?.();
}

// ===== IndexedDB: file audio + metadata =====
const dbReady = new Promise((resolve, reject) => {
  const request = indexedDB.open('nada-music', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('songs', { keyPath: 'id' });
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function dbRun(mode, action) {
  const db = await dbReady;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('songs', mode);
    const request = action(tx.objectStore('songs'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}

// ===== Kondisi aplikasi =====
let songs = [];
let view = 'home';
let activePlaylist = 0;
let currentId = null;
let queue = [];              // urutan putar (id lagu)
let history = [];            // untuk tombol Previous
const played = new Set();    // lagu yang sudah diputar saat shuffle
const failed = new Set();    // lagu yang gagal diputar
const coverUrls = new Map();
let audioUrl = null;

const findSong = id => songs.find(song => song.id === id);

// ===== Bantuan tampilan =====
function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return '0:00';
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}

function toast(message) {
  $('toast').textContent = message;
  $('toast').classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => $('toast').classList.remove('show'), 3500);
}

function makeEl(tag, className = '', text = '') {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

function setCover(el, song) {
  if (song?.cover && !coverUrls.has(song.id)) {
    coverUrls.set(song.id, URL.createObjectURL(song.cover));
  }
  const url = song && coverUrls.get(song.id);
  el.style.backgroundImage = url ? `url("${url}")` : '';
  el.textContent = url ? '' : '♪';
}

function songInfo(song) {
  const info = makeEl('span', 'info');
  info.append(makeEl('strong', '', song.title), makeEl('span', 'muted', song.artist));
  return info;
}

// ===== Render daftar =====
function visibleSongs() {
  const byIds = ids => ids.map(findSong).filter(Boolean);
  let list = [...songs];
  if (view === 'library') list.reverse();       // terbaru di atas
  if (view === 'recent') list = byIds(recent);
  if (view === 'favorites') list = list.filter(song => song.fav);
  if (view === 'playlist') list = byIds(playlists[activePlaylist]?.ids ?? []);

  const keyword = $('search').value.trim().toLowerCase();
  list = list.filter(song => `${song.title} ${song.artist}`.toLowerCase().includes(keyword));

  if ($('sort').value === 'title') list.sort((a, b) => a.title.localeCompare(b.title));
  if ($('sort').value === 'duration') list.sort((a, b) => a.duration - b.duration);
  return list;
}

function render() {
  const list = visibleSongs();
  $('viewTitle').textContent = { home: 'Semua lagu', library: 'My Library (terbaru)', all: 'All Songs',
    recent: 'Recently Played', favorites: 'Lagu favorit', playlist: 'Playlist' }[view];
  $('count').textContent = `${songs.length} lagu tersedia`;

  $('songList').replaceChildren(...list.map(song => {
    const row = makeEl('li', song.id === currentId ? 'active' : '');
    row.dataset.id = song.id;
    const cover = makeEl('div', 'cover');
    setCover(cover, song);
    row.append(cover, songInfo(song), makeEl('span', 'muted time', formatTime(song.duration)));
    const actions = [
      ['play', '▶', 'Putar'],
      ['fav', song.fav ? '♥' : '♡', 'Favorit'],
      view === 'playlist' ? ['remove', '−', 'Keluarkan dari playlist'] : ['add', '+', 'Tambah ke playlist'],
      ['delete', '✕', 'Hapus lagu']
    ];
    for (const [action, label, title] of actions) {
      const button = makeEl('button', action === 'fav' && song.fav ? 'on' : '', label);
      button.dataset.action = action;
      button.title = title;
      button.setAttribute('aria-label', title);
      row.append(button);
    }
    return row;
  }));

  // Featured: favorit dulu, lalu lagu terbaru
  const featured = [...songs].reverse().sort((a, b) => b.fav - a.fav).slice(0, 4);
  $('featuredSection').hidden = view !== 'home' || !featured.length;
  $('featured').replaceChildren(...featured.map(song => {
    const card = makeEl('button');
    const cover = makeEl('div', 'cover');
    setCover(cover, song);
    card.append(cover, makeEl('strong', '', song.title), makeEl('span', 'muted', song.artist));
    card.onclick = () => startFrom(song.id, featured);
    return card;
  }));

  renderPlaylistBar();
  $('empty').hidden = list.length > 0;
  $('emptyText').textContent = songs.length
    ? 'Tidak ada lagu di sini.'
    : 'Koleksimu masih kosong. Tekan "+ Add Songs" untuk memasukkan lagu.';
}

function renderPlaylistBar() {
  const bar = $('playlistBar');
  bar.hidden = view !== 'playlist';
  const buttons = playlists.map((playlist, index) => {
    const button = makeEl('button', index === activePlaylist ? 'active' : '', playlist.name);
    button.onclick = () => { activePlaylist = index; render(); };
    return button;
  });
  const create = makeEl('button', '', '+ Playlist baru');
  create.onclick = () => {
    const name = prompt('Nama playlist:')?.trim();
    if (name) activePlaylist = getPlaylist(name);
    saveState(); render();
  };
  buttons.push(create);
  if (playlists.length) {
    const remove = makeEl('button', '', 'Hapus playlist ini');
    remove.onclick = () => {
      if (!confirm(`Hapus playlist "${playlists[activePlaylist].name}"? Lagunya tetap tersimpan.`)) return;
      playlists.splice(activePlaylist, 1);
      activePlaylist = 0;
      saveState(); render();
    };
    buttons.push(remove);
  }
  bar.replaceChildren(...buttons);
}

// Cari playlist berdasarkan nama, buat jika belum ada
function getPlaylist(name) {
  let index = playlists.findIndex(p => p.name.toLowerCase() === name.toLowerCase());
  if (index < 0) index = playlists.push({ name, ids: [] }) - 1;
  return index;
}

// ===== Pemutar =====
function startFrom(id, list) {
  queue = list.map(song => song.id);
  history = [];
  played.clear();
  failed.clear();
  playSong(id);
}

function playSong(id, { autoplay = true, remember = true } = {}) {
  const song = findSong(id);
  if (!song) return stop();
  if (remember && currentId && currentId !== id) history.push(currentId);
  currentId = id;
  played.add(id);
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = URL.createObjectURL(song.blob);
  audio.src = audioUrl;
  if (autoplay) resume();
  recent = [id, ...recent.filter(item => item !== id)].slice(0, 30);
  saveState();
  $('title').textContent = song.title;
  $('artist').textContent = song.artist;
  setCover($('cover'), song);
  render();
}

// Kegagalan file ditangani oleh event "error"
function resume() {
  audio.play().catch(error => {
    if (error.name === 'NotAllowedError') toast('Tekan Play untuk memulai lagu.');
  });
}

function stop() {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  currentId = null;
  $('title').textContent = 'Belum ada lagu';
  $('artist').textContent = 'Pilih lagu untuk diputar';
  setCover($('cover'), null);
  $('seek').value = 0;
  $('current').textContent = $('duration').textContent = '0:00';
  render();
}

// auto = true jika dipanggil otomatis (lagu selesai / gagal)
function pickNext(auto) {
  const usable = queue.filter(id => findSong(id) && !failed.has(id));
  if (!usable.length) return null;
  const loop = prefs.repeat === 'all';
  if (prefs.shuffle) {
    let pool = usable.filter(id => !played.has(id) && id !== currentId);
    if (!pool.length) {
      if (auto && !loop) return null;
      played.clear();
      pool = usable.filter(id => id !== currentId);
      if (!pool.length) pool = usable;
    }
    return pool[Math.floor(Math.random() * pool.length)];
  }
  const after = queue.slice(queue.indexOf(currentId) + 1).find(id => usable.includes(id));
  return after ?? (auto && !loop ? null : usable[0]);
}

function next(auto = false) {
  const id = pickNext(auto);
  if (id) playSong(id);
}

function previous() {
  if (!currentId) return;
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  let id = history.pop();
  while (id && !findSong(id)) id = history.pop();
  if (!id) id = queue[(queue.indexOf(currentId) - 1 + queue.length) % queue.length];
  playSong(id, { remember: false });
}

function togglePlay() {
  if (!currentId) {
    const list = visibleSongs().length ? visibleSongs() : songs;
    if (list.length) startFrom(list[0].id, list);
    else toast('Tambahkan lagu dulu.');
  } else if (audio.paused) resume();
  else audio.pause();
}

// ===== Menambah lagu =====
function readTags(file) {
  return new Promise(resolve => {
    if (!window.jsmediatags) return resolve({});   // offline: pakai nama file
    window.jsmediatags.read(file, {
      onSuccess: result => resolve(result.tags),
      onError: () => resolve({})
    });
  });
}

// Sekaligus mengecek apakah browser mendukung file ini
function readDuration(file) {
  return new Promise((resolve, reject) => {
    const probe = new Audio();
    const url = URL.createObjectURL(file);
    const done = callback => { URL.revokeObjectURL(url); callback(); };
    probe.onloadedmetadata = () => done(() => resolve(Number.isFinite(probe.duration) ? probe.duration : 0));
    probe.onerror = () => done(() => reject(new Error('Format tidak didukung')));
    probe.src = url;
  });
}

async function addSongs(files) {
  let added = 0;
  const problems = [];
  navigator.storage?.persist?.();   // minta browser agar data tidak dibuang otomatis
  for (const file of files) {
    if (songs.some(s => s.fileName === file.name && s.blob.size === file.size)) {
      problems.push(`${file.name} (sudah ada)`);
      continue;
    }
    try {
      const [duration, tags] = await Promise.all([readDuration(file), readTags(file)]);
      const picture = tags.picture;
      const song = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        fileName: file.name,
        title: tags.title || file.name.replace(/\.[^.]+$/, ''),
        artist: tags.artist || 'Penyanyi tidak diketahui',
        duration,
        cover: picture ? new Blob([new Uint8Array(picture.data)], { type: picture.format }) : null,
        blob: file,
        fav: false,
        addedAt: Date.now()
      };
      await dbRun('readwrite', store => store.put(song));
      songs.push(song);
      if (currentId) queue.push(song.id);
      added++;
    } catch (error) {
      const full = error?.name === 'QuotaExceededError';
      problems.push(`${file.name} (${full ? 'penyimpanan penuh' : 'gagal dibaca/disimpan'})`);
    }
  }
  render();
  toast(`${added} lagu ditambahkan.` + (problems.length ? ` Dilewati: ${problems.join(', ')}` : ''));
  checkStorage();
  window.scheduleSync?.();
}

// ===== Menghapus lagu =====
async function deleteSong(id) {
  if (!confirm(`Hapus "${findSong(id).title}" dari koleksi?`)) return;
  try { await dbRun('readwrite', store => store.delete(id)); }
  catch { return toast('Gagal menghapus. Coba lagi.'); }

  const wasCurrent = id === currentId;
  const wasPlaying = !audio.paused;
  let nextId = wasCurrent ? pickNext(false) : null;
  if (nextId === id) nextId = null;

  window.markDeleted?.(id);
  songs = songs.filter(song => song.id !== id);
  queue = queue.filter(item => item !== id);
  recent = recent.filter(item => item !== id);
  playlists.forEach(p => { p.ids = p.ids.filter(item => item !== id); });
  URL.revokeObjectURL(coverUrls.get(id));
  coverUrls.delete(id);
  saveState();

  if (!wasCurrent) render();
  else if (nextId) playSong(nextId, { autoplay: wasPlaying, remember: false });
  else stop();
  toast('Lagu dihapus.');
  checkStorage();
}

async function checkStorage() {
  if (!navigator.storage?.estimate) return;
  const { usage, quota } = await navigator.storage.estimate();
  const percent = quota ? (usage / quota) * 100 : 0;
  $('storageInfo').textContent = `Penyimpanan: ${(usage / 1048576).toFixed(0)} MB (${percent.toFixed(1)}%)`;
  if (percent > 80) toast('Penyimpanan browser hampir penuh. Hapus lagu yang tidak dipakai.');
}

// ===== Event =====
$('addBtn').onclick = () => $('fileInput').click();
$('fileInput').onchange = async event => {
  const files = [...event.target.files];
  event.target.value = '';
  $('addBtn').disabled = true;
  toast('Menyimpan lagu…');
  await addSongs(files);
  $('addBtn').disabled = false;
};

$('nav').onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  view = button.dataset.view;
  $('nav').querySelector('.active').classList.remove('active');
  button.classList.add('active');
  render();
};

$('songList').onclick = async event => {
  const row = event.target.closest('li');
  if (!row) return;
  const id = row.dataset.id;
  const action = event.target.closest('button')?.dataset.action ?? 'play';
  const song = findSong(id);
  if (action === 'play') startFrom(id, visibleSongs());
  if (action === 'delete') deleteSong(id);
  if (action === 'fav') {
    song.fav = !song.fav;
    window.markFav?.(id);
    try { await dbRun('readwrite', store => store.put(song)); }
    catch { song.fav = !song.fav; toast('Gagal menyimpan favorit.'); }
    render();
  }
  if (action === 'add') {
    const names = playlists.map(p => p.name).join(', ') || 'belum ada';
    const name = prompt(`Masukkan nama playlist (baru atau yang ada: ${names})`)?.trim();
    if (!name) return;
    const playlist = playlists[getPlaylist(name)];
    if (!playlist.ids.includes(id)) playlist.ids.push(id);
    saveState();
    toast(`Masuk ke playlist "${playlist.name}".`);
  }
  if (action === 'remove') {
    const playlist = playlists[activePlaylist];
    playlist.ids = playlist.ids.filter(item => item !== id);
    saveState();
    render();
  }
};

$('search').oninput = render;
$('sort').onchange = render;
$('play').onclick = togglePlay;
$('next').onclick = () => next();
$('prev').onclick = previous;

function updateModes() {
  $('shuffle').classList.toggle('on', prefs.shuffle);
  $('repeat').classList.toggle('on', prefs.repeat !== 'off');
  $('repeat').textContent = { off: '↻', all: '↻ All', one: '↻ 1' }[prefs.repeat];
}
$('shuffle').onclick = () => {
  prefs.shuffle = !prefs.shuffle;
  played.clear();
  if (currentId) played.add(currentId);
  saveState(); updateModes();
};
$('repeat').onclick = () => {
  prefs.repeat = { off: 'all', all: 'one', one: 'off' }[prefs.repeat];
  saveState(); updateModes();
  toast({ off: 'Repeat mati', all: 'Repeat All', one: 'Ulangi satu lagu' }[prefs.repeat]);
};

$('volume').oninput = event => {
  audio.volume = prefs.volume = Number(event.target.value);
  audio.muted = false;
  saveState();
};
$('mute').onclick = () => { audio.muted = !audio.muted; };
audio.onvolumechange = () => { $('mute').textContent = audio.muted ? 'Unmute' : 'Mute'; };

$('seek').oninput = event => {
  if (Number.isFinite(audio.duration)) audio.currentTime = (event.target.value / 100) * audio.duration;
};
audio.ontimeupdate = () => {
  $('current').textContent = formatTime(audio.currentTime);
  if (audio.duration > 0) $('seek').value = (audio.currentTime / audio.duration) * 100;
};
audio.onloadedmetadata = () => { $('duration').textContent = formatTime(audio.duration); };

function updatePlayState() {
  $('play').textContent = audio.paused ? '▶' : '❚❚';
  $('eq').classList.toggle('playing', !audio.paused);
}
audio.onplay = audio.onpause = audio.onemptied = updatePlayState;
audio.onplaying = () => failed.clear();

// Otomatis lanjut ke lagu berikutnya
audio.onended = () => {
  if (prefs.repeat === 'one') { audio.currentTime = 0; resume(); }
  else next(true);
  updatePlayState();
};
audio.onerror = () => {
  if (!currentId) return;
  failed.add(currentId);
  toast(`"${findSong(currentId).title}" gagal diputar.`);
  next(true);
};

// ===== Mulai =====
async function init() {
  const hour = new Date().getHours();
  const time = hour < 11 ? 'pagi' : hour < 15 ? 'siang' : hour < 18 ? 'sore' : 'malam';
  $('greeting').textContent = `Selamat ${time}`;
  audio.volume = $('volume').value = prefs.volume;
  updateModes();
  try {
    songs = (await dbRun('readonly', store => store.getAll())).sort((a, b) => a.addedAt - b.addedAt);
  } catch {
    toast('Penyimpanan browser tidak bisa dibuka. Jangan gunakan mode privat.');
  }
  render();
  checkStorage();
}
init();
