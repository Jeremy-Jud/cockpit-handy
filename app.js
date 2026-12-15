// Cockpit – Handy-App: Aufgaben, Kalender, Notizen, Tagesnotiz, Heimweg und Push (Daten über Supabase, gleich wie am PC)
import * as L from './logic.js';

const C = window.COCKPIT || {};
const BASE = (C.url || '').replace(/\/$/, '');
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = {
  get(k, d) { try { const v = localStorage.getItem('cockpit.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('cockpit.' + k, JSON.stringify(v)); } catch { } },
  del(k) { try { localStorage.removeItem('cockpit.' + k); } catch { } }
};

// ---------- Zustand ----------
let auth = store.get('auth', null);
let items = store.get('items', {});            // "art|id" -> { art, id, daten, geloescht, geaendert }
let cursor = store.get('cursor', null);
let outbox = store.get('outbox', []);          // noch nicht hochgeladene Änderungen
let lastSync = store.get('lastSync', null), syncError = null, syncing = false;
let tab = store.get('tab', 'heute');
let calMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1), calSel = L.startOfDay(new Date());
let noteOpen = null, noteRead = false, noteFolder = null, noteQuery = '';
let showDone = false;
const heim = { key: null, liste: [], stand: 0, fehler: null, laedt: false };
let heimAusnahme = store.get('heimAusnahme', null);
const login = { email: store.get('email', ''), codeSent: false, msg: '', err: false };
let dirty = false;

// ---------- Server ----------
async function http(method, path, body, opt = {}) {
  const h = { apikey: C.key, Accept: 'application/json' };
  if (body !== undefined && body !== null) h['Content-Type'] = 'application/json';
  if (opt.token) h.Authorization = 'Bearer ' + opt.token;
  if (opt.prefer) h.Prefer = opt.prefer;
  let r;
  try { r = await fetch(BASE + path, { method, headers: h, body: body == null ? undefined : JSON.stringify(body) }); }
  catch { const e = new Error('Keine Verbindung – offline?'); e.offline = true; throw e; }
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { }
  if (!r.ok) {
    const e = new Error(r.status === 429 ? 'Zu viele Versuche – kurz warten.' : (data && (data.msg || data.message || data.error_description || data.error)) || 'Fehler ' + r.status);
    e.status = r.status;
    throw e;
  }
  return data;
}
function setAuth(d) {
  auth = {
    access_token: d.access_token, refresh_token: d.refresh_token || (auth && auth.refresh_token),
    expires_at: d.expires_at || Math.floor(Date.now() / 1000) + (d.expires_in || 3600),
    user_id: (d.user && d.user.id) || (auth && auth.user_id), email: (d.user && d.user.email) || (auth && auth.email)
  };
  store.set('auth', auth);
}
async function token() {
  if (!auth) throw Object.assign(new Error('Nicht angemeldet'), { status: 401 });
  if (auth.expires_at - 90 > Date.now() / 1000) return auth.access_token;
  try { setAuth(await http('POST', '/auth/v1/token?grant_type=refresh_token', { refresh_token: auth.refresh_token })); }
  catch (e) { if (e.status === 400 || e.status === 401) abmelden(); throw e; }
  return auth.access_token;
}
function abmelden() {
  auth = null; items = {}; cursor = null; outbox = [];
  ['auth', 'items', 'cursor', 'outbox', 'lastSync'].forEach(store.del);
  render(true);
}
const keyOf = (art, id) => art + '|' + id;
const pending = (art, id) => outbox.some(o => o.art === art && o.id === id);
const isoMs = s => s ? s.replace(/(\.\d{3})\d+/, '$1') : s;

async function sync() {
  if (!auth || syncing) return;
  syncing = true;
  try {
    const t = await token();
    while (outbox.length) {
      const batch = outbox.slice(0, 50);
      const rows = await http('POST', '/rest/v1/cockpit_items?on_conflict=user_id,art,id',
        batch.map(o => ({ user_id: auth.user_id, art: o.art, id: o.id, daten: o.daten, geloescht: !!o.geloescht, geaendert_von: 'handy' })),
        { token: t, prefer: 'resolution=merge-duplicates,return=representation' });
      outbox = outbox.slice(batch.length);
      store.set('outbox', outbox);
      (rows || []).forEach(r => { if (!pending(r.art, r.id)) items[keyOf(r.art, r.id)] = r; });
    }
    let ab = cursor ? new Date(new Date(isoMs(cursor)).getTime() - 10000).toISOString() : null;
    let neu = 0;
    for (let seite = 0; seite < 50; seite++) {
      let q = '/rest/v1/cockpit_items?select=art,id,daten,geloescht,geaendert&order=geaendert.asc&limit=1000';
      if (ab) q += '&geaendert=gt.' + encodeURIComponent(ab);
      const rows = await http('GET', q, null, { token: t }) || [];
      for (const r of rows) {
        if (pending(r.art, r.id)) continue;
        const k = keyOf(r.art, r.id), alt = items[k];
        if (!alt || JSON.stringify(alt.daten) !== JSON.stringify(r.daten) || alt.geloescht !== r.geloescht) neu++;
        items[k] = r;
      }
      if (rows.length) { ab = rows[rows.length - 1].geaendert; cursor = ab; }
      if (rows.length < 1000) break;
    }
    store.set('items', items);
    store.set('cursor', cursor);
    lastSync = new Date().toISOString();
    store.set('lastSync', lastSync);
    syncError = null;
    if (neu) render();
  } catch (e) {
    syncError = e.message;
  } finally {
    syncing = false;
    renderStatus();
  }
}
let syncTimer = null;
function syncBald(ms = 400) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, ms); }

// Eintrag lokal ändern und zum Hochladen vormerken
function save(art, id, daten, opt = {}) {
  const k = keyOf(art, id);
  items[k] = { art, id, daten, geloescht: !!opt.geloescht, geaendert: items[k] && items[k].geaendert };
  outbox = outbox.filter(o => !(o.art === art && o.id === id));
  outbox.push({ art, id, daten, geloescht: !!opt.geloescht });
  store.set('items', items);
  store.set('outbox', outbox);
  if (!opt.quiet) render(true);
  syncBald(opt.quiet ? 1500 : 400);
}
const loeschen = (art, id) => save(art, id, {}, { geloescht: true });
const alle = art => Object.values(items).filter(r => r.art === art && !r.geloescht && r.daten).map(r => r.daten);
const profil = () => (items['einstellung|profil'] && items['einstellung|profil'].daten) || {};

