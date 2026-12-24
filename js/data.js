// Data layer: reads Firebase Realtime Database (live), or generates demo data with ?demo=1
import { firebaseConfig, DB_ROOT, FIREBASE_VER } from './firebase-config.js';

export const isDemo = new URLSearchParams(location.search).has('demo');

export function demoData() {
  const now = Math.floor(Date.now() / 1000), day = 86400, out = [];
  const spots = [
    { lat: 22.5760, lon: 88.3600, base: { ph: 7.5, tds: 240, temp: 27, turb: 2.0 } },   // clean lake north ghat
    { lat: 22.5726, lon: 88.3665, base: { ph: 7.9, tds: 480, temp: 29, turb: 14 } },    // fish pond
    { lat: 22.5690, lon: 88.3610, base: { ph: 7.2, tds: 330, temp: 28, turb: 4 } },     // lake south (gets polluted)
    { lat: 22.5800, lon: 88.3700, base: { ph: 6.3, tds: 1500, temp: 33, turb: 70 } },   // drain outlet
    { lat: 22.5835, lon: 88.3560, base: { ph: 4.9, tds: 1350, temp: 29, turb: 9 } },    // mine pit lake (acidic)
  ];
  spots.forEach((s, si) => {
    const visits = si >= 3 ? 3 : 7;
    for (let v = 0; v < visits; v++) {
      const ts = now - (visits - v) * 2 * day - si * 3600;
      const j = () => (Math.sin(v * 7 + si * 3) * 0.5);
      const polluted = si === 2 && v === visits - 1;
      out.push({
        id: `demo-${si}-${v}`, device: 'HS-001', ts,
        lat: s.lat + (Math.sin(v + si) * 0.00015), lon: s.lon + (Math.cos(v + si) * 0.00015),
        ph: +(s.base.ph + j() * 0.3 - (polluted ? 1.6 : 0)).toFixed(2),
        tds: Math.round(s.base.tds * (1 + j() * 0.05) * (polluted ? 2.6 : 1)),
        temp: +(s.base.temp + j()).toFixed(1),
        turb: +(s.base.turb * (1 + j() * 0.1) * (polluted ? 6 : 1)).toFixed(1),
        flags: 0, stable: true, calDays: si === 1 ? 41 : 12, sats: 8, batt: 3.9,
        ...(si >= 3 ? { device: 'HS-002' } : {}),
        ...(si === 4 ? { mode: 'dynamic' } : {}),
      });
    }
  });
  return out;
}

function clean(id, v) {
  const m = { id, ...v };
  for (const k of ['ts', 'lat', 'lon', 'tds', 'temp', 'turb']) {
    m[k] = Number(m[k]);
    if (!isFinite(m[k])) return null;
  }
  // pH: measured by the device, or typed later from a pH meter (phMan), or still pending
  const dev = v.ph == null ? NaN : Number(v.ph), man = v.phMan && Number(v.phMan.v);
  if (isFinite(dev)) { m.ph = dev; m.phSrc = 'm'; }
  else if (isFinite(man)) { m.ph = man; m.phSrc = 'k'; }
  else { m.ph = NaN; m.phSrc = null; m.phPending = true; }
  for (const k of ['tan', 'ec', 'orp', 'do']) { if (v[k] !== undefined) { m[k] = Number(v[k]); if (!isFinite(m[k])) delete m[k]; } }
  m.test = v.test === true;
  return m;
}

/* ------------------------------------------------------------------ firebase (loaded once, on demand) */
let fbP = null;
function fb() {
  if (!fbP) fbP = (async () => {
    const V = FIREBASE_VER, base = `https://www.gstatic.com/firebasejs/${V}/`;
    const [appM, rtdb] = await Promise.all([import(base + 'firebase-app.js'), import(base + 'firebase-database.js')]);
    const app = appM.initializeApp(firebaseConfig);
    return { app, rtdb, db: rtdb.getDatabase(app), base };
  })();
  return fbP;
}
let authP = null;
function fbAuth() {
  if (!authP) authP = (async () => { const f = await fb(); const authM = await import(f.base + 'firebase-auth.js'); return { ...f, authM, auth: authM.getAuth(f.app) }; })();
  return authP;
}

