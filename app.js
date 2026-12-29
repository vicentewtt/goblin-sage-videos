// Uploads the prepared queue (queue.json) and any local files to YouTube, straight from the browser.
import { createPanel } from './panel.js?v=15';
import { createProfile } from './profile.js?v=15';
const VERSION = 15; // same number as config.json and the ?v= marks
const API = 'https://www.googleapis.com/youtube/v3';
const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3';
// One permission for everything the page does; stats are optional.
const MAIN_SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
const SCOPE = `${MAIN_SCOPE} https://www.googleapis.com/auth/yt-analytics.readonly`;
const LONG_TIME = '20:00', SHORT_TIME = '19:30';
const $ = (id) => document.getElementById(id);

let config = {}, videos = [], scheduled = [], uploadedTitles = new Map();
let removals = [], removing = false, removalsChecked = false;
let changes = [], queue = {}, channel = null, channelVideos = [], connecting = false, panel = null, profile = null;
let token = null, tokenExpires = 0, tokenClient = null, busy = false, seq = 0;

const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* storage unavailable */ } },
};

// The session lasts as long as Google allows (one hour) and survives a reload of this tab.
const session = {
  read() { try { return JSON.parse(sessionStorage.getItem('session') || 'null'); } catch { return null; } },
  write(value) { try { value ? sessionStorage.setItem('session', JSON.stringify(value)) : sessionStorage.removeItem('session'); } catch { /* storage unavailable */ } },
};

class UserError extends Error {}

// ---------- dates
const pad = (n) => String(n).padStart(2, '0');
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const at = (v) => new Date(`${v.date}T${v.time}:00`);
const isLate = (d) => !(d.getTime() > Date.now() + 10 * 60e3);
const sameSlot = (a, b) => Math.abs(a - b) < 60e3;
const taken = (d, self) => scheduled.some((s) => sameSlot(s.when, d)) ||
  videos.some((v) => v !== self && v.include && v.mode === 'schedule' && sameSlot(at(v), d));

function nextFreeDate(time, self) {
  // Never earlier than the date it already had.
  const d = new Date(Math.max(Date.now(), new Date(`${self.date || '1970-01-01'}T12:00:00`).getTime()));
  for (let i = 0; i < 365; i++) {
    const slot = new Date(`${isoDay(d)}T${time}:00`);
    if (!isLate(slot) && !taken(slot, self)) return isoDay(d);
    d.setDate(d.getDate() + 1);
  }
  return isoDay(d);
}

function spanishDate(d) {
  const today = new Date(), tomorrow = new Date();
  tomorrow.setDate(today.getDate() + 1);
  if (isoDay(d) === isoDay(today)) return 'hoy';
  if (isoDay(d) === isoDay(tomorrow)) return 'mañana';
  return 'el ' + d.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' }).replace(',', '');
}

// ---------- auth
function gsiReady() {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    (function poll() {
      if (window.google?.accounts?.oauth2) return resolve();
      if (Date.now() - start > 15000) return reject(new UserError('No cargó el inicio de sesión de Google. Desactiva el bloqueador de anuncios y recarga.'));
      setTimeout(poll, 100);
    })();
  });
}

function setupToken() {
  const clientId = config.clientId || store.get('clientId');
  $('setup').hidden = Boolean(clientId);
  if (!clientId || !window.google?.accounts?.oauth2) return;
  tokenClient = google.accounts.oauth2.initTokenClient({ client_id: clientId, scope: SCOPE, callback: () => {} });
}

// Must be called straight from a click, or the browser blocks Google's window.
function getToken(prompt = '') {
  if (token && Date.now() < tokenExpires) return Promise.resolve(token);
  if (!tokenClient) return Promise.reject(new UserError('Google todavía está cargando. Prueba de nuevo en unos segundos.'));
  return new Promise((resolve, reject) => {
    tokenClient.callback = (res) => {
      if (res.error) return reject(new UserError('Google no dio el permiso. Aprieta el botón otra vez y acepta.'));
      if (!google.accounts.oauth2.hasGrantedAllScopes(res, MAIN_SCOPE)) {
        return reject(new UserError('Falta un permiso. Aprieta de nuevo y marca todas las casillas.'));
      }
      token = res.access_token;
      tokenExpires = Date.now() + (Number(res.expires_in) - 120) * 1000;
      session.write({ token, tokenExpires });
      resolve(token);
    };
    tokenClient.error_callback = (err) => reject(new UserError(err.type === 'popup_failed_to_open'
      ? 'El navegador bloqueó la ventana de Google. Permite ventanas emergentes para esta página.'
      : 'Se cerró la ventana de Google antes de terminar.'));
    tokenClient.requestAccessToken({ prompt });
  });
}

