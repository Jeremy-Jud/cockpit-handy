// Cockpit – gemeinsame Logik für die Handy-App und den Push-Dienst (gleiche Regeln wie die Desktop-App)
// Alle Datumswerte sind „Wanduhr-Zeit“ in Zürich.

export const pad = n => String(n).padStart(2, '0');
export const isoDay = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const isoLocal = d => `${isoDay(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
export const hm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export function parseLocal(s) {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d)(?::(\d\d))?)?/.exec(s || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) : null;
}
export const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes(), d.getSeconds());
export const addMin = (d, n) => new Date(d.getTime() + n * 60000);
export const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
export const WD_LANG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
export const MONATE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
export const MON_KURZ = ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sep.', 'Okt.', 'Nov.', 'Dez.'];
export const langDatum = d => `${WD_LANG[d.getDay()]}, ${d.getDate()}. ${MONATE[d.getMonth()]} ${d.getFullYear()}`;

// ---------- Feiertage Kanton Zürich ----------
export function ostern(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(y, month - 1, day);
}
export function feiertagName(d) {
  const M = d.getMonth() + 1, D = d.getDate();
  if (M === 1 && D === 1) return 'Neujahr';
  if (M === 1 && D === 2) return 'Berchtoldstag';
  if (M === 5 && D === 1) return 'Tag der Arbeit';
  if (M === 8 && D === 1) return 'Bundesfeiertag';
  if (M === 12 && D === 25) return 'Weihnachten';
  if (M === 12 && D === 26) return 'Stephanstag';
  const o = ostern(d.getFullYear()), x = isoDay(d), rel = n => isoDay(addDays(o, n));
  return { [rel(-2)]: 'Karfreitag', [rel(0)]: 'Ostern', [rel(1)]: 'Ostermontag', [rel(39)]: 'Auffahrt', [rel(49)]: 'Pfingsten', [rel(50)]: 'Pfingstmontag' }[x] || null;
}
export function feiertagZH(d) {
  const n = feiertagName(d);
  return !!n && n !== 'Ostern' && n !== 'Pfingsten';
}
export function inFerien(d, profil) {
  const x = isoDay(d);
  return (profil.Ferien || []).some(f => f.Von <= x && x <= f.Bis);
}
export function freierTag(d, profil) {
  return (profil.FeiertageZH !== false && feiertagZH(d)) || inFerien(d, profil);
}
export function ortFuer(d, profil) {
  if (profil.FeiertageZH !== false && feiertagZH(d)) return `Feiertag (${feiertagName(d)})`;
  if (inFerien(d, profil)) return 'Ferien';
  const w = d.getDay();
  if (w === 0 || w === 6) return 'Wochenende';
  if (w === 1) return 'BMS';
  if (w === 2) return 'TBZ';
  return 'NY';
}

// Tagesnotiz wie in der Desktop-App (feste Id pro Tag)
export function tagesnotiz(d, profil) {
  return {
    Id: 'tagesnotiz-' + isoDay(d), Ordner: 'Tagesnotizen', Tagesdatum: isoDay(d), Geaendert: isoLocal(new Date()),
    Text: `# ${langDatum(d)}\n**Ort:** ${ortFuer(d, profil)}\n\n## Tätigkeiten\n> Pro Zeile Minuten und was du gemacht hast, z. B. „90 Input Pointers gehört“\n- \n\n## Notizen\n- \n\n## Gelernt / Check-in\n- \n`
  };
}

