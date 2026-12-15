/**
 * Conteo diario de mensajes directos y comentarios (orgánicos y de pauta) por marca y red, con la app
 * «MarketingVH Auditoria» (permisos instagram_manage_messages, instagram_manage_comments, pages_messaging,
 * pages_read_user_content). Solo lee: nunca responde ni modifica nada.
 *
 * Resultado en la hoja Interacciones_diarias (una fila por fecha + marca + red; si se vuelve a contar, se actualiza).
 * Se programa una vez con instalarConteoInteracciones() (todos los días a las 8:00, cuenta el día anterior).
 */

const COLUMNAS_INTERACCIONES = ['id', 'fecha', 'marca', 'red', 'conversaciones', 'mensajes_recibidos',
  'comentarios', 'comentarios_sin_respuesta', 'detalle', 'actualizado'];

function esquemaInteracciones_() {
  if (!ESQUEMA.Interacciones_diarias) ESQUEMA.Interacciones_diarias = COLUMNAS_INTERACCIONES;
}

/** Fecha de Graph (2026-12-14T15:00:00+0000) → día en Lima (yyyy-MM-dd). */
function diaLimaMeta_(s) {
  if (!s) return '';
  const iso = String(s).replace(/([+-]\d\d)(\d\d)$/, '$1:$2');
  const d = new Date(iso);
  return isNaN(d) ? '' : fmt_(d, 'yyyy-MM-dd');
}

/** Conversaciones con mensajes recibidos ese día (Messenger o Instagram, vía la página). */
function contarConversaciones_(pageId, plataforma, fecha, idsPropios) {
  const tk = tokenPagina_(pageId);
  if (!tk) throw new Error('Sin token de la página (ejecuta conectarMeta).');
  // Vienen de la más reciente a la más antigua: se deja de paginar al llegar a conversaciones anteriores al día.
  let conversaciones = 0, mensajes = 0, paginas = 0;
  let j = metaGet_(pageId + '/conversations', {
    platform: plataforma, fields: 'updated_time,messages.limit(10){created_time,from}', limit: 10
  }, tk);
  while (j) {
    let antiguas = false;
    (j.data || []).forEach(c => {
      if (diaLimaMeta_(c.updated_time) < fecha) { antiguas = true; return; }
      const delDia = ((c.messages || {}).data || []).filter(m => diaLimaMeta_(m.created_time) === fecha &&
        m.from && idsPropios.indexOf(String(m.from.id)) < 0);
      if (delDia.length) { conversaciones++; mensajes += delDia.length; }
    });
    paginas++;
    if (antiguas || paginas >= 15 || !(j.paging && j.paging.next)) break;
    j = JSON.parse(UrlFetchApp.fetch(j.paging.next, { muteHttpExceptions: true }).getContentText() || '{}');
    if (j.error) break;
  }
  return { conversaciones: conversaciones, mensajes: mensajes };
}

/** Comentarios de terceros escritos ese día en las últimas publicaciones de Instagram, y cuántos no tienen respuesta de la marca. */
function contarComentariosIG_(igId, fecha) {
  const media = metaTodos_(igId + '/media', {
    fields: 'id,comments_count,comments.limit(50){timestamp,from,replies.limit(10){from}}', limit: 15
  }, null, 15);
  let total = 0, sinRespuesta = 0;
  media.forEach(m => ((m.comments || {}).data || []).forEach(c => {
    const autor = c.from ? String(c.from.id) : '';
    if (autor === String(igId) || diaLimaMeta_(c.timestamp) !== fecha) return;
    total++;
    const respondido = ((c.replies || {}).data || []).some(r => r.from && String(r.from.id) === String(igId));
    if (!respondido) sinRespuesta++;
  }));
  return { comentarios: total, sin_respuesta: sinRespuesta };
}

/** Lo mismo para las publicaciones de la página de Facebook. */
function contarComentariosFB_(pageId, fecha) {
  const tk = tokenPagina_(pageId);
  if (!tk) throw new Error('Sin token de la página (ejecuta conectarMeta).');
  const posts = metaTodos_(pageId + '/published_posts', {
    fields: 'id,comments.filter(stream).limit(50){created_time,from,comments.limit(10){from}}', limit: 15
  }, tk, 15);
  let total = 0, sinRespuesta = 0;
  posts.forEach(p => ((p.comments || {}).data || []).forEach(c => {
    if (diaLimaMeta_(c.created_time) !== fecha) return;
    if (c.from && String(c.from.id) === String(pageId)) return;
    total++;
    const respondido = ((c.comments || {}).data || []).some(r => r.from && String(r.from.id) === String(pageId));
    if (!respondido) sinRespuesta++;
  }));
  return { comentarios: total, sin_respuesta: sinRespuesta };
}