const demoState = { h: null, list: [] };

export async function connect(h) {
  if (isDemo) {
    demoState.h = h;
    demoState.list = demoData();
    // the newest reading of each module has no pH yet, to show manual pH entry (Unit 1 belongs to the demo user)
    for (const d of ['HS-001', 'HS-002']) { const l = demoState.list.filter(m => m.device === d).sort((x, y) => x.ts - y.ts).pop(); if (l) delete l.ph; }
    demoState.list = demoState.list.map(m => clean(m.id, m)).filter(Boolean);
    h.onDevices({ 'HS-001': { name: 'Unit 1', model: 'commercial', boat: true, owners: { demo: { name: 'Demo user' } } },
                  'HS-002': { name: 'Unit 2', model: 'lite', boat: false, owners: { other: { name: 'Friend' } } } });
    h.onSettings({ spotNames: {}, spotTypes: {} });
    h.onMeasurements(demoState.list);
    const nowS = Math.floor(Date.now() / 1000);
    demoState.live = {
      'HS-001': clean('live-HS-001', { device: 'HS-001', ts: nowS - 40, lat: 22.5731, lon: 88.3642, tds: 352, temp: 28.1, turb: 3.4, flags: 0, stable: true, calDays: 12, sats: 8, batt: 3.9 }),
      'HS-002': clean('live-HS-002', { device: 'HS-002', ts: nowS - 600, lat: 22.5801, lon: 88.3702, ph: 6.1, tds: 1480, temp: 32.5, turb: 66, flags: 0, stable: true, calDays: 20, sats: 7, batt: 3.8 }),
    };
    h.onLive && h.onLive({ ...demoState.live });
    h.onStatus('Demo data - not connected to Firebase', true);
    return;
  }
  try {
    const { rtdb, db } = await fb();
    const err = e => h.onStatus('Could not read data: ' + (e && e.message ? e.message : e), false);
    rtdb.onValue(rtdb.query(rtdb.ref(db, `${DB_ROOT}/measurements`), rtdb.orderByChild('ts'), rtdb.limitToLast(2000)), snap => {
      const list = [];
      snap.forEach(c => { const m = clean(c.key, c.val()); if (m) list.push(m); });
      h.onMeasurements(list);
      h.onStatus('Live', true);
    }, err);
    rtdb.onValue(rtdb.ref(db, `${DB_ROOT}/devices`), s => h.onDevices(s.val() || {}), err);
    // live = the newest button-press of each device. It is shown on the Analyse tab and is NOT saved to the history until someone presses Log.
    rtdb.onValue(rtdb.ref(db, `${DB_ROOT}/live`), s => { const o = {}; s.forEach(c => { const m = clean('live-' + c.key, c.val()); if (m) { m.device = c.key; o[c.key] = m; } }); h.onLive && h.onLive(o); }, () => {});
    rtdb.onValue(rtdb.ref(db, `${DB_ROOT}/settings`), s => h.onSettings(s.val() || {}), err);
  } catch (e) {
    h.onStatus('Could not connect: ' + e.message, false);
  }
}

/* ------------------------------------------------------------------ account, module ownership, manual pH
 *   devices/{id}/owners/{uid}   written by the admin   { name, t }
 *   ownerReq/{id}/{uid}         written by the user    { name, email, t }   ("Activate this module")
 *   measurements/{mid}/phMan    written by an owner of that reading's device, or the admin  { v, by, t }
 */