// ---------- API
const REASONS = {
  uploadLimitExceeded: 'El canal llegó al máximo de subidas por hoy. Prueba mañana.',
  quotaExceeded: 'Se acabó la cuota diaria de la API. Se renueva de madrugada.',
  rateLimitExceeded: 'Demasiadas subidas seguidas. Espera un minuto y reintenta.',
  youtubeSignupRequired: 'Esa cuenta de Google no tiene canal de YouTube.',
  invalidTitle: 'YouTube rechazó el título.',
  invalidDescription: 'YouTube rechazó la descripción.',
  invalidTags: 'YouTube rechazó las etiquetas.',
  invalidPublishAt: 'YouTube rechazó la fecha.',
  accessNotConfigured: 'Falta activar "YouTube Data API v3" en Google Cloud.',
  authError: 'La sesión venció. Inicia sesión de nuevo.',
};

function apiError(status, text) {
  let reason = '', message = '';
  try { const e = JSON.parse(text).error; reason = e.errors?.[0]?.reason || ''; message = e.message || ''; } catch { /* not JSON */ }
  if (status === 401) { token = null; session.write(null); reason = 'authError'; }
  return new UserError(REASONS[reason] || `YouTube respondió con error ${status}${message ? ': ' + message.replace(/<[^>]+>/g, '') : ''}`);
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = { Authorization: `Bearer ${await getToken()}` };
  if (body) headers['Content-Type'] = 'application/json; charset=UTF-8';
  const res = await fetch(`${API}/${path}`, { method, headers, body: body && JSON.stringify(body) });
  if (!res.ok) throw apiError(res.status, await res.text());
  return res.status === 204 ? null : res.json();
}

const normalize = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim();

async function loadChannel() {
  const mine = await api('channels?part=snippet,contentDetails,statistics&mine=true');
  channel = mine.items?.[0];
  if (!channel) throw new UserError(REASONS.youtubeSignupRequired);
  if (config.channelId && channel.id !== config.channelId) {
    const other = channel.snippet.title;
    forget();
    throw new UserError(`Entraste con "${other}", no con ${config.channelName}. Inicia sesión de nuevo y elige la cuenta del canal.`);
  }
  // The newest 150 uploads are enough for the calendar and the duplicate check.
  const items = [];
  for (let page = '', i = 0; i < 3; i++) {
    const list = await api(`playlistItems?part=contentDetails&maxResults=50&playlistId=${channel.contentDetails.relatedPlaylists.uploads}${page && `&pageToken=${page}`}`)
      .catch(() => ({ items: [] }));
    const ids = list.items.map((x) => x.contentDetails.videoId);
    if (ids.length) items.push(...(await api(`videos?part=snippet,status,statistics,contentDetails&id=${ids.join(',')}`)).items);
    page = list.nextPageToken || '';
    if (!page) break;
  }
  const details = { items };
  uploadedTitles = new Map(details.items.map((v) => [normalize(v.snippet.title), v.id]));
  channelVideos = details.items;
  store.set('ids', JSON.stringify([...uploadedTitles]));
  refreshSchedule();
  // Offers to delete only what is really still waiting on the channel.
  removals = removals.filter((r) => scheduled.some((s) => s.id === r.id));
  removalsChecked = true;
  renderRemovals();
  markUploaded();
  fixDates();
  render();
  // Stats and comments load on their own, so an upload never waits for them.
  panel.refresh();
}

// Videos already on the channel leave the list; if one was deleted there, it comes back.
function markUploaded() {
  for (const v of videos) {
    const id = uploadedTitles.get(normalize(v.title));
    if (id && v.state !== 'done') Object.assign(v, { state: 'exists', videoId: id, include: false, p: 1 });
    else if (!id && v.state === 'exists') Object.assign(v, { state: 'ready', videoId: null, include: true, p: 0 });
  }
}

const isUploaded = (v) => v.state === 'done' || v.state === 'exists';

function refreshSchedule() {
  scheduled = channelVideos.filter((v) => v.status.publishAt && new Date(v.status.publishAt) > new Date())
    .map((v) => ({ id: v.id, title: v.snippet.title, when: new Date(v.status.publishAt) }))
    .sort((a, b) => a.when - b.when);
}

// Moves videos whose slot already passed or is already used on the channel.
// A `reserved` video keeps its slot: the new order of the shorts leaves that day free.
function fixDates() {
  for (const v of videos) {
    if (v.state === 'done' || v.state === 'exists' || v.mode !== 'schedule') continue;
    if (isLate(at(v)) || (!v.reserved && taken(at(v), v))) { v.date = nextFreeDate(v.time, v); v.moved = true; }
  }
}

