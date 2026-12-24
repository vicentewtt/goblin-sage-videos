// Turns text into speech on the device: espeak-ng phonemes, then a Piper voice model.
importScripts('vendor/piper_phonemize.js', 'vendor/ort.wasm.min.js');
const BASE = new URL('.', self.location.href).href;
const CACHE = 'locutor-voices-1';
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = BASE + 'vendor/';

let configs = null;
let loaded = { name: '', session: null };

async function fetchModel(name) {
  const url = `${BASE}voices/${name}.onnx`;
  const cache = await caches.open(CACHE).catch(() => null);
  const hit = await cache?.match(url);
  if (hit) return hit.arrayBuffer();
  const res = await fetch(url);
  if (!res.ok) throw new Error('No pude descargar la voz. Revisa tu internet y reintenta.');
  const total = Number(res.headers.get('Content-Length')) || 0;
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
    postMessage({ type: 'download', done: size, total });
  }
  const blob = new Blob(parts);
  // A full disk only means the voice is downloaded again next time.
  await cache?.put(url, new Response(blob)).catch(() => {});
  return blob.arrayBuffer();
}

async function loadVoice(name) {
  configs ??= await (await fetch(BASE + 'voices/voices.json')).json();
  if (loaded.name !== name) {
    const model = await fetchModel(name);
    postMessage({ type: 'prepare' });
    await loaded.session?.release?.();
    loaded = { name: '', session: null };
    loaded = { name, session: await ort.InferenceSession.create(model, { executionProviders: ['wasm'] }) };
  }
  return configs[name];
}

async function phonemize(sentences, language) {
  const lines = [];
  const module = await createPiperPhonemize({
    print: (line) => lines.push(line),
    printErr: () => {},
    locateFile: (file) => `${BASE}vendor/${file}`,
  });
  module.callMain(['-l', language, '--input', JSON.stringify(sentences.map((text) => ({ text }))), '--espeak_data', '/espeak-ng-data']);
  return lines.map((line) => JSON.parse(line).phonemes);
}

function toIds(phonemes, map) {
  const ids = [...map['^'], ...map._];
  for (const p of phonemes) if (map[p]) ids.push(...map[p], ...map._);
  ids.push(...map.$);
  return ids;
}

// Cuts the silence the model leaves around a sentence, so pauses are exactly what was asked.
function trim(samples, rate) {
  const limit = 0.012, margin = Math.round(rate * 0.03);
  let a = 0, b = samples.length - 1;
  while (a < b && Math.abs(samples[a]) < limit) a++;
  while (b > a && Math.abs(samples[b]) < limit) b--;
  const out = samples.slice(Math.max(0, a - margin), Math.min(samples.length, b + margin));
  const fade = Math.min(Math.round(rate * 0.008), out.length >> 1);
  for (let i = 0; i < fade; i++) { out[i] *= i / fade; out[out.length - 1 - i] *= i / fade; }
  return out;
}

async function speak({ voice, sentences, speed, pause }) {
  const cfg = await loadVoice(voice);
  const phonemes = await phonemize(sentences.map((s) => s.text), cfg.language);
  const rate = cfg.sampleRate;
  // Less variation makes the reading flat and steady, like the old synthesizers.
  const noise = voice === 'roman' ? [0.4, 0.5] : [cfg.inference.noise_scale, cfg.inference.noise_w];
  const chunks = [], lines = [];
  let length = 0;
  const push = (data) => { chunks.push(data); length += data.length; };
  for (let i = 0; i < sentences.length; i++) {
    postMessage({ type: 'sentence', index: i, count: sentences.length });
    const ids = toIds(phonemes[i], cfg.phonemeIds);
    const result = await loaded.session.run({
      input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
      input_lengths: new ort.Tensor('int64', BigInt64Array.of(BigInt(ids.length)), [1]),
      scales: new ort.Tensor('float32', Float32Array.of(noise[0], cfg.inference.length_scale / speed, noise[1]), [3]),
    });
    const audio = trim(result.output.data, rate);
    lines.push({ text: sentences[i].text, start: length / rate, end: (length + audio.length) / rate });
    push(audio);
    if (i < sentences.length - 1) push(new Float32Array(Math.round(rate * pause * (sentences[i].paragraphEnd ? 1.8 : 1))));
  }
  const samples = new Float32Array(length);
  let at = 0, peak = 0;
  for (const c of chunks) { samples.set(c, at); at += c.length; }
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  if (peak > 0) for (let i = 0; i < length; i++) samples[i] *= 0.92 / peak;
  postMessage({ type: 'done', samples, rate, lines }, [samples.buffer]);
}

self.onmessage = async (e) => {
  try { await speak(e.data); } catch (err) { postMessage({ type: 'error', message: err?.message || String(err) }); }
};