// The fields that may be copied from a live reading into the history (the same list the database rules allow)
const RECORD_FIELDS = ['device', 'ts', 'lat', 'lon', 'tds', 'temp', 'turb', 'flags', 'stable', 'calDays', 'sats', 'batt', 'ec', 'orp', 'do', 'mode', 'note'];
function pickRecord(m) {
  const rec = {};
  for (const k of RECORD_FIELDS) if (m[k] !== undefined && m[k] !== null && !(typeof m[k] === 'number' && !isFinite(m[k]))) rec[k] = m[k];
  if (m.phSrc === 'm' && isFinite(m.ph)) rec.ph = m.ph;
  return rec;
}
const liveAccount = {
  async onUser(cb) { const { authM, auth } = await fbAuth(); authM.onAuthStateChanged(auth, u => cb(u ? { uid: u.uid, name: u.displayName || u.email, email: u.email } : null)); },
  async signIn() { const { authM, auth } = await fbAuth(); await authM.signInWithPopup(auth, new authM.GoogleAuthProvider()); },
  async signOut() { const { authM, auth } = await fbAuth(); await authM.signOut(auth); },
  async watchOwnerReq(id, uid, cb) { const { rtdb, db } = await fb(); return rtdb.onValue(rtdb.ref(db, `${DB_ROOT}/ownerReq/${id}/${uid}`), s => cb(s.exists()), () => cb(false)); },
  async requestOwner(id, user) { const { rtdb, db } = await fb(); await rtdb.set(rtdb.ref(db, `${DB_ROOT}/ownerReq/${id}/${user.uid}`), { name: String(user.name).slice(0, 60), email: String(user.email).slice(0, 80), t: rtdb.serverTimestamp() }); },
  async cancelOwner(id, user) { const { rtdb, db } = await fb(); await rtdb.remove(rtdb.ref(db, `${DB_ROOT}/ownerReq/${id}/${user.uid}`)); },
  async savePh(mid, v, user) { const { rtdb, db } = await fb(); await rtdb.set(rtdb.ref(db, `${DB_ROOT}/measurements/${mid}/phMan`), { v, by: user.uid, t: rtdb.serverTimestamp() }); },
  async clearPh(mid) { const { rtdb, db } = await fb(); await rtdb.remove(rtdb.ref(db, `${DB_ROOT}/measurements/${mid}/phMan`)); },
  // Log = copy one live reading into the permanent history (measurements). Only the owner of the module (or the admin) may do this.
  async logReading(m, phMeter, user) {
    const { rtdb, db } = await fb(), rec = pickRecord(m);
    if (phMeter != null && m.phSrc !== 'm') rec.phMan = { v: phMeter, by: user.uid, t: rtdb.serverTimestamp() };
    const r = rtdb.push(rtdb.ref(db, `${DB_ROOT}/measurements`)); await rtdb.set(r, rec); return r.key;
  },
};
const demoAccount = {
  async onUser(cb) { cb({ uid: 'demo', name: 'Demo user', email: 'demo@example.com' }); },
  async signIn() {}, async signOut() {},
  async watchOwnerReq(id, uid, cb) { cb(false); return () => {}; }, async requestOwner() {}, async cancelOwner() {},
  async savePh(mid, v) { const m = demoState.list.find(x => x.id === mid); if (m) { Object.assign(m, { ph: v, phSrc: 'k', phPending: false, phMan: { v } }); demoState.h.onMeasurements([...demoState.list]); } },
  async logReading(m, phMeter, user) {
    const rec = pickRecord(m), id = 'demo-log-' + Date.now();
    if (phMeter != null && m.phSrc !== 'm') rec.phMan = { v: phMeter };
    demoState.list.push(clean(id, rec)); demoState.h.onMeasurements([...demoState.list]); return id;
  },
  async clearPh(mid) { const m = demoState.list.find(x => x.id === mid); if (m && m.phSrc === 'k') { Object.assign(m, { ph: NaN, phSrc: null, phPending: true }); delete m.phMan; demoState.h.onMeasurements([...demoState.list]); } },
};
export const account = isDemo ? demoAccount : liveAccount;

/* ------------------------------------------------------------------ boat control (Dynamic mode)
 * Database nodes (see docs/BOAT_CONTRACT.md):
 *   boats/{id}/status   written by the boat   { seen, armed, l, r, seq, estop, batt, rssi, lat, lon }
 *   boats/{id}/cmd      written by the driver { l, r, arm, estop, seq, by, t }   (l, r = -100..100 %)
 *   boats/{id}/driver   written by the admin  { uid, name, since }
 *   boats/{id}/requests/{uid}  written by a signed-in visitor { name, email, t }
 */