// ---------- Hilfen ----------
function toast(text) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
}
function gruss() {
  const h = new Date().getHours(), name = (profil().Name || '').trim();
  const g = h < 5 ? 'Gute Nacht' : h < 11 ? 'Guten Morgen' : h < 18 ? 'Hallo' : 'Guten Abend';
  return name ? g + ', ' + name : g;
}
function vorMin(iso) {
  if (!iso) return 'noch nie';
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 1 ? 'gerade eben' : m < 60 ? 'vor ' + m + ' Min.' : 'um ' + L.hm(new Date(iso));
}
const isTyping = () => { const a = document.activeElement; return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT') && !!a.closest('main, .sheet'); };

function notizTitel(n) {
  const first = (n.Text || '').split('\n').find(l => l.trim()) || '';
  return first.replace(/^#+\s*/, '').replace(/[*_`]/g, '').trim() || 'Ohne Titel';
}
function notizVorschau(n) {
  const lines = (n.Text || '').split('\n').filter(l => l.trim());
  return (lines[1] || '').replace(/^[#>\-*\s]+/, '').replace(/[*_`]/g, '').replace(/!\[\[[^\]]*\]\]/g, '🖼').slice(0, 120);
}
function tagesnotizInfo(d) {
  const n = alle('notiz').find(x => x.Tagesdatum === L.isoDay(d));
  const filled = n ? (n.Text || '').split('\n').filter(l => { const t = l.trim(); return t.startsWith('- ') && t.length > 2 && t !== '- [ ]'; }).length : 0;
  return { n, filled };
}
function oeffneTagesnotiz(d) {
  let { n } = tagesnotizInfo(d);
  if (!n) { n = L.tagesnotiz(d, profil()); save('notiz', n.Id, n, { quiet: true }); }
  noteOpen = n.Id; noteRead = false; tab = 'notizen'; store.set('tab', tab);
  render(true);
  setTimeout(() => {
    const ta = $('textarea.note');
    if (!ta) return;
    const i = ta.value.indexOf('## Tätigkeiten');
    const leer = i >= 0 ? ta.value.indexOf('\n- \n', i) : -1;
    if (leer >= 0) { ta.focus(); ta.setSelectionRange(leer + 3, leer + 3); }
  }, 60);
}

// ---------- Heimweg ----------
function heimStart() { return L.startFuer(new Date(), profil(), heimAusnahme); }
function ladeHeimweg(force) {
  const s = heimStart(), ziele = ((profil().Heimweg || {}).Ziele) || [];
  if (!s || !ziele.length || heim.laedt) return;
  const now = new Date(), key = L.isoDay(now) + s.Von + s.Feierabend + ziele.join(',');
  if (!force && heim.key === key && Date.now() - heim.stand < 120000) return;
  if (heim.key !== key) heim.liste = [];
  heim.key = key; heim.laedt = true;
  L.heimweg(s.Von, ziele, L.abfrageZeit(now, s))
    .then(l => { heim.liste = l; heim.stand = Date.now(); heim.fehler = null; })
    .catch(e => { heim.fehler = e.message; heim.stand = Date.now(); })
    .finally(() => { heim.laedt = false; if (tab === 'heute') render(); });
}

// ---------- Ansichten ----------
const ICON = {
  heute: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/></svg>',
  aufgaben: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="6" r="1.6"/><circle cx="5" cy="12" r="1.6"/><circle cx="5" cy="18" r="1.6"/><path d="M10 6h10M10 12h10M10 18h10"/></svg>',
  kalender: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  notizen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3h10l4 4v14H5z"/><path d="M15 3v4h4M8 12h8M8 16h6"/></svg>',
  noten: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c0 1.5 3 3 6 3s6-1.5 6-3v-5M22 9v6"/></svg>',
  mehr: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>'
};
const TABS = [['heute', 'Heute'], ['aufgaben', 'Aufgaben'], ['kalender', 'Kalender'], ['noten', 'Noten'], ['notizen', 'Notizen'], ['mehr', 'Mehr']];

// ---------- Noten & Prüfungen ----------
let notenZiel = store.get('notenZiel', {});
let notenFilter = store.get('notenFilter', 'Alle');
const notenKlasse = n => n < 4 ? 'bad' : n < 4.5 ? 'gold' : 'good';
function schuleVon(fach) {
  const f = (profil().Faecher || []).find(x => (x.Name || '').toLowerCase() === (fach || '').toLowerCase());
  if (f) return f.Schule || 'Andere';
  const p = alle('pruefung').find(x => x.Fach === fach && x.Schule);
  return p ? p.Schule : 'Andere';
}
function faecherListe() {
  const m = new Map();
  (profil().Faecher || []).forEach(f => m.set(f.Name.toLowerCase(), f.Name));
  alle('pruefung').forEach(p => { if (p.Fach && !m.has(p.Fach.toLowerCase())) m.set(p.Fach.toLowerCase(), p.Fach); });
  return [...m.values()].sort((a, b) => a.localeCompare(b));
}
function schulSchnitt(list) {
  const byFach = new Map();
  list.forEach(p => { const k = p.Fach.toLowerCase(); if (!byFach.has(k)) byFach.set(k, []); byFach.get(k).push(p); });
  const s = [...byFach.values()].map(L.schnitt).filter(x => x != null);
  return s.length ? s.reduce((a, b) => a + b, 0) / s.length : null;
}
function pruefZeile(p, heute) {
  const tag = L.parseLocal(p.Datum), n = Math.round((L.startOfDay(tag) - L.startOfDay(heute)) / 864e5);
  const chip = p.Note != null ? `<span class="chip ${notenKlasse(p.Note)}">${L.fmtNote(p.Note)}</span>`
    : n < 0 ? '<span class="chip gold">Note?</span>' : `<span class="chip ${n <= 1 ? 'bad' : n <= 3 ? 'gold' : 'muted'}">${esc(L.countdown(tag, heute))}</span>`;
  return `<button class="event" style="width:100%;text-align:left" data-act="editPruefung" data-id="${esc(p.Id)}">
    <div class="time">${esc(L.WD[tag.getDay()])} ${tag.getDate()}.${tag.getMonth() + 1}.</div>
    <div class="ttl"><b>${esc(p.Fach)}</b>${p.Titel ? ' – ' + esc(p.Titel) : ''}${p.Gewicht && p.Gewicht !== 1 ? ` <span class="faint">×${L.fmtNote(p.Gewicht)}</span>` : ''}</div>${chip}</button>`;
}

function viewNoten() {
  const heute = new Date();
  const vorhanden = L.SCHULEN.filter(s => faecherListe().some(f => schuleVon(f) === s));
  if (notenFilter !== 'Alle' && !vorhanden.includes(notenFilter)) notenFilter = 'Alle';
  const all = alle('pruefung').filter(p => notenFilter === 'Alle' || schuleVon(p.Fach) === notenFilter);
  const kommend = all.filter(p => p.Note == null && L.parseLocal(p.Datum) >= L.startOfDay(heute)).sort((a, b) => a.Datum.localeCompare(b.Datum));
  const fehlt = all.filter(p => p.Note == null && L.parseLocal(p.Datum) < L.startOfDay(heute)).sort((a, b) => b.Datum.localeCompare(a.Datum));
  const schnitte = L.SCHULEN.map(s => [s, schulSchnitt(all.filter(p => schuleVon(p.Fach) === s))]).filter(x => x[1] != null);
  let h = `<div class="card-head" style="margin-bottom:0"><h1>Noten</h1><button class="btn primary" data-act="newPruefung">＋ Prüfung</button></div>
    ${vorhanden.length > 1 ? `<div class="pills" style="margin:6px 0 4px">${['Alle', ...vorhanden].map(s => `<button class="pill ${notenFilter === s ? 'on' : ''}" data-act="notenFilter" data-s="${esc(s)}">${esc(s)}</button>`).join('')}</div>` : ''}
    <div class="sub">${schnitte.length ? schnitte.map(([s, v]) => `${esc(s)} ${L.fmt2(v)}`).join(' · ') : 'Prüfungen eintragen – Erinnerung 3 Tage und 1 Tag vorher.'}</div>`;
  h += `<section class="card"><div class="card-head"><h2>Kommende Prüfungen</h2></div>${kommend.map(p => pruefZeile(p, heute)).join('') || '<div class="empty">Keine Prüfungen eingetragen.</div>'}</section>`;
  if (fehlt.length) h += `<section class="card"><div class="card-head"><h2>Note noch eintragen</h2></div>${fehlt.map(p => pruefZeile(p, heute)).join('')}</section>`;
  for (const schule of L.SCHULEN) {
    if (notenFilter !== 'Alle' && schule !== notenFilter) continue;
    const faecher = faecherListe().filter(f => schuleVon(f) === schule);
    if (!faecher.length) continue;
    const ss = schulSchnitt(all.filter(p => schuleVon(p.Fach) === schule));
    h += `<div class="card-head" style="margin:18px 2px 10px"><h2 style="font-size:21px">${esc(schule)}</h2>${ss != null ? `<span class="${notenKlasse(ss)}" style="font-weight:600">Schnitt ${L.fmt2(ss)}</span>` : ''}</div>`;
    for (const fach of faecher) {
      const l = all.filter(p => p.Fach.toLowerCase() === fach.toLowerCase()).sort((a, b) => a.Datum.localeCompare(b.Datum));
      const mit = l.filter(p => p.Note != null), s = L.schnitt(l);
      const naechste = l.find(p => p.Note == null && L.parseLocal(p.Datum) >= L.startOfDay(heute));
      const ziel = notenZiel[fach] || (s == null ? 5 : s >= 4.75 ? 5.5 : s >= 4.25 ? 5 : 4.5), g = naechste && naechste.Gewicht > 0 ? naechste.Gewicht : 1;
      const res = s != null ? L.benoetigtText(l, ziel, g) : '';
      h += `<section class="card"><div class="card-head"><div><h2>${esc(fach)}</h2><div class="small muted">${s != null ? 'Zeugnis ≈ ' + L.fmtNote(L.zeugnis(s)) + ' · ' + mit.length + (mit.length === 1 ? ' Note' : ' Noten') : 'noch keine Noten'}</div></div>
        ${s != null ? `<div class="${notenKlasse(s)}" style="font-size:28px;font-weight:700">${L.fmt2(s)}</div>` : ''}</div>
        ${mit.map(p => `<button class="event" style="width:100%;text-align:left" data-act="editPruefung" data-id="${esc(p.Id)}"><div class="time">${L.parseLocal(p.Datum).getDate()}.${L.parseLocal(p.Datum).getMonth() + 1}.</div><div class="ttl">${esc(p.Titel || 'Prüfung')}${p.Gewicht && p.Gewicht !== 1 ? ` <span class="faint">×${L.fmtNote(p.Gewicht)}</span>` : ''}</div><b class="${notenKlasse(p.Note)}">${L.fmtNote(p.Note)}</b></button>`).join('')}
        ${naechste ? `<div class="small" style="color:var(--accent);margin-top:6px">Nächste: ${esc(L.countdown(L.parseLocal(naechste.Datum), heute))}${naechste.Titel ? ' – ' + esc(naechste.Titel) : ''}</div>` : ''}
        ${s != null ? `<div class="pills" style="margin-top:12px;align-items:center"><span class="small muted">Ziel:</span>${[4, 4.5, 5, 5.5, 6].map(z => `<button class="pill ${z === ziel ? 'on' : ''}" style="padding:4px 11px" data-act="ziel" data-f="${esc(fach)}" data-z="${z}">${z}</button>`).join('')}</div>
          <div class="small" style="margin-top:6px"><span class="muted">Für eine ${L.fmtNote(ziel)} brauchst du ${naechste ? 'bei der nächsten Prüfung' : 'bei einer weiteren Prüfung'}${g !== 1 ? ' (×' + L.fmtNote(g) + ')' : ''}: </span><b class="${res.startsWith('nicht') ? 'bad' : res.startsWith('schon') ? 'good' : ''}">${esc(res)}</b></div>` : ''}
      </section>`;
    }
  }
  return h;
}

// ---------- Lohn & Sparen ----------
let geldMonat = new Date(new Date().getFullYear(), new Date().getMonth(), 1), geldKat = null;
const KATS = ['Essen', 'Ausgang', 'Kleider', 'Handy & Abos', 'ÖV', 'Hobby', 'Geschenke', 'Sonstiges'];
function chf(v) {
  const a = Math.abs(Math.round(v * 100) / 100), ganz = a === Math.floor(a);
  const s = (ganz ? a.toFixed(0) : a.toFixed(2)).replace(/\B(?=(\d{3})+(?!\d))/g, "'") + (ganz ? '.–' : '');
  return (v < -0.004 ? '−' : '') + s;
}
function katRaten(t) {
  t = (t || '').toLowerCase();
  const has = l => l.some(w => t.includes(w));
  if (has(['essen', 'mittag', 'znüni', 'zmittag', 'znacht', 'migros', 'coop', 'denner', 'lidl', 'aldi', 'mcdonald', 'burger', 'kebab', 'pizza', 'döner', 'bäckerei', 'kaffee', 'café', 'snack', 'pljeskavica', 'sushi', 'lunch', 'mensa'])) return 'Essen';
  if (has(['kino', 'ausgang', 'bar', 'club', 'party', 'konzert', 'bier', 'drinks'])) return 'Ausgang';
  if (has(['kleider', 'schuhe', 'jacke', 'hose', 'shirt', 'zalando', 'h&m', 'zara', 'pulli'])) return 'Kleider';
  if (has(['abo', 'netflix', 'spotify', 'handy', 'swisscom', 'salt', 'sunrise', 'icloud', 'disney', 'youtube'])) return 'Handy & Abos';
  if (has(['zug', 'sbb', 'zvv', 'tram', 'bus', 'billett', 'ticket'])) return 'ÖV';
  if (has(['geschenk', 'geburtstag'])) return 'Geschenke';
  if (has(['game', 'steam', 'playstation', 'xbox', 'nintendo', 'fitness', 'gym', 'training', 'hobby', 'buch', 'lego'])) return 'Hobby';
  return 'Sonstiges';
}
// „12.50 Mittagessen“, „Mittagessen 12.50“, „+50 Geburtstag“ (Einnahme) – wie am PC
function buchungParse(input, tag) {
  let s = (input || '').trim();
  if (!s) return null;
  const ein = s.startsWith('+');
  if (ein) s = s.slice(1).trim();
  const m = /(?<![\w.])(\d{1,6}(?:[.,]\d{1,2})?)(?:\s*(?:chf|fr\.?|\.–|\.-))?(?!\w)/i.exec(s);
  if (!m) return null;
  const v = parseFloat(m[1].replace(',', '.'));
  if (!(v > 0)) return null;
  let text = (s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).trim().replace(/^(chf|fr\.?)\s*|\s*(chf|fr\.?)$/i, '').trim();
  if (!text) text = ein ? 'Einnahme' : 'Ausgabe';
  return { Id: L.uid(), Datum: L.isoDay(tag), Betrag: Math.round(v * 100) / 100, Text: text, Kategorie: ein ? null : katRaten(text), Einnahme: ein, SparzielId: null, Erstellt: L.isoLocal(new Date()) };
}
const imMonat = (d, m) => (d || '').startsWith(`${m.getFullYear()}-${L.pad(m.getMonth() + 1)}`);
function bilanz(monat) {
  const g = profil().Geld || {}, b = { lohn: g.Lohn || 0, fix: (g.Fix || []).reduce((s, f) => s + f.Betrag, 0), ausgaben: 0, extra: 0, gespart: 0, proKat: {} };
  for (const x of alle('buchung').filter(x => imMonat(x.Datum, monat))) {
    if (x.SparzielId) b.gespart += x.Betrag;
    else if (x.Einnahme) b.extra += x.Betrag;
    else { b.ausgaben += x.Betrag; const k = x.Kategorie || 'Sonstiges'; b.proKat[k] = (b.proKat[k] || 0) + x.Betrag; }
  }
  b.uebrig = b.lohn + b.extra - b.fix - b.ausgaben - b.gespart;
  return b;
}
const gespart = z => (z.Start || 0) + alle('buchung').filter(b => b.SparzielId === z.Id).reduce((s, b) => s + b.Betrag, 0);

function viewGeld() {
  const heute = new Date(), aktuell = geldMonat.getMonth() === heute.getMonth() && geldMonat.getFullYear() === heute.getFullYear();
  const b = bilanz(geldMonat), g = profil().Geld || {};
  const liste = alle('buchung').filter(x => imMonat(x.Datum, geldMonat) && !x.SparzielId).sort((a, c) => (c.Datum + (c.Erstellt || '')).localeCompare(a.Datum + (a.Erstellt || '')));
  const kats = (g.Kategorien && g.Kategorien.length ? g.Kategorien : KATS);
  const max = Math.max(1, ...Object.values(b.proKat));
  let h = `<h1>Lohn & Sparen</h1>
    <div class="cal-head" style="margin:6px 0 14px"><button data-act="geldMonat" data-n="-1">‹</button><h2>${esc(L.MONATE[geldMonat.getMonth()])} ${geldMonat.getFullYear()}</h2><button data-act="geldMonat" data-n="1" ${aktuell ? 'style="visibility:hidden"' : ''}>›</button></div>
    <section class="card"><div class="small muted">${aktuell ? 'Bleibt dir diesen Monat' : 'Ist geblieben'}</div>
      <div class="${b.uebrig < 0 ? 'bad' : 'good'}" style="font-size:34px;font-weight:700">CHF ${chf(b.uebrig)}</div>
      <div class="small muted">Lohn ${chf(b.lohn + b.extra)} · Fix ${chf(b.fix)} · Ausgaben ${chf(b.ausgaben)}${b.gespart ? ' · gespart ' + chf(b.gespart) : ''}</div>
      ${!g.Lohn ? '<div class="small gold" style="margin-top:6px">Lohn und Fixkosten trägst du am PC unter „Lohn & Sparen“ ein.</div>' : ''}</section>
    <section class="card"><div class="card-head"><h2>Ausgabe eintragen</h2></div>
      <input class="field" id="add-geld" data-enter="addBuchung" placeholder="z. B. „12.50 Mittagessen“ · „+50 Geburtstag“" enterkeyhint="done" inputmode="text">
      <div class="pills" style="margin-top:10px">${kats.map(k => `<button class="pill ${geldKat === k ? 'on' : ''}" style="padding:5px 11px" data-act="geldKat" data-k="${esc(k)}">${esc(k)}</button>`).join('')}</div>
      <div class="tiny faint">${geldKat ? 'Nächste Ausgabe: ' + esc(geldKat) : 'Kategorie wird aus dem Text erraten.'}</div></section>`;
  if (Object.keys(b.proKat).length) h += `<section class="card"><div class="card-head"><h2>Nach Kategorie</h2></div>${Object.entries(b.proKat).sort((a, c) => c[1] - a[1]).map(([k, v]) =>
    `<div style="margin:6px 0"><div class="row small"><span class="grow">${esc(k)}</span><b>${chf(v)}</b></div><div style="height:6px;border-radius:3px;background:var(--soft);margin-top:4px"><div style="height:6px;border-radius:3px;background:var(--accent);width:${Math.round(100 * v / max)}%"></div></div></div>`).join('')}</section>`;
  h += `<section class="card"><div class="card-head"><h2>Einträge</h2></div>${liste.map(x => `<div class="event"><div class="time">${L.parseLocal(x.Datum).getDate()}.${L.parseLocal(x.Datum).getMonth() + 1}.</div><div class="ttl">${esc(x.Text)} <span class="faint small">${x.Einnahme ? '' : esc(x.Kategorie || 'Sonstiges')}</span></div><b class="${x.Einnahme ? 'good' : ''}">${x.Einnahme ? '+' : ''}${chf(x.Betrag)}</b><button class="star" data-act="delBuchung" data-id="${esc(x.Id)}" aria-label="Löschen">×</button></div>`).join('') || '<div class="empty">Noch keine Einträge in diesem Monat.</div>'}</section>`;
  const ziele = alle('sparziel');
  h += `<section class="card"><div class="card-head"><h2>Sparziele</h2></div>${ziele.map(z => {
    const gs = gespart(z), f = z.Ziel > 0 ? Math.min(1, gs / z.Ziel) : 0;
    return `<div style="margin:8px 0 14px"><div class="row"><b class="grow">${esc(z.Name)}</b><button class="btn" style="min-height:34px;padding:6px 12px" data-act="einzahlen" data-id="${esc(z.Id)}">＋ Einzahlen</button></div>
      <div style="height:8px;border-radius:4px;background:var(--soft);margin:8px 0 4px"><div style="height:8px;border-radius:4px;background:${f >= 1 ? 'var(--good)' : 'var(--accent)'};width:${Math.round(f * 100)}%"></div></div>
      <div class="small muted"><b style="color:var(--fg)">CHF ${chf(gs)}</b> von ${chf(z.Ziel)} · ${Math.round(f * 100)} %${f >= 1 ? ' · geschafft 🎉' : ' · noch ' + chf(z.Ziel - gs)}</div></div>`;
  }).join('') || '<div class="empty">Noch kein Sparziel – lege eines am PC an.</div>'}</section>`;
  return h;
}

function editPruefung(p) {
  const neu = !p, heute = new Date();
  p = p || { Id: L.uid(), Fach: '', Schule: 'BMS', Titel: '', Datum: L.isoDay(L.addDays(heute, 7)), Gewicht: 1, Note: null, Erstellt: L.isoLocal(heute) };
  const faecher = faecherListe();
  sheet(`<h2>${neu ? 'Prüfung eintragen' : 'Prüfung'}</h2>
    <label>Fach</label><input class="field" id="s-fach" list="s-faecher" value="${esc(p.Fach)}" placeholder="z. B. Mathematik oder Modul 319" autocomplete="off">
    <datalist id="s-faecher">${faecher.map(f => `<option value="${esc(f)}">`).join('')}</datalist>
    <div class="row"><div class="grow"><label>Schule</label><select class="field" id="s-schule">${L.SCHULEN.map(s => `<option ${s === (p.Fach ? schuleVon(p.Fach) : p.Schule) ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div class="grow"><label>Datum</label><input class="field" id="s-datum" type="date" value="${esc(p.Datum)}"></div></div>
    <label>Thema</label><input class="field" id="s-titel" value="${esc(p.Titel || '')}" placeholder="z. B. Algebra">
    <div class="row"><div class="grow"><label>Gewicht</label><input class="field" id="s-gew" inputmode="decimal" value="${L.fmtNote(p.Gewicht || 1)}"></div>
      <div class="grow"><label>Note (falls schon da)</label><input class="field" id="s-note" inputmode="decimal" value="${p.Note != null ? L.fmtNote(p.Note) : ''}" placeholder="z. B. 5.5"></div></div>
    <div class="row" style="margin-top:6px">${neu ? '' : '<button class="btn danger" data-s="del">Löschen</button>'}<span class="grow"></span><button class="btn" data-s="cancel">Abbrechen</button><button class="btn primary" data-s="ok">Speichern</button></div>`,
    (act, bg) => {
      if (act === 'del') { if (confirm('Prüfung löschen?')) loeschen('pruefung', p.Id); return; }
      if (act !== 'ok') return;
      const fach = $('#s-fach', bg).value.trim(), noteTxt = $('#s-note', bg).value.trim();
      if (!fach) { toast('Welches Fach?'); return false; }
      const note = noteTxt ? L.parseNote(noteTxt) : null;
      if (noteTxt && note == null) { toast('Note zwischen 1 und 6, z. B. 5.5'); return false; }
      const gw = parseFloat(($('#s-gew', bg).value || '1').replace(',', '.'));
      const bekannt = faecher.find(f => f.toLowerCase() === fach.toLowerCase());
      save('pruefung', p.Id, Object.assign({}, p, { Fach: bekannt || fach, Schule: $('#s-schule', bg).value, Titel: $('#s-titel', bg).value.trim(),
        Datum: $('#s-datum', bg).value || p.Datum, Gewicht: gw > 0 ? gw : 1, Note: note }));
    });
  setTimeout(() => { const f = $('#s-fach'); if (f && neu) f.focus(); }, 50);
}

function taskRow(t, now) {
  const offen = L.istOffen(t, now), f = L.faellig(t);
  const chip = f && offen ? `<span class="chip ${L.dueKlasse(f, now)}">${t.Wiederholung ? '↻ ' : ''}${esc(L.dueText(f, now))}</span>` : (t.Wiederholung ? '<span class="chip muted">↻</span>' : '');
  return `<div class="task">
    <button class="check ${offen ? '' : 'done'} ${t.Wichtig ? 'wichtig' : ''}" data-act="toggle" data-id="${esc(t.Id)}" aria-label="Erledigt"></button>
    <button class="txt ${offen ? '' : 'done'}" style="text-align:left" data-act="editTask" data-id="${esc(t.Id)}">${esc(t.Text)}</button>
    ${chip}
    <button class="star ${t.Wichtig ? 'on' : ''}" data-act="star" data-id="${esc(t.Id)}" aria-label="Wichtig">${t.Wichtig ? '★' : '☆'}</button>
  </div>`;
}

function trainRows(list, ziele, max) {
  return list.slice(0, max).map(v => `<div class="train">
      <div class="ab">${L.hm(v.ab)}${v.abDelay > 0 ? `<small>+${v.abDelay}</small>` : ''}</div>
      <div class="mid"><b>${esc(v.linien)}</b><div>${v.gleisNeu ? `<span class="gold">Gl. ${esc(v.gleisNeu)}</span>` : v.gleis ? 'Gl. ' + esc(v.gleis) : ''}${v.umsteigenIn ? ' · via ' + esc(v.umsteigenIn) : ' · direkt'}</div></div>
      <div class="an">${esc(L.kurzZiel(v.ziel, ziele))}<div class="${v.anDelay > 0 ? 'bad' : ''}">an ${L.hm(L.anEff(v))}</div></div>
    </div>`).join('');
}

function viewHeute() {
  const now = new Date(), p = profil();
  const open = L.sortiereOffen(alle('aufgabe').filter(t => L.istOffen(t, now)));
  const heute = L.isoDay(now);
  const termine = alle('termin').filter(t => t.Datum === heute).sort((a, b) => (a.Von || '').localeCompare(b.Von || ''));
  const fn = L.feiertagName(now);
  const tn = tagesnotizInfo(now);
  let h = `<h1>${esc(gruss())}</h1><div class="sub">${esc(L.langDatum(now))} · ${esc(L.ortFuer(now, p))}</div>`;

  h += `<section class="card"><div class="card-head"><h2>${open.length ? open.length + ' offen' : 'Alles erledigt'}</h2><button class="link" data-act="tab" data-tab="aufgaben">Alle</button></div>
    <input class="field" id="add-task" data-enter="addTask" placeholder="Neue Aufgabe … (z. B. „Mama anrufen morgen 18:00“)" enterkeyhint="done">
    <div style="margin-top:6px">${open.slice(0, 5).map(t => taskRow(t, now)).join('') || '<div class="empty">Nichts offen – geniess den Moment.</div>'}</div>
    ${open.length > 5 ? `<div class="small muted" style="padding-top:6px">+ ${open.length - 5} weitere</div>` : ''}</section>`;

  if (termine.length || fn) {
    h += `<section class="card"><div class="card-head"><h2>Heute</h2><button class="link" data-act="tab" data-tab="kalender">Kalender</button></div>
      ${fn ? `<div class="event"><div class="time gold">Feiertag</div><div class="ttl">${esc(fn)}</div></div>` : ''}
      ${termine.map(t => `<div class="event"><div class="time">${t.Von ? esc(t.Von) + (t.Bis ? '–' + esc(t.Bis) : '') : 'ganztägig'}</div><div class="ttl">${esc(t.Titel)}</div></div>`).join('')}</section>`;
  }

  if ((p.Geld && p.Geld.Lohn) || alle('buchung').length) {
    const gb = bilanz(new Date(now.getFullYear(), now.getMonth(), 1));
    h += `<section class="card"><div class="card-head"><h2>💰 Bleibt diesen Monat</h2><button class="link" data-act="tab" data-tab="geld">Ausgabe eintragen</button></div>
      <div class="${gb.uebrig < 0 ? 'bad' : 'good'}" style="font-size:26px;font-weight:700">CHF ${chf(gb.uebrig)}</div><div class="small muted">Ausgaben bisher ${chf(gb.ausgaben)}</div></section>`;
  }

  const bald = alle('pruefung').filter(x => x.Note == null && L.parseLocal(x.Datum) >= L.startOfDay(now) && L.parseLocal(x.Datum) <= L.addDays(L.startOfDay(now), 7))
    .sort((a, b) => a.Datum.localeCompare(b.Datum));
  if (bald.length) h += `<section class="card"><div class="card-head"><h2>📝 Prüfungen</h2><button class="link" data-act="tab" data-tab="noten">Noten</button></div>${bald.map(x => pruefZeile(x, now)).join('')}</section>`;

  const s = heimStart(), ziele = (p.Heimweg || {}).Ziele || [];
  if (s && ziele.length) {
    ladeHeimweg(false);
    const list = heim.liste.filter(v => L.abEff(v) >= L.addMin(now, -0.5));
    const vorFa = now.getHours() * 60 + now.getMinutes() < L.feierabendMin(s) - 10;
    h += `<section class="card"><div class="card-head"><h2>🚆 Heimweg ab ${esc(L.kurzVon(s.Von))}</h2><button class="link" data-act="heimReload">${heim.laedt ? '…' : 'Aktualisieren'}</button></div>
      ${vorFa ? `<div class="small muted" style="margin-bottom:4px">Rund um deinen Feierabend (${esc(s.Feierabend)})</div>` : ''}
      ${list.length ? trainRows(list, ziele, 4) : `<div class="empty">${esc(heim.fehler || (heim.laedt || !heim.stand ? 'Verbindungen werden geladen …' : 'Keine Zugverbindung gefunden.'))}</div>`}</section>`;
  }

  const ort = L.ortFuer(now, p);
  if (!/^(Wochenende|Ferien|Feiertag)/.test(ort) || tn.n) {
    h += `<section class="card"><div class="card-head"><h2>📝 Tagesnotiz</h2><span class="small muted">${tn.n ? tn.filled + (tn.filled === 1 ? ' Eintrag' : ' Einträge') : 'noch leer'}</span></div>
      <div class="small muted" style="margin-bottom:10px">Was hast du heute gemacht? Zwei Minuten jetzt sparen dir am Freitag das Arbeitsjournal.</div>
      <button class="btn primary block" data-act="tagesnotiz">${tn.n ? 'Tagesnotiz öffnen' : 'Tagesnotiz anlegen'}</button></section>`;
  }
  return h;
}

function viewAufgaben() {
  const now = new Date(), all = alle('aufgabe');
  const open = L.sortiereOffen(all.filter(t => L.istOffen(t, now)));
  const ruhend = all.filter(t => t.Wiederholung && t.Erledigt && !L.istOffen(t, now)).sort((a, b) => (L.faellig(a) || 0) - (L.faellig(b) || 0));
  const done = all.filter(t => t.Erledigt && !t.Wiederholung).sort((a, b) => String(b.ErledigtAm || '').localeCompare(String(a.ErledigtAm || ''))).slice(0, 30);
  let h = `<h1>Aufgaben</h1><div class="sub">${open.length} offen</div>
    <input class="field" id="add-task" data-enter="addTask" placeholder="Neue Aufgabe … (z. B. „Bericht abgeben morgen 9:00“)" enterkeyhint="done" style="margin-bottom:14px">
    <section class="card">${open.map(t => taskRow(t, now)).join('') || '<div class="empty">Nichts offen – geniess den Moment.</div>'}</section>`;
  if (ruhend.length) h += `<section class="card"><div class="card-head"><h2>Wiederkehrend</h2></div>${ruhend.map(t => `<div class="task"><span class="chip muted">↻</span><span class="txt">${esc(t.Text)}</span><span class="chip muted">${L.faellig(t) ? esc(L.dueText(L.faellig(t), now)) : ''}</span></div>`).join('')}</section>`;
  if (done.length) h += `<section class="card"><div class="card-head"><h2>Erledigt</h2><button class="link" data-act="showDone">${showDone ? 'Ausblenden' : 'Anzeigen (' + done.length + ')'}</button></div>${showDone ? done.map(t => taskRow(t, now)).join('') : ''}</section>`;
  return h;
}

function viewKalender() {
  const now = new Date(), p = profil();
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  const first = new Date(y, m, 1), start = L.addDays(first, -((first.getDay() + 6) % 7));
  const termine = alle('termin'), tasks = alle('aufgabe').filter(t => L.istOffen(t, now) && t.Erinnerung), pruef = alle('pruefung');
  let grid = '<div class="wd kw">KW</div>' + ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map(w => `<div class="wd">${w}</div>`).join('');
  const kwVon = d => { const t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 3 - ((d.getDay() + 6) % 7)); const j = new Date(t.getFullYear(), 0, 4); return 1 + Math.round(((t - j) / 864e5 - 3 + ((j.getDay() + 6) % 7)) / 7); };
  const zellen = Math.ceil(((first.getDay() + 6) % 7 + new Date(y, m + 1, 0).getDate()) / 7) * 7;
  for (let i = 0; i < zellen; i++) {
    if (i % 7 === 0) { const mo = L.addDays(start, i), jetzt = mo <= now && now < L.addDays(mo, 7); grid += `<div class="kwnr${jetzt ? ' jetzt' : ''}">${kwVon(mo)}</div>`; }
    const d = L.addDays(start, i), iso = L.isoDay(d);
    const nT = termine.filter(t => t.Datum === iso).length, nA = tasks.filter(t => t.Erinnerung.slice(0, 10) === iso).length, nP = pruef.filter(p => p.Datum === iso).length;
    const cls = ['day', d.getMonth() !== m ? 'other' : '', iso === L.isoDay(now) ? 'today' : '', iso === L.isoDay(calSel) ? 'sel' : '',
      L.inFerien(d, p) ? 'ferien' : '', p.FeiertageZH !== false && L.feiertagZH(d) ? 'feiertag' : ''].join(' ');
    grid += `<button class="${cls}" data-act="calDay" data-d="${iso}"><span>${d.getDate()}</span><div class="dots">${nP ? '<i class="p"></i>' : ''}${nT ? '<i></i>' : ''}${nA ? '<i class="t"></i>' : ''}</div></button>`;
  }
  const sel = L.isoDay(calSel), fn = L.feiertagName(calSel);
  const tT = termine.filter(t => t.Datum === sel).sort((a, b) => (a.Von || '').localeCompare(b.Von || ''));
  const tA = tasks.filter(t => t.Erinnerung.slice(0, 10) === sel);
  const tn = tagesnotizInfo(calSel);
  let agenda = '';
  if (fn) agenda += `<div class="event"><div class="time gold">Feiertag</div><div class="ttl">${esc(fn)}</div></div>`;
  agenda += pruef.filter(x => x.Datum === sel).map(x => pruefZeile(x, now)).join('');
  if (L.inFerien(calSel, p)) agenda += `<div class="event"><div class="time good">Ferien</div><div class="ttl muted">frei</div></div>`;
  agenda += tT.map(t => `<button class="event" style="width:100%;text-align:left" data-act="editTermin" data-id="${esc(t.Id)}"><div class="time">${t.Von ? esc(t.Von) + (t.Bis ? '–' + esc(t.Bis) : '') : 'ganztägig'}</div><div class="ttl">${esc(t.Titel)}${t.Erinnerung >= 0 ? ' <span class="faint">🔔</span>' : ''}</div></button>`).join('');
  agenda += tA.map(t => `<div class="event"><div class="time gold">${esc(t.Erinnerung.slice(11, 16))}</div><div class="ttl">${esc(t.Text)}</div></div>`).join('');
  return `<h1>Kalender</h1><div class="sub">${esc(L.MONATE[m])} ${y}</div>
    <section class="card"><div class="cal-head"><button data-act="calMove" data-n="-1">‹</button><h2>${esc(L.MONATE[m])} ${y}</h2><button data-act="calMove" data-n="1">›</button></div>
      <div class="cal-grid">${grid}</div></section>
    <section class="card"><div class="card-head"><h2>${esc(L.WD_LANG[calSel.getDay()])}, ${calSel.getDate()}. ${esc(L.MONATE[calSel.getMonth()])}</h2><span class="small muted">${esc(L.ortFuer(calSel, p))}</span></div>
      ${agenda || '<div class="empty">Nichts eingetragen.</div>'}
      <input class="field" id="add-termin" data-enter="addTermin" placeholder="Neuer Termin … (z. B. „14:30 Zahnarzt“)" enterkeyhint="done" style="margin-top:10px">
      <button class="btn block" style="margin-top:10px" data-act="tagesnotizTag">${tn.n ? '📝 Tagesnotiz öffnen (' + tn.filled + ')' : '📝 Tagesnotiz anlegen'}</button></section>`;
}

function ordnerListe() {
  const set = new Set(alle('ordner').map(o => o.Pfad).filter(Boolean));
  alle('notiz').forEach(n => { if (n.Ordner) set.add(n.Ordner); });
  return [...set].sort((a, b) => a.localeCompare(b));
}

function viewNotizen() {
  if (noteOpen) return viewNotiz();
  const q = noteQuery.toLowerCase();
  const list = alle('notiz').filter(n => (n.Text || '').trim())
    .filter(n => noteFolder == null || (n.Ordner || '') === noteFolder || (n.Ordner || '').startsWith(noteFolder + '/'))
    .filter(n => !q || (n.Text || '').toLowerCase().includes(q))
    .sort((a, b) => String(b.Geaendert || '').localeCompare(String(a.Geaendert || '')));
  const folders = ordnerListe();
  return `<div class="card-head" style="margin-bottom:0"><h1>Notizen</h1><button class="btn primary" data-act="newNote">＋ Neu</button></div>
    <div class="sub">${list.length} ${list.length === 1 ? 'Notiz' : 'Notizen'}</div>
    <input class="field search" id="note-q" data-input="noteQuery" value="${esc(noteQuery)}" placeholder="Suchen …" type="search">
    <div class="pills" style="margin-bottom:12px"><button class="pill ${noteFolder == null ? 'on' : ''}" data-act="folder" data-f="">Alle</button>
      ${folders.map(f => `<button class="pill ${noteFolder === f ? 'on' : ''}" data-act="folder" data-f="${esc(f)}" data-set="1">${esc(f)}</button>`).join('')}</div>
    <section class="card">${list.map(n => `<button class="note-item" data-act="openNote" data-id="${esc(n.Id)}"><b>${esc(notizTitel(n))}</b><span>${esc((n.Ordner ? n.Ordner + ' · ' : '') + notizVorschau(n))}</span></button>`).join('') || '<div class="empty">Keine Notizen gefunden.</div>'}</section>`;
}

function inline(s) {
  return esc(s)
    .replace(/!\[\[([^\]]+)\]\]/g, '<span class="img">🖼 Bild (am PC)</span>')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, a, b) => `<span class="wl">${b || a}</span>`)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/(^|\s)#([\wäöüÄÖÜß\-/]+)/g, '$1<span class="tag">#$2</span>');
}
function markdown(text) {
  const out = [], lines = (text || '').split('\n');
  let list = false;
  const close = () => { if (list) { out.push('</ul>'); list = false; } };
  lines.forEach((l, i) => {
    let m;
    if ((m = /^(#{1,3})\s+(.*)$/.exec(l))) { close(); out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); }
    else if ((m = /^\s*[-*]\s+\[([ xX])\]\s*(.*)$/.exec(l))) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li class="task-li"><input type="checkbox" data-act="mdCheck" data-line="${i}" ${m[1] !== ' ' ? 'checked' : ''}> ${inline(m[2])}</li>`); }
    else if ((m = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(l))) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = /^>\s?(.*)$/.exec(l))) { close(); out.push(`<blockquote>${inline(m[1])}</blockquote>`); }
    else if (/^\s*(---|\*\*\*)\s*$/.test(l)) { close(); out.push('<hr>'); }
    else if (!l.trim()) { close(); }
    else { close(); out.push(`<p>${inline(l)}</p>`); }
  });
  close();
  return out.join('');
}

