// Channel panel: calendar, stats, comments and the follow-up jobs. Everything talks to YouTube from the browser.
const ANALYTICS = 'https://youtubeanalytics.googleapis.com/v2/reports';
const DAY = 864e5;
const SOURCES = {
  SHORTS: 'Feed de Shorts', SUBSCRIBER: 'Inicio y suscripciones', RELATED_VIDEO: 'Videos sugeridos', YT_SEARCH: 'Búsqueda de YouTube',
  YT_CHANNEL: 'Página del canal', EXT_URL: 'Enlaces de afuera', NO_LINK_OTHER: 'Directo o desconocido', NOTIFICATION: 'Notificaciones',
  PLAYLIST: 'Listas', YT_PLAYLIST_PAGE: 'Página de listas', YT_OTHER_PAGE: 'Otras páginas de YouTube', END_SCREEN: 'Pantalla final',
  HASHTAGS: 'Hashtags', SOUND_PAGE: 'Página del sonido',
};

export function createPanel(ctx) {
  const { $, el, api, store, UserError, isoDay, pad, spanishDate, normalize, apiError } = ctx;
  const S = { stats: null, statsError: '', statsOff: false, threads: [], commentsError: '', loaded: false, open: null, lists: null, listNote: '', listBusy: false };
  const num = (n) => Number(n || 0).toLocaleString('es-CL');
  const count = (n, one, many) => `${num(n)} ${Number(n || 0) === 1 ? one : many}`;
  const clock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const mmss = (s) => `${Math.floor(s / 60)}:${pad(Math.round(s % 60))}`;
  const studio = (id, page = 'edit') => `https://studio.youtube.com/video/${id}/${page}`;
  const linkOut = (href, textContent, className = 'ghost') => el('a', { className, href, textContent, target: '_blank', rel: 'noopener' });
  const button = (textContent, onclick, className = 'ghost') => el('button', { type: 'button', className, textContent, onclick, disabled: ctx.isBusy() });
  const idOf = (title) => ctx.ids().get(normalize(title));
  const message = (e) => (e instanceof UserError ? e.message : 'Algo falló: ' + e.message);

  // ---------- helpers about videos
  const seconds = (v) => {
    const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(v.contentDetails?.duration || '');
    return m ? (m[1] || 0) * 86400 + (m[2] || 0) * 3600 + (m[3] || 0) * 60 + Number(m[4] || 0) : 0;
  };
  const kindOf = (v) => (seconds(v) > 180 ? 'long' : 'short');
  const kindName = { long: 'Largo', short: 'Short' };
  const isPublic = (v) => v.status.privacyStatus === 'public';
  const ago = (date) => {
    const h = (Date.now() - new Date(date)) / 36e5;
    if (h < 1) return 'hace minutos';
    if (h < 48) return `hace ${Math.floor(h)} h`;
    return `hace ${Math.floor(h / 24)} días`;
  };
  const live = () => ctx.channelVideos().filter(isPublic).sort((a, b) => new Date(b.snippet.publishedAt) - new Date(a.snippet.publishedAt));

  async function copy(text, target) {
    const before = target.textContent;
    try { await navigator.clipboard.writeText(text); target.textContent = 'Copiado'; }
    catch { target.textContent = 'No se pudo copiar'; }
    setTimeout(() => { target.textContent = before; }, 1800);
  }

  // ---------- calendar
  function entries() {
    const list = [];
    for (const v of ctx.channelVideos()) {
      const due = v.status.publishAt && new Date(v.status.publishAt);
      if (due && due > new Date()) list.push({ when: due, title: v.snippet.title, kind: kindOf(v), state: 'scheduled', video: v });
      else if (isPublic(v)) list.push({ when: new Date(v.snippet.publishedAt), title: v.snippet.title, kind: kindOf(v), state: 'live', video: v });
    }
    for (const v of ctx.queued()) {
      if (v.mode === 'schedule' && !Number.isNaN(ctx.at(v).getTime())) list.push({ when: ctx.at(v), title: v.title, kind: v.time === ctx.plan().short.time ? 'short' : 'long', state: 'queue' });
    }
    return list.sort((a, b) => a.when - b.when);
  }

  // Slots of the plan that nobody fills yet.
  function gaps(day, list) {
    return Object.entries(ctx.plan()).filter(([kind, rule]) => rule.days.includes(day.getDay())
      && new Date(`${isoDay(day)}T${rule.time}:00`) > new Date() && !list.some((e) => e.kind === kind)).map(([kind]) => kind);
  }

  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

  function renderCalendar() {
    const all = entries(), today = new Date(`${isoDay(new Date())}T00:00:00`), byDay = new Map();
    for (const e of all) byDay.set(isoDay(e.when), [...(byDay.get(isoDay(e.when)) || []), e]);
    const start = addDays(today, -((today.getDay() + 6) % 7));
    if (!S.loaded) {
      $('calHead').textContent = 'Calendario';
      $('calSub').textContent = 'Inicia sesión para ver lo programado y los días vacíos.';
      $('calendar').replaceChildren();
      return;
    }
    const firstGap = (kind) => { for (let i = 0; i < 60; i++) if (gaps(addDays(today, i), byDay.get(isoDay(addDays(today, i))) || []).includes(kind)) return addDays(today, i); return null; };
    const shortGap = firstGap('short'), longGap = firstGap('long');
    $('calHead').textContent = shortGap ? `Falta un short ${spanishDate(shortGap)}` : 'Shorts al día';
    $('calSub').textContent = longGap ? `El próximo video largo por llenar es ${spanishDate(longGap)}.` : 'Los videos largos también están cubiertos.';
    const cells = [];
    for (let i = 0; i < 28; i++) {
      const day = addDays(start, i), list = byDay.get(isoDay(day)) || [], holes = day < today ? [] : gaps(day, list);
      const cell = el('li', { className: 'day-cell' });
      cell.classList.toggle('past', day < today);
      cell.classList.toggle('today', +day === +today);
      cell.classList.toggle('empty', !list.length && !holes.length);
      cell.append(el('div', { className: 'day-name' }, el('b', { textContent: day.getDate() }),
        el('span', { textContent: day.toLocaleDateString('es-CL', { weekday: 'short' }) + (day.getDate() === 1 || i === 0 ? ` ${day.toLocaleDateString('es-CL', { month: 'short' })}` : '') })));
      const stack = el('div', { className: 'day-items' });
      for (const e of list) {
        const clash = list.some((o) => o !== e && o.state !== 'live' && Math.abs(o.when - e.when) < 60e3);
        const label = `${clock(e.when)} ${kindName[e.kind]}${clash ? ', choca con otro' : e.state === 'queue' ? ', por subir' : ''}`;
        const node = e.state === 'scheduled' ? el('button', { type: 'button', onclick: () => { S.open = S.open === e.video.id ? null : e.video.id; S.moveNote = ''; renderCalendar(); $('move')?.querySelector('input')?.focus(); } }) : el('div');
        node.className = `event ${e.kind} ${e.state}${clash ? ' clash' : ''}`;
        if (e.state === 'scheduled') node.setAttribute('aria-expanded', String(S.open === e.video.id));
        node.append(el('small', { textContent: label }), el('span', { textContent: e.title }));
        stack.append(node);
        if (e.video && S.open === e.video.id) stack.append(buildMove(e));
      }
      for (const kind of holes) stack.append(el('p', { className: `hole ${kind}`, textContent: `Falta ${kindName[kind].toLowerCase()}, ${ctx.plan()[kind].time}` }));
      cell.append(stack);
      cells.push(cell);
    }
    $('calendar').replaceChildren(...cells);
  }

  async function setDate(video, when) {
    const old = video.status;
    const res = await api('videos?part=status', { method: 'PUT', body: { id: video.id, status: {
      privacyStatus: 'private', publishAt: when.toISOString(), license: old.license, embeddable: old.embeddable,
      publicStatsViewable: old.publicStatsViewable, selfDeclaredMadeForKids: old.selfDeclaredMadeForKids ?? false, containsSyntheticMedia: old.containsSyntheticMedia ?? false } } });
    // Trust what YouTube stored, not what was asked for.
    if (!res.status?.publishAt) throw new UserError('YouTube no guardó la fecha. Revísalo en Studio.');
    video.status = res.status;
  }

  // New order for the scheduled shorts: one per day, from the first free day.
  function orderPlan() {
    const rule = ctx.queue().order;
    if (!rule || !S.loaded || store.get(`order:${rule.id}`) === 'done') return [];
    const waiting = (v) => v.status.publishAt && new Date(v.status.publishAt) > new Date();
    const list = rule.titles.map((t) => ctx.channelVideos().find((v) => normalize(v.snippet.title) === normalize(t))).filter((v) => v && waiting(v));
    const others = entries().filter((e) => !list.includes(e.video)), plan = [];
    let day = new Date();
    for (const video of list) {
      for (;; day = addDays(day, 1)) {
        const when = new Date(`${isoDay(day)}T${rule.time}:00`);
        if (when > Date.now() + 15 * 60e3 && !others.some((e) => e.kind === 'short' && isoDay(e.when) === isoDay(day))) { plan.push({ video, when }); break; }
      }
      day = addDays(day, 1);
    }
    return plan;
  }

  const misplaced = (plan) => plan.filter((x) => Math.abs(new Date(x.video.status.publishAt) - x.when) > 60e3);

  async function applyOrder() {
    const plan = orderPlan(), todo = misplaced(plan);
    S.orderBusy = true;
    let done = 0;
    try {
      await ctx.getToken();
      for (const x of todo) {
        S.orderNote = `Cambiando ${++done} de ${todo.length}`;
        renderJobs();
        await setDate(x.video, x.when);
      }
      S.orderNote = '';
      // Offered once: later changes by hand are respected.
      store.set(`order:${ctx.queue().order.id}`, 'done');
      ctx.say('Fechas cambiadas. Míralas en Calendario.');
    } catch (e) { S.orderNote = `${message(e).replace(/\.?$/, '.')} Aprieta de nuevo para seguir con los que faltan.`; }
    S.orderBusy = false;
    ctx.refreshSchedule();
    ctx.renderAll();
  }

  function buildMove(e) {
    const date = el('input', { type: 'date', value: isoDay(e.when) }), time = el('input', { type: 'time', value: clock(e.when) });
    const note = el('p', { className: 'status', textContent: S.moveNote || '' });
    note.setAttribute('role', 'status');
    const save = button('Guardar fecha', async () => {
      const when = new Date(`${date.value}T${time.value}:00`);
      if (!(when > Date.now() + 15 * 60e3)) { note.textContent = 'Elige una hora al menos 15 minutos más adelante.'; return; }
      const other = entries().find((o) => o.video !== e.video && o.state !== 'live' && Math.abs(o.when - when) < 60e3);
      if (other) { note.textContent = `A esa hora ya sale "${other.title}".`; return; }
      save.disabled = true;
      note.textContent = 'Guardando';
      try {
        await ctx.getToken();
        await setDate(e.video, when);
        S.open = null;
        ctx.refreshSchedule();
        renderCalendar();
      } catch (err) { note.textContent = message(err); save.disabled = false; }
    });
    return el('div', { className: 'move', id: 'move' }, el('label', {}, 'Fecha', date), el('label', {}, 'Hora', time), save, linkOut(studio(e.video.id), 'Abrir en Studio', 'link'), note);
  }

  // ---------- stats
  async function report(params) {
    const end = new Date(), start = addDays(end, -27);
    const query = new URLSearchParams({ ids: 'channel==MINE', startDate: isoDay(start), endDate: isoDay(end), ...params });
    const res = await fetch(`${ANALYTICS}?${query}`, { headers: { Authorization: `Bearer ${await ctx.getToken()}` } });
    if (!res.ok) {
      const text = await res.text();
      if (/SERVICE_DISABLED|accessNotConfigured|has not been used in project/i.test(text)) { S.statsOff = true; throw new UserError('off'); }
      if (/insufficient/i.test(text)) throw new UserError('Falta el permiso de estadísticas. Recarga la página, inicia sesión de nuevo y marca todas las casillas.');
      throw apiError(res.status, text);
    }
    const data = await res.json(), names = data.columnHeaders.map((h) => h.name);
    return (data.rows || []).map((row) => Object.fromEntries(row.map((x, i) => [names[i], x])));
  }

  async function loadStats() {
    S.statsOff = false;
    S.statsError = '';
    try {
      const videos = await report({ dimensions: 'video', metrics: 'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,shares', sort: '-views', maxResults: 50 });
      const sources = await report({ dimensions: 'insightTrafficSourceType', metrics: 'views,estimatedMinutesWatched', sort: '-views' });
      const countries = await report({ dimensions: 'country', metrics: 'views', sort: '-views', maxResults: 6 });
      const longs = [];
      for (const v of live().filter((x) => kindOf(x) === 'long').slice(0, 3)) {
        longs.push({ title: v.snippet.title, sources: await report({ dimensions: 'insightTrafficSourceType', metrics: 'views', filters: `video==${v.id}`, sort: '-views' }) });
      }
      S.stats = { byId: new Map(videos.map((v) => [v.video, v])), sources, countries, longs };
    } catch (e) { S.stats = null; if (!S.statsOff) S.statsError = message(e); }
  }

  // Remembers the last visit to show what changed since then.
  function growth() {
    let before = {};
    try { before = JSON.parse(store.get('views') || '{}'); } catch { /* start over */ }
    S.before = before;
    const now = { at: Date.now(), views: Object.fromEntries(live().map((v) => [v.id, Number(v.statistics?.viewCount || 0)])) };
    if (!before.at || now.at - before.at > 30 * 60e3) store.set('views', JSON.stringify(now));
  }

  function renderStats() {
    const list = live(), channel = ctx.channel();
    $('copyReport').hidden = !S.loaded;
    if (!S.loaded) {
      $('statsHead').textContent = 'Videos';
      $('statsSub').textContent = 'Inicia sesión para ver cómo le va a cada uno.';
      for (const id of ['statsNote', 'videoStats', 'sources']) $(id).replaceChildren();
      return;
    }
    $('statsHead').textContent = `${num(channel?.statistics?.subscriberCount)} suscriptores`;
    $('statsSub').textContent = `${num(channel?.statistics?.viewCount)} visitas en total, en ${num(channel?.statistics?.videoCount)} videos.`;
    const note = $('statsNote');
    note.replaceChildren();
    if (S.statsOff) {
      note.append(el('div', { className: 'notice' }, el('b', { textContent: 'Falta activar la retención (una sola vez)' }),
        el('p', { textContent: 'Muestra qué parte del video ve la gente y de dónde llega. Aprieta "Activar", luego el botón azul "Habilitar" en Google, espera un minuto y vuelve.' }),
        el('div', { className: 'controls' }, linkOut(`https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com?project=${(ctx.clientId() || '').split('-')[0]}`, 'Activar'),
          button('Ya la activé', async (e) => { e.currentTarget.disabled = true; await loadStats(); renderStats(); }))));
    } else if (S.statsError) note.append(el('p', { className: 'status bad', textContent: S.statsError }));
    const top = Math.max(1, ...list.slice(0, 20).map((v) => Number(v.statistics?.viewCount || 0)));
    $('videoStats').replaceChildren(...list.slice(0, 20).map((v) => {
      const views = Number(v.statistics?.viewCount || 0), s = S.stats?.byId.get(v.id), old = S.before?.views?.[v.id];
      const facts = [`${num(v.statistics?.likeCount)} me gusta`, count(v.statistics?.commentCount, 'comentario', 'comentarios')];
      if (s) facts.unshift(`retención ${Math.round(s.averageViewPercentage)} % (${mmss(s.averageViewDuration)})`);
      if (s?.subscribersGained) facts.push(`+${count(s.subscribersGained, 'suscriptor', 'suscriptores')}`);
      const row = el('li', { className: kindOf(v) }, el('div', { className: 'number' }, num(views), el('small', { textContent: old != null && views > old ? `+${num(views - old)}` : '' })),
        el('div', {}, el('b', { textContent: v.snippet.title }), el('p', { className: 'facts', textContent: `${kindName[kindOf(v)]}, ${ago(v.snippet.publishedAt)}, ${facts.join(', ')}` }),
          linkOut(studio(v.id, 'analytics/tab-reach_viewers/period-default'), 'Impresiones y clics', 'link')));
      row.style.setProperty('--share', views / top);
      return row;
    }));
    const rows = S.stats?.sources || [], total = rows.reduce((n, r) => n + r.views, 0) || 1;
    $('sources').replaceChildren(...(rows.length ? [el('h2', { textContent: 'De dónde llega la gente' }), el('p', { className: 'status', textContent: 'Últimos 28 días. YouTube entrega estos datos con uno o dos días de atraso.' }),
      el('ul', { className: 'bars' }, ...rows.slice(0, 6).map((r) => {
        const bar = el('li', {}, el('span', { textContent: SOURCES[r.insightTrafficSourceType] || r.insightTrafficSourceType }), el('b', { textContent: `${Math.round(r.views / total * 100)} %` }));
        bar.style.setProperty('--share', r.views / total);
        return bar;
      }))] : []));
  }

  // Plain text that Vicente pastes in the chat so the next videos are planned with real numbers.
  function reportText() {
    const c = ctx.channel()?.statistics || {}, out = [`INFORME DEL CANAL, ${new Date().toLocaleString('es-CL')}`, `Suscriptores ${c.subscriberCount}, visitas ${c.viewCount}, videos ${c.videoCount}`, '',
      'VIDEOS (tipo | título | publicado | visitas | me gusta | comentarios | retención % | tiempo medio | suscriptores ganados)'];
    for (const v of live().slice(0, 25)) {
      const s = S.stats?.byId.get(v.id);
      out.push([kindName[kindOf(v)], v.snippet.title, new Date(v.snippet.publishedAt).toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'short' }), v.statistics?.viewCount || 0, v.statistics?.likeCount || 0, v.statistics?.commentCount || 0,
        s ? Math.round(s.averageViewPercentage) : '-', s ? mmss(s.averageViewDuration) : '-', s?.subscribersGained ?? '-'].join(' | '));
    }
    if (S.stats) {
      const line = (rows) => rows.map((r) => `${SOURCES[r.insightTrafficSourceType] || r.insightTrafficSourceType} ${r.views}`).join(', ') || 'sin datos';
      out.push('', `ORIGEN DE LAS VISITAS, 28 días: ${line(S.stats.sources)}`, `PAÍSES: ${S.stats.countries.map((r) => `${r.country} ${r.views}`).join(', ') || 'sin datos'}`);
      for (const l of S.stats.longs) out.push(`ORIGEN DE "${l.title}": ${line(l.sources)}`);
    } else out.push('', 'Retención y origen: sin activar.');
    const next = entries().filter((e) => e.state !== 'live');
    out.push('', 'PROGRAMADOS', ...(next.length ? next.map((e) => `${isoDay(e.when)} ${clock(e.when)} | ${kindName[e.kind]} | ${e.title}${e.state === 'queue' ? ' (por subir)' : ''}`) : ['ninguno']));
    const talk = S.threads.filter((t) => Date.now() - new Date(t.when) < 30 * DAY).slice(0, 20);
    out.push('', 'COMENTARIOS RECIENTES', ...(talk.length ? talk.map((t) => `${t.answered ? 'respondido' : 'sin responder'} | ${t.video} | ${t.text.replace(/\s+/g, ' ').slice(0, 240)}`) : ['ninguno']));
    return out.join('\n');
  }

  // ---------- comments
  async function loadComments() {
    S.commentsError = '';
    try {
      const mine = ctx.channel().id;
      const data = await api(`commentThreads?part=snippet,replies&allThreadsRelatedToChannelId=${mine}&order=time&maxResults=50&textFormat=plainText`);
      const titles = new Map(ctx.channelVideos().map((v) => [v.id, v.snippet.title]));
      S.threads = data.items.map((t) => {
        const top = t.snippet.topLevelComment.snippet, by = (c) => c.snippet.authorChannelId?.value === mine;
        return { id: t.id, videoId: t.snippet.videoId, video: titles.get(t.snippet.videoId) || 'Otro video', author: top.authorDisplayName, text: top.textDisplay, when: top.publishedAt,
          own: by(t.snippet.topLevelComment), replies: (t.replies?.comments || []).map((c) => ({ mine: by(c), author: c.snippet.authorDisplayName, text: c.snippet.textDisplay })).reverse(),
          answered: (t.replies?.comments || []).some(by) };
      });
    } catch (e) { S.threads = []; S.commentsError = message(e); }
  }

  function renderComments() {
    // Old threads stay readable but are not counted as pending.
    const recent = (t) => Date.now() - new Date(t.when) < 30 * DAY;
    const people = S.threads.filter((t) => !t.own), waiting = people.filter((t) => !t.answered && recent(t));
    $('badge').textContent = waiting.length || '';
    $('comHead').textContent = !S.loaded ? 'Comentarios' : waiting.length ? `${waiting.length} sin responder` : people.length ? 'Todo respondido' : 'Sin comentarios aún';
    $('comSub').textContent = !S.loaded ? 'Inicia sesión para leerlos y responder desde aquí.' : S.commentsError || (waiting.length ? 'Responder durante las primeras horas anima a que otros escriban.' : '');
    $('comments').replaceChildren(...[...waiting, ...people.filter((t) => !waiting.includes(t))].map((t) => {
      const box = el('li', { className: t.answered ? 'answered' : '' }, el('p', { className: 'who', textContent: `${t.author}, ${ago(t.when)} en "${t.video}"` }), el('p', { className: 'said', textContent: t.text }),
        ...t.replies.map((r) => el('p', { className: 'reply', textContent: `${r.mine ? 'Tú' : r.author}: ${r.text}` })));
      if (t.answered) return box;
      const input = el('textarea', { rows: 2, placeholder: 'Escribe tu respuesta', value: t.draft || '' });
      input.setAttribute('aria-label', `Respuesta para ${t.author}`);
      input.oninput = () => { t.draft = input.value; };
      const note = el('p', { className: 'status' });
      const send = button('Responder', async () => {
        const text = input.value.trim();
        if (!text) { note.textContent = 'Escribe algo primero.'; return; }
        send.disabled = true;
        note.textContent = 'Enviando';
        try {
          await ctx.getToken();
          await api('comments?part=snippet', { method: 'POST', body: { snippet: { parentId: t.id, textOriginal: text } } });
          t.replies.push({ mine: true, text });
          t.answered = true;
          renderComments();
        } catch (e) { note.textContent = message(e); send.disabled = false; }
      });
      box.append(el('div', { className: 'answer' }, input, send), note);
      return box;
    }));
  }

  // ---------- playlists
  // One load at a time: an upload that ends early waits for the same answer.
  function loadLists() {
    S.listsLoad = readLists();
    return S.listsLoad;
  }

  async function readLists() {
    const wanted = ctx.queue().playlists || [], lists = [];
    if (!wanted.length) return;
    try {
      const mine = (await api('playlists?part=snippet&mine=true&maxResults=50')).items;
      for (const w of wanted) {
        const found = mine.find((p) => normalize(p.snippet.title) === normalize(w.title)), rule = new RegExp(w.match, 'i');
        const inside = found ? (await api(`playlistItems?part=contentDetails&maxResults=50&playlistId=${found.id}`)).items.map((i) => i.contentDetails.videoId) : [];
        lists.push({ ...w, id: found?.id, missing: ctx.channelVideos().filter((v) => rule.test(v.snippet.title) && !inside.includes(v.id)) });
      }
      S.lists = lists;
      S.listNote = '';
    } catch (e) { S.lists = null; S.listNote = message(e); }
  }

  async function addToList(list, videoId) {
    if (!list.id) {
      list.id = (await api('playlists?part=snippet,status', { method: 'POST', body: { snippet: { title: list.title, description: list.description || '', defaultLanguage: 'es-419' }, status: { privacyStatus: 'public' } } })).id;
    }
    await api('playlistItems?part=snippet', { method: 'POST', body: { snippet: { playlistId: list.id, resourceId: { kind: 'youtube#video', videoId } } } });
  }

  async function sortLists() {
    S.listBusy = true;
    S.listNote = 'Ordenando';
    renderJobs();
    try {
      await ctx.getToken();
      for (const list of S.lists) {
        for (const v of [...list.missing].sort((a, b) => new Date(a.status.publishAt || a.snippet.publishedAt) - new Date(b.status.publishAt || b.snippet.publishedAt))) {
          await addToList(list, v.id);
          list.missing = list.missing.filter((x) => x !== v);
        }
      }
      S.listNote = '';
    } catch (e) { S.listNote = message(e); }
    S.listBusy = false;
    renderJobs();
  }

  // Called by the uploader when a video finishes.
  async function fileVideo(title, videoId) {
    await (S.listsLoad || loadLists());
    if (!S.lists) throw new UserError(S.listNote || 'No se pudieron leer las listas.');
    const list = S.lists?.find((l) => new RegExp(l.match, 'i').test(title));
    if (list) { await addToList(list, videoId); list.missing = list.missing.filter((v) => v.id !== videoId); }
  }

  // ---------- jobs
  const job = (title, note, ...controls) => el('li', {}, el('div', {}, el('b', { textContent: title }), el('small', { textContent: note })), el('div', { className: 'controls' }, ...controls));

  function renderJobs() {
    const rows = [], q = ctx.queue();
    for (const c of ctx.changes()) {
      if (c.state === 'done') continue;
      const row = job(`Miniatura nueva: ${c.title}`, c.note || 'Se cambia con el botón de arriba.');
      row.dataset.state = c.state;
      row.classList.add('pictured');
      row.prepend(el('img', { src: c.thumbnail, alt: '' }));
      rows.push(row);
    }
    const shared = `shared:${q.share?.title}`;
    if (q.share && idOf(q.share.title) && store.get(shared) !== 'done') {
      const url = `https://youtu.be/${idOf(q.share.title)}`, finish = () => { store.set(shared, 'done'); renderJobs(); };
      rows.push(job(`Compartir: ${q.share.title}`, 'Mándalo por WhatsApp, historias o donde quieras.', button(navigator.share ? 'Compartir' : 'Copiar enlace', async (e) => {
        if (!navigator.share) { copy(`${q.share.text} ${url}`, e.currentTarget); setTimeout(finish, 2000); return; }
        try { await navigator.share({ title: q.share.title, text: q.share.text, url }); finish(); } catch { /* closed without sharing */ }
      })));
    }
    const plan = orderPlan(), moves = misplaced(plan).length;
    if (moves) {
      const go = button(S.orderBusy ? 'Cambiando' : `Cambiar ${moves === 1 ? '1 fecha' : `${moves} fechas`}`, applyOrder);
      go.disabled = S.orderBusy || ctx.isBusy();
      const row = job('Nuevo orden de los shorts', S.orderNote || q.order.note, go);
      row.classList.add('ordered');
      row.append(el('ol', { className: 'plan' }, ...plan.map((x) => el('li', {}, el('time', { dateTime: x.when.toISOString(), textContent: x.when.toLocaleDateString('es-CL', { weekday: 'short', day: 'numeric', month: 'short' }) }), el('span', { textContent: x.video.snippet.title.replace(/\s*#\S+/g, '') })))));
      rows.unshift(row);
    }
    const missing = (S.lists || []).reduce((n, l) => n + l.missing.length, 0);
    if (missing || S.listNote) {
      const sort = button(S.listBusy ? 'Ordenando' : 'Ordenar', sortLists);
      sort.disabled = S.listBusy || !missing || ctx.isBusy();
      rows.push(job('Listas de reproducción', S.listNote && !S.listBusy ? S.listNote : `${missing === 1 ? 'Falta 1 video' : `Faltan ${missing} videos`} en ${S.lists.map((l) => `"${l.title}"`).join(' y ')}. Hacen que al terminar uno siga el próximo.`, ...(missing ? [sort] : [])));
    }
    for (const group of [].concat(q.links || [])) {
      if (group.after && new Date(group.after) > new Date()) continue; // the long video is not public yet
      for (const title of group.shorts) {
        const id = idOf(title), key = `linked:${group.after ? `${group.to}:` : ''}${title}`;
        if (!id || store.get(key) === 'done') continue;
        const check = el('input', { type: 'checkbox', onchange: () => { store.set(key, 'done'); renderJobs(); } });
        rows.push(job(`Enlazar: ${title}`, `YouTube solo deja hacerlo en Studio, desde un computador. Baja hasta "Video relacionado" y elige "${group.to}".`, linkOut(studio(id), 'Abrir en Studio'), el('label', {}, check, 'Ya lo enlacé')));
      }
    }
    $('jobs').replaceChildren(...rows);
    $('jobsBox').hidden = !rows.length;
  }

  // ---------- old shorts: hide or delete the ones picked by hand
  const picked = new Set();
  let armed = 0, cleaning = false, cleanNote = '';
  const oldShorts = () => {
    const rule = ctx.queue().clean;
    return rule ? live().filter((v) => kindOf(v) === 'short' && new Date(v.snippet.publishedAt) < new Date(rule.before) && !new RegExp(rule.keep, 'i').test(`${v.snippet.title} ${v.snippet.description || ''}`)).reverse() : [];
  };

  async function clean(erase) {
    const list = oldShorts().filter((v) => picked.has(v.id));
    if (cleaning || !list.length) return;
    // Deleting cannot be undone, so it needs a second press on the same button.
    if (erase && Date.now() - armed > 8000) { armed = Date.now(); renderCleanTools(); setTimeout(renderCleanTools, 8100); return; }
    armed = 0; cleaning = true;
    let done = 0;
    try {
      await ctx.getToken();
      for (const v of list) {
        cleanNote = `${erase ? 'Borrando' : 'Ocultando'} ${done + 1} de ${list.length}`;
        renderClean();
        if (erase) {
          await api(`videos?id=${v.id}`, { method: 'DELETE' });
          const all = ctx.channelVideos(); all.splice(all.indexOf(v), 1);
        } else {
          const old = v.status;
          const res = await api('videos?part=status', { method: 'PUT', body: { id: v.id, status: { privacyStatus: 'private', license: old.license, embeddable: old.embeddable,
            publicStatsViewable: old.publicStatsViewable, selfDeclaredMadeForKids: old.selfDeclaredMadeForKids ?? false, containsSyntheticMedia: old.containsSyntheticMedia ?? false } } });
          v.status = { ...old, ...res.status, privacyStatus: 'private' };
        }
        picked.delete(v.id); done++;
      }
      cleanNote = `Listo: ${count(done, 'short', 'shorts')} ${erase ? (done === 1 ? 'borrado' : 'borrados') : (done === 1 ? 'oculto' : 'ocultos')}.`;
    } catch (e) { cleanNote = `${message(e).replace(/\.?$/, '.')} Se ${erase ? 'borraron' : 'ocultaron'} ${done} de ${list.length}.`; }
    cleaning = false;
    ctx.renderAll();
  }

  function renderClean() {
    const list = oldShorts();
    $('cleanBox').hidden = !list.length && !cleanNote;
    const top = $('clean').scrollTop;
    $('clean').replaceChildren(...list.map((v) => {
      const box = el('input', { type: 'checkbox', checked: picked.has(v.id), disabled: cleaning, onchange: (e) => { picked[e.target.checked ? 'add' : 'delete'](v.id); armed = 0; cleanNote = ''; renderCleanTools(); } });
      return el('li', {}, el('label', {}, box, el('img', { src: v.snippet.thumbnails?.medium?.url || '', alt: '', loading: 'lazy' }), el('span', {}, el('b', { textContent: v.snippet.title }),
        el('small', { textContent: `${count(v.statistics?.viewCount, 'vista', 'vistas')}, ${new Date(v.snippet.publishedAt).toLocaleDateString('es-CL', { day: 'numeric', month: 'long' })}` }))));
    }));
    $('clean').scrollTop = top;
    renderCleanTools();
  }

  function renderCleanTools() {
    const list = oldShorts(), n = list.filter((v) => picked.has(v.id)).length, off = cleaning || !n || ctx.isBusy();
    $('cleanTools').hidden = !list.length;
    $('cleanAll').textContent = n === list.length ? 'Desmarcar todos' : 'Marcar todos';
    $('cleanAll').disabled = $('cleanHide').disabled = cleaning;
    $('cleanHide').disabled = $('cleanErase').disabled = off;
    $('cleanHide').textContent = n ? `Ocultar ${n}` : 'Ocultar';
    $('cleanErase').textContent = armed && Date.now() - armed < 8000 ? `Toca otra vez para borrar ${n}` : n ? `Borrar ${n} para siempre` : 'Borrar para siempre';
    $('cleanNote').textContent = cleanNote;
  }
  $('cleanAll').onclick = () => { const list = oldShorts(), all = list.every((v) => picked.has(v.id)); for (const v of list) picked[all ? 'delete' : 'add'](v.id); armed = 0; renderClean(); };
  $('cleanHide').onclick = () => clean(false);
  $('cleanErase').onclick = () => clean(true);

  // ---------- tabs
  const TABS = ['subir', 'calendario', 'videos', 'comentarios', 'perfil'];
  function showTab() {
    const tab = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'subir';
    for (const t of TABS) $(`tab-${t}`).hidden = t !== tab;
    for (const a of document.querySelectorAll('.tabs a')) a.toggleAttribute('aria-current', a.hash === `#${tab}`);
    scrollTo(0, 0);
  }
  addEventListener('hashchange', showTab);
  $('copyReport').onclick = (e) => copy(reportText(), e.currentTarget);

  function render() { renderCalendar(); renderStats(); renderComments(); renderJobs(); renderClean(); }

  // Fast parts first; stats need several requests.
  async function refresh() {
    S.loaded = true;
    growth();
    render();
    await Promise.all([loadComments().then(renderComments), loadLists().then(renderJobs), loadStats().then(renderStats)]);
  }

  function reset() {
    Object.assign(S, { stats: null, statsError: '', statsOff: false, threads: [], commentsError: '', loaded: false, open: null, lists: null, listsLoad: null, listNote: '' });
    render();
  }

  showTab();
  render();
  return { reset, render, renderJobs, renderCalendar, refresh, fileVideo };
}
