import * as L from './logic.js';
import { connect, isDemo, boat, account } from './data.js';
import { SPOT_RADIUS_M, ADMIN_EMAIL } from './firebase-config.js';

const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = ts => new Date(ts * 1000).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const store = {
  get(k, d) { try { const v = localStorage.getItem('hs_' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('hs_' + k, JSON.stringify(v)); } catch (e) { /* private mode: keep in memory only */ } },
};

const urlDevice = new URLSearchParams(location.search).get('device');
const st = { all: [], live: {}, livePh: {}, anDev: null, logBusy: false, devices: {}, settings: {}, showTest: false, spots: [], allSpots: [], alerts: [], selected: null, view: 'map', mapReady: false, fitted: false,
  device: urlDevice || 'all', deviceChosen: !!urlDevice, user: null, module: null, ownerReq: {}, ownerUnsub: {},
  status: { text: 'connecting...', ok: null }, mode: store.get('mode', 'static'), lang: store.get('lang', 'en'), types: store.get('types', {}), kits: store.get('kits', {}) };
let map, markerLayer, boatLayer;
const charts = {};
const tr = pair => pair[st.lang === 'hi' ? 1 : 0];

/* ---------------------------------------------------------------- state */
const modelOf = m => (m.device === 'MANUAL' ? 'commercial' : (st.devices[m.device] && st.devices[m.device].model) || 'lite');
const optsFor = m => ({ model: modelOf(m), ecFactor: Number(st.settings.ecFactor) || 0, kitLocal: st.kits[m.id] });
const PENDING = { valid: false, pending: true, wqi: null, label: 'pH pending', key: 'pending', color: '#6b7f90', bestUse: ['Add pH to see the result', 'नतीजे के लिए pH डालें'] };
const Q = m => (m.phPending ? PENDING : L.quick(m, optsFor(m)));
const phTxt = m => (m.phPending ? '—' : m.ph.toFixed(2));

/* ---------------------------------------------------------------- modules (devices) and owners */
const devIds = () => Object.keys(st.devices).sort();
const devName = id => (id === 'MANUAL' ? 'Manual entry' : (st.devices[id] && st.devices[id].name) || id);
const devLabel = id => (id === 'MANUAL' ? 'Manual entry' : `${id}${st.devices[id] && st.devices[id].name ? ' · ' + st.devices[id].name : ''}`);
const ownersOf = id => (st.devices[id] && st.devices[id].owners) || {};
const isOwner = id => !!(st.user && ownersOf(id)[st.user.uid]);
const isAdminUser = () => !!(st.user && st.user.email === ADMIN_EMAIL);
const canEditPh = m => isAdminUser() || isOwner(m.device);
const myDevices = () => devIds().filter(isOwner);
const DEV_COLORS = ['#2bb3d6', '#e377c2', '#ffbf47', '#9b8cff', '#7fdc6c', '#ff7f50', '#4dd0b0', '#d0d7de'];
const devColor = id => { const i = devIds().indexOf(id); return i < 0 ? '#d0d7de' : DEV_COLORS[i % DEV_COLORS.length]; };
function pickDevice(id) {
  st.device = id && (id === 'all' || st.devices[id] || id === 'MANUAL') ? id : 'all'; st.deviceChosen = true;
  st.fitted = false; st.selected = null;
  const u = new URL(location.href); if (st.device === 'all') u.searchParams.delete('device'); else u.searchParams.set('device', st.device);
  history.replaceState(null, '', u);
  recompute();
}

function recompute() {
  const list = st.showTest ? st.all : st.all.filter(m => !m.test);
  st.allSpots = L.clusterSpots(list, SPOT_RADIUS_M);
  st.allSpots.sort((a, b) => a.items[0].ts - b.items[0].ts);
  const names = (st.settings && st.settings.spotNames) || {};
  st.allSpots.forEach((s, i) => { s.n = i + 1; s.name = names[s.id] || `Spot ${i + 1}`; });
  // device selector: same spots and names, only this module's readings
  st.spots = st.device === 'all' ? st.allSpots : st.allSpots.map(s => {
    const items = s.items.filter(m => m.device === st.device);
    if (!items.length) return null;
    const latest = items[items.length - 1];
    return { ...s, items, latest, lat: latest.lat, lon: latest.lon };
  }).filter(Boolean);
  st.alerts = st.spots.flatMap(s => L.alertsForSpot({ ...s, items: s.items.filter(m => !m.phPending) }, { optsFor }).map(a => ({ ...a, spotName: s.name }))).sort((a, b) => b.ts - a.ts);
  renderDevSel();
  if (st.selected && !st.spots.some(s => s.id === st.selected)) st.selected = null;
  render();
}
const spotById = id => st.spots.find(s => s.id === id);
const typeOf = s => st.types[s.id] || (st.settings.spotTypes && st.settings.spotTypes[s.id]) || 'drink';

/* ---------------------------------------------------------------- helpers */
function mk(id, type, labels, datasets, opt = {}) {
  const el = document.getElementById(id);
  if (!el || typeof Chart === 'undefined') return;
  if (charts[id]) charts[id].destroy();
  const grid = { color: '#23415c' }, tick = { color: '#8fa9bd' };
  const scales = Object.assign({ x: { ticks: { ...tick, maxTicksLimit: 8 }, grid }, y: { ticks: tick, grid } }, opt.scales || {});
  charts[id] = new Chart(el, { type, data: { labels, datasets }, options: { animation: false, responsive: true, plugins: { legend: { labels: { color: '#8fa9bd' } }, ...(opt.plugins || {}) }, scales } });
}
const line = (label, data, color, yAxisID) => ({ label, data, borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: 3, tension: 0.2, yAxisID });

/* ---------------------------------------------------------------- map */
function initMap() {
  map = window.L.map('map', { zoomControl: true }).setView([22.57, 88.36], 12);
  window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap', maxZoom: 19 }).addTo(map);
  markerLayer = window.L.layerGroup().addTo(map);
  boatLayer = window.L.layerGroup().addTo(map);
  st.mapReady = true;
}

function drawLegend() {
  const ids = [...new Set(st.spots.map(s => s.latest.device))].sort();
  $('#legend').innerHTML = '<div class="small" style="margin-bottom:3px">Fill = drinking-water index</div>' + L.levels().map(c => `<div><i style="background:${c.color}"></i>${c.label}</div>`).join('') +
    `<div><i style="background:${PENDING.color}"></i>pH pending</div><div style="margin-top:4px" class="small">Faded = older than 14 days</div>` +
    (st.device === 'all' && ids.length > 1 ? '<div class="small" style="margin:6px 0 3px">Ring = module</div>' + ids.map(id => `<div><i style="background:transparent;border:3px solid ${devColor(id)}"></i>${esc(devLabel(id))}</div>`).join('') : '');
}
function drawMap() {
  if (!st.mapReady) return;
  markerLayer.clearLayers();
  drawLegend();
  const now = Date.now() / 1000;
  for (const s of st.spots) {
    const m = s.latest, q = Q(m);
    const old = now - m.ts > 14 * 86400, sel = s.id === st.selected;
    const ring = st.device === 'all' ? devColor(m.device) : '#0b1b2b';
    const mark = window.L.circleMarker([s.lat, s.lon], { radius: sel ? 16 : 12, color: sel ? '#fff' : ring, weight: sel ? 4 : 3, fillColor: q.color, fillOpacity: old ? 0.45 : 0.95 }).addTo(markerLayer);
    mark.bindTooltip(`<b>${esc(s.name)}</b><br>${esc(devLabel(m.device))}<br>${esc(q.label)}${q.valid ? ` · WQI ${q.wqi}` : ''}<br>Best use: ${esc(q.bestUse[0])}<br>${L.timeAgo(m.ts)}`);
    mark.on('click', () => { st.selected = s.id; render(); });
  }
  if (st.spots.length && !st.fitted) {
    st.fitted = true;
    const pts = st.spots.map(s => [s.lat, s.lon]);
    if (pts.length === 1) map.setView(pts[0], 16); else map.fitBounds(window.L.latLngBounds(pts).pad(0.3));
  }
}

/* ---------------------------------------------------------------- spot panel */
const SRC = { m: ['Measured', 'src-m'], e: ['Estimated', 'src-e'], k: ['Manual test', 'src-k'] };
const srcTag = k => `<span class="src ${SRC[k][1]}">${SRC[k][0]}</span>`;
const pill = (cls, text) => `<span class="pill ${cls}">${esc(text)}</span>`;
const USE_TXT = { suitable: ['Suitable', 'ok'], permissible_only: ['Only if no other source', 'warning-bg'], not_suitable: ['Not suitable', 'Not'], use_with_care: ['Use with care', 'warning-bg'], not_recommended: ['Not recommended', 'Not'], marginal: ['Marginal', 'warning-bg'], risky: ['Risky', 'Not'] };
const usePill = s => pill(USE_TXT[s][1], USE_TXT[s][0]);
const KIT_FIELDS = [['tan', 'Ammonia (total, mg/L)', 0.01], ['no3', 'Nitrate (mg/L)', 1], ['cl', 'Free chlorine (mg/L)', 0.1], ['hard', 'Hardness (mg/L CaCO₃)', 1], ['fe', 'Iron (mg/L)', 0.1]];
const TYPES = [['drink', 'Drinking water', 'पीने का पानी', 'RO / tap / hand pump'], ['pond', 'Pond / lake', 'तालाब / झील', ''], ['pit', 'Mine pit lake', 'खदान का गड्ढा', '']];

function band(x) {
  const lv = L.levels(), i = lv.findIndex(l => l.key === x.key), pos = Math.min(100, x.wqi <= 100 ? x.wqi / 100 * 80 : 80 + Math.min(20, (x.wqi - 100) / 100 * 20));
  return `<div class="band">${lv.map((l, j) => `<i style="background:${l.color};opacity:${j === i ? 1 : 0.35}"></i>`).join('')}<u style="left:${pos}%"></u></div>`;
}

function readingRows(m, x) {
  const r = x.r, rows = [];
  const stat = (ok, warn) => (ok ? pill('ok', 'within limit') : warn ? pill('warning-bg', 'above acceptable') : pill('Not', 'beyond limit'));
  const row = (name, val, src, extra = '') => rows.push(`<tr><td>${name}</td><td><b>${val}</b></td><td>${srcTag(src)}</td><td>${extra}</td></tr>`);
  row('pH', m.ph.toFixed(2) + (m.phSrc === 'k' ? ' <span class="small">(pH meter)</span>' : ''), m.phSrc === 'k' ? 'k' : 'm', stat(m.ph >= 6.5 && m.ph <= 8.5, false));
  row('Temperature', m.temp.toFixed(1) + ' °C', 'm');
  row('Turbidity', m.turb.toFixed(1) + ' NTU', 'm', stat(m.turb <= 1, m.turb <= 5));
  if (r.ec != null) row('Conductivity (EC)', Math.round(r.ec) + ' µS/cm', 'm');
  row('TDS', (r.tdsApprox ? '> ' : '') + Math.round(r.tds) + ' mg/L', r.tdsFromEc ? 'e' : 'm', r.tdsApprox ? pill('warning-bg', 'above probe range, approximate') : stat(r.tds <= 500, r.tds <= 2000));
  row('Salinity', '≈ ' + x.salinity.ppt + ' ppt (' + x.salinity.cls + ')', 'e');
  if (typeof m.orp === 'number') row('ORP', Math.round(m.orp) + ' mV', 'm');
  if (x.oxygen.measured) row('Dissolved oxygen', x.oxygen.value.toFixed(1) + ' mg/L', 'm');
  else row('Oxygen (maximum possible)', x.oxygen.saturation + ' mg/L', 'e', '<span class="small">real oxygen not verified</span>');
  const k = x.kit;
  if (x.ammonia) row('Ammonia (total)', k.tan + ' mg/L', 'k', `<span class="small">toxic part ≈ ${x.ammonia.nh3} mg/L (${x.ammonia.fractionPct}%)</span>`);
  if ('no3' in k) row('Nitrate', k.no3 + ' mg/L', 'k', stat(k.no3 <= 45, false));
  if ('cl' in k) row('Free chlorine', k.cl + ' mg/L', 'k');
  if ('hard' in k) row('Hardness', k.hard + ' mg/L', 'k', stat(k.hard <= 200, k.hard <= 600));
  if ('fe' in k) row('Iron', k.fe + ' mg/L', 'k', stat(k.fe <= 0.3, false));
  if (k.h2s) row('H₂S vial (bacteria screen)', k.h2s === 'pos' ? 'Positive' : 'Negative', 'k', k.h2s === 'pos' ? pill('Not', 'contamination likely') : pill('ok', 'no sign'));
  return rows.join('');
}

function panelHTML(s, live = false) {
  const m = s.latest, x = m.phPending ? { valid: false, pending: true } : L.assess(m, optsFor(m));
  const own = Object.values(ownersOf(m.device)).map(o => o.name).filter(Boolean);
  const dev = `${devLabel(m.device)}${own.length ? ' (' + own.join(', ') + ')' : ''}${isOwner(m.device) ? ' · Mine' : ''}`;
  const head = `<div style="display:flex;justify-content:space-between;gap:8px;align-items:start">
      <div><div class="big" style="font-size:20px">${esc(live ? 'Live reading' : s.name)}${m.test ? '<span class="tag-test">TEST</span>' : ''}${m.mode === 'dynamic' ? '<span class="tag-test" style="background:#1f6f8b">BOAT</span>' : ''}</div>
      <div class="small">Measured ${esc(when(m.ts))} (${L.timeAgo(m.ts)}) · ${esc(dev)} · ${L.MODELS[modelOf(m)].name}</div>
      <div class="small">${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}${live ? '' : ` · ${s.items.length} measurement${s.items.length > 1 ? 's' : ''} at this spot`}</div></div>
      ${live ? '' : '<button class="b" id="closePanel">✕</button>'}</div>`;
  if (x.pending) return `<div class="card">${head}
      <div class="banner" style="margin-top:10px"><b>pH pending.</b> This unit has no pH sensor. Measure the same water with the pH meter and add the value below to see the full result.</div>
      <table class="rt"><tr><td>Temperature</td><td><b>${m.temp.toFixed(1)} °C</b></td><td>${srcTag('m')}</td></tr><tr><td>Turbidity</td><td><b>${m.turb.toFixed(1)} NTU</b></td><td>${srcTag('m')}</td></tr><tr><td>TDS</td><td><b>${Math.round(m.tds)} mg/L</b></td><td>${srcTag('m')}</td></tr></table></div>
    ${live ? livePhCard(m) : phCard(m)}`;
  if (!x.valid) return `<div class="card">${head}<div class="banner err" style="margin-top:10px">This reading could not be analysed (a sensor value is missing or out of range).</div></div>`;
  const type = typeOf(s), u = x.a.uses, alerts = L.alertsForMeasurement(m, s.items.slice(0, -1), { optsFor });
  const advice = x.advice(type), fish = x.fish(type === 'pit'), kl = st.kits[m.id] || {};
  const sevIcon = { ok: '✓', info: 'ℹ', warn: '!', bad: '✕' };
  const useRow = (name, o) => `<div class="fishrow"><div style="display:flex;justify-content:space-between;gap:8px"><b>${name}</b>${usePill(o.status)}</div>${(o.reasons || o.advisories || []).slice(0, 3).map(t => `<div class="small">• ${esc(t)}</div>`).join('')}</div>`;
  return `
  <div class="card">${head}
    <div style="margin-top:10px"><div style="font-size:26px;font-weight:700;color:${x.color}">${esc(x.label)}</div>
      <div style="font-weight:600;margin-top:2px">Best use: ${esc(tr(x.bestUse))}</div>
      ${band(x)}
      <div class="small">Drinking-water index (WQI) ${x.wqi} · lower is better, 100 = at the BIS limit${x.a.wqi.floorApplied ? ' · level capped because one reading is beyond the BIS limit' : ''}</div>
      <div style="margin-top:6px"><span class="pill ${x.confidence.level}">Reading confidence: ${x.confidence.level} (${x.confidence.score}%)</span></div></div>
    ${x.confidence.notes.length ? `<div class="small" style="margin-top:6px">⚠ ${x.confidence.notes.map(esc).join(' · ')}</div>` : ''}
    ${typeof m.calDays === 'number' && m.calDays > 30 ? `<div class="banner" style="margin:8px 0 0">Calibration reminder: sensors were last calibrated ${m.calDays} days ago. Recalibrate pH (buffer 4.01 and 6.86/7.0) and EC (1413 µS/cm solution).</div>` : ''}
  </div>

  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><h3 style="margin:0">Purification advisor · पानी का प्रकार</h3>
      <span class="seg"><button data-lang="en" class="${st.lang === 'en' ? 'on' : ''}">EN</button><button data-lang="hi" class="${st.lang === 'hi' ? 'on' : ''}">हिं</button></span></div>
    <div class="seg wide" style="margin:8px 0">${TYPES.map(t => `<button data-type="${t[0]}" class="${type === t[0] ? 'on' : ''}" title="${t[3]}">${st.lang === 'hi' ? t[2] : t[1]}</button>`).join('')}</div>
    ${advice.map(a => `<div class="adv ${a.sev}"><span>${sevIcon[a.sev]}</span><div>${esc(st.lang === 'hi' ? a.hi : a.en)}</div></div>`).join('')}
    <div class="disc">Advice only. HydraSense does not purify water or add anything to it.</div>
  </div>

  ${type === 'pit' ? `<div class="card"><h3>Mining contamination risk</h3>
    <div style="display:flex;align-items:baseline;gap:10px"><span class="big">${x.mining.index}<span class="small">/100</span></span>${pill(x.mining.level === 'Low' ? 'ok' : x.mining.level === 'Moderate' ? 'warning-bg' : 'Not', x.mining.level)}<span class="small">Evidence: ${x.mining.evidence}${x.mining.hasIron ? ' (with iron kit)' : ' (sensors only)'}</span></div>
    <div class="band"><i style="background:#1a9850;flex:30"></i><i style="background:#fdae61;flex:30"></i><i style="background:#a50026;flex:40"></i><u style="left:${x.mining.index}%"></u></div>
    <div class="small">${x.mining.parts.length ? 'Why: ' + x.mining.parts.map(esc).join(', ') : 'No acid, salt or turbidity signal in these readings.'}</div>
    <div class="disc">This only signals <b>suspected</b> mining pollution. Heavy metals are not measured. A High result means: get a lab test.</div></div>` : ''}

  ${m.phSrc === 'k' ? (live ? livePhCard(m) : phCard(m)) : ''}
  <div class="card"><h3>Readings</h3>
    <div style="overflow:auto"><table class="rt">${readingRows(m, x)}</table></div>
    <details style="margin-top:8px" ${Object.keys(kl).length ? 'open' : ''}><summary>Add test-kit values ${srcTag('k')}</summary>
      <div class="kitgrid">${KIT_FIELDS.map(f => `<label>${f[1]}<input type="number" min="0" step="${f[2]}" data-kit="${f[0]}" value="${kl[f[0]] ?? ''}"></label>`).join('')}
        <label>H₂S vial<select data-kit="h2s"><option value="">not done</option><option value="neg" ${kl.h2s === 'neg' ? 'selected' : ''}>negative (no colour change)</option><option value="pos" ${kl.h2s === 'pos' ? 'selected' : ''}>positive (turned black)</option></select></label></div>
      <div class="row" style="margin:8px 0 0"><button class="b pri" id="kitApply">Apply</button><button class="b" id="kitClear">Clear</button></div>
      <div class="disc">Values typed here stay in this browser only. The admin can save kit results to the record from the admin page. A kit value replaces the estimate.</div></details>
  </div>

  <div class="card"><h3>Use-wise result</h3>
    ${useRow('Drinking', u.drinking)}${useRow('Irrigation', u.irrigation)}${useRow('Fish culture', u.fish)}${useRow('Industrial cooling / disposal', u.industrial)}
    <div class="disc">${esc(u.drinking.note)}</div></div>

  ${type !== 'drink' ? `<div class="card"><h3>Fish suitability${type === 'pit' ? ' (pit lake)' : ''}</h3>
    ${fish.map(f => `<div class="fishrow"><div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(f.name)}</b><span>${usePill(f.status)}${f.status === 'suitable' && !f.oxygenVerified ? ' <span class="small">oxygen not verified</span>' : ''}</span></div>${f.reasons.slice(0, 3).map(t => `<div class="small">• ${esc(t)}</div>`).join('')}</div>`).join('')}
    <div class="disc">Indicative only. Dissolved oxygen${x.oxygen.measured ? '' : ' and'} ammonia decide most fish kills${x.oxygen.measured ? '; ammonia needs a kit' : ' and are not measured by the sensors'}.</div></div>` : ''}

  <div class="card"><h3>Alerts for this measurement</h3>
    ${alerts.length ? alerts.map(a => `<div class="al ${a.severity}" style="cursor:default"><b>${a.severity.toUpperCase()}</b> · ${esc(a.msg)}</div>`).join('') : '<div class="small">No alerts.</div>'}
    ${live ? '' : '<div style="margin-top:8px"><button class="b" id="goHist">View history of this spot</button></div>'}</div>`;
}

function phCard(m) {
  const has = m.phSrc === 'k', can = canEditPh(m);
  let body;
  if (can) body = `<div class="row" style="margin:6px 0 0"><input type="number" id="phIn" min="0" max="14" step="0.01" placeholder="e.g. 7.20" value="${has ? m.ph : ''}" style="width:120px">
      <button class="b pri" id="phSave">${has ? 'Update pH' : 'Save pH'}</button>${has ? '<button class="b" id="phDel">Remove</button>' : ''}</div><div class="msg small" id="phMsg"></div>`;
  else if (!st.user) body = `<p class="small">Only the owner of ${esc(devLabel(m.device))} can add pH. <a href="#" id="phSign">Sign in</a></p>`;
  else body = `<p class="small">Only the owner of ${esc(devLabel(m.device))} (or the admin) can add pH to its readings.</p>`;
  return `<div class="card"><h3>pH from pH meter ${srcTag('k')}</h3>${has ? `<div>Saved value: <b>${m.ph.toFixed(2)}</b></div>` : ''}${body}
    <div class="disc">Measure the same sample soon after the device reading. The value is saved to this reading for everyone and labelled “Manual test”.</div></div>`;
}
function wirePh(m) {
  const el = $('#panel'), msg = t => { const e = el.querySelector('#phMsg'); if (e) e.textContent = t; };
  const sv = el.querySelector('#phSave'); if (sv) sv.onclick = async () => {
    const v = parseFloat(el.querySelector('#phIn').value);
    if (!isFinite(v) || v < 0 || v > 14) return msg('Type a pH between 0 and 14.');
    try { sv.disabled = true; await account.savePh(m.id, Math.round(v * 100) / 100, st.user); }
    catch (e) { sv.disabled = false; msg('Could not save: ' + e.message); }
  };
  const dl = el.querySelector('#phDel'); if (dl) dl.onclick = async () => { if (!confirm('Remove the pH value from this reading?')) return; try { await account.clearPh(m.id); } catch (e) { msg('Could not remove: ' + e.message); } };
  const si = el.querySelector('#phSign'); if (si) si.onclick = e => { e.preventDefault(); signIn(); };
}

/* type / language / test-kit buttons of a result panel (used by the Map panel and the Analyse tab); `after` redraws */
function wirePanel(el, s, after) {
  el.querySelectorAll('[data-type]').forEach(b => b.onclick = () => { st.types[s.id] = b.dataset.type; store.set('types', st.types); after(true); });
  el.querySelectorAll('[data-lang]').forEach(b => b.onclick = () => { st.lang = b.dataset.lang; store.set('lang', st.lang); after(true); });
  const id = s.latest.id, saveKit = v => { if (v) st.kits[id] = v; else delete st.kits[id]; store.set('kits', st.kits); after(false); };
  const ka = el.querySelector('#kitApply'); if (ka) ka.onclick = () => {
    const v = {};
    el.querySelectorAll('[data-kit]').forEach(i => { const k = i.dataset.kit; if (k === 'h2s') { if (i.value) v.h2s = i.value; } else { const n = parseFloat(i.value); if (isFinite(n) && n >= 0) v[k] = n; } });
    saveKit(Object.keys(v).length ? v : null);
  };
  const kc = el.querySelector('#kitClear'); if (kc) kc.onclick = () => saveKit(null);
}
function renderPanel() {
  const el = $('#panel');
  const s = st.selected && spotById(st.selected);
  if (s) {
    el.innerHTML = panelHTML(s);
    $('#closePanel').onclick = () => { st.selected = null; render(); };
    wirePh(s.latest);
    const gh = $('#goHist'); if (gh) gh.onclick = () => { setView('history'); $('#histSpot').value = s.id; render(); };
    wirePanel(el, s, recompute);
    return;
  }
  if (!st.spots.length) {
    el.innerHTML = `<div class="card empty"><div style="font-size:18px;color:var(--tx);margin-bottom:6px">No measurements yet${st.device !== 'all' ? ' from ' + esc(devLabel(st.device)) : ''}</div>
      Switch on a HydraSense device and take a measurement. A node will appear on the map at the place where it was measured.
      ${st.all.some(m => m.test) && !st.showTest ? '<div style="margin-top:8px">Test data exists - tick “show test data” above to see it.</div>' : ''}</div>`;
    return;
  }
  const rows = [...st.spots].sort((a, b) => b.latest.ts - a.latest.ts).map(s => {
    const q = Q(s.latest);
    return `<tr data-id="${esc(s.id)}" style="cursor:pointer"><td>${esc(s.name)}<div class="small"><i class="dv" style="border-color:${devColor(s.latest.device)}"></i>${esc(s.latest.device)}</div></td><td><span class="pill" style="background:${q.color}">${esc(q.label)}</span></td><td class="small">${esc(q.bestUse[0])}</td><td class="small">${L.timeAgo(s.latest.ts)}</td></tr>`;
  }).join('');
  el.innerHTML = `<div class="card"><h3>Measured spots (${st.spots.length})${st.device !== 'all' ? ' · ' + esc(devLabel(st.device)) : ''}</h3><table>${rows}</table>
    <div class="disc">Tap a marker or a row for full details. Spots within ${SPOT_RADIUS_M} m are grouped together.</div></div>`;
  el.querySelectorAll('tr[data-id]').forEach(r => r.onclick = () => { st.selected = r.dataset.id; render(); const s = spotById(st.selected); if (s && map) map.setView([s.lat, s.lon], Math.max(map.getZoom(), 15)); });
}

/* ---------------------------------------------------------------- Analyse (look at the newest reading) and Log (save it)
 *  Analyse: the device writes every button-press to live/{device}. This tab analyses it. Nothing is saved to the history.
 *  Log:     the owner of the module (or the admin) presses Log and the reading is copied into measurements (map, history, compare).
 */
const isLogged = m => st.all.some(x => x.device === m.device && x.ts === m.ts);
function liveReading(id) {
  const m = st.live[id]; if (!m) return null;
  const p = st.livePh[id];
  return m.phPending && p && p.ts === m.ts ? { ...m, ph: p.v, phSrc: 'k', phPending: false, phLocal: true } : m;
}
function livePhCard(m) {
  const has = !!m.phLocal;
  return `<div class="card"><h3>pH from pH meter ${srcTag('k')}</h3>${has ? `<div>Value used for this analysis: <b>${m.ph.toFixed(2)}</b></div>` : ''}
    <div class="row" style="margin:6px 0 0"><input type="number" id="lphIn" min="0" max="14" step="0.01" placeholder="e.g. 7.20" value="${has ? m.ph : ''}" style="width:120px">
      <button class="b pri" id="lphSave">${has ? 'Update pH' : 'Use this pH'}</button>${has ? '<button class="b" id="lphDel">Remove</button>' : ''}</div><div class="msg small" id="lphMsg"></div>
    <div class="disc">This unit has no pH sensor. Measure the same water with the pH meter and type the value. It is used for this analysis only, and is saved with the reading if you press Log.</div></div>`;
}
function renderAnalyse() {
  const el = $('#anBody'), ids = Object.keys(st.live).sort();
  if (!ids.length) {
    el.innerHTML = `<div class="card empty"><div style="font-size:18px;color:var(--tx);margin-bottom:6px">No live reading yet</div>
      Switch on a HydraSense device and press its measure button. The reading appears here for analysis. Nothing is saved until you press <b>Log</b>.</div>`;
    return;
  }
  const id = st.anDev && st.live[st.anDev] ? st.anDev : (st.device !== 'all' && st.live[st.device] ? st.device : (myDevices().find(i => st.live[i]) || ids[0]));
  st.anDev = id;
  const m = liveReading(id), logged = isLogged(m), can = isOwner(id) || isAdminUser();
  const s = { id: 'live:' + id, name: 'Live reading', latest: m, items: [m], lat: m.lat, lon: m.lon };
  let act;
  if (logged) act = `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${pill('ok', 'Logged')}<span class="small">This reading is saved in the history.</span><button class="b" id="anMap">Show on map</button></div>`;
  else if (can) act = `<div class="row" style="margin:0"><button class="b pri" id="anLog" ${st.logBusy ? 'disabled' : ''}>${st.logBusy ? 'Saving...' : 'Log this reading'}</button><span class="small">Saves it to the cloud, so it appears on the map, in History and in the CSV.</span></div><div class="msg small" id="anMsg"></div>`;
  else if (!st.user) act = `<div class="small">Not saved. Only the owner of ${esc(devLabel(id))} can log it. <a href="#" id="anSign">Sign in</a></div>`;
  else act = `<div class="small">Not saved. Only the owner of ${esc(devLabel(id))} (or the admin) can log this reading.</div>`;
  el.innerHTML = `<div class="row"><select id="anDev">${ids.map(i => `<option value="${esc(i)}" ${i === id ? 'selected' : ''}>${esc(devLabel(i))} · ${esc(L.timeAgo(st.live[i].ts))}</option>`).join('')}</select>
      <span class="small">${logged ? 'Saved to history' : 'Analysis only · not saved'}</span></div>
    <div class="card" style="border-left:5px solid ${logged ? 'var(--good)' : 'var(--acc)'}"><h3>Analyse and Log</h3>${act}</div>
    ${panelHTML(s, true)}`;
  const on = (sel, f) => { const e = el.querySelector(sel); if (e) e.onclick = f; };
  $('#anDev').onchange = e => { st.anDev = e.target.value; renderAnalyse(); };
  on('#anSign', e => { e.preventDefault(); signIn(); });
  on('#anMap', () => { pickDevice(id); st.selected = (st.allSpots.find(sp => sp.items.some(x => x.device === m.device && x.ts === m.ts)) || {}).id || null; setView('map'); });
  on('#anLog', async () => {
    const msg = t => { const e = el.querySelector('#anMsg'); if (e) e.textContent = t; };
    st.logBusy = true; renderAnalyse();
    try { await account.logReading({ ...m, mode: m.mode || st.mode }, m.phLocal ? m.ph : null, st.user); st.logBusy = false; renderAnalyse(); }
    catch (e) { st.logBusy = false; renderAnalyse(); const e2 = el.querySelector('#anMsg'); if (e2) e2.textContent = 'Could not log: ' + e.message; }
  });
  on('#lphSave', () => {
    const v = parseFloat(el.querySelector('#lphIn').value), mm = el.querySelector('#lphMsg');
    if (!isFinite(v) || v < 0 || v > 14) { mm.textContent = 'Type a pH between 0 and 14.'; return; }
    st.livePh[id] = { ts: st.live[id].ts, v: Math.round(v * 100) / 100 }; renderAnalyse();
  });
  on('#lphDel', () => { delete st.livePh[id]; renderAnalyse(); });
  wirePanel(el, s, () => renderAnalyse());
}

/* ---------------------------------------------------------------- history */
const wq = m => { const q = Q(m); return q.valid ? q.wqi : null; };
function renderHistory() {
  const sel = $('#histSpot'), keep = sel.value || st.selected;
  sel.innerHTML = st.spots.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
  if (keep && spotById(keep)) sel.value = keep;
  const s = spotById(sel.value);
  const body = $('#histBody');
  if (!s) { body.innerHTML = '<div class="card empty">No measurements yet.</div>'; return; }
  $('#csvLink').onclick = e => { e.preventDefault(); downloadCsv(s); };
  const lb = s.items.map(m => new Date(m.ts * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }));
  body.innerHTML = `<div class="grid g-auto">
    <div class="card"><h3>Drinking-water index (WQI) over visits · lower is better</h3><canvas id="hW"></canvas></div>
    <div class="card"><h3>pH</h3><canvas id="hP"></canvas></div>
    <div class="card"><h3>TDS (mg/L)</h3><canvas id="hT"></canvas></div>
    <div class="card"><h3>Turbidity (NTU) and temperature (°C)</h3><canvas id="hU"></canvas></div></div>
    <div class="card"><h3>All measurements at ${esc(s.name)}${st.device !== 'all' ? ' · ' + esc(devLabel(st.device)) : ''}</h3><div style="overflow:auto"><table><tr><th>Time</th><th>Device</th><th>pH</th><th>TDS</th><th>Temp</th><th>Turb</th><th>WQI</th><th>Level</th><th>Confidence</th></tr>
    ${[...s.items].reverse().map(m => { const c = L.confidence(m), q = Q(m); return `<tr><td>${esc(when(m.ts))}${m.test ? '<span class="tag-test">TEST</span>' : ''}</td><td>${esc(devLabel(m.device))}</td><td>${phTxt(m)}${m.phSrc === 'k' ? '<span class="small"> (meter)</span>' : ''}</td><td>${q.valid ? Math.round(q.r.tds) : '-'}</td><td>${m.temp.toFixed(1)}</td><td>${m.turb.toFixed(1)}</td><td>${q.valid ? q.wqi : '-'}</td><td>${esc(q.label)}</td><td>${m.phPending ? '-' : c.level}</td></tr>`; }).join('')}
    </table></div></div>`;
  mk('hW', 'line', lb, [line('WQI', s.items.map(wq), '#2bb3d6')], { scales: { y: { min: 0, ticks: { color: '#8fa9bd' }, grid: { color: '#23415c' } } } });
  mk('hP', 'line', lb, [line('pH', s.items.map(m => (m.phPending ? null : m.ph)), '#91cf60')]);
  mk('hT', 'line', lb, [line('TDS', s.items.map(m => { const q = Q(m); return q.valid ? Math.round(q.r.tds) : null; }), '#fdae61')]);
  mk('hU', 'line', lb, [line('Turbidity', s.items.map(m => m.turb), '#f46d43'), line('Temp', s.items.map(m => m.temp), '#b39ddb', 'y1')], { scales: { y1: { position: 'right', ticks: { color: '#8fa9bd' }, grid: { display: false } } } });
}