// ---------- Aufgaben ----------
export const faellig = t => parseLocal(t.Erinnerung);
// offen = nicht erledigt; eine ruhende wiederkehrende Aufgabe ist wieder offen, sobald ihr Termin da ist
export function istOffen(t, now) {
  if (!t.Erledigt) return true;
  const f = faellig(t);
  return !!(t.Ruht && t.Wiederholung && f && f <= now);
}
export function sortiereOffen(list) {
  return list.slice().sort((a, b) => (b.Wichtig ? 1 : 0) - (a.Wichtig ? 1 : 0)
    || ((faellig(a) || new Date(9e15)) - (faellig(b) || new Date(9e15)))
    || String(a.Erstellt || '').localeCompare(String(b.Erstellt || '')));
}
export function dueText(d, now = new Date()) {
  const today = startOfDay(now), dd = startOfDay(d), diff = Math.round((dd - today) / 864e5), t = hm(d);
  if (diff === 0) return 'Heute ' + t;
  if (diff === 1) return 'Morgen ' + t;
  if (diff === -1) return 'Gestern ' + t;
  if (diff > 0 && diff < 7) return WD_LANG[d.getDay()] + ' ' + t;
  return `${d.getDate()}. ${MON_KURZ[d.getMonth()]} ${t}`;
}
export function dueKlasse(d, now = new Date()) {
  if (d <= now) return 'bad';
  if (isoDay(d) === isoDay(now)) return 'gold';
  return 'muted';
}
// „Mama anrufen morgen 18:00“ -> Text + Zeitpunkt (wie am PC)
export function parseReminder(input, now = new Date()) {
  let s = input.trim(), hh = -1, mm = 0;
  let m = /\s+(?:um\s+)?(\d{1,2})(?::(\d{2})|\s*uhr)$/i.exec(s);
  if (m) {
    hh = +m[1]; if (m[2]) mm = +m[2];
    if (hh > 23 || mm > 59) hh = -1; else s = s.slice(0, m.index).trimEnd();
  }
  let add = -1;
  const d = /\s+(heute|morgen|übermorgen)$/i.exec(s);
  if (d) {
    const w = d[1].toLowerCase(), a = w === 'heute' ? 0 : w === 'morgen' ? 1 : 2;
    if (a > 0 || hh >= 0) { add = a; s = s.slice(0, d.index).trimEnd(); }
  }
  if (!s || (hh < 0 && add < 0)) return { text: input.trim(), when: null };
  const day = addDays(startOfDay(now), Math.max(add, 0));
  let at = hh >= 0 ? new Date(day.getFullYear(), day.getMonth(), day.getDate(), hh, mm) : new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9);
  if (add < 0 && at <= now) at = addDays(at, 1);
  return { text: s, when: at };
}
export function neueAufgabe(text, when) {
  return { Id: uid(), Text: text, Erledigt: false, Wichtig: false, Erstellt: isoLocal(new Date()), ErledigtAm: null,
    Erinnerung: when ? isoLocal(when) : null, Erinnert: false, Wiederholung: null, Uhrzeit: null, ErledigtFuer: null, Ruht: false };
}
export function uid() {
  return (globalThis.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(16) + Math.random().toString(16).slice(2)).replace(/-/g, '');
}