function viewNotiz() {
  const n = alle('notiz').find(x => x.Id === noteOpen);
  if (!n) { noteOpen = null; return viewNotizen(); }
  const folders = ordnerListe();
  return `<div class="editor-bar"><button class="back" data-act="closeNote">‹ Notizen</button><span class="grow"></span>
      <button class="btn" data-act="noteMode">${noteRead ? 'Bearbeiten' : 'Lesen'}</button><button class="btn danger" data-act="delNote">Löschen</button></div>
    <div class="row small muted" style="margin-bottom:10px">Ordner:&nbsp;<select class="field" style="padding:6px 10px;width:auto" data-change="noteFolder">
      <option value="">– keiner –</option>${folders.map(f => `<option ${f === (n.Ordner || '') ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select></div>
    <section class="card">${noteRead ? `<div class="md">${markdown(n.Text)}</div>` : `<textarea class="note" data-input="noteText" spellcheck="true" placeholder="# Titel\n\nSchreib los …">${esc(n.Text)}</textarea>`}</section>`;
}

function viewMehr() {
  const p = profil(), perm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const s = L.regelFuer(new Date(), p), vons = [...new Set(((p.Heimweg || {}).Starts || []).map(x => x.Von).filter(Boolean))];
  const heute = heimStart();
  return `<h1>Mehr</h1><div class="sub">Angemeldet als ${esc(auth.email || '')}</div>
    <button class="btn block" style="margin-bottom:14px" data-act="tab" data-tab="geld">💰 Lohn & Sparen</button>
    <section class="card"><div class="card-head"><h2>Benachrichtigungen</h2><span class="small ${perm === 'granted' ? 'good' : 'muted'}">${perm === 'granted' ? 'an' : perm === 'denied' ? 'blockiert' : 'aus'}</span></div>
      <div class="small muted" style="margin-bottom:10px">Erinnerungen für Aufgaben und Termine, Abacus, Arbeitsjournal und Zugverspätungen – auch wenn der PC aus ist.${!standalone ? '<br><b class="gold">Auf dem iPhone zuerst: Teilen → „Zum Home-Bildschirm“, dann die App von dort öffnen.</b>' : ''}</div>
      <button class="btn primary block" data-act="pushAn">${perm === 'granted' ? 'Push auf diesem Gerät erneuern' : 'Push aktivieren'}</button></section>
    <section class="card"><div class="card-head"><h2>🚆 Heimweg heute</h2></div>
      <div class="pills">${vons.map(v => `<button class="pill ${heute && heute.Von === v ? 'on' : ''}" data-act="heimAb" data-v="${esc(v)}">${esc(v)}</button>`).join('')}
        <button class="pill ${!heute && s ? 'on' : ''}" data-act="heimAb" data-v="-">Heute nicht</button></div>
      <div class="small muted" style="margin-top:6px">Gilt nur heute und nur auf dem Handy. Nach Hause: ${esc(((p.Heimweg || {}).Ziele || []).join(', ') || '–')}</div></section>
    <section class="card"><div class="card-head"><h2>Abgleich</h2><button class="link" data-act="syncNow">Jetzt</button></div>
      <div class="small ${syncError ? 'bad' : 'muted'}">${esc(syncError || 'Zuletzt ' + vorMin(lastSync))}${outbox.length ? ' · ' + outbox.length + ' Änderung(en) warten' : ''}</div></section>
    <button class="btn danger block" data-act="logout">Abmelden</button>`;
}

function viewLogin() {
  return `<div class="login"><div class="logo"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"><path d="M12 12V6M12 12l4.5 2.5"/></svg></div>
    <h1>Cockpit</h1><div class="sub">Melde dich mit derselben E-Mail und demselben Passwort an wie am PC.</div>
    <input class="field" id="login-email" type="email" autocomplete="username" placeholder="E-Mail" value="${esc(login.email)}" style="margin-bottom:10px">
    <input class="field" id="login-pw" type="password" autocomplete="current-password" placeholder="Passwort" data-enter="pwLogin" style="margin-bottom:10px">
    <button class="btn primary block" data-act="pwLogin">Anmelden</button>
    <div class="small ${login.err ? 'bad' : 'muted'}" style="margin-top:12px">${esc(login.msg)}</div></div>`;
}

function renderStatus() {
  const el = $('#status');
  if (el) el.textContent = syncError ? '⚠️ ' + syncError : syncing ? 'Gleicht ab …' : 'Abgeglichen ' + vorMin(lastSync) + (outbox.length ? ' · ' + outbox.length + ' wartet' : '');
}

function render(force) {
  if (!force && isTyping()) { dirty = true; return; }
  dirty = false;
  const main = $('main'), nav = $('nav.tabs');
  if (!C.url || !C.key) { main.innerHTML = '<div class="login"><h1>Cockpit</h1><div class="sub">config.js fehlt noch (Supabase-Adresse und Schlüssel).</div></div>'; nav.classList.add('hidden'); return; }
  if (!auth) { main.innerHTML = viewLogin(); nav.classList.add('hidden'); return; }
  nav.classList.remove('hidden');
  nav.innerHTML = TABS.map(([id, label]) => `<button class="${tab === id ? 'on' : ''}" data-act="tab" data-tab="${id}">${ICON[id]}<span>${label}</span></button>`).join('');
  const v = { heute: viewHeute, aufgaben: viewAufgaben, kalender: viewKalender, noten: viewNoten, notizen: viewNotizen, mehr: viewMehr, geld: viewGeld }[tab] || viewHeute;
  main.innerHTML = v() + (noteOpen && tab === 'notizen' ? '' : '<div class="status" id="status"></div>');
  renderStatus();
}

// ---------- Bearbeiten-Blätter ----------
function sheet(html, onAct) {
  const bg = document.createElement('div');
  bg.className = 'sheet-bg';
  bg.innerHTML = `<div class="sheet">${html}</div>`;
  const close = () => { bg.remove(); render(); };
  bg.addEventListener('click', e => {
    if (e.target === bg) return close();
    const b = e.target.closest('[data-s]');
    if (b && onAct(b.dataset.s, bg) !== false) close();
  });
  document.body.appendChild(bg);
  return bg;
}
function editTask(t) {
  const f = L.faellig(t), val = f ? L.isoLocal(f).slice(0, 16) : '';
  sheet(`<h2>Aufgabe</h2><textarea class="field" id="s-text" rows="3">${esc(t.Text)}</textarea>
    <label>Erinnerung</label><input class="field" id="s-when" type="datetime-local" value="${val}">
    <div class="row" style="margin:6px 0 14px"><label style="margin:0;flex:1;font-size:15px;color:var(--fg)"><input type="checkbox" id="s-imp" ${t.Wichtig ? 'checked' : ''}> Wichtig</label>${t.Wiederholung ? '<span class="small muted">↻ wiederkehrend (am PC einstellen)</span>' : ''}</div>
    <div class="row"><button class="btn danger" data-s="del">Löschen</button><span class="grow"></span><button class="btn" data-s="cancel">Abbrechen</button><button class="btn primary" data-s="ok">Speichern</button></div>`,
    (act, bg) => {
      if (act === 'del') { if (confirm('Aufgabe löschen?')) loeschen('aufgabe', t.Id); return; }
      if (act !== 'ok') return;
      const n = Object.assign({}, t), text = $('#s-text', bg).value.trim(), w = $('#s-when', bg).value;
      if (text) n.Text = text;
      n.Wichtig = $('#s-imp', bg).checked;
      const neu = w ? w + ':00' : null;
      if (neu !== (t.Erinnerung || null) && !(neu && t.Erinnerung && neu.slice(0, 16) === t.Erinnerung.slice(0, 16))) { n.Erinnerung = neu; n.Erinnert = false; }
      save('aufgabe', t.Id, n);
    });
}
function editTermin(t) {
  const opts = [[-1, 'keine'], [0, t.Von ? 'zur Startzeit' : 'am Morgen (7:30)'], [5, '5 Min. vorher'], [15, '15 Min. vorher'], [30, '30 Min. vorher'], [60, '1 Std. vorher'], [1440, '1 Tag vorher']];
  sheet(`<h2>Termin</h2><input class="field" id="s-titel" value="${esc(t.Titel)}">
    <label>Datum</label><input class="field" id="s-datum" type="date" value="${esc(t.Datum)}">
    <div class="row"><div class="grow"><label>Von</label><input class="field" id="s-von" type="time" value="${esc(t.Von || '')}"></div><div class="grow"><label>Bis</label><input class="field" id="s-bis" type="time" value="${esc(t.Bis || '')}"></div></div>
    <label>Erinnerung</label><select class="field" id="s-er">${opts.map(([v, l]) => `<option value="${v}" ${v === t.Erinnerung ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <div class="row" style="margin-top:6px"><button class="btn danger" data-s="del">Löschen</button><span class="grow"></span><button class="btn" data-s="cancel">Abbrechen</button><button class="btn primary" data-s="ok">Speichern</button></div>`,
    (act, bg) => {
      if (act === 'del') { if (confirm('Termin löschen?')) loeschen('termin', t.Id); return; }
      if (act !== 'ok') return;
      const n = Object.assign({}, t);
      n.Titel = $('#s-titel', bg).value.trim() || t.Titel;
      n.Datum = $('#s-datum', bg).value || t.Datum;
      n.Von = $('#s-von', bg).value || null;
      n.Bis = n.Von ? ($('#s-bis', bg).value || null) : null;
      n.Erinnerung = +$('#s-er', bg).value;
      if (n.Datum !== t.Datum || n.Von !== t.Von || n.Erinnerung !== t.Erinnerung) n.Erinnert = false;
      save('termin', t.Id, n);
    });
}

// ---------- Aktionen ----------
const findTask = id => alle('aufgabe').find(t => t.Id === id);
const actions = {
  tab(d) { tab = d.tab; store.set('tab', tab); if (tab !== 'notizen') noteOpen = null; window.scrollTo(0, 0); render(true); if (tab === 'heute') ladeHeimweg(false); },
  toggle(d, el) {
    const t = findTask(d.id);
    if (!t) return;
    const n = Object.assign({}, t), now = new Date();
    if (L.istOffen(t, now)) { n.Erledigt = true; n.ErledigtAm = L.isoLocal(now); n.Ruht = false; }
    else { n.Erledigt = false; n.ErledigtAm = null; }
    el.classList.toggle('done', n.Erledigt);
    setTimeout(() => save('aufgabe', t.Id, n), n.Erledigt ? 350 : 0);
  },
  star(d) { const t = findTask(d.id); if (t) save('aufgabe', t.Id, Object.assign({}, t, { Wichtig: !t.Wichtig })); },
  editTask(d) { const t = findTask(d.id); if (t) editTask(t); },
  newPruefung() { editPruefung(null); },
  geldMonat(d) { geldMonat = new Date(geldMonat.getFullYear(), geldMonat.getMonth() + +d.n, 1); render(true); },
  geldKat(d) { geldKat = geldKat === d.k ? null : d.k; render(true); const i = $('#add-geld'); if (i) i.focus(); },
  addBuchung() {
    const inp = $('#add-geld'), heute = new Date();
    const imAktuellen = geldMonat.getMonth() === heute.getMonth() && geldMonat.getFullYear() === heute.getFullYear();
    const x = buchungParse(inp.value, imAktuellen ? heute : geldMonat);
    if (!x) return toast('Betrag fehlt – z. B. „12.50 Mittagessen“');
    if (!x.Einnahme && geldKat) x.Kategorie = geldKat;
    geldKat = null;
    save('buchung', x.Id, x);
    toast((x.Einnahme ? '+' : '') + 'CHF ' + chf(x.Betrag) + ' · ' + (x.Einnahme ? 'Einnahme' : x.Kategorie));
    const again = $('#add-geld'); if (again) again.focus();
  },
  delBuchung(d) { const x = alle('buchung').find(b => b.Id === d.id); if (x && confirm(`„${x.Text}“ (${chf(x.Betrag)}) löschen?`)) loeschen('buchung', x.Id); },
  einzahlen(d) {
    const z = alle('sparziel').find(x => x.Id === d.id);
    if (!z) return;
    const s = prompt(`Auf „${z.Name}“ einzahlen (CHF, minus = herausnehmen):`, '');
    if (s == null) return;
    const raus = /^\s*[-−]/.test(s), v = parseFloat(s.replace(/[^\d.,]/g, '').replace(',', '.'));
    if (!(v > 0)) return toast('Betrag nicht erkannt');
    const id = L.uid();
    save('buchung', id, { Id: id, Datum: L.isoDay(new Date()), Betrag: raus ? -v : v, Text: (raus ? 'Entnahme ' : 'Einzahlung ') + z.Name, Kategorie: null, Einnahme: false, SparzielId: z.Id, Erstellt: L.isoLocal(new Date()) });
  },
  notenFilter(d) { notenFilter = d.s; store.set('notenFilter', notenFilter); render(true); },
  editPruefung(d) { const p = alle('pruefung').find(x => x.Id === d.id); if (p) editPruefung(p); },
  ziel(d) { notenZiel[d.f] = +d.z; store.set('notenZiel', notenZiel); render(true); },
  addTask() {
    const inp = $('#add-task'), v = inp.value.trim();
    if (!v) return;
    const r = L.parseReminder(v);
    const t = L.neueAufgabe(r.text, r.when);
    inp.value = '';
    save('aufgabe', t.Id, t);
    toast(r.when ? 'Erinnerung ' + L.dueText(r.when) : 'Aufgabe hinzugefügt');
    const again = $('#add-task'); if (again) again.focus();
  },
  showDone() { showDone = !showDone; render(true); },
  calMove(d) { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + +d.n, 1); render(true); },
  calDay(d) { calSel = L.parseLocal(d.d); if (calSel.getMonth() !== calMonth.getMonth()) calMonth = new Date(calSel.getFullYear(), calSel.getMonth(), 1); render(true); },
  addTermin() {
    const inp = $('#add-termin'), v = inp.value.trim();
    if (!v) return;
    const t = L.parseTermin(v, calSel);
    if (!t) return;
    save('termin', t.Id, t);
    toast(t.Von ? 'Termin um ' + t.Von + ' eingetragen' : 'Ganztägig eingetragen');
  },
  editTermin(d) { const t = alle('termin').find(x => x.Id === d.id); if (t) editTermin(t); },
  tagesnotiz() { oeffneTagesnotiz(new Date()); },
  tagesnotizTag() { oeffneTagesnotiz(calSel); },
  heimReload() { ladeHeimweg(true); render(true); },
  heimAb(d) {
    const regel = L.regelFuer(new Date(), profil());
    heimAusnahme = regel && regel.Von === d.v && !L.freierTag(new Date(), profil()) ? null : { datum: L.isoDay(new Date()), von: d.v };
    store.set('heimAusnahme', heimAusnahme);
    heim.key = null;
    render(true);
  },
  folder(d) { noteFolder = d.set ? d.f : null; render(true); },
  newNote() {
    const n = { Id: L.uid(), Text: '# ', Geaendert: L.isoLocal(new Date()), Ordner: noteFolder || '', Tagesdatum: null };
    items[keyOf('notiz', n.Id)] = { art: 'notiz', id: n.Id, daten: n, geloescht: false };   // erst speichern, wenn etwas drinsteht
    noteOpen = n.Id; noteRead = false;
    render(true);
    const ta = $('textarea.note'); if (ta) { ta.focus(); ta.setSelectionRange(2, 2); }
  },
  openNote(d) { noteOpen = d.id; noteRead = !!(alle('notiz').find(n => n.Id === d.id) || {}).Text; render(true); window.scrollTo(0, 0); },
  closeNote() {
    const n = alle('notiz').find(x => x.Id === noteOpen);
    if (n && !(n.Text || '').replace(/^#\s*$/, '').trim()) {
      const k = keyOf('notiz', n.Id), bekannt = items[k].geaendert || pending('notiz', n.Id);
      delete items[k];
      store.set('items', items);
      if (bekannt) loeschen('notiz', n.Id);
    }
    noteOpen = null; render(true);
  },
  noteMode() { noteRead = !noteRead; render(true); },
  delNote() { if (confirm('Diese Notiz löschen?')) { loeschen('notiz', noteOpen); noteOpen = null; render(true); } },
  mdCheck(d, el) {
    const n = alle('notiz').find(x => x.Id === noteOpen);
    if (!n) return;
    const lines = n.Text.split('\n'), i = +d.line;
    lines[i] = lines[i].replace(/\[([ xX])\]/, (m, c) => c === ' ' ? '[x]' : '[ ]');
    save('notiz', n.Id, Object.assign({}, n, { Text: lines.join('\n'), Geaendert: L.isoLocal(new Date()) }), { quiet: true });
    el.checked = /\[[xX]\]/.test(lines[i]);
  },
  syncNow() { sync().then(() => render(true)); },
  pushAn() { pushAn(); },
  logout() { if (confirm('Abmelden? Die Daten bleiben online und am PC.')) abmelden(); },
  async pwLogin() {
    const email = (($('#login-email') || {}).value || '').trim(), pw = ($('#login-pw') || {}).value || '';
    if (!/@/.test(email) || !pw) { login.msg = 'Bitte E-Mail und Passwort eingeben.'; login.err = true; return render(true); }
    login.email = email; store.set('email', email);
    login.msg = 'Melde an …'; login.err = false; render(true);
    try {
      setAuth(await http('POST', '/auth/v1/token?grant_type=password', { email, password: pw }));
      login.msg = '';
      tab = 'heute';
      render(true);
      await sync();
      render(true);
    } catch (e) {
      login.msg = /invalid login credentials/i.test(e.message) ? 'E-Mail oder Passwort stimmt nicht.' : /not confirmed/i.test(e.message) ? 'Die E-Mail ist noch nicht bestätigt.' : e.message;
      login.err = true;
      render(true);
    }
  },
  async sendCode() {
    const email = ($('#login-email') || {}).value || login.email;
    if (!/@/.test(email)) { login.msg = 'Bitte E-Mail eingeben.'; login.err = true; return render(true); }
    login.email = email.trim(); store.set('email', login.email);
    login.msg = 'Schicke Code …'; login.err = false; render(true);
    try {
      await http('POST', '/auth/v1/otp', { email: login.email, create_user: false });
      login.codeSent = true; login.msg = 'Code verschickt – schau in dein Postfach.'; login.err = false;
    } catch (e) {
      login.msg = e.status === 422 || /signups not allowed|not found/i.test(e.message) ? 'Diese E-Mail ist noch nicht angemeldet. Melde dich zuerst am PC an.' : e.message; login.err = true;
    }
    render(true);
    const c = $('#login-code'); if (c) c.focus();
  },
  async verify() {
    const code = (($('#login-code') || {}).value || '').replace(/\D/g, '');
    if (code.length < 6) { login.msg = 'Der Code hat 6 Ziffern (oder mehr).'; login.err = true; return render(true); }
    login.msg = 'Melde an …'; login.err = false; render(true);
    try {
      setAuth(await http('POST', '/auth/v1/verify', { type: 'email', email: login.email, token: code }));
      login.codeSent = false; login.msg = '';
      tab = 'heute';
      render(true);
      await sync();
      render(true);
    } catch (e) { login.msg = e.message; login.err = true; render(true); }
  }
};
const inputs = {
  noteQuery(el) { noteQuery = el.value; const pos = el.selectionStart; render(true); const q = $('#note-q'); if (q) { q.focus(); q.setSelectionRange(pos, pos); } },
  noteText: (() => {
    let timer = null;
    return el => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const n = alle('notiz').find(x => x.Id === noteOpen);
        if (!n || n.Text === el.value) return;
        save('notiz', n.Id, Object.assign({}, n, { Text: el.value, Geaendert: L.isoLocal(new Date()) }), { quiet: true });
      }, 600);
    };
  })()
};
const changes = {
  noteFolder(el) {
    const n = alle('notiz').find(x => x.Id === noteOpen);
    if (n) save('notiz', n.Id, Object.assign({}, n, { Ordner: el.value, Geaendert: L.isoLocal(new Date()) }));
  }
};