function fetchBlob(url, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.responseType = 'blob';
    xhr.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => xhr.status === 200 ? resolve(xhr.response) : reject(new UserError('No encontré el archivo del video en la página.'));
    xhr.onerror = () => reject(new UserError('Se cortó internet al traer el video.'));
    xhr.send();
  });
}

// Big videos are stored in pieces; joins them back in order.
async function fetchVideo(v, onProgress) {
  if (!v.parts) return fetchBlob(v.video, onProgress);
  const blobs = [];
  for (const [i, url] of v.parts.entries()) blobs.push(await fetchBlob(url, (p) => onProgress((i + p) / v.parts.length)));
  const whole = new Blob(blobs, { type: 'video/mp4' });
  if (v.size && whole.size !== v.size) throw new UserError('El video llegó incompleto. Aprieta para reintentar.');
  return whole;
}

function put(url, blob, from, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', blob.type || 'video/mp4');
    if (from) xhr.setRequestHeader('Content-Range', `bytes ${from}-${blob.size - 1}/${blob.size}`);
    xhr.upload.onprogress = (e) => onProgress((from + e.loaded) / blob.size);
    xhr.onload = () => resolve(xhr);
    xhr.onerror = () => reject(new Error('network'));
    xhr.send(from ? blob.slice(from) : blob);
  });
}

// Asks YouTube how many bytes arrived, so a dropped connection continues instead of restarting.
async function resumePoint(url, size) {
  const res = await fetch(url, { method: 'PUT', headers: { 'Content-Range': `bytes */${size}` } });
  if (res.ok) return { finished: await res.json() };
  if (res.status !== 308) throw apiError(res.status, await res.text());
  const range = res.headers.get('Range');
  return { from: range ? Number(range.split('-')[1]) + 1 : 0 };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function sendVideo(v, blob, onProgress) {
  const status = { privacyStatus: v.mode === 'public' ? 'public' : 'private', selfDeclaredMadeForKids: false, containsSyntheticMedia: false };
  if (v.mode === 'schedule') status.publishAt = at(v).toISOString();
  const start = await fetch(`${UPLOAD}/videos?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(blob.size),
      'X-Upload-Content-Type': blob.type || 'video/mp4',
    },
    body: JSON.stringify({
      snippet: { title: v.title.trim(), description: v.description, tags: v.tags, categoryId: v.categoryId, defaultLanguage: v.language, defaultAudioLanguage: v.language },
      status,
    }),
  });
  if (!start.ok) throw apiError(start.status, await start.text());
  const url = start.headers.get('Location');
  let from = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      const xhr = await put(url, blob, from, onProgress);
      if (xhr.status >= 200 && xhr.status < 300) return JSON.parse(xhr.responseText);
      if (xhr.status < 500 && xhr.status !== 308) throw apiError(xhr.status, xhr.responseText);
    } catch (e) {
      if (e instanceof UserError) throw e;
    }
    if (attempt >= 6) throw new UserError('Se cortó la conexión varias veces. Revisa tu internet y reintenta.');
    setState(v, 'active', 'Se cortó la conexión, retomando');
    await wait(1000 * 2 ** Math.min(attempt, 4));
    const point = await resumePoint(url, blob.size).catch((e) => { if (e instanceof UserError) throw e; return { from }; });
    if (point.finished) return point.finished;
    from = point.from;
  }
}

async function sendThumbnail(videoId, blob) {
  const res = await fetch(`${UPLOAD}/thumbnails/set?uploadType=media&videoId=${videoId}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': blob.type || 'image/jpeg' }, body: blob,
  });
  if (!res.ok) throw apiError(res.status, await res.text());
}

async function uploadOne(v) {
  try {
    if (v.mode === 'schedule' && isLate(at(v))) throw new UserError('Esa hora ya pasó. Cambia la fecha.');
    v.p = 0;
    let blob = v.videoFile || v.blob;
    if (!blob) {
      setState(v, 'active', 'Trayendo el video');
      blob = await fetchVideo(v, (p) => { v.p = p * 0.2; setState(v, 'active', `Trayendo el video ${Math.round(p * 100)} %`); });
    }
    const base = v.videoFile || v.blob ? 0 : 0.2;
    const result = await sendVideo(v, blob, (p) => {
      v.p = base + p * (0.96 - base);
      setState(v, 'active', p < 1 ? `Subiendo ${Math.round(p * 100)} %` : 'YouTube está guardando el video');
    });
    v.videoId = result.id;
    uploadedTitles.set(normalize(v.title), result.id);
    store.set('ids', JSON.stringify([...uploadedTitles]));
    v.note = '';
    if (v.thumbFile || v.thumbnail) {
      setState(v, 'active', 'Poniendo la miniatura');
      try { await sendThumbnail(result.id, v.thumbFile || await fetchBlob(v.thumbnail, () => {})); }
      catch (e) { v.note = ' La miniatura no se pudo poner: ' + e.message; }
    }
    v.p = 1;
    // Trust what YouTube stored, not what was asked for.
    if (v.mode === 'schedule' && !result.status?.publishAt) v.note = ' Ojo: YouTube lo guardó en privado y sin fecha.' + v.note;
    else if (v.mode === 'schedule') {
      scheduled.push({ id: result.id, title: v.title, when: new Date(result.status.publishAt) });
      scheduled.sort((a, b) => a.when - b.when);
    }
    try { await panel.fileVideo(v.title, result.id); }
    catch (e) { v.note += ' No quedó en su lista de reproducción: ' + e.message; }
    v.blob = null;
    v.include = false;
    setState(v, 'done');
  } catch (e) {
    v.p = 1;
    setState(v, 'error', e instanceof UserError ? e.message : 'Algo falló: ' + e.message);
  }
}