// ---------- Termine ----------
const hmStr = (h, m) => +h <= 23 && +(m || 0) <= 59 ? `${pad(+h)}:${pad(+(m || 0))}` : null;
// „14:30 Zahnarzt“, „9-11 Training“, „Training um 18 Uhr“, sonst ganztägig (wie am PC)
export function parseTermin(s, day) {
  s = s.trim();
  let von = null, bis = null, titel = s;
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(?:[-–]\s*(\d{1,2})(?:[:.](\d{2}))?)?\s*(?:uhr)?\s+(.+)$/i.exec(s);
  const timeFirst = m && (m[2] || m[3] || /^\d{1,2}\s*uhr/i.test(s));
  if (timeFirst) {
    von = hmStr(m[1], m[2]);
    if (m[3]) bis = hmStr(m[3], m[4]);
    titel = m[5];
  } else {
    const e = /^(.+?)\s+(?:um\s+|von\s+)?(\d{1,2})(?:[:.](\d{2})|\s*uhr)(?:\s*(?:[-–]|bis)\s*(\d{1,2})(?:[:.](\d{2}))?(?:\s*uhr)?)?$/i.exec(s);
    if (e) { titel = e[1]; von = hmStr(e[2], e[3]); if (e[4]) bis = hmStr(e[4], e[5]); }
  }
  if (!von) bis = null;
  titel = titel.trim();
  if (!titel) return null;
  return { Id: uid(), Titel: titel, Datum: isoDay(day), Von: von, Bis: bis, Erinnerung: von ? 15 : 0, Erinnert: false };
}
export function terminStart(t) { return parseLocal(t.Datum + (t.Von ? 'T' + t.Von : '')); }
export const ganztaegig = t => !t.Von;
// wann erinnert wird (ganztägig: 7:30 am Morgen), null = keine Erinnerung
export function terminErinnerung(t) {
  if (t.Erinnerung == null || t.Erinnerung < 0) return null;
  const s = terminStart(t);
  if (!s) return null;
  return ganztaegig(t) ? new Date(s.getFullYear(), s.getMonth(), s.getDate(), 7, 30) : addMin(s, -t.Erinnerung);
}

// ---------- Push: was ist gerade fällig? (Server, jede Minute) ----------
// rows: Einträge aus cockpit_items; fenster: so viele Minuten zurück wird noch nachgeholt
export function faelligeMeldungen(rows, now, fenster = 10) {
  const res = [], von = addMin(now, -fenster);
  const daten = art => rows.filter(r => r.art === art && !r.geloescht && r.daten).map(r => r.daten);
  for (const t of daten('aufgabe')) {
    const f = faellig(t);
    if (!f || f > now || f <= von) continue;
    if (t.Erledigt && !(t.Ruht && t.Wiederholung)) continue;
    res.push({ key: `a|${t.Id}|${t.Erinnerung}`, tag: 'a' + t.Id, url: './', wichtig: !!t.Wichtig || /abacus|arbeitsjournal|journal/i.test(t.Text || ''),
      title: 'Erinnerung: ' + t.Text, body: t.Wiederholung ? 'Jetzt fällig – abhaken, sobald erledigt.' : 'Jetzt fällig.' });
  }
  for (const t of daten('termin')) {
    const fire = terminErinnerung(t), start = terminStart(t);
    if (!fire || !start || fire > now || fire <= von) continue;
    const ende = ganztaegig(t) ? addDays(start, 1) : addMin(start, 30);
    if (now > ende) continue;
    const inMin = Math.max(1, Math.round((start - now) / 60000));
    const wann = ganztaegig(t) ? 'Heute' : start > now ? `Um ${t.Von} (in ${inMin} Min.)` : `Jetzt (${t.Von})`;
    res.push({ key: `t|${t.Id}|${t.Datum}${t.Von || ''}|${t.Erinnerung}`, tag: 't' + t.Id, url: './',
      title: '📅 ' + t.Titel, body: wann + (t.Bis ? ' bis ' + t.Bis : '') });
  }
  // Prüfungen: 3 Tage und 1 Tag vorher um 18:00
  for (const p of daten('pruefung')) {
    if (p.Note != null) continue;
    const tag = parseLocal(p.Datum);
    if (!tag) continue;
    for (const vorher of [3, 1]) {
      const fire = new Date(tag.getFullYear(), tag.getMonth(), tag.getDate() - vorher, 18, 0);
      if (fire > now || fire <= von) continue;
      res.push({ key: `p|${p.Id}|${vorher}|${p.Datum}`, tag: 'p' + p.Id, url: './', wichtig: true,
        title: `📝 ${vorher === 1 ? 'Morgen' : 'In 3 Tagen'}: ${p.Fach}${p.Titel ? ' – ' + p.Titel : ''}`,
        body: `${WD_LANG[tag.getDay()]}, ${tag.getDate()}. ${MONATE[tag.getMonth()]}. ${vorher === 1 ? 'Viel Erfolg beim Lernen!' : 'Zeit, mit Lernen anzufangen.'}` });
    }
  }
  return res;
}

