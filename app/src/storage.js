// Offline storage for the big map files.
//
// Where the files are kept:
// - Most browsers (Chrome, Android, desktop): the browser's Cache store, each file in 8 MB pieces.
//   The private file system (OPFS) was used before, but Chrome on Android can lose its files
//   while the rest of the site's storage survives, so it isn't relied on there.
//   Pieces also make an interrupted download easy to carry on: each piece is either saved or not.
// - iPhone and iPad: the private file system, as before (Safari's Cache store isn't tested with
//   files this big).
// Either way the map reads a saved file with File.slice(), so only the parts on screen are loaded.

import { FetchSource, FileSource } from 'pmtiles';

const META_KEY = 'lakes-offline';
const CACHE = 'lakes-map';
const PIECE = 8 * 1024 * 1024;

const ua = navigator.userAgent;
const IOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const useCache = typeof caches !== 'undefined' && !IOS;

const pieceCount = (size) => Math.max(1, Math.ceil(size / PIECE));
const pieceUrl = (name, i) => new URL(`offline-store/${encodeURIComponent(name)}/${i}`, location.href).href;

/** Wraps a PMTiles source so it has a short fixed name for the pmtiles:// protocol. */
export class NamedSource {
  constructor(key, inner) {
    this.key = key;
    this.inner = inner;
  }
  getKey() {
    return this.key;
  }
  getBytes(offset, length, signal, etag) {
    return this.inner.getBytes(offset, length, signal, etag);
  }
}

function opfsOk() {
  // saving needs createWritable too (older iPhone Safari has getDirectory without it)
  return !!(navigator.storage && navigator.storage.getDirectory &&
    typeof FileSystemFileHandle !== 'undefined' && 'createWritable' in FileSystemFileHandle.prototype);
}

/** Can this browser keep the map for use with no signal? */
export function canSaveOffline() {
  return useCache || opfsOk();
}

// A short on-device record of what happened to the offline map (kept on this phone, never sent):
// shown under Menu → Storage check, so a map that goes missing can be explained.
const LOG_KEY = 'lakes-log';
export function note(msg) {
  try {
    const log = JSON.parse(localStorage.getItem(LOG_KEY) || '[]');
    log.push(`${new Date().toISOString().slice(5, 19).replace('T', ' ')} ${msg}`);
    localStorage.setItem(LOG_KEY, JSON.stringify(log.slice(-60)));
  } catch {
    /* storage full or blocked: nothing to record into */
  }
}

// Markers saved next to the map when a download finishes: a time in IndexedDB and in a tiny cache of
// its own. If the map goes missing, which markers went with it shows how much was wiped: everything
// the browser manages for this site (the browser or the phone cleared it), or only the big map pieces.
const MARK_CACHE = 'lakes-marker';
const MARK_DB = 'lakes-marker';
const LOST_KEY = 'lakes-lost-noted';

