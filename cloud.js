'use strict';

// ===== ISI DUA BARIS INI dari dashboard Supabase =====
const SUPABASE_URL = 'https://mteitkqchkiamwvnzanc.supabase.co';
const SUPABASE_KEY = 'sb_publishable_33DQZ-sB4xfhe1VIB2nK9A_0aNLDjvp';   // JANGAN pakai secret / service_role key

const client = window.supabase?.createClient(SUPABASE_URL, SUPABASE_KEY);
const MAX_SIZE = 50 * 1024 * 1024;   // batas per file paket gratis
let user = null;
let syncing = false;
let syncAgain = false;
let syncTimer;

// Lempar error agar ditangani oleh try/catch
const check = ({ data, error }) => { if (error) throw error; return data; };
const bucket = () => client.storage.from('music');

// Catat perubahan, supaya tetap terkirim walau sedang offline
function remember(key, id) {
  localStorage.setItem(key, JSON.stringify([...new Set([...load(key, []), id])]));
  scheduleSync();
}
const forget = (key, id) =>
  localStorage.setItem(key, JSON.stringify(load(key, []).filter(item => item !== id)));
window.markDeleted = id => remember('deletedIds', id);
window.markFav = id => remember('favIds', id);

function scheduleSync() {
  clearTimeout(syncTimer);
  if (user) syncTimer = setTimeout(sync, 2000);
}
window.scheduleSync = scheduleSync;

async function removeLocal(id) {
  if (id === currentId) stop();
  await dbRun('readwrite', store => store.delete(id));
  songs = songs.filter(song => song.id !== id);
  queue = queue.filter(item => item !== id);
}

async function upload(song) {
  const path = `${user.id}/${song.id}`;
  check(await bucket().upload(path, song.blob, { upsert: true, contentType: song.blob.type || 'audio/mpeg' }));
  if (song.cover) check(await bucket().upload(`${path}.cover`, song.cover, { upsert: true, contentType: song.cover.type || 'image/jpeg' }));
  check(await client.from('songs').upsert({
    id: song.id, title: song.title, artist: song.artist, duration: song.duration,
    file_name: song.fileName, size: song.blob.size, fav: song.fav,
    added_at: song.addedAt, has_cover: Boolean(song.cover)
  }));
}

async function download(row) {
  const path = `${user.id}/${row.id}`;
  const song = {
    id: row.id, title: row.title, artist: row.artist, duration: row.duration,
    fileName: row.file_name, fav: row.fav, addedAt: row.added_at,
    blob: check(await bucket().download(path)),
    cover: row.has_cover ? check(await bucket().download(`${path}.cover`)) : null
  };
  await dbRun('readwrite', store => store.put(song));
  songs.push(song);
}

async function syncSongs() {
  // 1. Kirim penghapusan
  for (const id of load('deletedIds', [])) {
    check(await client.from('songs').update({ deleted: true }).eq('id', id));
    check(await bucket().remove([`${user.id}/${id}`, `${user.id}/${id}.cover`]));
    forget('deletedIds', id);
  }
  const rows = check(await client.from('songs').select('*'));
  const skipped = [];

  // 2. Ambil perubahan dari perangkat lain
  for (const row of rows) {
    const local = findSong(row.id);
    if (row.deleted) { if (local) await removeLocal(row.id); continue; }
    if (load('deletedIds', []).includes(row.id)) continue;
    if (!local) {
      // File yang sama sudah ditambahkan di perangkat ini: pakai versi online
      const twin = songs.find(s => s.fileName === row.file_name && s.blob.size === row.size);
      if (twin) await removeLocal(twin.id);
      try { await download(row); render(); }
      catch { skipped.push(row.title); }
    } else if (load('favIds', []).includes(row.id)) {
      check(await client.from('songs').update({ fav: local.fav }).eq('id', row.id));
      forget('favIds', row.id);
    } else if (local.fav !== row.fav) {
      local.fav = row.fav;
      await dbRun('readwrite', store => store.put(local));
    }
  }

  // 3. Unggah lagu yang belum ada di online
  const online = new Set(rows.map(row => row.id));
  for (const song of songs.filter(s => !online.has(s.id))) {
    if (song.blob.size > MAX_SIZE) { skipped.push(`${song.title} (lebih dari 50 MB)`); continue; }
    toast(`Mengunggah "${song.title}"…`);
    try { await upload(song); }
    catch { skipped.push(song.title); }
  }
  return skipped;
}

async function syncPlaylists() {
  const row = check(await client.from('user_data').select('playlists').maybeSingle());
  const last = localStorage.getItem('syncedPlaylists');
  let changed = JSON.stringify(playlists) !== last;
  if (last === null && row) {
    // Pertama kali di perangkat ini: gabungkan berdasarkan nama
    for (const remote of row.playlists) {
      const target = playlists[getPlaylist(remote.name)];
      target.ids = [...new Set([...target.ids, ...remote.ids])];
    }
    changed = true;
  }
  if (changed || !row) check(await client.from('user_data').upsert({ user_id: user.id, playlists }));
  else playlists = row.playlists;
  activePlaylist = Math.min(activePlaylist, Math.max(playlists.length - 1, 0));
  localStorage.setItem('syncedPlaylists', JSON.stringify(playlists));
  localStorage.setItem('playlists', JSON.stringify(playlists));
}

async function sync() {
  if (!user) return;
  if (syncing) { syncAgain = true; return; }
  syncing = true;
  try {
    await ready;
    const skipped = await syncSongs();
    await syncPlaylists();
    render();
    if (skipped.length) toast(`Belum tersinkron: ${skipped.join(', ')}`);
    $('account').textContent = 'Logout (tersinkron)';
  } catch (error) {
    toast(`Sinkronisasi gagal: ${error.message}`);
    $('account').textContent = 'Logout (belum tersinkron)';
  }
  syncing = false;
  if (syncAgain) { syncAgain = false; scheduleSync(); }
}

// Tunggu lagu lokal selesai dimuat
const ready = dbRun('readonly', store => store.count())
  .then(count => new Promise(resolve => {
    const wait = () => songs.length >= count ? resolve() : setTimeout(wait, 100);
    wait();
  }));

function setUser(next) {
  const owner = localStorage.getItem('owner');
  if (next && owner && owner !== next.id) {
    toast('Perangkat ini terhubung ke akun lain.');
    client.auth.signOut();
    return;
  }
  const isNew = next?.id !== user?.id;
  user = next;
  if (user) localStorage.setItem('owner', user.id);
  $('account').textContent = user ? 'Logout' : 'Login sinkronisasi';
  if (user && isNew) scheduleSync();
}

$('account').onclick = async () => {
  if (!client) return toast('Library Supabase gagal dimuat. Periksa internet.');
  if (user) await client.auth.signOut();
  else $('loginBox').showModal();
};
$('loginForm').onsubmit = async event => {
  if (event.submitter.value !== 'login') return;
  const { error } = await client.auth.signInWithPassword({ email: $('email').value, password: $('password').value });
  $('password').value = '';
  if (error) toast(`Login gagal: ${error.message}`);
};
client?.auth.onAuthStateChange((event, session) => setUser(session?.user ?? null));
window.addEventListener('focus', scheduleSync);
window.addEventListener('online', scheduleSync);