// ---------- Noten ----------
export const SCHULEN = ['BMS', 'TBZ', 'üK', 'Andere'];
const gew = p => p.Gewicht > 0 ? p.Gewicht : 1;
export function schnitt(list) {
  const mit = list.filter(p => p.Note != null);
  if (!mit.length) return null;
  return mit.reduce((s, p) => s + p.Note * gew(p), 0) / mit.reduce((s, p) => s + gew(p), 0);
}
export const zeugnis = s => Math.round(s * 2 + 1e-9) / 2;
export function benoetigtText(list, ziel, g = 1) {
  const mit = list.filter(p => p.Note != null);
  const w = mit.reduce((s, p) => s + gew(p), 0), sum = mit.reduce((s, p) => s + p.Note * gew(p), 0);
  const x = ((ziel - 0.25) * (w + g) - sum) / g;
  if (x <= 1) return 'schon sicher ✓';
  if (x > 6) return 'nicht mehr erreichbar';
  return 'mindestens ' + fmtNote(Math.ceil(x * 4) / 4);
}
export const fmtNote = n => String(Math.round(n * 100) / 100);
export const fmt2 = n => n.toFixed(2);
export function parseNote(s) {
  s = String(s || '').trim().replace(',', '.').replace('¼', '.25').replace('½', '.5').replace('¾', '.75');
  let add = 0;
  if (s.endsWith('+')) { add = 0.25; s = s.slice(0, -1); } else if (s.endsWith('-')) { add = -0.25; s = s.slice(0, -1); }
  const n = parseFloat(s) + add;
  return isFinite(n) && n >= 1 && n <= 6 ? n : null;
}
export function countdown(d, heute = new Date()) {
  const n = Math.round((startOfDay(d) - startOfDay(heute)) / 864e5);
  if (n === 0) return 'heute';
  if (n === 1) return 'morgen';
  if (n === 2) return 'übermorgen';
  return n > 0 ? `in ${n} Tagen` : n === -1 ? 'gestern' : `vor ${-n} Tagen`;
}

// Tagesnotiz-Erinnerung um 16:30 an Schul- und Arbeitstagen, falls sie noch leer ist
export function tagesnotizMeldung(notiz, profil, now) {
  if (profil.TagesnotizErinnerung === false) return null;
  const t = now.getHours() * 60 + now.getMinutes();
  if (t < 16 * 60 + 30 || t > 16 * 60 + 45) return null;
  if (/^(Wochenende|Ferien|Feiertag)/.test(ortFuer(now, profil))) return null;
  const voll = notiz && (notiz.Text || '').split('\n').some(l => { const s = l.trim(); return s.startsWith('- ') && s.length > 2 && s !== '- [ ]'; });
  if (voll) return null;
  return { key: 'tn|' + isoDay(now), tag: 'tagesnotiz', url: './', title: 'Tagesnotiz ausfüllen', body: 'Was hast du heute gemacht? Zwei Minuten jetzt sparen dir am Freitag das Arbeitsjournal.' };
}

// Verspätungen / Gleisänderungen auf dem Heimweg (Züge in den nächsten 25 Min.)
export function heimwegMeldungen(liste, now) {
  const res = [];
  for (const v of liste) {
    if (v.ab > addMin(now, 25) || abEff(v) < addMin(now, -1)) continue;
    if (v.maxDelay >= 3) res.push({ key: 'oev|' + v.key, tag: 'oev', url: './', title: `🚆 Verspätung: ${v.linien} um ${hm(v.ab)}`,
      body: `+${v.maxDelay} Min. – an ${v.ziel} ca. ${hm(anEff(v))}` });
    if (v.gleisNeu) res.push({ key: 'oevgl|' + v.key + '|' + v.gleisNeu, tag: 'oevgl', url: './', title: `🚆 Gleisänderung: jetzt Gleis ${v.gleisNeu}`,
      body: `${v.linien} um ${hm(v.ab)} fährt ab Gleis ${v.gleisNeu} (statt ${v.gleis})` });
  }
  return res;
}

