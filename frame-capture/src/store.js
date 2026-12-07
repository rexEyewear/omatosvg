// On-device persistence (IndexedDB) so a reload or a trip to the camera app
// never loses accepted views. Falls back to memory if IndexedDB is unavailable.
const DB = 'frame-capture', VER = 1;
let dbp = null;
const mem = { scans: new Map(), images: new Map() };
function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve) => {
    if (!('indexedDB' in self)) return resolve(null);
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('scans', { keyPath: 'id' }); d.createObjectStore('images'); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => resolve(null);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await open();
  if (!d) { const r = fn(null, mem[store]); return r && typeof r === 'object' && 'result' in r ? r.result : undefined; }
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req && 'result' in req ? req.result : undefined);
    t.onerror = () => rej(t.error);
  });
}
export const saveScan = s => tx('scans', 'readwrite', (os, m) => os ? os.put(structuredClone(s)) : m.set(s.id, structuredClone(s)));
export const getScan = id => tx('scans', 'readonly', (os, m) => os ? os.get(id) : { result: m.get(id) });
export const allScans = () => tx('scans', 'readonly', (os, m) => os ? os.getAll() : { result: [...m.values()] });
export const deleteScan = id => tx('scans', 'readwrite', (os, m) => os ? os.delete(id) : m.delete(id));
export const putImage = (k, blob) => tx('images', 'readwrite', (os, m) => os ? os.put(blob, k) : m.set(k, blob));
export const getImage = k => tx('images', 'readonly', (os, m) => os ? os.get(k) : { result: m.get(k) });
export const deleteImage = k => tx('images', 'readwrite', (os, m) => os ? os.delete(k) : m.delete(k));