const csvQ = v => '"' + String(v).replace(/"/g, '""') + '"';
function downloadCsv(s, items = s.items, file = `hydrasense_${s.id}`) {
  const rows = [['time_iso', 'device', 'device_name', 'spot', 'mode', 'lat', 'lon', 'ph', 'ph_source', 'ec_us_cm', 'tds_mg_l', 'tds_approx', 'temp_c', 'turb_ntu', 'orp_mv', 'do_mg_l', 'wqi', 'level', 'best_use', 'test']];
  const spotOf = m => (s && s.name) || ((st.allSpots.find(x => x.items.includes(m)) || {}).name || '');
  for (const m of items) { const q = Q(m), r = q.r || {}; rows.push([new Date(m.ts * 1000).toISOString(), m.device, csvQ(devName(m.device)), csvQ(spotOf(m)), m.mode || 'static', m.lat, m.lon, m.phPending ? '' : m.ph, m.phPending ? 'pending' : m.phSrc === 'k' ? 'ph_meter' : 'sensor', m.ec ?? '', q.valid ? Math.round(r.tds) : m.tds, r.tdsApprox ? 1 : 0, m.temp, m.turb, m.orp ?? '', m.do ?? '', q.wqi ?? '', csvQ(q.label), csvQ(q.bestUse[0]), m.test ? 1 : 0]); }
  const blob = new Blob([rows.map(r => r.join(',')).join('\n')], { type: 'text/csv' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file + '.csv'; a.click();
}

/* ---------------------------------------------------------------- compare */
let picked = null;
function renderCompare() {
  if (!picked) picked = new Set(st.spots.slice(0, 5).map(s => s.id));
  $('#cmpPick').innerHTML = st.spots.map(s => `<label class="card" style="padding:6px 10px;margin:0"><input type="checkbox" data-id="${esc(s.id)}" ${picked.has(s.id) ? 'checked' : ''}> ${esc(s.name)}</label>`).join('') || '<span class="small">No spots yet.</span>';
  $('#cmpPick').querySelectorAll('input').forEach(i => i.onchange = () => { i.checked ? picked.add(i.dataset.id) : picked.delete(i.dataset.id); renderCompare(); });
  const ds = st.spots.filter(s => picked.has(s.id)), qs = ds.map(s => Q(s.latest));
  mk('cmpChart', 'bar', ds.map(s => s.name), [{ label: 'WQI (lower is better)', data: qs.map(q => q.wqi), backgroundColor: qs.map(q => q.color) }],
    { plugins: { legend: { display: false } }, scales: { y: { min: 0, ticks: { color: '#8fa9bd' }, grid: { color: '#23415c' } } } });
  $('#cmpTable').innerHTML = ds.length ? `<div style="overflow:auto"><table><tr><th>Spot</th><th>Level</th><th>WQI</th><th>pH</th><th>TDS</th><th>Turb</th><th>°C</th><th>Best use</th></tr>` +
    ds.map((s, i) => { const m = s.latest, q = qs[i]; return `<tr><td>${esc(s.name)}</td><td><span class="pill" style="background:${q.color}">${esc(q.label)}</span></td><td>${q.wqi ?? '-'}</td><td>${phTxt(m)}</td><td>${q.valid ? Math.round(q.r.tds) : '-'}</td><td>${m.turb.toFixed(1)}</td><td>${m.temp.toFixed(1)}</td><td class="small">${esc(q.bestUse[0])}</td></tr>`; }).join('') + '</table></div>' : 'Select two or more spots.';
}

/* ---------------------------------------------------------------- alerts */
function renderAlerts() {
  const el = $('#alertList');
  const list = st.alerts.slice(0, 120);
  el.innerHTML = list.length ? list.map(a => `<div class="al ${a.severity}" data-id="${esc(a.spotId)}"><b>${esc(a.spotName)}</b> · ${a.severity.toUpperCase()} · ${esc(a.msg)} <span class="small">· ${esc(when(a.ts))}</span></div>`).join('') : '<div class="empty">No alerts.</div>';
  el.querySelectorAll('.al').forEach(d => d.onclick = () => { st.selected = d.dataset.id; setView('map'); });
  const crit = st.alerts.filter(a => a.severity === 'critical' && Date.now() / 1000 - a.ts < 7 * 86400).length;
  $('#alertBadge').textContent = crit ? `(${crit})` : '';
}

/* ---------------------------------------------------------------- QR */
function renderQr() {
  const qs = $('#qrDev'), keep = qs.value || (st.device !== 'all' ? st.device : '');
  qs.innerHTML = '<option value="">Whole website (all modules)</option>' + devIds().map(id => `<option value="${esc(id)}">${esc(devLabel(id))}</option>`).join('');
  qs.value = devIds().includes(keep) ? keep : '';
  const base = location.href.split('#')[0].split('?')[0], url = base + (qs.value ? '?device=' + encodeURIComponent(qs.value) : '');
  $('#qrTitle').textContent = qs.value ? `Scan to open ${devLabel(qs.value)}` : 'Scan to open HydraSense';
  try {
    const q = qrcode(0, 'M'); q.addData(url); q.make();
    $('#qrSvg').innerHTML = q.createSvgTag({ cellSize: 6, margin: 0, scalable: true });
  } catch (e) { $('#qrSvg').textContent = 'QR library could not load (check internet).'; }
  $('#qrUrl').textContent = url + (/localhost|127\.0\.0\.1|192\.168\./.test(url) ? '  ⚠ This address works only on your own network. Use the public website address for the printed QR.' : '');
}

/* ---------------------------------------------------------------- boat control (Dynamic mode) */
// Safety model: hold-to-run. The page sends a command every 250 ms only while a control is held; releasing sends Stop.
// The boat itself stops if commands stop arriving (firmware timeout), so a lost connection never leaves motors running.
const bt = { id: null, user: null, status: null, driver: null, offset: 0, requested: false, arm: false, max: 60, trimL: 100, trimR: 100,
  seq: Date.now() % 1000000, vec: null, tail: 0, key: null, trail: [], unwatch: null, unreq: null, sentAt: 0, err: '', started: false, keys: new Set() };
const boatIds = () => Object.keys(st.devices).filter(id => st.devices[id] && st.devices[id].boat);
const online = () => !!bt.status && (Date.now() + bt.offset - (bt.status.seen || 0)) < 6000;
const isDriver = () => !!(bt.user && ((bt.driver && bt.driver.uid === bt.user.uid) || (bt.id && ownersOf(bt.id)[bt.user.uid])));
const isAdmin = () => !!(bt.user && bt.user.email === ADMIN_EMAIL);

function mix(x, y) {            // x: right +, y: forward +  ->  left / right motor in % (-100..100)
  const l = y + x, r = y - x, k = Math.max(1, Math.abs(l), Math.abs(r));
  return [l / k * bt.max * bt.trimL / 100, r / k * bt.max * bt.trimR / 100];
}
async function sendCmd(l, r, extra = {}) {
  if (!bt.id || !bt.user) return;
  bt.seq = bt.seq % 1000000 + 1; bt.sentAt = Date.now();
  try { await boat.send(bt.id, { l: Math.round(l), r: Math.round(r), arm: bt.arm, estop: false, seq: bt.seq, by: bt.user.uid, ...extra }); bt.err = ''; }
  catch (e) { bt.err = 'Command was not accepted: ' + e.message; }
}
function setVec(v) {
  if (!isDriver()) return;
  bt.vec = v && bt.arm ? v : null;
  if (bt.vec) { const [l, r] = mix(v.x, v.y); sendCmd(l, r); } else { sendCmd(0, 0); bt.tail = 2; }
}
function eStop() { bt.arm = false; bt.vec = null; bt.tail = 0; sendCmd(0, 0, { arm: false, estop: true }); renderBoat(true); }
setInterval(() => {
  if (st.mode !== 'dynamic' || !isDriver()) return;
  if (bt.vec && bt.arm) { const [l, r] = mix(bt.vec.x, bt.vec.y); sendCmd(l, r); }
  else if (bt.tail > 0) { bt.tail--; sendCmd(0, 0); }
  else if (bt.arm && Date.now() - bt.sentAt > 1000) sendCmd(0, 0);          // heartbeat while armed
}, 250);

async function startBoat() {
  const ids = boatIds();
  const pref = ids.includes(st.device) ? st.device : ids.find(isOwner);
  const id = ids.includes(bt.id) ? bt.id : pref || ids[0] || null;
  if (id !== bt.id || !bt.unwatch) {
    if (bt.unwatch) bt.unwatch(); bt.unwatch = null;
    bt.id = id; bt.status = null; bt.driver = null; bt.trail = []; bt.arm = false;
    if (id) bt.unwatch = await boat.watch(id, s => { bt.status = s.status; bt.driver = s.driver; bt.offset = s.offset; boatTick(); });
    watchReq();
  }
  renderBoat(true);
}
async function watchReq() {
  if (bt.unreq) { bt.unreq(); bt.unreq = null; }
  bt.requested = false;
  if (bt.id && bt.user) bt.unreq = await boat.watchRequest(bt.id, bt.user.uid, v => { bt.requested = v; renderBoat(); });
}
function boatTick() {
  const s = bt.status;
  if (s && bt.arm && s.estop) { bt.arm = false; bt.vec = null; if (isDriver()) sendCmd(0, 0); }   // boat's own e-stop: disarm, so the boat can be re-armed later
  if (!isDriver()) { bt.arm = false; bt.vec = null; }
  if (s && isFinite(s.lat) && isFinite(s.lon) && (s.lat || s.lon)) {
    const p = bt.trail[bt.trail.length - 1];
    if (!p || L.haversine(p[0], p[1], s.lat, s.lon) > 0.5) { bt.trail.push([s.lat, s.lon]); if (bt.trail.length > 400) bt.trail.shift(); }
  }
  drawBoatOnMap(); renderBoat();
}
function drawBoatOnMap() {
  if (!st.mapReady) return;
  boatLayer.clearLayers();
  if (st.mode !== 'dynamic' || !bt.trail.length) return;
  window.L.polyline(bt.trail, { color: '#2bb3d6', weight: 2, dashArray: '4 4' }).addTo(boatLayer);
  const p = bt.trail[bt.trail.length - 1];
  window.L.circleMarker(p, { radius: 8, color: '#fff', weight: 3, fillColor: online() ? '#2bb3d6' : '#777', fillOpacity: 1 }).addTo(boatLayer).bindTooltip('Boat' + (online() ? '' : ' (offline, last known position)'));
}

function renderBoat(force) {
  if (st.view !== 'boat') return;
  const ids = boatIds(), role = !bt.id ? 'none' : !bt.user ? 'anon' : isDriver() ? 'driver' : 'viewer';
  const key = [bt.id, role, bt.requested, bt.arm, bt.driver && bt.driver.uid, ids.length, isAdmin(), Object.keys(ownersOf(bt.id)).join(',')].join('|');
  if (force || key !== bt.key) { bt.key = key; buildBoat(ids, role); }
  const set = (id, html) => { const e = document.getElementById(id); if (e && e.innerHTML !== html) e.innerHTML = html; };
  const s = bt.status, on = online();
  set('bConn', !bt.id ? '' : on ? pill('ok', 'Boat online') : pill('Not', s ? 'Boat offline' : 'Boat has never connected'));
  set('bInfo', !s ? '' : `<div class="small">${on ? '' : 'Last seen ' + L.timeAgo((s.seen || 0) / 1000, (Date.now() + bt.offset) / 1000) + ' · '}${typeof s.batt === 'number' ? 'Battery ' + s.batt.toFixed(1) + ' V · ' : ''}${typeof s.rssi === 'number' ? 'Wi-Fi ' + s.rssi + ' dBm' : ''}</div>`);
  set('bArm', !s ? '' : s.estop ? pill('Not', 'EMERGENCY STOP active') : s.armed ? pill('warning-bg', 'Motors armed') : pill('ok', 'Motors safe (disarmed)'));
  const bar = v => `<div class="mbar"><i style="${v >= 0 ? 'left:50%' : 'right:50%'};width:${Math.min(50, Math.abs(v) / 2)}%"></i></div>`;
  set('bMot', !s ? '' : `<div class="mrow"><span>Motor 1 (left)</span>${bar(s.l || 0)}<b>${Math.round(s.l || 0)}%</b></div><div class="mrow"><span>Motor 2 (right)</span>${bar(s.r || 0)}<b>${Math.round(s.r || 0)}%</b></div>`);
  set('bDrv', bt.driver ? `Driver: <b>${esc(bt.driver.name || 'someone')}</b>` : 'No driver has been allowed yet.');
  if (role === 'driver') {
    const ok = s && s.seq === bt.seq, late = Date.now() - bt.sentAt > 1500;
    set('bAck', bt.err ? `<span style="color:#ff9f97">${esc(bt.err)}</span>` : !on ? '<span style="color:#ff9f97">Boat is offline. Commands will not reach it.</span>' : !bt.sentAt ? '' : ok ? 'Boat confirmed the last command.' : late ? '<span style="color:#ffcf7a">No confirmation from the boat yet.</span>' : 'Sending…');
  }
}

function buildBoat(ids, role) {
  if (bt.vec) { bt.vec = null; sendCmd(0, 0); bt.tail = 2; }   // controls are being rebuilt: never leave a held command behind
  const pick = ids.length > 1 ? `<select id="bPick">${ids.map(i => `<option value="${esc(i)}" ${i === bt.id ? 'selected' : ''}>${esc(st.devices[i].name || i)}</option>`).join('')}</select>` : '';
  $('#boatStatus').innerHTML = `<h3>Boat status ${pick}</h3>${bt.id ? `<div class="row" style="margin-bottom:6px"><span id="bConn"></span><span id="bArm"></span></div><div id="bInfo"></div><div id="bMot" style="margin-top:8px"></div><div class="small" id="bDrv" style="margin-top:8px"></div>
    <div class="disc">Status comes from the boat itself, about once a second. A command shown as sent is not proof that the motors moved: watch the motor bars and the boat.</div>` : '<div class="empty">No boat is registered. The admin can mark a device as “has boat base” on the admin page.</div>'}`;
  const sim = boat.sim ? '<div class="banner">Simulated boat (demo mode). No real motors are connected.</div>' : '';
  let h = '';
  if (role === 'none') h = '';
  else if (role === 'anon') h = `<p>Anyone can watch. Owners of this unit can drive it after signing in; others can sign in and ask the admin for control.</p><button class="b pri" id="bSign">Sign in with Google</button>`;
  else if (role === 'viewer') h = `<p class="small">Signed in as ${esc(bt.user.name)} · <a href="#" id="bOut">sign out</a></p>
    ${bt.driver ? '<p>The boat is under someone else’s control right now.</p>' : ''}
    ${bt.requested ? '<p><b>Request sent.</b> Waiting for the admin to allow you.</p><button class="b" id="bCancel">Cancel request</button>' : '<button class="b pri" id="bReq">Request control</button>'}
    ${isAdmin() ? '<p class="small" style="margin-top:10px">You are the admin: allow a driver (or yourself) from the admin page. Emergency stop works for you at any time.</p><button class="estop" id="bStop">EMERGENCY STOP</button>' : ''}`;
  else h = `<p class="small">${ownersOf(bt.id)[bt.user.uid] ? 'This is your unit. You can drive it' : 'You are the driver'} (${esc(bt.user.name)}) · <a href="#" id="bOut">sign out</a></p>
    <div class="row"><button class="b ${bt.arm ? '' : 'pri'}" id="bArmBtn">${bt.arm ? 'Disarm motors' : 'Arm motors'}</button><button class="estop" id="bStop">EMERGENCY STOP</button></div>
    <div id="bAck" class="small" style="min-height:18px"></div>
    <div class="ctl ${bt.arm ? '' : 'off'}">
      <div class="dpad"><button data-v="0,1" style="grid-area:f">▲<small>Forward</small></button><button data-v="-0.7,0" style="grid-area:l">◀<small>Left</small></button><button data-stop style="grid-area:s">■<small>Stop</small></button><button data-v="0.7,0" style="grid-area:r">▶<small>Right</small></button><button data-v="0,-1" style="grid-area:b">▼<small>Reverse</small></button></div>
      <div class="joy" id="joy"><i id="knob"></i></div>
    </div>
    <label class="sl">Speed limit <b id="vMax">${bt.max}%</b><input type="range" min="20" max="100" step="5" value="${bt.max}" id="sMax"></label>
    <label class="sl">Motor 1 (left) <b id="vL">${bt.trimL}%</b><input type="range" min="50" max="100" step="5" value="${bt.trimL}" id="sL"></label>
    <label class="sl">Motor 2 (right) <b id="vR">${bt.trimR}%</b><input type="range" min="50" max="100" step="5" value="${bt.trimR}" id="sR"></label>
    <div class="row" style="margin-top:8px"><button class="b" id="bMeas">Stop and measure here</button></div>
    <div class="disc">Hold a button or the joystick to move; let go to stop. Keyboard: arrow keys or W A S D, Space = emergency stop. The boat stops by itself if the connection is lost.</div>`;
  $('#boatCtl').innerHTML = `<h3>Boat control</h3>${sim}${h}`;
  const on = (id, f) => { const e = document.getElementById(id); if (e) e.onclick = ev => { ev.preventDefault(); f(); }; };
  const pk = $('#bPick'); if (pk) pk.onchange = () => { bt.id = pk.value; if (bt.unwatch) bt.unwatch(); bt.unwatch = null; startBoat(); };
  on('bSign', signIn);
  on('bOut', () => { if (isDriver()) eStop(); account.signOut(); });
  on('bReq', () => boat.request(bt.id, bt.user).catch(e => alert('Could not send the request: ' + e.message)));
  on('bCancel', () => boat.cancel(bt.id, bt.user).catch(() => {}));
  on('bStop', eStop);
  on('bArmBtn', () => { bt.arm = !bt.arm; bt.vec = null; sendCmd(0, 0); renderBoat(true); });
  on('bMeas', () => { bt.vec = null; sendCmd(0, 0, { m: Date.now() % 1000000000 }); const b = $('#bMeas'); b.textContent = boat.sim ? 'Simulated boat cannot measure' : 'Measurement requested ✓'; setTimeout(() => (b.textContent = 'Stop and measure here'), 2500); });
  const sl = (id, out, prop) => { const e = document.getElementById(id); if (e) e.oninput = () => { bt[prop] = +e.value; document.getElementById(out).textContent = e.value + '%'; }; };
  sl('sMax', 'vMax', 'max'); sl('sL', 'vL', 'trimL'); sl('sR', 'vR', 'trimR');
  document.querySelectorAll('.dpad button').forEach(b => {
    if (b.dataset.stop !== undefined) { b.onpointerdown = () => setVec(null); return; }
    const [x, y] = b.dataset.v.split(',').map(Number);
    b.onpointerdown = e => { e.preventDefault(); try { b.setPointerCapture(e.pointerId); } catch (_) {} setVec({ x, y }); };
    b.onpointerup = b.onpointercancel = b.onlostpointercapture = () => setVec(null);
    b.oncontextmenu = e => e.preventDefault();
  });
  const joy = $('#joy'), knob = $('#knob');
  if (joy) {
    const move = e => { const r = joy.getBoundingClientRect(), R = r.width / 2; let x = (e.clientX - r.left - R) / R, y = (e.clientY - r.top - R) / R; const d = Math.hypot(x, y); if (d > 1) { x /= d; y /= d; }
      knob.style.transform = `translate(${x * R * 0.6}px,${y * R * 0.6}px)`; setVec(Math.hypot(x, y) < 0.15 ? null : { x: x * 0.7, y: -y }); };
    const end = () => { joy.dataset.on = ''; knob.style.transform = ''; setVec(null); };
    joy.onpointerdown = e => { e.preventDefault(); joy.dataset.on = '1'; try { joy.setPointerCapture(e.pointerId); } catch (_) {} move(e); };
    joy.onpointermove = e => { if (joy.dataset.on) move(e); };
    joy.onpointerup = joy.onpointercancel = joy.onlostpointercapture = end;
  }
}
const KEYS = { ArrowUp: [0, 1], w: [0, 1], ArrowDown: [0, -1], s: [0, -1], ArrowLeft: [-0.7, 0], a: [-0.7, 0], ArrowRight: [0.7, 0], d: [0.7, 0] };
function keyVec() { let x = 0, y = 0; bt.keys.forEach(k => { x += KEYS[k][0]; y += KEYS[k][1]; }); return x || y ? { x: Math.max(-1, Math.min(1, x)), y: Math.max(-1, Math.min(1, y)) } : null; }
addEventListener('keydown', e => {
  if (st.view !== 'boat' || st.mode !== 'dynamic' || !isDriver() || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  if (e.key === ' ') { e.preventDefault(); eStop(); return; }
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (KEYS[k] && !e.repeat) { e.preventDefault(); bt.keys.add(k); setVec(keyVec()); } else if (KEYS[k]) e.preventDefault();
});
addEventListener('keyup', e => { const k = e.key.length === 1 ? e.key.toLowerCase() : e.key; if (bt.keys.delete(k) && isDriver()) setVec(keyVec()); });
const release = () => { bt.keys.clear(); if (bt.vec) setVec(null); };
addEventListener('blur', release);
document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });

/* ---------------------------------------------------------------- account */
function signIn() { account.signIn().catch(e => alert('Sign-in failed: ' + e.message)); }
function renderUser() {
  const el = $('#userBox'); if (!el) return;
  el.innerHTML = st.user ? `<span title="${esc(st.user.email || '')}">${esc(st.user.name)}</span> <a href="#" id="uOut">sign out</a>` : '<a href="#" id="uIn">Sign in</a>';
  const o = $('#uOut'); if (o) o.onclick = e => { e.preventDefault(); if (isDriver()) eStop(); account.signOut(); };
  const i = $('#uIn'); if (i) i.onclick = e => { e.preventDefault(); signIn(); };
}
function renderDevSel() {
  const el = $('#devSel'); if (!el) return;
  const ids = devIds(), extra = st.all.some(m => m.device === 'MANUAL') ? ['MANUAL'] : [];
  const html = '<option value="all">All modules</option>' + [...ids, ...extra].map(id => `<option value="${esc(id)}">${esc(devLabel(id))}${isOwner(id) ? ' (mine)' : ''}</option>`).join('');
  if (el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; }
  el.value = [...el.options].some(o => o.value === st.device) ? st.device : 'all';
}

/* ---------------------------------------------------------------- modules: one section per unit, with trend */
// WQI: lower is better. A place counts as changed when the WQI moves by at least 5 points or 10 % of the first value, whichever is larger.
function trendOf(items) {
  const ok = items.filter(m => !m.phPending).map(m => ({ m, q: Q(m) })).filter(o => o.q.valid);
  if (ok.length < 2) return { n: ok.length, kind: ok.length ? 'one' : 'none', first: ok[0], last: ok[ok.length - 1] };
  const first = ok[0], last = ok[ok.length - 1], d = first.q.wqi - last.q.wqi, need = Math.max(5, Math.abs(first.q.wqi) * 0.1);
  return { n: ok.length, first, last, d, kind: d >= need ? 'better' : -d >= need ? 'worse' : 'same' };
}
const TREND = { better: ['Improved', 'ok', '▲'], worse: ['Worsened', 'Not', '▼'], same: ['Stable', 'neutral', '■'], one: ['One visit only', '', ''], none: ['pH pending', '', ''] };
const trendPill = t => (TREND[t.kind][1] ? `<span class="pill ${TREND[t.kind][1]}">${TREND[t.kind][2]} ${TREND[t.kind][0]}</span>` : `<span class="small">${TREND[t.kind][0]}</span>`);
function delta(a, b, dec, unit, goodDown) {
  const d = b - a; if (!isFinite(d)) return '-';
  const s = (d > 0 ? '+' : '') + d.toFixed(dec) + unit;
  if (Math.abs(d) < Math.pow(10, -dec)) return '<span class="small">no change</span>';
  const col = !goodDown ? 'var(--tx)' : d < 0 ? '#9fe3b6' : '#ffb3ab';   // for TDS and turbidity, a fall is better
  return `<span style="color:${col}">${s}</span>`;
}
function modulePlaces(id) {
  return st.allSpots.map(s => ({ s, items: s.items.filter(m => m.device === id) })).filter(p => p.items.length)
    .map(p => ({ ...p, latest: p.items[p.items.length - 1], trend: trendOf(p.items) })).sort((a, b) => b.latest.ts - a.latest.ts);
}
function watchOwnerReqs() {
  if (!st.user) return;
  for (const id of devIds()) if (!st.ownerUnsub[id] && !isOwner(id)) {
    st.ownerUnsub[id] = true;
    account.watchOwnerReq(id, st.user.uid, v => { st.ownerReq[id] = v; if (st.view === 'modules') renderModules(); }).then(f => (st.ownerUnsub[id] = f)).catch(() => {});
  }
}
function ownBlock(id) {
  if (isOwner(id)) return `<span class="pill ok">Mine</span>`;
  if (!st.user) return `<button class="b" data-sign>Sign in to activate</button>`;
  return st.ownerReq[id] ? `<span class="small">Activation requested · waiting for admin</span> <button class="b" data-cancel="${esc(id)}">Cancel</button>`
    : `<button class="b pri" data-activate="${esc(id)}">Activate this module</button>`;
}
function renderModules() {
  const el = $('#modBody'), ids = devIds();
  if (st.module && !st.devices[st.module]) st.module = null;
  if (!st.module) {
    const mine = ids.filter(isOwner), rest = ids.filter(i => !isOwner(i));
    const card = id => {
      const d = st.devices[id], places = modulePlaces(id), n = places.reduce((a, p) => a + p.items.length, 0), last = places[0];
      const cnt = k => places.filter(p => p.trend.kind === k).length, own = Object.values(ownersOf(id)).map(o => o.name).filter(Boolean);
      return `<div class="card mod" data-open="${esc(id)}" style="border-left:5px solid ${devColor(id)}">
        <div style="display:flex;justify-content:space-between;gap:8px;align-items:start"><div><div style="font-size:17px;font-weight:700">${esc(d.name || id)}</div><div class="small">${esc(id)} · ${esc(L.MODELS[d.model || 'lite'].name)}${d.boat ? ' · boat' : ''}</div></div>${isOwner(id) ? '<span class="pill ok">Mine</span>' : ''}</div>
        <div class="small" style="margin-top:6px">Owner: ${own.length ? esc(own.join(', ')) : 'not activated yet'}</div>
        <div style="margin-top:6px">${places.length} place${places.length === 1 ? '' : 's'} · ${n} reading${n === 1 ? '' : 's'}${last ? ` · last ${esc(L.timeAgo(last.latest.ts))} at ${esc(last.s.name)}` : ''}</div>
        <div class="chips">${cnt('better') ? `<span class="chip y">▲ ${cnt('better')} improved</span>` : ''}${cnt('worse') ? `<span class="chip" style="border-color:var(--bad);color:#ffb3ab">▼ ${cnt('worse')} worsened</span>` : ''}${cnt('same') ? `<span class="chip">■ ${cnt('same')} stable</span>` : ''}</div></div>`;
    };
    el.innerHTML = (ids.length ? '' : '<div class="card empty">No modules registered yet. The admin adds them on the admin page.</div>') +
      (mine.length ? `<h3 class="h3">My modules</h3><div class="grid g-auto">${mine.map(card).join('')}</div>` : (st.user ? '' : '<div class="banner">Sign in to see your own module first. Viewing every module is open to all.</div>')) +
      (rest.length ? `<h3 class="h3" style="margin-top:8px">${mine.length ? 'Other modules' : 'All modules'}</h3><div class="grid g-auto">${rest.map(card).join('')}</div>` : '');
    el.querySelectorAll('[data-open]').forEach(c => c.onclick = () => { st.module = c.dataset.open; renderModules(); window.scrollTo(0, 0); });
    return;
  }
  const id = st.module, d = st.devices[id], places = modulePlaces(id), items = places.flatMap(p => p.items).sort((a, b) => a.ts - b.ts);
  const own = Object.values(ownersOf(id)).map(o => o.name).filter(Boolean), pend = items.filter(m => m.phPending).length;
  el.innerHTML = `<div class="row"><button class="b" id="modBack">← All modules</button></div>
    <div class="card" style="border-left:5px solid ${devColor(id)}">
      <div style="display:flex;justify-content:space-between;gap:8px;align-items:start;flex-wrap:wrap"><div><div class="big" style="font-size:22px">${esc(d.name || id)}</div>
        <div class="small">${esc(id)} · ${esc(L.MODELS[d.model || 'lite'].name)}${d.boat ? ' · has boat base' : ''} · Owner: ${own.length ? esc(own.join(', ')) : 'not activated yet'}</div></div><div>${ownBlock(id)}</div></div>
      <div style="margin-top:8px">${places.length} place${places.length === 1 ? '' : 's'} surveyed · ${items.length} reading${items.length === 1 ? '' : 's'}${pend ? ` · <b>${pend} waiting for pH</b>` : ''}</div>
      <div class="row" style="margin:10px 0 0"><button class="b" id="modMap">Show on map</button>${items.length ? '<button class="b" id="modCsv">Download CSV</button>' : ''}${d.boat && (isOwner(id) || isAdminUser()) ? '<button class="b" id="modBoat">Drive boat</button>' : ''}</div></div>
    <div class="card"><h3>Water health by place</h3>${places.length ? `<div style="overflow:auto"><table><tr><th>Place</th><th>Visits</th><th>First (WQI)</th><th>Latest (WQI)</th><th>Trend</th><th>pH</th><th>TDS</th><th>Turbidity</th></tr>
      ${places.map(p => { const t = p.trend, f = t.first, l = t.last, two = t.n >= 2;
        return `<tr data-spot="${esc(p.s.id)}" style="cursor:pointer"><td><b>${esc(p.s.name)}</b><div class="small">${p.s.lat.toFixed(4)}, ${p.s.lon.toFixed(4)}</div></td><td>${p.items.length}</td>
        <td>${f ? `${f.q.wqi} <span class="small">${esc(new Date(f.m.ts * 1000).toLocaleDateString([], { day: 'numeric', month: 'short' }))}</span>` : '-'}</td>
        <td>${l ? `<span class="pill" style="background:${l.q.color}">${l.q.wqi}</span> <span class="small">${esc(new Date(l.m.ts * 1000).toLocaleDateString([], { day: 'numeric', month: 'short' }))}</span>` : '-'}</td>
        <td>${trendPill(t)}</td><td>${two ? delta(f.m.ph, l.m.ph, 2, '', false) : '-'}</td><td>${two ? delta(f.q.r.tds, l.q.r.tds, 0, ' mg/L', true) : '-'}</td><td>${two ? delta(f.m.turb, l.m.turb, 1, ' NTU', true) : '-'}</td></tr>`; }).join('')}
      </table></div>
      <div class="disc">Trend compares the first and the latest complete reading at each place. WQI: lower is better. “Improved” = WQI fell by at least 5 points or 10 %, whichever is larger; “Worsened” = it rose by that much. Readings still waiting for pH are left out. Tap a place for its full history.</div>`
      : '<div class="empty">No readings from this module yet.</div>'}</div>`;
  const on = (sel, f) => { const e = el.querySelector(sel); if (e) e.onclick = f; };
  on('#modBack', () => { st.module = null; renderModules(); });
  on('#modMap', () => { pickDevice(id); setView('map'); });
  on('#modCsv', () => downloadCsv(null, items, `hydrasense_${id}`));
  on('#modBoat', () => { pickDevice(id); bt.id = id; if (bt.unwatch) bt.unwatch(); bt.unwatch = null; setMode('dynamic'); setView('boat'); });
  el.querySelectorAll('tr[data-spot]').forEach(r => r.onclick = () => { pickDevice(id); setView('history'); $('#histSpot').value = r.dataset.spot; renderHistory(); });
  wireOwnBlock(el);
}
function wireOwnBlock(el) {
  el.querySelectorAll('[data-sign]').forEach(b => b.onclick = signIn);
  el.querySelectorAll('[data-activate]').forEach(b => b.onclick = () => account.requestOwner(b.dataset.activate, st.user).then(() => { st.ownerReq[b.dataset.activate] = true; renderModules(); }).catch(e => alert('Could not send the request: ' + e.message)));
  el.querySelectorAll('[data-cancel]').forEach(b => b.onclick = () => account.cancelOwner(b.dataset.cancel, st.user).then(() => { st.ownerReq[b.dataset.cancel] = false; renderModules(); }).catch(() => {}));
}

/* ---------------------------------------------------------------- shell */
function setMode(m) {
  st.mode = m === 'dynamic' ? 'dynamic' : 'static'; store.set('mode', st.mode);
  document.querySelectorAll('#modeSeg button').forEach(b => b.classList.toggle('on', b.dataset.mode === st.mode));
  $('#navBoat').style.display = st.mode === 'dynamic' ? '' : 'none';
  if (st.mode === 'static') { if (bt.vec || bt.arm) eStop(); if (st.view === 'boat') return setView('map'); }
  else startBoat();
  drawBoatOnMap(); render();
}
function setView(v) {
  if (st.view === 'boat' && v !== 'boat') release();
  st.view = v;
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  document.querySelectorAll('.view').forEach(x => x.classList.toggle('on', x.id === 'view-' + v));
  if (v === 'map' && map) setTimeout(() => map.invalidateSize(), 50);
  render();
}

function render() {
  const bad = st.status.ok === false;
  $('#statusDot').className = 'dot ' + (st.status.ok === true ? 'ok' : bad ? 'err' : '');
  $('#statusText').textContent = st.status.text;
  $('#banner').innerHTML = bad ? `<div class="banner err">${esc(st.status.text)}</div>` : isDemo ? '<div class="banner">Demo mode: showing sample data, not real measurements.</div>' : '';
  renderAlerts(); // keeps the badge fresh
  if (st.view === 'analyse') renderAnalyse();
  else if (st.view === 'map') { drawMap(); renderPanel(); }
  else if (st.view === 'history') renderHistory();
  else if (st.view === 'compare') renderCompare();
  else if (st.view === 'qr') renderQr();
  else if (st.view === 'modules') renderModules();
  else if (st.view === 'boat') renderBoat();
}

document.querySelectorAll('#nav button').forEach(b => b.onclick = () => setView(b.dataset.view));
document.querySelectorAll('#modeSeg button').forEach(b => b.onclick = () => setMode(b.dataset.mode));
$('#histSpot').onchange = () => renderHistory();
$('#devSel').onchange = e => pickDevice(e.target.value);
$('#qrDev').onchange = () => renderQr();
$('#showTest').onchange = e => { st.showTest = e.target.checked; recompute(); };

try { initMap(); } catch (e) { $('#banner').innerHTML = '<div class="banner err">Map could not load (check internet connection).</div>'; }
setMode(st.mode);
// open on the signed-in user's own module, unless a QR link or the user already picked one
function autoPick() {
  if (st.deviceChosen || !st.user) return;
  const mine = myDevices(); if (mine.length) { st.deviceChosen = true; st.device = mine[0]; st.fitted = false; }
}
account.onUser(u => {
  st.user = u; bt.user = u; renderUser();
  if (u) { autoPick(); watchOwnerReqs(); }
  watchReq(); renderBoat(true); recompute();
}).catch(() => {});
connect({
  onMeasurements: list => { st.all = list; recompute(); },
  onDevices: d => { st.devices = d || {}; autoPick(); watchOwnerReqs(); if (st.mode === 'dynamic') startBoat(); recompute(); },
  onSettings: s => { st.settings = s || {}; recompute(); },
  onLive: o => { st.live = o || {}; if (st.view === 'analyse' && !st.logBusy && !document.activeElement.matches('input,select')) renderAnalyse(); else if (st.view === 'analyse' && !st.logBusy) { /* typing: keep the form as it is */ } },
  onStatus: (text, ok) => { st.status = { text, ok }; render(); },
});