// ---------- Heimweg ----------
export function regelFuer(d, profil) {
  const h = profil.Heimweg || {};
  return (h.Starts || []).find(s => (s.Tage || []).includes(d.getDay()) && (s.Von || '').trim()) || null;
}
export function startFuer(d, profil, ausnahme) {
  const regel = regelFuer(d, profil);
  if (ausnahme && ausnahme.datum === isoDay(d)) {
    if (ausnahme.von === '-') return null;
    const gleich = ((profil.Heimweg || {}).Starts || []).find(s => (s.Von || '').toLowerCase() === ausnahme.von.toLowerCase());
    return { Von: ausnahme.von, Feierabend: (gleich || regel || {}).Feierabend || '17:00' };
  }
  if (!regel || freierTag(d, profil)) return null;
  return regel;
}
export function feierabendMin(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec((s && s.Feierabend) || '');
  return m ? +m[1] * 60 + +m[2] : 17 * 60;
}
export function imFenster(now, s) {
  if (!s) return false;
  const t = now.getHours() * 60 + now.getMinutes(), fa = feierabendMin(s);
  return t >= fa - 60 && t <= fa + 210;
}
export function abfrageZeit(now, s) {
  const fa = feierabendMin(s) - 10;
  const ab = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.floor(fa / 60), fa % 60);
  return ab > now ? ab : now;
}
export function kurzZiel(ziel, ziele) {
  for (const z of ziele || []) if (z.toLowerCase() !== ziel.toLowerCase() && ziel.toLowerCase().startsWith(z.toLowerCase() + ' ')) return ziel.slice(z.length + 1);
  return ziel;
}
export const kurzVon = v => (v || '').replace(/^Zürich /i, '');

const FELDER = ['connections/from/departure', 'connections/from/delay', 'connections/from/platform', 'connections/from/prognosis', 'connections/to',
  'connections/sections/journey/category', 'connections/sections/journey/number', 'connections/sections/journey/to', 'connections/sections/walk',
  'connections/sections/departure/station/name', 'connections/sections/departure/departure', 'connections/sections/departure/platform',
  'connections/sections/departure/delay', 'connections/sections/arrival/station/name', 'connections/sections/arrival/arrival'];

function linie(cat, num) {
  cat = (cat || '').trim(); num = (num || '').trim();
  if (!num || num.length > 3) return cat || 'Zug';
  return cat === 'S' || cat === 'SN' ? cat + num : cat + ' ' + num;
}
const zeitAus = s => s && s.length >= 19 ? parseLocal(s.slice(0, 19)) : null;
const num = v => v == null || v === '' || isNaN(+v) ? -1 : +v;
const gleis = p => p ? String(p).replace('!', '').trim() : null;