function markDb(write) {
  return new Promise((resolve) => {
    try {
      const open = indexedDB.open(MARK_DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore('m');
      open.onerror = () => resolve(null);
      open.onsuccess = () => {
        const db = open.result;
        try {
          const store = db.transaction('m', write ? 'readwrite' : 'readonly').objectStore('m');
          const req = write ? store.put(write, 'saved') : store.get('saved');
          req.onsuccess = () => resolve(write || req.result || null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        } finally {
          db.close();
        }
      };
    } catch {
      resolve(null);
    }
  });
}

async function writeMarkers() {
  const when = new Date().toISOString();
  await markDb(when);
  try {
    const cache = await caches.open(MARK_CACHE);
    await cache.put(new URL('offline-store/marker', location.href).href, new Response(when));
  } catch {
    /* no Cache store here (iPhone uses the file system): the IndexedDB marker is enough */
  }
  localStorage.removeItem(LOST_KEY);
}

/** What is left of everything this site saved, on one line. Looks without creating anything. */
export async function wipeScope() {
  const out = [];
  try {
    const names = typeof caches !== 'undefined' ? await caches.keys() : [];
    out.push(`caches: ${names.map((n) => (n.includes('-precache-') ? 'app-shell' : n)).join(', ') || 'none'}`);
    let mark = 'no';
    if (names.includes(MARK_CACHE)) {
      const res = await (await caches.open(MARK_CACHE)).match(new URL('offline-store/marker', location.href).href);
      if (res) mark = await res.text();
    }
    out.push(`cache marker: ${mark}`);
  } catch (e) {
    out.push(`caches: ${e.name}`);
  }
  out.push(`db marker: ${(await markDb()) || 'no'}`);
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    out.push(`worker: ${reg ? 'registered' : 'none'}${navigator.serviceWorker?.controller ? ', in control' : ', not in control'}`);
  } catch (e) {
    out.push(`worker: ${e.name}`);
  }
  try {
    const est = await navigator.storage?.estimate?.();
    const parts = Object.entries(est?.usageDetails || {}).map(([k, v]) => `${k} ${(v / 1e6).toFixed(1)}`);
    out.push(`used ${((est?.usage || 0) / 1e6).toFixed(1)} MB${parts.length ? ` (${parts.join(', ')})` : ''}`);
    out.push(`persisted ${navigator.storage?.persisted ? await navigator.storage.persisted() : 'n/a'}`);
  } catch {
    /* no estimate here */
  }
  return out.join(' · ');
}

/** Call first thing on opening, before anything reads the saved map (reading re-creates an empty cache). */
export async function scopeAtOpen() {
  if (!savedMeta()) return null;
  return wipeScope();
}

/** The first time a saved map is found missing, record what was left (later opens would only repeat it). */
export function noteLost(scope) {
  if (!scope || localStorage.getItem(LOST_KEY)) return;
  note(`left at first open after loss: ${scope}`);
  try {
    localStorage.setItem(LOST_KEY, '1');
  } catch {
    /* ignore */
  }
}

function savedMeta() {
  try {
    return JSON.parse(localStorage.getItem(META_KEY)) || null;
  } catch {
    return null;
  }
}

export function offlineMeta() {
  return savedMeta();
}

/** One saved file from the Cache store, put back together from its pieces, or null if any is missing. */
async function fromCache(cache, f) {
  const blobs = [];
  for (let i = 0; i < pieceCount(f.size); i++) {
    const res = await cache.match(pieceUrl(f.name, i));
    if (!res) return null;
    blobs.push(await res.blob());
  }
  const file = new File(blobs, f.name);
  return file.size === f.size ? file : null;
}

async function fromOpfs(dir, f) {
  const file = await dir.getFileHandle(f.name).then((h) => h.getFile()).catch(() => null);
  return file && file.size === f.size ? file : null;
}

/** Reads every file in `files` from one store: {kind: File}, or null (with the reason noted). */
async function readAll(files, store) {
  try {
    const box = store === 'cache' ? await caches.open(CACHE) : await navigator.storage.getDirectory();
    const out = {};
    for (const [kind, f] of Object.entries(files)) {
      const file = store === 'cache' ? await fromCache(box, f) : await fromOpfs(box, f);
      if (!file) {
        note(`open: ${f.name} is missing or incomplete (${store})`);
        return null;
      }
      out[kind] = file;
    }
    return out;
  } catch (e) {
    note(`open: couldn't read saved map (${store}, ${e.name}: ${e.message})`);
    return null;
  }
}

/** Returns {terrain: File, map: File, …, version} if a complete offline copy is saved, else null. */
export async function loadOffline() {
  const meta = savedMeta();
  if (!meta) return null;
  const store = meta.store || 'opfs'; // copies saved before the Cache store have no `store`
  if (store === 'cache' ? !useCache : !opfsOk()) return null;
  const files = await readAll(meta.files, store);
  return files && { ...files, version: meta.version };
}

function writeMeta(manifest, store) {
  localStorage.setItem(META_KEY, JSON.stringify({ version: manifest.version, files: manifest.files, bounds: manifest.bounds, store }));
}

/**
 * The saved-map record can be lost while the files themselves are still there.
 * If every file the server lists is saved at the right size, rebuild the record and use them.
 */
export async function recoverOffline(manifest) {
  if (!manifest || !canSaveOffline()) return null;
  const store = useCache ? 'cache' : 'opfs';
  const files = await readAll(manifest.files, store);
  if (!files) return null;
  writeMeta(manifest, store);
  return { ...files, version: manifest.version };
}

/** How much of a download that stopped part-way is already saved (bytes), or 0. */
export async function partialOffline(manifest) {
  if (!manifest || !canSaveOffline()) return 0;
  let got = 0;
  try {
    if (useCache) {
      const cache = await caches.open(CACHE);
      for (const f of Object.values(manifest.files)) {
        for (let i = 0; i < pieceCount(f.size); i++) {
          const res = await cache.match(pieceUrl(f.name, i));
          if (res) got += +res.headers.get('x-len') || 0;
        }
      }
    } else {
      const dir = await navigator.storage.getDirectory();
      for (const f of Object.values(manifest.files)) {
        const file = await dir.getFileHandle(f.name).then((h) => h.getFile()).catch(() => null);
        if (file) got += Math.min(file.size, f.size);
      }
    }
  } catch {
    return 0;
  }
  return got;
}

/** Download every map file for offline use. onProgress(fraction). */
export async function downloadOffline(manifest, onProgress) {
  if (!canSaveOffline()) throw new Error('This browser cannot store files offline.');
  if (navigator.storage?.persist) note(`download: persist ${await navigator.storage.persist().catch(() => 'failed')}`);
  const store = useCache ? 'cache' : 'opfs';
  if (store === 'cache') await toCache(manifest, onProgress);
  else await toOpfs(manifest, onProgress);
  writeMeta(manifest, store);
  // check the saved copy reads back whole before saying it's saved
  if (!(await loadOffline())) {
    note('download: saved copy did not read back');
    throw new Error('the saved copy could not be read back');
  }
  await writeMarkers();
  note(`download: finished and checked (${store})`);
  if (store === 'cache') {
    // free the space used by a copy saved the old way
    try {
      const dir = await navigator.storage.getDirectory();
      for await (const name of dir.keys()) await dir.removeEntry(name).catch(() => {});
    } catch {
      /* nothing there, or the file system isn't working: either way nothing to free */
    }
  }
}

async function toCache(manifest, onProgress) {
  const cache = await caches.open(CACHE);
  const total = Object.values(manifest.files).reduce((s, f) => s + f.size, 0);
  let done = 0;
  for (const f of Object.values(manifest.files)) {
    for (let i = 0; i < pieceCount(f.size); i++) {
      const start = i * PIECE;
      const len = Math.min(PIECE, f.size - start);
      const url = pieceUrl(f.name, i);
      // saved on an earlier try: keep it
      const have = await cache.match(url);
      if (have && +have.headers.get('x-len') === len) {
        done += len;
        onProgress(done / total);
        continue;
      }
      const res = await fetch(`tiles/${f.name}`, { headers: { Range: `bytes=${start}-${start + len - 1}` }, cache: 'no-store' });
      const whole = res.status === 200 && start === 0 && len === f.size; // a small file sent whole
      if (res.status !== 206 && !whole) throw new Error(`Download failed (${res.status})`);
      const buf = new Uint8Array(len);
      let at = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        if (at + value.byteLength > len) throw new Error(`${f.name} came out the wrong size`);
        buf.set(value, at);
        at += value.byteLength;
        onProgress((done + at) / total);
      }
      if (at !== len) throw new Error(`${f.name} came out the wrong size`);
      await cache.put(url, new Response(buf, { headers: { 'content-type': 'application/octet-stream', 'x-len': String(len) } }));
      done += len;
    }
  }
  // remove pieces of files from older versions
  const keep = new Set(Object.values(manifest.files).map((f) => encodeURIComponent(f.name)));
  for (const req of await cache.keys()) {
    const m = /offline-store\/([^/]+)\//.exec(req.url);
    if (m && !keep.has(m[1])) await cache.delete(req);
  }
}