const liveBoat = {
  sim: false,
  async onUser(cb) { const { authM, auth } = await fbAuth(); authM.onAuthStateChanged(auth, u => cb(u ? { uid: u.uid, name: u.displayName || u.email, email: u.email } : null)); },
  async signIn() { const { authM, auth } = await fbAuth(); await authM.signInWithPopup(auth, new authM.GoogleAuthProvider()); },
  async signOut() { const { authM, auth } = await fbAuth(); await authM.signOut(auth); },
  async watch(id, cb) {
    const { rtdb, db } = await fb(), st = { status: null, driver: null, offset: 0 }, offs = [];
    const sub = (path, key) => offs.push(rtdb.onValue(rtdb.ref(db, path), s => { st[key] = s.val(); cb({ ...st }); }, () => {}));
    sub(`${DB_ROOT}/boats/${id}/status`, 'status'); sub(`${DB_ROOT}/boats/${id}/driver`, 'driver');
    offs.push(rtdb.onValue(rtdb.ref(db, '.info/serverTimeOffset'), s => { st.offset = s.val() || 0; }));
    return () => offs.forEach(f => f());
  },
  async watchRequest(id, uid, cb) { const { rtdb, db } = await fb(); return rtdb.onValue(rtdb.ref(db, `${DB_ROOT}/boats/${id}/requests/${uid}`), s => cb(s.exists()), () => cb(false)); },
  async request(id, user) { const { rtdb, db } = await fb(); await rtdb.set(rtdb.ref(db, `${DB_ROOT}/boats/${id}/requests/${user.uid}`), { name: String(user.name).slice(0, 60), email: String(user.email).slice(0, 80), t: rtdb.serverTimestamp() }); },
  async cancel(id, user) { const { rtdb, db } = await fb(); await rtdb.remove(rtdb.ref(db, `${DB_ROOT}/boats/${id}/requests/${user.uid}`)); },
  async send(id, cmd) { const { rtdb, db } = await fb(); await rtdb.set(rtdb.ref(db, `${DB_ROOT}/boats/${id}/cmd`), { ...cmd, t: rtdb.serverTimestamp() }); },
};

// Simulated boat for demo mode (?demo=1): obeys the same commands and the same safety rules as the real firmware.
function makeSim() {
  const s = { armed: false, estop: false, l: 0, r: 0, seq: 0, batt: 11.4, rssi: -58, lat: 22.5762, lon: 88.3604, hdg: 0, last: 0 };
  const user = { uid: 'demo', name: 'Demo driver', email: 'demo@example.com' };
  let cb = null;
  setInterval(() => {
    if (Date.now() - s.last > 1500) { s.l = 0; s.r = 0; }                       // command timeout
    const v = (s.l + s.r) / 200, w = (s.l - s.r) / 200;
    s.hdg += w * 0.5; s.lat += Math.cos(s.hdg) * v * 0.000012; s.lon += Math.sin(s.hdg) * v * 0.000013;
    if (cb) cb({ status: { ...s, seen: Date.now() }, driver: { uid: 'demo', name: user.name }, offset: 0 });
  }, 250);
  return {
    sim: true,
    async onUser(f) { f(user); }, async signIn() {}, async signOut() {},
    async watch(id, f) { cb = f; return () => { cb = null; }; },
    async watchRequest(id, uid, f) { f(false); return () => {}; }, async request() {}, async cancel() {},
    async send(id, c) {
      s.seq = c.seq; s.last = Date.now();
      if (c.estop) { s.estop = true; s.armed = false; }
      else if (c.arm && !s.armed) { s.estop = false; s.armed = true; }
      else if (!c.arm) s.armed = false;
      const ok = s.armed && !s.estop;
      s.l = ok ? c.l : 0; s.r = ok ? c.r : 0;
    },
  };
}
export const boat = isDemo ? makeSim() : liveBoat;