export function parseVerbindungen(json) {
  const res = [];
  for (const c of json.connections || []) {
    const v = { ab: zeitAus(c.from && c.from.departure), abDelay: num(c.from && c.from.delay), gleis: gleis(c.from && c.from.platform), gleisNeu: null,
      ziel: c.to && c.to.station && c.to.station.name, an: zeitAus(c.to && c.to.arrival), anDelay: num(c.to && c.to.delay), teile: [] };
    const neu = gleis(c.from && c.from.prognosis && c.from.prognosis.platform);
    if (neu && neu !== v.gleis) v.gleisNeu = neu;
    const anProg = zeitAus(c.to && c.to.prognosis && c.to.prognosis.arrival);
    if (anProg && v.an && anProg > v.an) v.anDelay = Math.max(v.anDelay, Math.round((anProg - v.an) / 60000));
    if (!v.ab || !v.an) continue;
    const secs = c.sections || [];
    let ok = secs.length > 0;
    secs.forEach((s, i) => {
      if (!ok) return;
      if (!s.journey) { const dur = num(s.walk && s.walk.duration); if (i === secs.length - 1 || dur > 300) ok = false; return; }
      v.teile.push({ linie: linie(s.journey.category, s.journey.number), richtung: s.journey.to, von: s.departure && s.departure.station && s.departure.station.name,
        gleis: gleis(s.departure && s.departure.platform), ab: zeitAus(s.departure && s.departure.departure), abDelay: num(s.departure && s.departure.delay) });
    });
    if (!ok || !v.teile.length) continue;
    v.linien = v.teile.map(t => t.linie).join(' › ');
    v.umsteigenIn = v.teile.slice(1).map(t => t.von).join(', ');
    v.dauer = Math.round((v.an - v.ab) / 60000);
    v.maxDelay = Math.max(v.abDelay, v.anDelay, ...v.teile.map(t => t.abDelay));
    v.key = isoLocal(v.ab) + '|' + v.linien + '|' + v.ziel;
    res.push(v);
  }
  return res;
}
export const abEff = v => addMin(v.ab, Math.max(0, v.abDelay));
export const anEff = v => addMin(v.an, Math.max(0, v.anDelay));

export async function verbindungen(von, nach, zeit, limit = 5) {
  let url = 'https://transport.opendata.ch/v1/connections?from=' + encodeURIComponent(von) + '&to=' + encodeURIComponent(nach) +
    '&date=' + isoDay(zeit) + '&time=' + hm(zeit) + '&limit=' + limit + '&transportations[]=train';
  for (const f of FELDER) url += '&fields[]=' + f;
  const r = await fetch(url);
  if (!r.ok) throw new Error('Fahrplan meldet Fehler ' + r.status);
  return parseVerbindungen(await r.json());
}
export async function heimweg(von, ziele, zeit) {
  const res = await Promise.allSettled(ziele.map(z => verbindungen(von, z, zeit)));
  if (res.length && res.every(r => r.status === 'rejected')) throw new Error('Fahrplan nicht erreichbar – Internet?');
  const alle = res.filter(r => r.status === 'fulfilled').flatMap(r => r.value);
  const uniq = [...new Map(alle.map(v => [v.key, v])).values()];
  return uniq.filter(x => !uniq.some(y => y !== x && y.ziel === x.ziel && y.ab >= x.ab && y.an < x.an))
    .sort((a, b) => a.ab - b.ab || a.an - b.an);
}

// ---------- E-Mails (Morgen-Übersicht, Wochenvorschau, wichtige Erinnerungen) ----------
const escH = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function mailHtml(titel, abschnitte) {
  const teile = abschnitte.filter(a => a.zeilen.length).map(a =>
    `<h3 style="margin:18px 0 6px;font-size:15px">${escH(a.titel)}</h3><ul style="margin:0;padding-left:18px">${a.zeilen.map(z => `<li style="margin:3px 0">${escH(z)}</li>`).join('')}</ul>`).join('');
  return `<div style="font-family:-apple-system,Segoe UI,sans-serif;font-size:14px;color:#111;max-width:560px"><h2 style="margin:0 0 4px">${escH(titel)}</h2>${teile || '<p>Nichts geplant – geniess den Tag!</p>'}<p style="color:#888;font-size:12px;margin-top:22px">Cockpit · automatische Erinnerung</p></div>`;
}
function mailText(titel, abschnitte) {
  return titel + '\n\n' + abschnitte.filter(a => a.zeilen.length).map(a => a.titel + '\n' + a.zeilen.map(z => '• ' + z).join('\n')).join('\n\n');
}
const zeilenTermin = t => (t.Von ? t.Von + (t.Bis ? '–' + t.Bis : '') + ' ' : 'ganztägig: ') + t.Titel;
const zeilenPruefung = (p, now) => `${p.Fach}${p.Titel ? ' – ' + p.Titel : ''} (${WD[parseLocal(p.Datum).getDay()]} ${parseLocal(p.Datum).getDate()}.${parseLocal(p.Datum).getMonth() + 1}., ${countdown(parseLocal(p.Datum), now)})`;

