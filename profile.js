// The channel's own page: banner, description, keywords, country, trailer and watermark.
// YouTube's API cannot change the avatar, the name, the handle or the links; those point to Studio.
const LIMITS = { description: 1000, keywords: 500 };
const BANNER = { w: 2560, h: 1440, min: 2048, bytes: 6 * 1024 * 1024 };
const COUNTRIES = [['', 'Sin país'], ['CL', 'Chile'], ['MX', 'México'], ['AR', 'Argentina'], ['CO', 'Colombia'], ['PE', 'Perú'], ['EC', 'Ecuador'], ['VE', 'Venezuela'], ['BO', 'Bolivia'], ['PY', 'Paraguay'], ['UY', 'Uruguay'], ['ES', 'España'], ['US', 'Estados Unidos']];

export const readKeywords = (raw = '') => (raw.match(/"[^"]*"|\S+/g) || []).map((k) => k.replace(/"/g, '').trim()).filter(Boolean);
export const writeKeywords = (list) => list.map((k) => (/\s/.test(k) ? `"${k}"` : k)).join(' ');
const splitKeywords = (text) => [...new Set(text.split(/[,\n]/).map((k) => k.replace(/"/g, '').trim()).filter(Boolean))];

export function createProfile(ctx) {
  const { $, el, api, UserError, apiError } = ctx;
  const S = { now: null, form: null, banner: null, mark: null, busy: false, note: '', bad: false, loading: false };
  const button = (textContent, onclick, className = 'ghost') => el('button', { type: 'button', className, textContent, onclick, disabled: S.busy });
  const idea = () => ctx.queue().profile || {};
  const fields = ['description', 'keywords', 'country', 'trailer'];

  function fromChannel(c) {
    const b = c.brandingSettings?.channel || {};
    return { title: b.title || c.snippet.title, avatar: c.snippet.thumbnails?.medium?.url || '', bannerUrl: c.brandingSettings?.image?.bannerExternalUrl || '',
      description: b.description || '', keywords: readKeywords(b.keywords).join(', '), country: b.country || '', trailer: b.unsubscribedTrailer || '', raw: c.brandingSettings || {} };
  }

  async function load(keep = false) {
    if (S.loading) return;
    S.loading = true;
    try {
      const c = (await api('channels?part=brandingSettings,snippet&mine=true')).items?.[0];
      if (!c) throw new UserError('No encontré el canal.');
      const typed = keep && S.form;
      S.now = fromChannel(c);
      S.form = typed || Object.fromEntries(fields.map((k) => [k, S.now[k]]));
    } catch (e) { say(e instanceof UserError ? e.message : 'No pude leer el perfil: ' + e.message, true); }
    S.loading = false;
    render();
  }

  const same = (k) => (k === 'keywords' ? splitKeywords(S.form[k]).join() === splitKeywords(S.now[k]).join() : S.form[k].trim() === S.now[k].trim());
  const changed = () => (S.now ? [...fields.filter((k) => !same(k)), ...(S.banner ? ['banner'] : []), ...(S.mark ? ['mark'] : [])] : []);
  function say(text, bad = false) { S.note = text; S.bad = bad; const n = $('profNote'); n.textContent = text; n.className = bad ? 'status bad' : 'status'; }

  // Any picture becomes the exact size YouTube asks for: it fills the frame and is trimmed evenly.
  async function toBanner(file) {
    const img = await createImageBitmap(file).catch(() => { throw new UserError('No pude abrir esa imagen. Prueba con JPG o PNG.'); });
    if (img.width < BANNER.min / 2) throw new UserError(`Esa imagen es muy chica (${img.width} px de ancho). Usa una de al menos ${BANNER.min} px.`);
    const c = el('canvas', { width: BANNER.w, height: BANNER.h }), k = Math.max(BANNER.w / img.width, BANNER.h / img.height), w = img.width * k, h = img.height * k;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, (BANNER.w - w) / 2, (BANNER.h - h) / 2, w, h);
    for (const q of [0.95, 0.88, 0.78]) { const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q)); if (blob.size < BANNER.bytes) return blob; }
    throw new UserError('Esa imagen pesa demasiado.');
  }

  function setBanner(blob, name) { if (S.banner) URL.revokeObjectURL(S.banner.url); S.banner = blob && { blob, name, url: URL.createObjectURL(blob) }; say(''); render(); }
  async function ideaBlob(path) { const r = await fetch(path); if (!r.ok) throw new UserError('No encontré esa imagen en la página.'); return r.blob(); }
  const attempt = (fn) => async () => { try { await fn(); } catch (e) { say(e instanceof UserError ? e.message : 'Algo falló: ' + e.message, true); } };

  function pick(accept, then) {
    const input = el('input', { type: 'file', accept });
    input.onchange = () => input.files[0] && attempt(() => then(input.files[0]))();
    input.click();
  }

  async function send(url, headers, body) {
    const res = await fetch(`${ctx.uploadUrl}/${url}`, { method: 'POST', headers: { Authorization: `Bearer ${await ctx.getToken()}`, ...headers }, body });
    const text = await res.text();
    if (!res.ok) throw apiError(res.status, text);
    return text ? JSON.parse(text) : null;
  }

  async function sendMark() {
    if (S.mark.remove) { await api(`watermarks/unset?channelId=${ctx.channel().id}`, { method: 'POST' }); return; }
    const edge = `goblin${Date.now()}`, info = JSON.stringify({ timing: { type: 'offsetFromStart', offsetMs: 0 }, targetChannelId: ctx.channel().id });
    const body = new Blob([`--${edge}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${info}\r\n--${edge}\r\nContent-Type: image/png\r\n\r\n`, S.mark.blob, `\r\n--${edge}--`]);
    await send(`watermarks/set?uploadType=multipart&channelId=${ctx.channel().id}`, { 'Content-Type': `multipart/related; boundary=${edge}` }, body);
  }

  async function save() {
    const list = changed();
    if (S.busy || !list.length) return;
    if (S.form.description.length > LIMITS.description) return say(`La descripción tiene ${S.form.description.length} caracteres. El máximo es ${LIMITS.description}.`, true);
    const keywords = writeKeywords(splitKeywords(S.form.keywords));
    if (keywords.length > LIMITS.keywords) return say('Son demasiadas palabras clave. Quita algunas.', true);
    S.busy = true;
    render();
    const done = [];
    try {
      await ctx.getToken();
      const image = { ...(S.now.raw.image || {}) };
      if (S.banner) {
        say('Subiendo el banner');
        image.bannerExternalUrl = (await send('channelBanners/insert?uploadType=media', { 'Content-Type': 'image/jpeg' }, S.banner.blob)).url;
      }
      if (list.some((k) => k !== 'mark')) {
        say('Guardando el perfil');
        // YouTube clears whatever is left out, so the current values always travel with the new ones.
        const { title, ...old } = S.now.raw.channel || {};
        const channel = { ...old, description: S.form.description.trim(), keywords, defaultLanguage: old.defaultLanguage || 'es' };
        for (const [k, v] of [['country', S.form.country], ['unsubscribedTrailer', S.form.trailer]]) { if (v) channel[k] = v; else delete channel[k]; }
        await api('channels?part=brandingSettings', { method: 'PUT', body: { id: ctx.channel().id, brandingSettings: { channel, ...(image.bannerExternalUrl ? { image: { bannerExternalUrl: image.bannerExternalUrl } } : {}) } } });
        done.push(...list.filter((k) => k !== 'mark'));
      }
      if (S.mark) { say('Poniendo la marca de agua'); await sendMark(); done.push('mark'); }
      S.saved = S.banner?.url || S.saved;
      S.banner = S.mark = null;
      S.busy = false;
      await load();
      say('Listo, tu perfil quedó guardado. YouTube puede tardar unos minutos en mostrarlo.');
    } catch (e) {
      S.busy = false;
      if (done.length) { S.banner = null; await load(true); }
      say(`${(e instanceof UserError ? e.message : 'Algo falló: ' + e.message).replace(/\.?$/, '.')} ${done.length ? 'El resto sí se guardó.' : 'No se cambió nada.'}`, true);
    }
    render();
  }

  // ---------- view
  function field(id, label, control, extra) { const l = el('label', { htmlFor: id, textContent: label }); control.id = id; control.disabled = S.busy; return el('div', { className: 'pf' }, el('div', { className: 'pf-head' }, l, ...(extra ? [extra] : [])), control); }
  function useIdea(k) { const v = idea()[k]; return v && v.trim() !== S.form[k].trim() ? button('Usar propuesta', () => { S.form[k] = v; render(); }, 'link') : null; }

  function preview() {
    const src = S.banner?.url || S.saved || (S.now.bannerUrl && `${S.now.bannerUrl}=w1707-fcrop64=1,00005a57ffffa5a8-k-c0xffffffff-no-nd-rj`);
    $('profBanner').style.backgroundImage = src ? `url("${src}")` : '';
    $('profBanner').classList.toggle('own', Boolean(S.banner || S.saved));
    $('profAvatar').src = S.now.avatar;
    $('profName').textContent = S.now.title;
    $('profLine').textContent = S.form.description.split('\n').find((x) => x.trim()) || 'Sin descripción';
  }

  function refreshSave() {
    const n = changed().length;
    $('profSave').disabled = S.busy || !n;
    $('profSave').textContent = S.busy ? 'Guardando' : n ? `Guardar ${n === 1 ? '1 cambio' : `${n} cambios`}` : 'Nada por guardar';
    const len = S.form.description.length, c = $('profCount');
    if (c) { c.textContent = `${len} de ${LIMITS.description}`; c.classList.toggle('error', len > LIMITS.description); }
    preview();
  }

  function render() {
    // Never redraws under the person's cursor.
    if (S.form && $('profForm').contains(document.activeElement) && /^(TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
    const on = Boolean(ctx.channel());
    $('profOff').hidden = on;
    $('profBody').hidden = !on || !S.now;
    if (!on) { S.now = S.form = null; return; }
    if (!S.now) { load(); return; }
    const type = (k) => (e) => { S.form[k] = e.target.value; refreshSave(); };
    const videos = ctx.channelVideos().filter((v) => v.status.privacyStatus === 'public');
    const trailer = [['', 'Ninguno'], ...videos.map((v) => [v.id, v.snippet.title])];
    if (S.form.trailer && !trailer.some(([id]) => id === S.form.trailer)) trailer.push([S.form.trailer, 'El que está puesto ahora']);
    const country = COUNTRIES.some(([c]) => c === S.form.country) ? COUNTRIES : [...COUNTRIES, [S.form.country, S.form.country]];
    const select = (options, k) => { const s = el('select', { onchange: type(k) }, ...options.map(([value, textContent]) => el('option', { value, textContent }))); s.value = S.form[k]; return s; };
    const art = idea();
    $('profForm').replaceChildren(
      el('div', { className: 'pf' }, el('div', { className: 'pf-head' }, el('b', { textContent: 'Banner' }), el('small', { textContent: S.banner ? `Nuevo: ${S.banner.name}` : 'El de arriba es el que se ve ahora' })),
        el('div', { className: 'controls' },
          ...(art.banner ? [button('Usar el banner del goblin', attempt(async () => setBanner(await ideaBlob(art.banner), 'el del goblin')))] : []),
          button('Elegir otra imagen', () => pick('image/*', async (f) => setBanner(await toBanner(f), f.name))),
          ...(S.banner ? [button('Deshacer', () => setBanner(null), 'link')] : []))),
      field('pfDesc', 'Descripción', el('textarea', { value: S.form.description, rows: 9, oninput: type('description') }), useIdea('description')),
      el('p', { id: 'profCount', className: 'count' }),
      field('pfKeys', 'Palabras clave, separadas por comas', el('textarea', { value: S.form.keywords, rows: 3, oninput: type('keywords') }), useIdea('keywords')),
      el('div', { className: 'pf-pair' },
        field('pfCountry', 'País', select(country, 'country')),
        field('pfTrailer', 'Video que ven los que no están suscritos', select(trailer, 'trailer'))),
      el('div', { className: 'pf mark' }, ...(S.mark?.url || art.mark ? [el('img', { src: S.mark?.url || art.mark, alt: '' })] : []),
        el('div', {}, el('b', { textContent: 'Marca de agua' }), el('small', { textContent: S.mark ? (S.mark.remove ? 'Se va a quitar al guardar' : 'Se va a poner al guardar') : 'La cabeza del goblin en la esquina de tus videos, para que se suscriban desde ahí. YouTube no deja ver si ya hay una puesta.' }),
          el('div', { className: 'controls' }, ...(S.mark ? [button('Deshacer', () => { S.mark = null; render(); }, 'link')] : [
            ...(art.mark ? [button('Poner la del goblin', attempt(async () => { S.mark = { blob: await ideaBlob(art.mark), url: art.mark }; render(); }))] : []),
            button('Quitar la que haya', () => { S.mark = { remove: true }; render(); }, 'link')])))));
    if (art.icon) { $('profIcon').src = art.icon; $('profIconSave').href = art.icon; }
    $('profStudio').href = `https://studio.youtube.com/channel/${ctx.channel().id}/editing/profile`;
    refreshSave();
  }

  $('profSave').onclick = save;
  return { render, reset() { Object.assign(S, { now: null, form: null, banner: null, mark: null, saved: null }); say(''); render(); } };
}
