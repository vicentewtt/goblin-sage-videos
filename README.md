# Panel de Goblinsillo

Página estática (GitHub Pages). `app.js` sube videos, `panel.js` maneja calendario, estadísticas, comentarios, listas y pendientes.

Al preparar una tanda solo se edita `queue.json`:

- `videos`: `id`, `title`, `description`, `tags`, `categoryId`, `language`, `video` (o `parts` + `size` si pasa los 100 MB), `thumbnail` (largos), `preview`, `date`, `time`, `reserved` (mantiene su día aunque esté ocupado; el orden nuevo lo deja libre). Se reemplaza la lista completa en cada tanda.
- `changes`: miniaturas nuevas para videos ya publicados (`title`, `thumbnail` con `?v=N`).
- `playlists`: `title`, `description`, `match` (expresión que calza con el título).
- `share`: `title`, `text`. `links`: lista de `to`, `shorts` y `after` opcional (no avisa antes de esa fecha), pendientes de "Video relacionado".
- `order`: `id` (nuevo en cada cambio), `time`, `note`, `titles`. Ofrece reprogramar los shorts en ese orden, uno por día desde el primer día libre. Desaparece cuando ya están así.
- `profile`: propuestas para la pestaña Perfil (`banner`, `mark`, `icon`, `description`, `keywords`). Él las aplica y guarda.
- `clean`: shorts publicados antes de `before` cuyo título o descripción no calza con `keep`; él marca cuáles ocultar o borrar.
- `remove`: videos programados que se ofrece borrar (`id`, `title`, `date`, `time`). Nunca borra publicados.

`config.json` guarda el plan: shorts todos los días 19:30, largos jueves y domingo 20:00 (0 = domingo).

Al cambiar código, subir el mismo número en: `?v=` de `index.html`, import y `VERSION` de `app.js`, y `version` de `config.json`. Así la página abierta se actualiza sola. Contenido del canal: solo en español.