async function changeThumbnail(c) {
  try {
    c.state = 'active'; c.note = 'Cambiando la miniatura'; panel.renderJobs();
    const id = uploadedTitles.get(normalize(c.title));
    if (!id) throw new UserError('No encontré ese video en el canal.');
    await sendThumbnail(id, await fetchBlob(c.thumbnail, () => {}));
    c.state = 'done'; c.note = 'Cambiada. YouTube puede tardar unos minutos en mostrarla.';
    store.set(`thumb:${c.thumbnail}`, 'done');
  } catch (e) {
    c.state = 'error'; c.note = e instanceof UserError ? e.message : 'Algo falló: ' + e.message;
  }
  panel.renderJobs();
}

async function uploadAll() {
  if (busy) return;
  const problem = pending().map(validate).find(Boolean);
  if (problem) return say(problem, true);
  busy = true;
  say('Conectando con YouTube');
  render();
  panel.renderJobs();
  let lock = null;
  try {
    await getToken();
    await loadChannel();
    lock = await navigator.wakeLock?.request('screen').catch(() => null);
    for (const c of pendingChanges()) await changeThumbnail(c);
    if (pending().length) say('Deja esta página abierta mientras sube');
    for (const v of pending()) {
      if (Date.now() > tokenExpires) throw new UserError('El permiso de Google venció. Aprieta de nuevo para seguir con los que faltan.');
      await uploadOne(v);
      render();
    }
    const failed = videos.filter((v) => v.state === 'error').length;
    const stuck = changes.some((c) => c.state === 'error') ? 'No se pudo cambiar la miniatura' : '';
    const failedText = failed ? (failed === 1 ? 'Falló 1 video' : `Fallaron ${failed} videos`) : '';
    say(failed || stuck ? `${[failedText, stuck].filter(Boolean).join('. ')}. Aprieta para reintentar.` : '', Boolean(failed || stuck));
  } catch (e) {
    say(e.message, true);
  } finally {
    lock?.release?.();
    busy = false;
    render();
    panel.renderJobs();
  }
}

// ---------- rules
const pendingChanges = () => changes.filter((c) => c.state !== 'done');
const pending = () => videos.filter((v) => v.include);
const bytes = (s) => new TextEncoder().encode(s).length;

function validate(v) {
  const name = `"${v.title.slice(0, 40) || 'Sin título'}"`;
  if (!v.title.trim()) return 'Hay un video sin título.';
  if (v.title.length > 100) return `${name}: el título pasa los 100 caracteres.`;
  if (/[<>]/.test(v.title + v.description)) return `${name}: YouTube no acepta los signos < ni >.`;
  if (bytes(v.description) > 5000) return `${name}: la descripción es muy larga.`;
  if (v.tags.join(',').length + v.tags.filter((t) => t.includes(' ')).length * 2 > 500) return `${name}: hay demasiadas etiquetas.`;
  if (v.mode === 'schedule' && Number.isNaN(at(v).getTime())) return `${name}: falta la fecha o la hora.`;
  return '';
}

// Things worth fixing that do not stop the upload.
function advice(v) {
  const tips = [];
  if (v.title.length > 70) tips.push('El título pasa los 70 caracteres y en el celular se corta.');
  if (v.time === LONG_TIME && !v.thumbnail && !v.thumbFile) tips.push('Le falta miniatura.');
  if (!v.description.trim()) tips.push('Le falta descripción.');
  return tips.join(' ');
}

async function preview(v, button) {
  if (v.playing) { v.playing = null; return render(); }
  button.disabled = true;
  try {
    v.blob ||= v.videoFile || await fetchVideo(v, (p) => { button.textContent = `Cargando ${Math.round(p * 100)} %`; });
    v.playing = URL.createObjectURL(v.blob);
    render();
  } catch (e) { button.textContent = e.message; }
}