async function toOpfs(manifest, onProgress) {
  const dir = await navigator.storage.getDirectory();
  const total = Object.values(manifest.files).reduce((s, f) => s + f.size, 0);
  let done = 0;
  for (const f of Object.values(manifest.files)) {
    // already saved under this name (unchanged since the last download): keep it
    const have = await dir.getFileHandle(f.name).then((h) => h.getFile()).catch(() => null);
    if (have && have.size === f.size) {
      done += f.size;
      onProgress(done / total);
      continue;
    }
    // a download that stopped part-way carries on from where it got to, rather than starting again
    const from = have && have.size < f.size ? have.size : 0;
    const res = await fetch(`tiles/${f.name}`, from ? { headers: { Range: `bytes=${from}-` } } : {});
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    const resuming = from > 0 && res.status === 206;
    const handle = await dir.getFileHandle(f.name, { create: true });
    // Written in steps: each step is committed to the phone's storage, so if the app is closed or
    // killed part-way, the next try carries on from the last step instead of from nothing.
    const STEP = 16 * 1024 * 1024;
    let pos = resuming ? from : 0;
    let writable = await handle.createWritable({ keepExistingData: resuming });
    if (resuming) {
      await writable.seek(pos);
      done += pos;
      onProgress(done / total);
    }
    let sinceCommit = 0;
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        await writable.write(value);
        pos += value.byteLength;
        done += value.byteLength;
        sinceCommit += value.byteLength;
        onProgress(done / total);
        if (sinceCommit >= STEP) {
          await writable.close();
          writable = await handle.createWritable({ keepExistingData: true });
          await writable.seek(pos);
          sinceCommit = 0;
        }
      }
      await writable.close();
    } catch (err) {
      // keep what has arrived (close commits it), so trying again carries on from here
      await writable.close().catch(() => writable.abort().catch(() => {}));
      reader.cancel().catch(() => {});
      throw err;
    }
    const got = (await handle.getFile()).size;
    if (got !== f.size) throw new Error(`${f.name} came out the wrong size`);
  }
  // remove files from older versions
  const keep = new Set(Object.values(manifest.files).map((f) => f.name));
  for await (const name of dir.keys()) {
    if (/\.(pmtiles|lkp|json)$/.test(name) && !keep.has(name)) await dir.removeEntry(name).catch(() => {});
  }
}