/**
 * Cuenta las interacciones de un día (por defecto, ayer) para cada cuenta conectada por API.
 * Devuelve { estado, detalle } para el registro de Automatizaciones.
 */
function contarInteracciones_(fecha) {
  esquemaInteracciones_();
  fecha = fecha || sumarDias_(hoy_(), -1);
  const cuentas = leerTabla_('Redes_cuentas').filter(c => c.activo === 'SI' && c.fuente === 'api' && c.plataforma_id &&
    (c.red === 'Facebook' || c.red === 'Instagram'));
  const paginaDeMarca = {};
  cuentas.filter(c => c.red === 'Facebook').forEach(c => { paginaDeMarca[c.marca] = c.plataforma_id; });

  const filas = [], errores = [];
  cuentas.forEach(c => {
    const fila = { fecha: fecha, marca: c.marca, red: c.red, conversaciones: '', mensajes_recibidos: '',
      comentarios: '', comentarios_sin_respuesta: '', detalle: '' };
    const notas = [];
    const pagina = paginaDeMarca[c.marca];
    try {
      if (!pagina) throw new Error('sin página de Facebook conectada');
      const r = contarConversaciones_(pagina, c.red === 'Instagram' ? 'instagram' : 'messenger', fecha, [String(pagina), String(c.plataforma_id)]);
      fila.conversaciones = r.conversaciones;
      fila.mensajes_recibidos = r.mensajes;
    } catch (e) { notas.push('mensajes: ' + e.message); }
    try {
      const r = c.red === 'Instagram' ? contarComentariosIG_(c.plataforma_id, fecha) : contarComentariosFB_(c.plataforma_id, fecha);
      fila.comentarios = r.comentarios;
      fila.comentarios_sin_respuesta = r.sin_respuesta;
    } catch (e) { notas.push('comentarios: ' + e.message); }
    fila.detalle = notas.join(' · ').slice(0, 500);
    if (notas.length) errores.push(c.marca + ' ' + c.red + ' → ' + fila.detalle);
    filas.push(fila);
  });

  conLock_(() => {
    const existentes = leerTabla_('Interacciones_diarias');
    const nuevas = [];
    filas.forEach(f => {
      f.actualizado = ahora_();
      const prev = existentes.find(x => x.fecha === f.fecha && x.marca === f.marca && x.red === f.red);
      if (prev) { f.id = prev.id; f._fila = prev._fila; escribirFila_('Interacciones_diarias', f); }
      else { f.id = uuid_(); nuevas.push(f); }
    });
    agregarFilas_('Interacciones_diarias', nuevas);
    log_('sistema', 'contar_interacciones', fecha, filas.length + ' cuentas; ' + errores.length + ' con error');
  });

  const resumen = filas.map(f => f.marca + ' ' + f.red + ': ' + (f.mensajes_recibidos || 0) + ' mensajes en ' +
    (f.conversaciones || 0) + ' conversaciones, ' + (f.comentarios || 0) + ' comentarios (' +
    (f.comentarios_sin_respuesta || 0) + ' sin respuesta)').join(' | ');
  return { estado: !filas.length ? 'error' : errores.length ? 'parcial' : 'ok',
    detalle: (resumen || 'No hay cuentas conectadas por API.') + (errores.length ? ' || Errores: ' + errores.join(' | ') : '') };
}

/** Disparador diario (8:00 Lima): cuenta el día anterior y lo deja en Automatizaciones. */
function conteoInteraccionesDiario() {
  registrarCorrida_('interacciones', () => contarInteracciones_());
}

/** Ejecutar una vez desde el editor: programa el conteo diario y cuenta ayer como prueba. */
function instalarConteoInteracciones() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'conteoInteraccionesDiario')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('conteoInteraccionesDiario').timeBased().everyDays(1).atHour(8).nearMinute(0).create();
  const r = registrarCorrida_('interacciones', () => contarInteracciones_());
  console.log('Conteo diario programado (8:00). Prueba con ayer: ' + r.estado + ' · ' + r.detalle);
  return r;
}

/** Para contar un día puntual desde el editor: cambia la fecha y ejecuta. */
function contarInteraccionesDia() {
  const r = contarInteracciones_(sumarDias_(hoy_(), -1));
  console.log(r.estado + ' · ' + r.detalle);
}
