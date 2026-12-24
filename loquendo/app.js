const VOICES = [
  { id: 'roman', pace: 3.9, name: 'Román', note: 'Grave y robótica, la más clásica', size: 28 },
  { id: 'dario', pace: 3.3, name: 'Darío', note: 'Hombre, España', size: 63 },
  { id: 'aldo', pace: 2.8, name: 'Aldo', note: 'Hombre, México', size: 63 },
  { id: 'clara', pace: 2.9, name: 'Clara', note: 'Mujer, México', size: 63 },
];
const $ = (id) => document.getElementById(id);
const audio = new Audio();
const sample = new Audio();
let worker = null, busy = false, clip = null, bars = [];

const store = {
  get(key) { try { return localStorage.getItem('locutor.' + key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem('locutor.' + key, value); } catch { /* storage unavailable */ } },
};
let voice = VOICES.find((v) => v.id === store.get('voice')) || VOICES[0];
const decimal = (n, digits = 1) => n.toFixed(digits).replace('.', ',');

// ---------- text
function splitSentences(text) {
  const out = [];
  for (const paragraph of text.split(/\n+/)) {
    // The space is required so "1.500" and "3.5" stay in one piece.
    const parts = paragraph.trim().split(/(?<=[.!?…]["»”)]*)\s+/).filter((s) => /[\p{L}\p{N}]/u.test(s));
    if (!parts.length) continue;
    out.push(...parts.map((part) => ({ text: part })));
    out.at(-1).paragraphEnd = true;
  }
  return out;
}

function grow() {
  $('text').style.height = 'auto';
  $('text').style.height = $('text').scrollHeight + 'px';
}

function refresh() {
  const text = $('text').value;
  const words = (text.match(/[\p{L}\p{N}]+/gu) || []).length;
  const sentences = splitSentences(text);
  const speed = Number($('speed').value), pause = Number($('pause').value);
  const seconds = words / voice.pace / speed + Math.max(0, sentences.length - 1) * pause;
  $('count').textContent = words ? `${words} ${words === 1 ? 'palabra' : 'palabras'}, unos ${Math.round(seconds)} s` : '';
  $('speedOut').textContent = decimal(speed, 2) + '×';
  $('pauseOut').textContent = decimal(pause, 2) + ' s';
  if (!busy) $('create').textContent = `Crear audio con ${voice.name}`;
  $('create').disabled = busy || !sentences.length;
}

function say(text, bad = false) {
  $('status').textContent = text;
  $('status').className = bad ? 'bad' : '';
}

// ---------- synthesis
function onMessage({ data }) {
  if (data.type === 'download') {
    $('create').textContent = data.total ? `Descargando voz ${Math.round((data.done / data.total) * 100)} %` : 'Descargando voz';
    say('Solo la primera vez. Después queda guardada en este equipo.');
  } else if (data.type === 'prepare') {
    $('create').textContent = 'Preparando la voz';
  } else if (data.type === 'sentence') {
    say('');
    $('create').textContent = `Grabando frase ${data.index + 1} de ${data.count}`;
  } else {
    busy = false;
    if (data.type === 'done') { showClip(data); say(''); }
    else say(data.message.startsWith('No pude') ? data.message : 'No pude crear el audio. Recarga la página y reintenta.', true);
    refresh();
  }
}

function create() {
  if (busy) return;
  audio.pause();
  sample.pause();
  busy = true;
  $('create').textContent = 'Partiendo';
  $('create').disabled = true;
  if (!worker) {
    worker = new Worker('worker.js');
    worker.onmessage = onMessage;
    worker.onerror = () => { worker = null; onMessage({ data: { type: 'error', message: '' } }); };
  }
  worker.postMessage({ voice: voice.id, sentences: splitSentences($('text').value), speed: Number($('speed').value), pause: Number($('pause').value) });
}

function toWav(samples, rate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const ascii = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  ascii(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
  return new Blob([view], { type: 'audio/wav' });
}

const fileName = (text) => (text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[A-Za-z0-9]+/g) || ['audio']).slice(0, 5).join('_').toLowerCase() + '.wav';

function showClip({ samples, rate, lines }) {
  if (clip) URL.revokeObjectURL(clip.url);
  const blob = toWav(samples, rate);
  clip = { url: URL.createObjectURL(blob), lines, samples, duration: samples.length / rate, file: new File([blob], fileName(lines[0].text), { type: 'audio/wav' }) };
  audio.src = clip.url;
  $('result').hidden = false;
  $('seconds').textContent = decimal(clip.duration);
  $('wave').setAttribute('aria-valuemax', clip.duration.toFixed(1));
  $('lines').replaceChildren(...lines.map((line) => {
    const time = Object.assign(document.createElement('span'), { className: 'mono', textContent: decimal(line.start) + ' s' });
    const button = Object.assign(document.createElement('button'), { type: 'button' });
    button.append(time, line.text);
    button.onclick = () => { audio.currentTime = line.start; audio.play(); };
    const item = document.createElement('li');
    item.append(button);
    return item;
  }));
  $('share').hidden = !navigator.canShare?.({ files: [clip.file] });
  measure();
  audio.play().catch(() => {});
}

// ---------- player
function measure() {
  if (!clip) return;
  const canvas = $('wave'), ratio = devicePixelRatio || 1;
  canvas.width = canvas.clientWidth * ratio;
  canvas.height = 96 * ratio;
  const n = Math.floor(canvas.clientWidth / 5), step = clip.samples.length / n;
  bars = Array.from({ length: n }, (_, i) => {
    let peak = 0;
    for (let k = Math.floor(i * step); k < (i + 1) * step; k += 4) peak = Math.max(peak, Math.abs(clip.samples[k] || 0));
    return peak;
  });
  draw();
}

function draw() {
  if (!clip) return;
  const canvas = $('wave'), ctx = canvas.getContext('2d'), ratio = devicePixelRatio || 1;
  const now = audio.currentTime, played = now / clip.duration;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, canvas.clientWidth, 96);
  bars.forEach((peak, i) => {
    const h = Math.max(2, peak * 92);
    ctx.fillStyle = i / bars.length < played ? '#6b2fd6' : '#000';
    ctx.fillRect(i * 5, 48 - h / 2, 3, h);
  });
  canvas.setAttribute('aria-valuenow', now.toFixed(1));
  [...$('lines').children].forEach((item, i) => {
    const line = clip.lines[i];
    item.firstChild.classList.toggle('now', !audio.paused && now >= line.start - 0.02 && now < line.end);
  });
  if (!audio.paused) requestAnimationFrame(draw);
}

function seek(x) {
  const box = $('wave').getBoundingClientRect();
  audio.currentTime = Math.max(0, Math.min(0.999, (x - box.left) / box.width)) * clip.duration;
  draw();
}

audio.onplay = () => { sample.pause(); $('play').textContent = 'Pausar'; draw(); };
audio.onpause = audio.onended = () => { $('play').textContent = 'Escuchar'; draw(); };
audio.onseeked = draw;
$('play').onclick = () => (audio.paused ? audio.play() : audio.pause());
$('wave').onclick = (e) => seek(e.clientX);
$('wave').onkeydown = (e) => {
  const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (move) { e.preventDefault(); audio.currentTime = Math.max(0, Math.min(clip.duration, audio.currentTime + move)); }
};
$('download').onclick = () => Object.assign(document.createElement('a'), { href: clip.url, download: clip.file.name }).click();
$('share').onclick = () => navigator.share({ files: [clip.file] }).catch((e) => { if (e.name !== 'AbortError') say('No se pudo compartir. Usa Descargar WAV.', true); });

// ---------- voices
$('voices').append(...VOICES.map((v) => {
  const row = Object.assign(document.createElement('div'), { className: 'voice' });
  const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'voice', value: v.id, checked: v === voice });
  input.onchange = () => { voice = v; store.set('voice', v.id); refresh(); };
  const label = document.createElement('label');
  label.append(input, Object.assign(document.createElement('b'), { textContent: v.name }), Object.assign(document.createElement('small'), { textContent: `${v.note}, ${v.size} MB` }));
  const listen = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Muestra' });
  listen.setAttribute('aria-label', `Escuchar muestra de ${v.name}`);
  listen.onclick = () => { audio.pause(); sample.src = `voices/${v.id}.mp3`; sample.play(); };
  row.append(label, listen);
  return row;
}));

// ---------- start
for (const id of ['speed', 'pause']) {
  if (store.get(id)) $(id).value = store.get(id);
  $(id).oninput = () => { store.set(id, $(id).value); refresh(); };
}
$('text').oninput = () => { store.set('text', $('text').value); grow(); refresh(); };
$('create').onclick = create;
// A link can carry the script: loquendo/#t=...
const shared = new URLSearchParams(location.hash.slice(1)).get('t');
$('text').value = shared || store.get('text') || '';
if (shared) history.replaceState(null, '', location.pathname);
addEventListener('resize', () => { grow(); measure(); });
document.fonts?.ready.then(grow);
grow();
refresh();