/** Everything the app can see about its saved map, as plain text. */
export async function storageReport(manifest) {
  const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
  const out = [];
  const scope = await wipeScope(); // before the checks below, which re-create an empty cache
  const standalone = matchMedia('(display-mode: standalone)').matches;
  out.push(`app: ${standalone ? 'installed' : 'browser tab'} · ${location.host}`);
  out.push(`browser: ${(ua.match(/(Chrome|CriOS|Firefox|SamsungBrowser|Version)\/[\d.]+/) || ['?'])[0]} · ${/Android/.test(ua) ? 'Android' : navigator.platform}`);
  try {
    out.push(`persisted: ${navigator.storage?.persisted ? await navigator.storage.persisted() : 'n/a'}`);
    const est = await navigator.storage?.estimate?.();
    if (est) out.push(`used ${mb(est.usage || 0)} of ${mb(est.quota || 0)}`);
  } catch (e) {
    out.push(`storage: ${e.name}`);
  }
  const meta = savedMeta();
  out.push(`record: ${meta ? `yes, ${meta.version}, ${meta.store || 'opfs'}` : 'none'}`);
  out.push(`server map: ${manifest ? manifest.version : 'not reached'}`);
  out.push(`saves to: ${useCache ? 'cache' : opfsOk() ? 'opfs' : 'nowhere (not supported)'}`);
  out.push(`now: ${scope}`);
  const files = Object.values(manifest?.files || meta?.files || {});
  if (useCache) {
    try {
      const cache = await caches.open(CACHE);
      for (const f of files) {
        let n = 0;
        let bytes = 0;
        const total = pieceCount(f.size);
        for (let i = 0; i < total; i++) {
          const res = await cache.match(pieceUrl(f.name, i));
          if (res) {
            n++;
            bytes += +res.headers.get('x-len') || 0;
          }
        }
        out.push(`cache ${f.name}: ${n === total && bytes === f.size ? 'ok' : `${n} of ${total} pieces`} (${mb(bytes)})`);
      }
    } catch (e) {
      out.push(`cache: ${e.name} ${e.message}`);
    }
  }
  // the private file system: what's in it, and does writing a small test file work at all
  if (opfsOk()) {
    try {
      const dir = await navigator.storage.getDirectory();
      const names = [];
      for await (const [name, h] of dir.entries()) names.push(h.kind === 'file' ? `${name} ${mb((await h.getFile()).size)}` : `${name}/`);
      out.push(`opfs files: ${names.join(', ') || 'none'}`);
    } catch (e) {
      out.push(`opfs files: ${e.name}`);
    }
    try {
      const dir = await navigator.storage.getDirectory();
      const h = await dir.getFileHandle('probe.txt', { create: true });
      const w = await h.createWritable();
      await w.write('x'.repeat(1024));
      await w.close();
      const back = (await h.getFile()).size;
      await dir.removeEntry('probe.txt');
      out.push(`opfs test: ${back === 1024 ? 'works' : `read back ${back} bytes`}`);
    } catch (e) {
      out.push(`opfs test: ${e.name} ${e.message}`);
    }
  }
  let log = [];
  try {
    log = JSON.parse(localStorage.getItem(LOG_KEY) || '[]');
  } catch {
    /* ignore */
  }
  return `${out.join('\n')}\n\nwhat happened:\n${log.join('\n') || '(nothing yet)'}`;
}

/** Sources for the map: the offline copy if there is one, otherwise straight from the server. */
export function makeSources(offline, manifest) {
  const out = {};
  if (offline) {
    for (const [kind, file] of Object.entries(offline)) {
      if (kind !== 'version' && file.name.endsWith('.pmtiles')) out[kind] = new NamedSource(kind, new FileSource(file));
    }
    return out;
  }
  const base = new URL('tiles/', location.href);
  for (const [kind, f] of Object.entries(manifest.files)) {
    if (!f.name.endsWith('.pmtiles')) continue; // e.g. the path network, loaded separately
    out[kind] = new NamedSource(kind, new FetchSource(new URL(f.name, base).href));
  }
  return out;
}