// Understands the publishing kits: "Título: ..." followed by the description.
function parseKit(text) {
  const lines = text.replace(/\r/g, '').split('\n');
  const i = lines.findIndex((l) => /^\s*t[ií]tulo\s*:/i.test(l));
  if (i < 0) return null;
  const title = lines[i].replace(/^\s*t[ií]tulo\s*:\s*/i, '').trim();
  const description = lines.slice(i + 1).join('\n').replace(/^\s*descripci[oó]n\s*:\s*/i, '').trim();
  const tags = [...new Set([...description.matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => m[1]))];
  return { title, description, tags };
}

// ---------- local files
const stem = (name) => name.replace(/\.[^.]+$/, '');

function videoShape(file) {
  return new Promise((resolve) => {
    const el = document.createElement('video');
    const finish = (r) => { URL.revokeObjectURL(el.src); resolve(r); };
    el.preload = 'metadata';
    el.onloadedmetadata = () => finish({ short: el.videoHeight > el.videoWidth && el.duration <= 180 });
    el.onerror = () => finish({ short: false });
    el.src = URL.createObjectURL(file);
  });
}

async function addFiles(list) {
  const files = [...list];
  const clips = files.filter((f) => f.type.startsWith('video/'));
  const images = files.filter((f) => f.type.startsWith('image/'));
  for (const file of clips) {
    const { short } = await videoShape(file);
    const v = blank({ title: stem(file.name), time: short ? SHORT_TIME : LONG_TIME, open: true, videoFile: file, kit: true });
    v.date = nextFreeDate(v.time, v);
    videos.push(v);
  }
  for (const image of images) {
    const waiting = videos.filter((v) => v.videoFile && v.state === 'ready');
    const target = waiting.find((v) => stem(v.videoFile.name) === stem(image.name)) || waiting.find((v) => !v.thumbFile);
    if (target) setThumb(target, image);
    else say(`No supe a qué video corresponde "${image.name}". Agrégala junto con su video.`, true);
  }
  render();
}

function setThumb(v, file) {
  if (v.thumbUrl) URL.revokeObjectURL(v.thumbUrl);
  v.thumbFile = file;
  v.thumbUrl = URL.createObjectURL(file);
}

function blank(data) {
  return { key: ++seq, title: '', description: '', tags: [], categoryId: '20', language: 'es-419', date: '', time: LONG_TIME,
    mode: 'schedule', include: true, state: 'ready', p: 0, note: '', ...data };
}

// ---------- view
function say(text, bad = false) {
  $('status').textContent = text;
  $('status').className = bad ? 'status bad' : 'status';
}

function stateText(v) {
  const d = at(v), hour = v.time;
  if (v.state === 'active' || v.state === 'error') return v.message;
  if (v.state === 'exists') return 'Ya está en el canal, no se vuelve a subir. ';
  if (v.state === 'done') {
    return (v.mode === 'schedule' ? `Programado para ${spanishDate(d)} a las ${hour}.` : v.mode === 'public' ? 'Publicado.' : 'Guardado en privado.') + v.note + ' ';
  }
  if (!v.include) return 'No se va a subir';
  if (v.mode === 'public') return 'Se publica apenas suba';
  if (v.mode === 'private') return 'Se guarda en privado';
  return `Sale ${spanishDate(d)} a las ${hour}` + (v.moved ? '. Lo moví porque su fecha estaba pasada u ocupada' : '');
}

function setState(v, state, message = '') {
  Object.assign(v, { state, message });
  paintState(v);
}