// ---------- Push ----------
function b64u(s) {
  const p = '='.repeat((4 - s.length % 4) % 4), b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(b, c => c.charCodeAt(0));
}
async function pushAn() {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined')
      return toast('Push geht hier nicht. Auf dem iPhone: Teilen → „Zum Home-Bildschirm“ und die App von dort öffnen.');
    if (!C.vapidPublic) return toast('Push ist noch nicht eingerichtet (Schlüssel fehlt in config.js).');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { render(true); return toast('Benachrichtigungen sind nicht erlaubt (Einstellungen → Mitteilungen).'); }
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(C.vapidPublic) });
    const t = await token();
    const geraet = /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android' : 'Browser';
    await http('POST', '/rest/v1/cockpit_push?on_conflict=endpoint', { endpoint: sub.endpoint, user_id: auth.user_id, abo: sub.toJSON(), geraet },
      { token: t, prefer: 'resolution=merge-duplicates,return=minimal' });
    toast('Push ist an ✓');
    reg.showNotification('Cockpit', { body: 'So sehen deine Erinnerungen aus.', icon: 'icon-192.png', tag: 'test' });
    render(true);
  } catch (e) { toast('Push ging nicht: ' + e.message); }
}

// ---------- Start ----------
function bind() {
  document.addEventListener('click', e => {
    if (e.target.closest('.sheet-bg')) return;
    const b = e.target.closest('[data-act]');
    if (!b || !actions[b.dataset.act]) return;
    if (b.tagName !== 'INPUT') e.preventDefault();
    actions[b.dataset.act](b.dataset, b);
  });
  document.addEventListener('keydown', e => {
    const el = e.target;
    if (e.key === 'Enter' && el.dataset && el.dataset.enter && actions[el.dataset.enter]) { e.preventDefault(); actions[el.dataset.enter](el.dataset, el); }
  });
  document.addEventListener('input', e => { const f = e.target.dataset && inputs[e.target.dataset.input]; if (f) f(e.target); });
  document.addEventListener('change', e => { const f = e.target.dataset && changes[e.target.dataset.change]; if (f) f(e.target); });
  document.addEventListener('focusout', () => setTimeout(() => { if (dirty && !isTyping()) render(); }, 80));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { sync(); if (tab === 'heute') ladeHeimweg(false); render(); } });
  window.addEventListener('online', () => sync());
  setInterval(() => { if (!document.hidden) sync(); }, 30000);
  setInterval(() => { if (!document.hidden && tab === 'heute') render(); }, 60000);
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
bind();
render(true);
if (auth) sync();