// Morgen-Übersicht: offene Aufgaben, heutige Termine, Prüfungen der nächsten 7 Tage
export function morgenMail(rows, profil, now) {
  const daten = art => rows.filter(r => r.art === art && !r.geloescht && r.daten).map(r => r.daten);
  const heute = isoDay(now), bis = addDays(startOfDay(now), 7);
  const offen = sortiereOffen(daten('aufgabe').filter(t => istOffen(t, now)));
  const termine = daten('termin').filter(t => t.Datum === heute).sort((a, b) => (a.Von || '').localeCompare(b.Von || ''));
  const pruef = daten('pruefung').filter(p => p.Note == null && parseLocal(p.Datum) >= startOfDay(now) && parseLocal(p.Datum) <= bis).sort((a, b) => a.Datum.localeCompare(b.Datum));
  const name = (profil.Name || '').trim();
  const titel = `Guten Morgen${name ? ', ' + name : ''} – ${langDatum(now)}`;
  const abschnitte = [
    { titel: 'Heute', zeilen: [...(feiertagName(now) ? ['Feiertag: ' + feiertagName(now)] : []), 'Ort: ' + ortFuer(now, profil), ...termine.map(zeilenTermin)] },
    { titel: '📝 Prüfungen', zeilen: pruef.map(p => zeilenPruefung(p, now)) },
    { titel: `Offene Aufgaben (${offen.length})`, zeilen: offen.slice(0, 12).map(t => t.Text + (faellig(t) ? ' – ' + dueText(faellig(t), now) : '')) },
  ];
  return { subject: `☀️ Dein Tag: ${termine.length} Termin(e), ${offen.length} Aufgabe(n)${pruef.length ? ', ' + pruef.length + ' Prüfung(en)' : ''}`, html: mailHtml(titel, abschnitte), text: mailText(titel, abschnitte) };
}

// Wochenvorschau (Sonntagabend): die nächsten 7 Tage
export function wochenMail(rows, profil, now) {
  const daten = art => rows.filter(r => r.art === art && !r.geloescht && r.daten).map(r => r.daten);
  const abschnitte = [];
  for (let i = 1; i <= 7; i++) {
    const d = addDays(startOfDay(now), i), iso = isoDay(d);
    const zeilen = [ortFuer(d, profil),
      ...daten('termin').filter(t => t.Datum === iso).sort((a, b) => (a.Von || '').localeCompare(b.Von || '')).map(zeilenTermin),
      ...daten('pruefung').filter(p => p.Datum === iso && p.Note == null).map(p => '📝 Prüfung ' + p.Fach + (p.Titel ? ' – ' + p.Titel : '')),
      ...daten('aufgabe').filter(t => istOffen(t, d) && faellig(t) && isoDay(faellig(t)) === iso).map(t => 'Fällig: ' + t.Text)];
    abschnitte.push({ titel: `${WD_LANG[d.getDay()]}, ${d.getDate()}. ${MONATE[d.getMonth()]}`, zeilen });
  }
  const titel = 'Deine Woche ab ' + langDatum(addDays(startOfDay(now), 1));
  return { subject: '📅 Wochenvorschau', html: mailHtml(titel, abschnitte), text: mailText(titel, abschnitte) };
}

// eine wichtige Erinnerung als Mail
export function erinnerungMail(m) {
  return { subject: m.title, html: mailHtml(m.title, [{ titel: '', zeilen: [m.body] }]).replace('<h3 style="margin:18px 0 6px;font-size:15px"></h3>', ''), text: m.title + '\n\n' + m.body };
}