function paintState(v) {
  const row = document.querySelector(`[data-key="${v.key}"]`);
  if (!row) return;
  row.dataset.state = v.state;
  row.classList.toggle('off', !v.include && v.state === 'ready');
  row.style.setProperty('--p', v.p);
  document.title = v.state === 'active' ? `${Math.round(v.p * 100)} % · ${config.channelName}` : `Panel de ${config.channelName}`;
  const box = row.querySelector('.state');
  box.textContent = stateText(v);
  if (v.videoId && v.state !== 'active') {
    const a = document.createElement('a');
    a.href = `https://studio.youtube.com/video/${v.videoId}/edit`;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = 'Verlo en Studio';
    box.append(a);
  }
  const d = at(v), valid = !Number.isNaN(d.getTime()), dated = v.mode === 'schedule' && valid;
  row.querySelector('.day').textContent = dated ? d.getDate() : v.mode === 'public' ? 'Ya' : '–';
  row.querySelector('.when').textContent = dated ? `${d.toLocaleDateString('es-CL', { weekday: 'long' })} ${d.toLocaleDateString('es-CL', { month: 'long' })}` : '';
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function buildRow(v) {
  const row = el('li', { className: 'row' });
  row.dataset.key = v.key;
  const locked = busy || v.state === 'done' || v.state === 'exists';
  const img = el('img', { className: 'thumb', alt: '', src: v.thumbUrl || v.thumbnail || v.preview || 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==' });
  const title = el('h3', { className: 'title', textContent: v.title || 'Sin título' });
  const body = el('div', { className: 'body' }, title, el('p', { className: 'state' }));
  if (!locked) {
    const check = el('input', { type: 'checkbox', checked: v.include });
    check.onchange = () => { v.include = check.checked; paintState(v); renderLead(); };
    const edit = el('button', { className: 'link', type: 'button', textContent: v.open ? 'Cerrar' : 'Editar' });
    edit.setAttribute('aria-expanded', String(Boolean(v.open)));
    edit.onclick = () => { v.open = !v.open; render(); document.querySelector(`[data-key="${v.key}"] .link`)?.focus(); };
    const watch = el('button', { className: 'link', type: 'button', textContent: v.playing ? 'Cerrar video' : 'Ver antes' });
    watch.onclick = () => preview(v, watch);
    const tools = el('div', { className: 'tools' }, el('label', {}, check, 'Subir este'), edit, watch);
    const tips = validate(v) || advice(v);
    if (tips) body.append(el('p', { className: 'tips', textContent: tips }));
    if (v.videoFile) {
      const remove = el('button', { className: 'link', type: 'button', textContent: 'Quitar' });
      remove.onclick = () => { videos = videos.filter((x) => x !== v); render(); };
      tools.append(remove);
    }
    body.append(tools);
  }
  row.append(el('div', { className: 'date' }, el('span', { className: 'day' }), el('span', { className: 'when' })), img, body);
  if (v.playing && !locked) row.append(el('video', { className: 'player', src: v.playing, controls: true, playsInline: true }));
  if (v.open && !locked) row.append(buildEditor(v, title, img));
  return row;
}

function field(label, control, className = '', extra = null) {
  const head = el('span', {}, label);
  if (extra) head.append(' ', extra);
  return el('label', { className }, head, control);
}

function buildEditor(v, titleNode, img) {
  const box = el('div', { className: 'edit' });
  const sync = () => { v.moved = false; paintState(v); renderLead(); };
  if (v.kit) {
    const kit = el('textarea', { placeholder: 'Título: ...\n\nDescripción, capítulos y #hashtags' });
    kit.style.minHeight = '96px';
    kit.oninput = () => { const r = parseKit(kit.value); if (r) { Object.assign(v, r, { kit: false }); render(); } };
    box.append(field('Pega el kit completo y se llena solo', kit, 'wide'));
  }
  const count = el('span', { className: 'count mono', textContent: `${v.title.length}/100` });
  const title = el('input', { value: v.title });
  title.oninput = () => { v.title = title.value; titleNode.textContent = v.title || 'Sin título'; count.textContent = `${v.title.length}/100`; };
  const description = el('textarea', { value: v.description });
  description.oninput = () => { v.description = description.value; };
  const tags = el('input', { value: v.tags.join(', ') });
  tags.oninput = () => { v.tags = tags.value.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean); };
  const mode = el('select', {}, ...[['schedule', 'Programar'], ['public', 'Publicar al tiro'], ['private', 'Dejar en privado']].map(([value, text]) => el('option', { value, textContent: text })));
  mode.value = v.mode;
  mode.onchange = () => { v.mode = mode.value; sync(); };
  const date = el('input', { type: 'date', value: v.date });
  date.onchange = () => { v.date = date.value; sync(); };
  const time = el('input', { type: 'time', value: v.time });
  time.onchange = () => { v.time = time.value; sync(); };
  const thumb = el('input', { type: 'file', accept: 'image/jpeg,image/png' });
  thumb.onchange = () => { if (thumb.files[0]) { setThumb(v, thumb.files[0]); img.src = v.thumbUrl; } };
  box.append(field('Título', title, 'wide', count), field('Descripción', description, 'wide'), field('Etiquetas, separadas por comas', tags, 'wide'),
    field('Salida', mode, 'mode'), field('Fecha', date), field('Hora', time), field('Cambiar miniatura', thumb, 'wide'));
  return box;
}

function renderLead() {
  const n = pending().length, finished = videos.filter((v) => v.state === 'done').length;
  const total = n + (busy ? finished : 0), c = pendingChanges().length;
  const waiting = videos.some((v) => !isUploaded(v));
  const plural = (k) => (k === 1 ? '1 video' : `${k} videos`);
  $('headline').textContent = busy ? (total ? `Subiendo ${plural(total)}` : 'Cambiando la miniatura')
    : n ? `${plural(n)} ${n === 1 ? 'listo' : 'listos'}` : c ? 'Miniatura nueva lista' : waiting ? 'Nada marcado para subir' : 'Todo está subido';
  const next = scheduled.find((s) => s.when > new Date());
  const first = pending().filter((v) => v.mode === 'schedule').sort((a, b) => at(a) - at(b))[0];
  const extra = c && n ? ' También se cambia la miniatura del video largo.' : '';
  $('subline').textContent = busy ? '' : first && !Number.isNaN(at(first).getTime()) ? `${n === 1 ? 'Sale' : 'El primero sale'} ${spanishDate(at(first))} a las ${first.time}.${extra}`
    : n ? extra.trim() : c ? 'Aprieta y queda puesta en el video.' : waiting ? 'Marca los videos que quieras subir.' : next ? `El próximo sale ${spanishDate(next.when)} a las ${pad(next.when.getHours())}:${pad(next.when.getMinutes())}: ${next.title}` : signedIn() ? 'No hay más videos programados.' : 'Inicia sesión con la cuenta del canal para ver el calendario, las visitas y los comentarios.';
  const button = $('uploadAll'), upload = n ? `Subir ${plural(n)}` : '';
  button.textContent = busy ? 'Trabajando' : n && c ? `${upload} y cambiar miniatura` : upload || (c ? 'Cambiar miniatura' : 'Subir');
  button.hidden = !busy && !n && !c;
  button.disabled = busy || !(n || c) || !tokenClient;
}

function render() {
  // A finished row stays only while the run is going, or when it has something to tell.
  const shown = videos.filter((v) => busy ? v.state !== 'exists' : !isUploaded(v) || (v.state === 'done' && v.note));
  $('list').replaceChildren(...shown.map(buildRow));
  shown.forEach(paintState);
  $('drop').hidden = busy || !videos.some((v) => !isUploaded(v));
  renderLead();
  renderSession();
  panel?.render();
  profile?.render();
}

// ---------- delete scheduled videos
async function removeOne(r) {
  const video = (await api(`videos?part=status&id=${r.id}`)).items?.[0];
  if (!video) { r.state = 'done'; r.note = 'Ya no está en el canal'; return; }
  // Only touches videos that are still waiting for their date.
  if (!(new Date(video.status.publishAt || 0) > new Date())) { r.state = 'skipped'; r.note = 'No se borró: ya no está programado'; return; }
  await api(`videos?id=${r.id}`, { method: 'DELETE' });
  r.state = 'done'; r.note = 'Borrado';
  channelVideos = channelVideos.filter((v) => v.id !== r.id);
  refreshSchedule();
}

async function removeAll() {
  const list = removals.filter((r) => r.include && r.state !== 'done');
  if (removing || !list.length) return;
  removing = true;
  $('removeStatus').textContent = 'Conectando con YouTube';
  renderRemovals();
  let failed = '';
  try {
    await getToken();
    const owner = (await api('channels?part=snippet&mine=true')).items?.[0];
    if (config.channelId && owner?.id !== config.channelId) throw new UserError(`Esa cuenta no es la de ${config.channelName}. No se borró nada.`);
    for (const r of list) {
      $('removeStatus').textContent = 'Borrando';
      try { await removeOne(r); } catch (e) { r.state = 'error'; r.note = e.message; failed = 'Alguno no se pudo borrar. Aprieta para reintentar.'; }
      renderRemovals();
    }
    $('removeStatus').textContent = failed || 'Listo';
    panel.renderCalendar();
  } catch (e) {
    $('removeStatus').textContent = e.message;
  } finally {
    removing = false;
    renderRemovals();
  }
}

function renderRemovals() {
  $('removeBox').hidden = !removalsChecked || !removals.length;
  const n = removals.filter((r) => r.include && r.state !== 'done' && r.state !== 'skipped').length;
  $('removeAll').disabled = removing || !n;
  $('removeAll').textContent = removing ? 'Borrando' : n ? `Borrar ${n === 1 ? '1 video' : `${n} videos`}` : 'Nada por borrar';
  $('remove').replaceChildren(...removals.map((r) => {
    const d = at(r), closed = removing || r.state === 'done' || r.state === 'skipped';
    const box = el('input', { type: 'checkbox', checked: r.include && r.state !== 'skipped', disabled: closed, onchange: (e) => { r.include = e.target.checked; renderRemovals(); } });
    return el('li', { className: r.state === 'done' ? 'gone' : '' }, el('label', {}, box, el('span', {}, el('b', { textContent: r.title }),
      el('small', { textContent: r.note || `Programado para el ${d.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' })} a las ${r.time}` }))));
  }));
}

// ---------- session
const signedIn = () => Boolean(channel);

function forget() {
  token = null;
  tokenExpires = 0;
  channel = null;
  channelVideos = [];
  scheduled = [];
  removalsChecked = false;
  session.write(null);
}

async function signIn(prompt) {
  if (busy || connecting) return;
  connecting = true;
  say('Iniciando sesión');
  render();
  try {
    // The first time, or when changing it, Google asks which account to use.
    await getToken(prompt ?? (store.get('known') ? '' : 'select_account'));
    await loadChannel();
    store.set('known', 'yes');
    say('');
  } catch (e) { say(e.message, true); }
  finally { connecting = false; render(); }
}

function signOut() {
  forget();
  store.set('known', '');
  panel.reset(); profile.reset();
  renderRemovals();
  say('Sesión cerrada en esta página.');
  render();
}

function renderSession() {
  const on = signedIn(), label = connecting ? 'Entrando' : 'Iniciar sesión';
  $('connect').textContent = on ? (connecting ? 'Actualizando' : 'Actualizar') : label;
  $('signIn').textContent = connecting ? 'Entrando' : 'Iniciar sesión con Google';
  for (const id of ['connect', 'signIn', 'switchAccount', 'signOut']) $(id).disabled = busy || connecting || !tokenClient;
  $('signIn').hidden = on || busy || pending().length > 0;
  $('account').hidden = !on;
  if (!on) return;
  $('accountName').textContent = channel.snippet.title;
  $('avatar').src = channel.snippet.thumbnails?.default?.url || 'media/icon-192.png';
}

// ---------- start
$('connect').onclick = () => signIn();
$('signIn').onclick = () => signIn();
$('switchAccount').onclick = () => { forget(); panel.reset(); profile.reset(); signIn('select_account'); };
$('signOut').onclick = signOut;
$('removeAll').onclick = removeAll;
$('uploadAll').onclick = uploadAll;
$('files').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
for (const type of ['dragenter', 'dragover']) addEventListener(type, (e) => { e.preventDefault(); $('drop').classList.add('over'); });
for (const type of ['dragleave', 'drop']) addEventListener(type, (e) => { e.preventDefault(); if (type === 'drop' || !e.relatedTarget) $('drop').classList.remove('over'); });
addEventListener('drop', (e) => { if (!busy) addFiles(e.dataTransfer.files); });
addEventListener('beforeunload', (e) => { if (busy) e.preventDefault(); });
$('origin').textContent = location.origin;
$('setupForm').onsubmit = (e) => {
  e.preventDefault();
  const id = $('clientId').value.trim();
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) { $('setupError').textContent = 'Ese no parece un ID de cliente. Termina en .apps.googleusercontent.com'; return; }
  $('setupError').textContent = '';
  store.set('clientId', id);
  setupToken();
  render();
};

const load = (file) => fetch(`${file}?t=${Date.now()}`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(file))));
try {
  config = await load('config.json');
  // The browser may keep an old copy of the page: opens the new one by itself, once.
  if (config.version > VERSION && !location.search.includes(`v=${config.version}`)) location.replace(`./?v=${config.version}${location.hash}`);
  queue = await load('queue.json');
  videos = queue.videos.map(blank);
  removals = (queue.remove || []).map((r) => ({ ...r, include: true, state: 'ready' }));
  renderRemovals();
  changes = (queue.changes || []).map((c) => ({ ...c, state: store.get(`thumb:${c.thumbnail}`) === 'done' ? 'done' : 'ready', note: '' }));
  try { uploadedTitles = new Map(JSON.parse(store.get('ids') || '[]')); } catch { /* start without saved ids */ }
  markUploaded();
  panel = createPanel({
    $, el, api, store, UserError, isoDay, pad, spanishDate, normalize, apiError, at, getToken, refreshSchedule, say, renderAll: () => render(),
    isBusy: () => busy || connecting, ids: () => uploadedTitles, channel: () => channel, channelVideos: () => channelVideos,
    queued: () => videos.filter((v) => v.include), queue: () => queue, changes: () => changes, plan: () => config.plan,
    clientId: () => config.clientId || store.get('clientId'),
  });
  profile = createProfile({ $, el, api, UserError, apiError, getToken, uploadUrl: UPLOAD, channel: () => channel, channelVideos: () => channelVideos, queue: () => queue });
  fixDates();
  setupToken();
  render();
} catch { say('No pude cargar la lista de videos. Recarga la página.', true); render(); }
try {
  await gsiReady();
  setupToken();
  render();
  const saved = session.read();
  if (panel && saved && saved.tokenExpires > Date.now()) { ({ token, tokenExpires } = saved); await signIn(); }
} catch (e) { say(e.message, true); }
