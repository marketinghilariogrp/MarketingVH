/**
 * Auditoría de redes (agente 02 «Auditor de redes») y tareas programadas de la oficina de marketing.
 *
 * Horarios (hora de Lima, editables en Config): 8:00 foto de la parrilla y radar, 9:00 planificación del día,
 * 14:00 auditoría de historias, 16:00 análisis de métricas, 18:30 auditoría de publicaciones, 18:45 reporte ejecutivo.
 * Se ejecutan desde el trigger de cada minuto (revisarRecordatorios) para que salgan a la hora exacta,
 * una sola vez por día; cada corrida queda en la hoja Automatizaciones (ok, parcial o error).
 *
 * Reglas:
 * - Historias: cuentan desde las 00:00 de Lima (las de anoche que siguen activas NO cuentan para hoy).
 *   Ventana 9:00–12:00: lo subido después se marca «fuera de horario». La meta (3) se mide solo en Instagram;
 *   Facebook y TikTok son informativos. Con evento en los próximos 5 días debe haber historias de promoción.
 * - Publicaciones: solo lo que la red devuelve como publicado (lo programado no cuenta). Se separa la pieza
 *   original (Instagram) de la misma pieza distribuida en otras redes.
 * - «No verificable» (no se pudo leer) nunca se reporta como «No publicó».
 * - Los agentes solo leen y proponen: nada se publica, responde ni gasta sin aprobación humana.
 */

const TIPOS_PIEZA = ['Historia', 'Reel', 'Carrusel', 'Estática', 'Video', 'Publicación', 'Short', 'En vivo'];
const ESTADOS_AUDITORIA = {
  cumplio: 'Cumplió', no_cumplio: 'No cumplió', no_verificable: 'No verificable', manual: 'Manual (sin registro)',
  informativo: 'Informativo', sin_parrilla: 'Sin parrilla', pendiente: 'Pendiente'
};

/* ---------- Programador de tareas a hora exacta ---------- */

/** Tareas del día: [clave, clave de hora en Config, hora por defecto, función]. */
function programaDiario_() {
  return [
    ['foto_parrilla', 'hora_foto_parrilla', '08:00', () => fotoParrilla_(hoy_())],
    ['planificacion', 'hora_planificacion', '09:00', () => planificacionDiaria_(hoy_())],
    ['auditoria_historias', 'hora_auditoria_historias', '14:00', () => auditarHistorias_(hoy_())],
    ['analisis', 'hora_analisis', '16:00', () => analizarMetricas_()],
    ['auditoria_publicaciones', 'hora_auditoria_publicaciones', '18:00', () => auditarPublicaciones_(hoy_())],
    ['reporte_ejecutivo', 'hora_reporte_ejecutivo', '18:15', () => reporteEjecutivo_(hoy_())]
  ];
}

/**
 * Llamado cada minuto. Corre como máximo UNA tarea vencida por minuto (para no pasar los 6 minutos por ejecución)
 * y la marca antes de empezar para que el minuto siguiente no la repita.
 */
function tareasProgramadas_() {
  const cfg = config_();
  if (cfg.oficina_activa === 'NO') return;
  const props = PropertiesService.getScriptProperties();
  const hoy = hoy_();
  const ahora = fmt_(new Date(), 'HH:mm');
  const tarea = programaDiario_().find(([clave, claveHora, def]) => {
    const hora = esHora_(cfg[claveHora] || '') ? cfg[claveHora] : def;
    return ahora >= hora && props.getProperty('AUTO_' + clave) !== hoy;
  });
  if (!tarea) return;
  // Si se pasó más de 3 horas de su hora (p. ej. el sistema se instaló tarde), hoy ya no corre: no sería la foto ni el aviso de esa hora.
  const horaTarea = esHora_(cfg[tarea[1]] || '') ? cfg[tarea[1]] : tarea[2];
  if (minutos_(ahora) - minutos_(horaTarea) > 180) { props.setProperty('AUTO_' + tarea[0], hoy); return; }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    if (props.getProperty('AUTO_' + tarea[0]) === hoy) return;
    props.setProperty('AUTO_' + tarea[0], hoy);
  } finally { lock.releaseLock(); }
  registrarCorrida_(tarea[0], tarea[3]);
}

/**
 * Ejecuta fn y deja el registro en Automatizaciones. fn devuelve { estado: 'ok'|'parcial'|'error', detalle }.
 * Un error nunca se reporta como revisión completa.
 */
function registrarCorrida_(nombre, fn) {
  const fila = conLock_(() => agregarFila_('Automatizaciones', { id: uuid_(), nombre: nombre, inicio: ahora_(), fin: '', estado: 'en_curso', detalle: '' }));
  let r;
  try {
    r = fn() || { estado: 'ok', detalle: '' };
  } catch (e) {
    r = { estado: 'error', detalle: e.message };
  }
  conLock_(() => {
    const f = leerTabla_('Automatizaciones').find(x => x.id === fila.id);
    if (!f) return;
    f.fin = ahora_();
    f.estado = r.estado;
    f.detalle = String(r.detalle || '').slice(0, 2000);
    escribirFila_('Automatizaciones', f);
    if (r.estado === 'error') {
      alertar_('urgente', 'Falló la automatización «' + nombreAutomatizacion_(nombre) + '»', f.detalle, destinosOficina_(), 'auto-error:' + nombre);
    }
  });
  return r;
}

function nombreAutomatizacion_(clave) {
  return ({ foto_parrilla: 'Foto de la parrilla (8:00)', planificacion: 'Planificación del día', auditoria_historias: 'Auditoría de historias',
    analisis: 'Análisis de métricas', auditoria_publicaciones: 'Auditoría de publicaciones', reporte_ejecutivo: 'Reporte ejecutivo',
    radar: 'Radar de tendencias', creativo: 'Propuestas creativas', whatsapp: 'Resumen de comunicación interna' })[clave] || clave;
}

/* ---------- Destinatarios y alertas ---------- */

/** Mientras Config.oficina_solo_admin = SI, la oficina (pantallas, alertas, reportes) es solo del administrador. */
function oficinaSoloAdmin_() {
  return config_().oficina_solo_admin !== 'NO';
}

function veOficina_(u) {
  return oficinaSoloAdmin_() ? u.rol === 'admin' : esGestor_(u);
}

function exigirOficina_(u) {
  if (!veOficina_(u)) throw new Error('No tienes permiso para esta acción.');
}

/** Quiénes reciben los avisos de la oficina: solo el admin mientras esté en modo privado. */
function destinosOficina_() {
  return oficinaSoloAdmin_() ? admins_() : gestores_();
}

function gestores_() {
  return usuarios_().filter(x => x.activo === 'SI' && (x.rol === 'admin' || x.rol === 'coordinador')).map(x => x.id);
}

function admins_() {
  return usuarios_().filter(x => x.activo === 'SI' && x.rol === 'admin').map(x => x.id);
}

/** Community managers responsables de las redes (Config.responsables_redes, por nombre). */
function destinosAuditoria_() {
  return oficinaSoloAdmin_() ? admins_() : responsablesRedes_().concat(gestores_());
}

function responsablesRedes_() {
  return lista_('responsables_redes').map(n => usuarioPorNombre_(n)).filter(Boolean).map(x => x.id);
}

/**
 * Alerta por prioridad: informativa | atencion | urgente | aprobacion.
 * Todas quedan en la campana (y su correo). Las urgentes y las que requieren aprobación van además a Telegram
 * al momento; el resto se consolida en el reporte de las 18:45. Llamar dentro de conLock_.
 */
function alertar_(nivel, titulo, detalle, destinatarios, clave) {
  const pref = { informativa: '', atencion: '⚠ ', urgente: '🔴 ', aprobacion: '✋ ' }[nivel] || '';
  notificar_(destinatarios, 'oficina', pref + titulo, detalle || '', '', clave || '');
  if (nivel === 'urgente' || nivel === 'aprobacion') {
    try { enviarTelegram_(pref + titulo + (detalle ? '\n' + detalle : '')); } catch (e) { console.log('Telegram: ' + e.message); }
  }
}

/* ---------- Utilidades de fecha ---------- */

/** Segundos Unix de las 00:00 de Lima de una fecha yyyy-MM-dd. */
function unixInicioDia_(fecha) {
  return Math.floor(new Date(fecha + 'T00:00:00-05:00').getTime() / 1000);
}

function ventanaHistorias_() {
  const m = String(config_().ventana_historias || '09:00-12:00').match(/(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})/);
  return m ? { desde: m[1], hasta: m[2] } : { desde: '09:00', hasta: '12:00' };
}

function enHorario_(publicadoEn) {
  const v = ventanaHistorias_();
  const h = String(publicadoEn).slice(11, 16);
  return h >= v.desde && h <= v.hasta ? 'SI' : 'NO';
}

const normMarca_ = s => normal_(s).replace(/[^a-z0-9]/g, '');

/** Marca de Config que corresponde a un texto libre (p. ej. la empresa de un evento). */
function marcaDe_(texto) {
  const t = normMarca_(texto);
  if (!t) return '';
  return lista_('marcas').find(m => {
    const n = normMarca_(m);
    return n && (t === n || t.indexOf(n) >= 0 || n.indexOf(t) >= 0);
  }) || '';
}

/* ---------- Lectura de una cuenta ---------- */

/**
 * Lee las piezas de una cuenta. tipo: 'historias' o 'publicaciones'.
 * Devuelve { piezas: [...], estado: 'ok'|'no_verificable'|'manual', motivo }.
 */
function leerCuenta_(c, tipo, fecha) {
  try {
    if (c.red === 'Instagram' && c.fuente === 'api' && c.plataforma_id) {
      const p = tipo === 'historias' ? historiasIG_(c.plataforma_id) : mediaIG_(c.plataforma_id, 25);
      return { piezas: p, estado: 'ok' };
    }
    if (c.red === 'Instagram' && c.fuente === 'publica') {
      if (tipo === 'historias') return { piezas: [], estado: 'no_verificable', motivo: 'Cuenta sin acceso: las historias no son públicas por API' };
      return { piezas: mediaPublicaIG_(c.usuario, 25), estado: 'ok' };
    }
    if (c.red === 'Facebook' && c.fuente === 'api' && c.plataforma_id) {
      const p = tipo === 'historias' ? historiasFB_(c.plataforma_id, unixInicioDia_(fecha)) : publicacionesFB_(c.plataforma_id);
      return { piezas: p, estado: 'ok' };
    }
    if (c.red === 'TikTok' && tokenTikTok_(c.id)) {
      if (tipo === 'historias') return { piezas: [], estado: 'manual', motivo: 'TikTok no entrega historias por API' };
      return { piezas: videosTikTok_(c.id), estado: 'ok' };
    }
    if (c.red === 'YouTube' && c.plataforma_id) {
      if (tipo === 'historias') return { piezas: [], estado: 'manual', motivo: 'YouTube no tiene historias' };
      return { piezas: videosYouTube_(c.plataforma_id), estado: 'ok' };
    }
    return { piezas: [], estado: 'manual', motivo: 'Sin conexión automática: se registra a mano' };
  } catch (e) {
    return { piezas: [], estado: 'no_verificable', motivo: e.message };
  }
}

/** Guarda (sin duplicar) las piezas leídas de la API. Llamar dentro de conLock_. */
function guardarPiezas_(c, piezas, fecha) {
  const existentes = {};
  leerTabla_('Auditoria_items').forEach(x => { if (x.plataforma_id) existentes[x.red + ':' + x.plataforma_id] = x; });
  const nuevas = [];
  piezas.filter(p => String(p.publicado_en).slice(0, 10) === fecha).forEach(p => {
    const k = c.red + ':' + p.plataforma_id;
    if (existentes[k]) return;
    const it = {
      id: uuid_(), fecha: fecha, cuenta_id: c.id, marca: c.marca, red: c.red, tipo: p.tipo, plataforma_id: p.plataforma_id,
      publicado_en: p.publicado_en, enlace: p.enlace, texto: p.texto, en_horario: p.tipo === 'Historia' ? enHorario_(p.publicado_en) : '',
      promo_evento: '', agenda_id: '', pieza: '', fuente: 'api', registrado_por: 'auditor', registrado: ahora_(), estado: 'activo'
    };
    existentes[k] = it;
    nuevas.push(it);
  });
  agregarFilas_('Auditoria_items', nuevas);
  return nuevas.length;
}

/** Crea o actualiza la fila de resumen (fecha + auditoría + cuenta). Llamar dentro de conLock_. */
function guardarResumen_(fila) {
  const ex = leerTabla_('Auditoria_resumen').find(r => r.fecha === fila.fecha && r.auditoria === fila.auditoria && r.cuenta_id === fila.cuenta_id);
  fila.generado = ahora_();
  if (ex) { Object.assign(ex, fila); escribirFila_('Auditoria_resumen', ex); }
  else { fila.id = uuid_(); agregarFila_('Auditoria_resumen', fila); }
}

/** Deja en Redes_cuentas cuándo se leyó la cuenta y con qué resultado. Llamar dentro de conLock_. */
function marcarLectura_(c, r) {
  c.ultima_lectura = ahora_();
  c.estado_lectura = r.estado === 'ok' ? 'OK' : (r.estado === 'manual' ? 'Manual' : 'No verificable') + (r.motivo ? ': ' + r.motivo : '');
  const fresca = leerTabla_('Redes_cuentas').find(x => x.id === c.id);
  if (fresca) { fresca.ultima_lectura = c.ultima_lectura; fresca.estado_lectura = c.estado_lectura.slice(0, 300); escribirFila_('Redes_cuentas', fresca); }
}

/**
 * Exporta a la hoja Exportaciones todo lo publicado por una marca desde una fecha (posts, reels, carruseles).
 * Instagram propio por API, Instagram público por Business Discovery y Facebook por API. Las historias de
 * cuentas sin acceso no se pueden leer (quedan fuera). Devuelve { estado, detalle } para registrarCorrida_.
 */
function exportarPublicaciones_(marca, desde) {
  const marcas = lista_('marcas');
  if (marcas.indexOf(marca) < 0) return { estado: 'error', detalle: 'Marca no válida: ' + marca };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(desde || '')) desde = hoy_().slice(0, 8) + '01';
  const leer = (fn) => { try { return fn(100); } catch (e) { return fn(25); } };
  const filas = [];
  const notas = [];
  const exp = uuid_();
  cuentasActivas_().filter(c => c.marca === marca).forEach(c => {
    let piezas = null;
    try {
      if (c.red === 'Instagram' && c.fuente === 'api' && c.plataforma_id) piezas = leer(n => mediaIG_(c.plataforma_id, n));
      else if (c.red === 'Instagram' && c.fuente === 'publica') piezas = leer(n => mediaPublicaIG_(c.usuario, n));
      else if (c.red === 'Facebook' && c.fuente === 'api' && c.plataforma_id) piezas = publicacionesFB_(c.plataforma_id);
    } catch (e) { notas.push(c.red + ': ' + e.message); return; }
    if (!piezas) { notas.push(c.red + ': sin conexión automática'); return; }
    piezas.filter(p => p.publicado_en && p.publicado_en.slice(0, 10) >= desde).forEach(p => filas.push({
      id: uuid_(), exportacion: exp, generado: ahora_(), marca: marca, red: c.red, cuenta: c.usuario, publicado_en: p.publicado_en,
      tipo: p.tipo, enlace: p.enlace, texto: p.texto, me_gusta: p.me_gusta == null ? '' : String(p.me_gusta),
      comentarios: p.comentarios == null ? '' : String(p.comentarios) }));
  });
  filas.sort((a, b) => a.publicado_en.localeCompare(b.publicado_en));
  conLock_(() => agregarFilas_('Exportaciones', filas));
  return { estado: notas.length ? 'parcial' : 'ok',
    detalle: filas.length + ' publicaciones de ' + marca + ' desde ' + desde + ' (exportación ' + exp + ')' + (notas.length ? ' · ' + notas.join(' · ') : '') };
}

function cuentasActivas_() {
  return leerTabla_('Redes_cuentas').filter(c => c.activo === 'SI');
}

function itemsDelDia_(fecha) {
  return leerTabla_('Auditoria_items').filter(x => x.fecha === fecha && x.estado !== 'eliminado');
}

/* ---------- 14:00 · Auditoría de historias ---------- */

function auditarHistorias_(fecha) {
  const cfg = config_();
  const metaDef = Number(cfg.meta_historias) || 3;
  const cuentas = cuentasActivas_();
  const lecturas = cuentas.map(c => ({ c: c, r: leerCuenta_(c, 'historias', fecha) }));
  const ahora = ahora_();
  let fallas = 0;
  const avisos = [];
  conLock_(() => {
    lecturas.forEach(({ c, r }) => {
      if (r.estado === 'ok') guardarPiezas_(c, r.piezas, fecha);
      marcarLectura_(c, r);
    });
    const items = itemsDelDia_(fecha).filter(x => x.tipo === 'Historia');
    lecturas.forEach(({ c, r }) => {
      const propias = items.filter(x => x.cuenta_id === c.id);
      const enHorario = propias.filter(x => x.en_horario === 'SI').length;
      const meta = c.red === 'Instagram' ? Number(c.meta_historias) || metaDef : 0;
      let estado;
      if (r.estado === 'no_verificable' && !propias.length) { estado = ESTADOS_AUDITORIA.no_verificable; fallas++; }
      else if (r.estado === 'manual' && !propias.length) estado = ESTADOS_AUDITORIA.manual;
      else if (!meta) estado = ESTADOS_AUDITORIA.informativo;
      else estado = propias.length >= meta ? ESTADOS_AUDITORIA.cumplio : ESTADOS_AUDITORIA.no_cumplio;
      const obs = [propias.length + ' historias hoy', enHorario + ' entre ' + ventanaHistorias_().desde + ' y ' + ventanaHistorias_().hasta,
        propias.length - enHorario ? (propias.length - enHorario) + ' fuera de horario' : '', r.motivo || ''].filter(Boolean).join(' · ');
      guardarResumen_({ fecha: fecha, auditoria: 'historias', cuenta_id: c.id, marca: c.marca, red: c.red, cantidad: propias.length,
        meta: meta || '', estado: estado, responsable: c.responsable || '', observaciones: obs });
      if (estado === ESTADOS_AUDITORIA.no_cumplio) avisos.push(c.marca + ' (' + c.red + '): ' + propias.length + ' de ' + meta + ' historias');
      if (estado === ESTADOS_AUDITORIA.no_verificable) avisos.push(c.marca + ' (' + c.red + '): no se pudo verificar · ' + (r.motivo || ''));
    });
    // Promoción de eventos próximos
    promoEventos_(fecha, items).forEach(p => {
      guardarResumen_({ fecha: fecha, auditoria: 'promo_evento', cuenta_id: 'evento:' + p.evento.id, marca: p.marca, red: 'Instagram',
        cantidad: p.historias, meta: 1, estado: p.historias ? ESTADOS_AUDITORIA.cumplio : ESTADOS_AUDITORIA.no_cumplio, responsable: '',
        observaciones: 'Evento «' + p.evento.titulo + '» el ' + p.evento.fecha + ' (faltan ' + p.dias + ' días)' });
      if (!p.historias) avisos.push('Sin historias de promoción para «' + p.evento.titulo + '» (' + p.marca + ', ' + p.evento.fecha + ')');
    });
    if (avisos.length) {
      alertar_('atencion', 'Auditoría de historias: ' + avisos.length + ' pendiente' + (avisos.length > 1 ? 's' : ''), avisos.join('\n'),
        destinosAuditoria_(), 'aud-hist:' + fecha);
    }
    actividadAgente_('auditor', 'Auditoría de historias ' + fecha, avisos.length ? avisos.join(' · ') : 'Todas las cuentas cumplieron', '');
  });
  return { estado: fallas ? 'parcial' : 'ok', detalle: lecturas.length + ' cuentas revisadas' + (fallas ? ' · ' + fallas + ' no verificables' : '') +
    (avisos.length ? ' · ' + avisos.length + ' avisos' : '') };
}

/** Eventos dentro de los próximos N días (Config.dias_promo_evento) con su conteo de historias de promoción de hoy. */
function promoEventos_(fecha, historias) {
  const dias = Number(config_().dias_promo_evento) || 5;
  const hasta = sumarDias_(fecha, dias);
  return leerTabla_('Eventos')
    .filter(e => e.fecha >= fecha && e.fecha <= hasta && ['cancelado', 'eliminado'].indexOf(e.estado) < 0)
    .map(e => ({
      evento: e,
      marca: marcaDe_(e.empresa) || e.empresa || '—',
      dias: Math.round((new Date(e.fecha + 'T12:00:00') - new Date(fecha + 'T12:00:00')) / 864e5),
      historias: historias.filter(x => x.promo_evento === e.id).length
    }));
}

/* ---------- 08:00 · Foto de la parrilla ---------- */

/** Guarda cuántas publicaciones tenía planificadas cada marca a las 8:00 (la parrilla cambia durante el día). */
function fotoParrilla_(fecha) {
  try { sincronizarParrillas_(); } catch (e) { /* se usa lo último sincronizado */ }
  const plan = planDelDia_(fecha);
  conLock_(() => {
    Object.keys(plan).forEach(marca => {
      guardarResumen_({ fecha: fecha, auditoria: 'parrilla_8am', cuenta_id: 'marca:' + marca, marca: marca, red: '', cantidad: plan[marca].length,
        meta: '', estado: ESTADOS_AUDITORIA.informativo, responsable: '', observaciones: plan[marca].map(a => (a.hora ? a.hora + ' ' : '') + a.titulo).join(' | ').slice(0, 1500) });
    });
  });
  return { estado: 'ok', detalle: Object.keys(plan).map(m => m + ': ' + plan[m].length).join(' · ') || 'Sin publicaciones planificadas hoy' };
}

/** Publicaciones de la parrilla (versión actual) para una fecha, agrupadas por marca. */
function planDelDia_(fecha) {
  const plan = {};
  leerTabla_('Agenda').filter(a => String(a.origen).indexOf('parrilla:') === 0 && a.fecha === fecha && a.estado !== 'cancelado')
    .forEach(a => { (plan[a.marca] = plan[a.marca] || []).push(a); });
  return plan;
}

/* ---------- 18:30 · Auditoría de publicaciones ---------- */

function auditarPublicaciones_(fecha) {
  const compararParrilla = config_().comparar_parrilla === 'SI';
  const cuentas = cuentasActivas_();
  const lecturas = cuentas.map(c => ({ c: c, r: leerCuenta_(c, 'publicaciones', fecha) }));
  try { sincronizarParrillas_(); } catch (e) { /* se usa lo último sincronizado */ }
  const plan = planDelDia_(fecha);
  let fallas = 0;
  const avisos = [];
  conLock_(() => {
    lecturas.forEach(({ c, r }) => { if (r.estado === 'ok') guardarPiezas_(c, r.piezas, fecha); });
    marcarDistribuidas_(fecha);
    const items = itemsDelDia_(fecha).filter(x => x.tipo !== 'Historia');
    const marcas = Array.from(new Set(cuentas.map(c => c.marca)));
    marcas.forEach(marca => {
      const deMarca = lecturas.filter(l => l.c.marca === marca);
      deMarca.forEach(({ c, r }) => {
        marcarLectura_(c, r);
        const propias = items.filter(x => x.cuenta_id === c.id);
        const orig = propias.filter(x => x.pieza !== 'distribuida').length;
        let estado = ESTADOS_AUDITORIA.informativo;
        if (r.estado === 'no_verificable' && !propias.length) { estado = ESTADOS_AUDITORIA.no_verificable; fallas++; }
        else if (r.estado === 'manual' && !propias.length) estado = ESTADOS_AUDITORIA.manual;
        guardarResumen_({ fecha: fecha, auditoria: 'publicaciones', cuenta_id: c.id, marca: marca, red: c.red, cantidad: propias.length,
          meta: '', estado: estado, responsable: c.responsable || '',
          observaciones: [orig + ' originales', (propias.length - orig) + ' distribuidas', r.motivo || ''].filter(Boolean).join(' · ') });
        if (estado === ESTADOS_AUDITORIA.no_verificable) avisos.push(marca + ' (' + c.red + '): no se pudo verificar · ' + (r.motivo || ''));
      });
      // Resumen por marca: piezas originales contra la parrilla
      const originales = items.filter(x => x.marca === marca && x.pieza !== 'distribuida');
      const planificadas = (plan[marca] || []).length;
      const verificable = deMarca.some(l => l.r.estado === 'ok') || originales.length;
      let estado;
      if (!verificable) estado = ESTADOS_AUDITORIA.no_verificable;
      else if (!compararParrilla || !planificadas) estado = planificadas || !compararParrilla ? ESTADOS_AUDITORIA.informativo : ESTADOS_AUDITORIA.sin_parrilla;
      else estado = originales.length >= planificadas ? ESTADOS_AUDITORIA.cumplio : ESTADOS_AUDITORIA.no_cumplio;
      const titulosPlan = (plan[marca] || []).map(a => a.titulo);
      const noPlan = compararParrilla && planificadas ? Math.max(0, originales.length - planificadas) : 0;
      guardarResumen_({ fecha: fecha, auditoria: 'publicaciones_marca', cuenta_id: 'marca:' + marca, marca: marca, red: '',
        cantidad: originales.length, meta: compararParrilla && planificadas ? planificadas : '', estado: estado, responsable: '',
        observaciones: [originales.length + ' piezas originales', compararParrilla ? planificadas + ' en la parrilla' : 'sin comparar con la parrilla',
          noPlan ? noPlan + ' no planificadas (advertencia)' : '', titulosPlan.length ? 'Plan: ' + titulosPlan.join(' | ') : ''].filter(Boolean).join(' · ').slice(0, 1500) });
      if (estado === ESTADOS_AUDITORIA.no_cumplio) avisos.push(marca + ': ' + originales.length + ' de ' + planificadas + ' publicaciones de la parrilla');
    });
    if (avisos.length) {
      alertar_('atencion', 'Auditoría de publicaciones: ' + avisos.length + ' pendiente' + (avisos.length > 1 ? 's' : ''), avisos.join('\n'),
        destinosAuditoria_(), 'aud-pub:' + fecha);
    }
    actividadAgente_('auditor', 'Auditoría de publicaciones ' + fecha, avisos.length ? avisos.join(' · ') : 'Sin pendientes', '');
  });
  return { estado: fallas ? 'parcial' : 'ok', detalle: lecturas.length + ' cuentas revisadas' + (fallas ? ' · ' + fallas + ' no verificables' : '') +
    (avisos.length ? ' · ' + avisos.length + ' avisos' : '') };
}

/**
 * Original vs distribuida: la red principal es Instagram. Una pieza de otra red de la misma marca y día
 * es «distribuida» si su texto coincide con una de Instagram o se publicó hasta 90 min después.
 * Llamar dentro de conLock_.
 */
function marcarDistribuidas_(fecha) {
  const items = itemsDelDia_(fecha).filter(x => x.tipo !== 'Historia');
  const clave = t => normal_(t).replace(/[^a-z0-9]/g, '').slice(0, 40);
  const minutos = s => Number(String(s).slice(11, 13)) * 60 + Number(String(s).slice(14, 16));
  items.forEach(x => {
    let pieza = 'original';
    if (x.red !== 'Instagram') {
      const ig = items.filter(y => y.marca === x.marca && y.red === 'Instagram');
      const k = clave(x.texto);
      const igual = ig.some(y => (k.length >= 15 && clave(y.texto) === k) ||
        (x.publicado_en && y.publicado_en && Math.abs(minutos(x.publicado_en) - minutos(y.publicado_en)) <= 90));
      if (igual) pieza = 'distribuida';
    }
    if (x.pieza !== pieza && !(x.fuente === 'manual' && x.pieza)) { x.pieza = pieza; escribirFila_('Auditoria_items', x); }
  });
}

/* ---------- 18:45 · Reporte ejecutivo ---------- */

function reporteEjecutivo_(fecha) {
  const res = leerTabla_('Auditoria_resumen').filter(r => r.fecha === fecha);
  const corr = leerTabla_('Automatizaciones').filter(a => String(a.inicio).slice(0, 10) === fecha);
  const hall = leerTabla_('Hallazgos').filter(h => h.fecha === fecha || (h.estado === 'nuevo' && h.prioridad === 'alta'));
  const aprob = leerTabla_('Aprobaciones').filter(a => a.estado === 'pendiente');
  const tareas = leerTabla_('Tareas').filter(t => ['pendiente', 'en_progreso', 'pausada', 'correcciones', 'revision'].indexOf(t.estado) >= 0);
  const vencidas = tareas.filter(t => t.vence && t.vence < fecha);
  const nombres = mapaNombres_();

  const h = s => escHtml_(String(s == null ? '' : s));
  const p = 'font-family:Arial,sans-serif;font-size:14px;color:#222;margin:0 0 8px';
  const td = 'style="border-bottom:1px solid #eee;padding:4px 8px;font-size:13px"';
  const color = e => e === ESTADOS_AUDITORIA.cumplio ? '#2e7d32' : e === ESTADOS_AUDITORIA.no_cumplio ? '#c62828' : e === ESTADOS_AUDITORIA.no_verificable ? '#ef6c00' : '#555';
  const tabla = (filas, cols) => filas.length ? '<table style="border-collapse:collapse;margin:0 0 14px">' +
    '<tr>' + cols.map(c => '<th align="left" ' + td + '>' + h(c[0]) + '</th>').join('') + '</tr>' +
    filas.map(f => '<tr>' + cols.map(c => '<td ' + td + '>' + c[1](f) + '</td>').join('') + '</tr>').join('') + '</table>' : '<p style="' + p + ';color:#888">Sin datos.</p>';

  const hist = res.filter(r => r.auditoria === 'historias' && r.red === 'Instagram');
  const promo = res.filter(r => r.auditoria === 'promo_evento');
  const pub = res.filter(r => r.auditoria === 'publicaciones_marca');
  const cumpl = hist.filter(r => r.estado === ESTADOS_AUDITORIA.cumplio).length;
  const verif = hist.filter(r => r.estado !== ESTADOS_AUDITORIA.no_verificable).length;
  const fallidas = corr.filter(a => a.estado === 'error' || a.estado === 'parcial');

  const html =
    '<h2 style="font-family:Arial,sans-serif;color:#356854">Reporte ejecutivo · ' + h(fmtFechaHora_(fecha, '')) + '</h2>' +
    '<p style="' + p + '"><b>Historias (Instagram):</b> ' + cumpl + ' de ' + verif + ' cuentas verificables cumplieron la meta' +
    (hist.length - verif ? ' · ' + (hist.length - verif) + ' no verificables' : '') + '.</p>' +
    tabla(hist, [['Marca', r => h(r.marca)], ['Historias', r => h(r.cantidad + (r.meta ? ' / ' + r.meta : ''))],
      ['Estado', r => '<b style="color:' + color(r.estado) + '">' + h(r.estado) + '</b>'], ['Detalle', r => h(r.observaciones)]]) +
    (promo.length ? '<p style="' + p + '"><b>Promoción de eventos próximos</b></p>' +
      tabla(promo, [['Marca', r => h(r.marca)], ['Evento', r => h(r.observaciones)], ['Historias', r => h(r.cantidad)],
        ['Estado', r => '<b style="color:' + color(r.estado) + '">' + h(r.estado) + '</b>']]) : '') +
    '<p style="' + p + '"><b>Publicaciones del día</b> (originales; lo programado no cuenta)</p>' +
    tabla(pub, [['Marca', r => h(r.marca)], ['Publicadas', r => h(r.cantidad + (r.meta !== '' ? ' / ' + r.meta : ''))],
      ['Estado', r => '<b style="color:' + color(r.estado) + '">' + h(r.estado) + '</b>'], ['Detalle', r => h(r.observaciones)]]) +
    '<p style="' + p + '"><b>Requiere decisión:</b> ' + aprob.length + ' aprobaciones pendientes' + (aprob.length ? ': ' + aprob.slice(0, 8).map(a => h(a.titulo)).join('; ') : '') + '.</p>' +
    '<p style="' + p + '"><b>Tareas:</b> ' + tareas.length + ' abiertas · ' + vencidas.length + ' vencidas' +
    (vencidas.length ? ' (' + vencidas.slice(0, 8).map(t => h(t.titulo) + ' — ' + h(nombres[t.usuario_id] || 'sin responsable')).join('; ') + ')' : '') + '.</p>' +
    (hall.length ? '<p style="' + p + '"><b>Hallazgos de los agentes</b></p><ul style="' + p + '">' +
      hall.slice(0, 10).map(x => '<li>' + h('[' + (x.prioridad || 'media') + '] ' + x.titulo) + (x.marca ? ' · ' + h(x.marca) : '') + '</li>').join('') + '</ul>' : '') +
    '<p style="' + p + '"><b>Automatizaciones de hoy:</b> ' + corr.length + ' corridas' +
    (fallidas.length ? ' · <span style="color:#c62828">' + fallidas.map(a => h(nombreAutomatizacion_(a.nombre) + ': ' + a.estado + ' — ' + a.detalle)).join('; ') + '</span>' : ' · todas completas') + '.</p>' +
    '<p style="' + p + ';color:#888;font-size:12px">Generado por la oficina de marketing de MarketingVH. «No verificable» significa que no se pudo leer la red; no equivale a «no publicó».</p>';

  const correos = lista_('correos_reporte');
  let enviados = 0;
  if (correos.length && config_().notif_correo !== 'NO' && config_().oficina_correo === 'SI') {
    MailApp.sendEmail({ to: correos.join(','), name: 'MarketingVH', subject: 'Reporte ejecutivo de marketing · ' + fecha, htmlBody: html });
    enviados = correos.length;
  }
  const resumen = 'Historias IG: ' + cumpl + '/' + verif + ' cumplieron · Publicaciones: ' + pub.map(r => r.marca + ' ' + r.cantidad + (r.meta !== '' ? '/' + r.meta : '')).join(', ') +
    ' · ' + aprob.length + ' aprobaciones pendientes · ' + vencidas.length + ' tareas vencidas';
  conLock_(() => {
    // El reporte completo queda en la campana de MarketingVH (sin correo, salvo Config.oficina_correo = SI).
    const lineas = ['Historias (Instagram): ' + cumpl + ' de ' + verif + ' cuentas verificables cumplieron la meta.']
      .concat(hist.map(r => '• ' + r.marca + ': ' + r.cantidad + (r.meta ? '/' + r.meta : '') + ' — ' + r.estado))
      .concat(promo.length ? ['', 'Promoción de eventos:'].concat(promo.map(r => '• ' + r.marca + ': ' + r.observaciones + ' — ' + r.estado)) : [])
      .concat(['', 'Publicaciones del día:'], pub.map(r => '• ' + r.marca + ': ' + r.cantidad + (r.meta !== '' ? '/' + r.meta : '') + ' — ' + r.estado))
      .concat(['', aprob.length + ' aprobaciones pendientes · ' + tareas.length + ' tareas abiertas · ' + vencidas.length + ' vencidas'])
      .concat(hall.length ? ['', 'Hallazgos:'].concat(hall.slice(0, 8).map(x => '• ' + x.titulo)) : [])
      .concat(fallidas.length ? ['', 'Automatizaciones con problemas: ' + fallidas.map(a => nombreAutomatizacion_(a.nombre)).join(', ')] : []);
    notificar_(destinosOficina_(), 'oficina', 'Reporte ejecutivo del ' + fecha.slice(8) + '/' + fecha.slice(5, 7), lineas.join('\n'), '', 'reporte:' + fecha);
    actividadAgente_('jefe', 'Reporte ejecutivo ' + fecha, resumen, '');
  });
  try { enviarTelegram_('📊 Reporte ejecutivo ' + fecha + '\n' + resumen); } catch (e) { console.log('Telegram: ' + e.message); }
  return { estado: 'ok', detalle: (enviados ? 'Enviado a ' + enviados + ' correos · ' : 'En la campana de MarketingVH · ') + resumen };
}

/* ---------- API para la interfaz ---------- */

function getAuditoria(token, fecha) {
  const u = sesion_(token);
  exigirOficina_(u);
  fecha = esFecha_(fecha || '') ? fecha : hoy_();
  const eventos = leerTabla_('Eventos');
  return {
    fecha: fecha,
    hoy: hoy_(),
    ventana: ventanaHistorias_(),
    metaHistorias: Number(config_().meta_historias) || 3,
    compararParrilla: config_().comparar_parrilla === 'SI',
    cuentas: cuentasActivas_().map(c => ({ id: c.id, marca: c.marca, red: c.red, usuario: c.usuario, fuente: c.fuente || 'manual',
      conectada: !!(c.plataforma_id || (c.red === 'TikTok' && tokenTikTok_(c.id))), ultima_lectura: c.ultima_lectura, estado_lectura: c.estado_lectura })),
    resumen: leerTabla_('Auditoria_resumen').filter(r => r.fecha === fecha)
      .map(r => ({ auditoria: r.auditoria, cuenta_id: r.cuenta_id, marca: r.marca, red: r.red, cantidad: Number(r.cantidad) || 0,
        meta: r.meta, estado: r.estado, observaciones: r.observaciones, generado: r.generado })),
    items: itemsDelDia_(fecha).sort((a, b) => String(a.publicado_en).localeCompare(String(b.publicado_en)))
      .map(x => ({ id: x.id, cuenta_id: x.cuenta_id, marca: x.marca, red: x.red, tipo: x.tipo, publicado_en: x.publicado_en, enlace: x.enlace,
        texto: x.texto, en_horario: x.en_horario, promo_evento: x.promo_evento,
        evento: (eventos.find(e => e.id === x.promo_evento) || {}).titulo || '', pieza: x.pieza, fuente: x.fuente })),
    eventos: promoEventos_(fecha, []).map(p => ({ id: p.evento.id, titulo: p.evento.titulo, fecha: p.evento.fecha, marca: p.marca })),
    corridas: leerTabla_('Automatizaciones').slice(-40).reverse()
      .map(a => ({ nombre: nombreAutomatizacion_(a.nombre), inicio: a.inicio, fin: a.fin, estado: a.estado, detalle: a.detalle })),
    programa: programaDiario_().map(([clave, claveHora, def]) => ({ clave: clave, nombre: nombreAutomatizacion_(clave),
      hora: esHora_(config_()[claveHora] || '') ? config_()[claveHora] : def })),
    metaConectada: !!propMeta_('META_TOKEN'),
    metaVence: propMeta_('META_TOKEN_VENCE'),
    tiktokConfigurado: !!propMeta_('TIKTOK_CLIENT_KEY'),
    telegram: !!propMeta_('TELEGRAM_TOKEN') && !!config_().telegram_chat_id
  };
}

/** «Auditar ahora» desde la interfaz (gestores). cual: historias | publicaciones | reporte | parrilla | analisis. */
function auditarAhora(token, cual) {
  const u = sesion_(token);
  exigirOficina_(u);
  const fn = { historias: () => auditarHistorias_(hoy_()), publicaciones: () => auditarPublicaciones_(hoy_()),
    reporte: () => reporteEjecutivo_(hoy_()), parrilla: () => fotoParrilla_(hoy_()), analisis: () => analizarMetricas_(),
    planificacion: () => planificacionDiaria_(hoy_()) }[cual];
  if (!fn) throw new Error('Auditoría desconocida.');
  const nombre = { historias: 'auditoria_historias', publicaciones: 'auditoria_publicaciones', reporte: 'reporte_ejecutivo',
    parrilla: 'foto_parrilla', analisis: 'analisis', planificacion: 'planificacion' }[cual];
  conLock_(() => log_(u.id, 'auditar_ahora', '', cual));
  return registrarCorrida_(nombre, fn);
}

/** Registro manual (TikTok, Facebook de Vyc, o algo que la API no vio). */
function registrarPiezaManual(token, d) {
  const u = sesion_(token);
  exigirOficina_(u);
  d = d || {};
  const fecha = esFecha_(d.fecha || '') ? d.fecha : hoy_();
  const hora = esHora_(d.hora || '') ? d.hora : '';
  const tipo = opcion_(d.tipo, TIPOS_PIEZA, 'Elige el tipo de pieza.');
  const enlace = texto_(d.enlace, 300);
  if (enlace && !/^https?:\/\//i.test(enlace)) throw new Error('El enlace debe empezar con http:// o https://');
  return conLock_(() => {
    const c = leerTabla_('Redes_cuentas').find(x => x.id === d.cuenta_id && x.activo === 'SI');
    if (!c) throw new Error('Cuenta no encontrada.');
    const publicado = fecha + ' ' + (hora || '00:00') + ':00';
    const it = { id: uuid_(), fecha: fecha, cuenta_id: c.id, marca: c.marca, red: c.red, tipo: tipo, plataforma_id: '',
      publicado_en: hora ? publicado : '', enlace: enlace, texto: texto_(d.texto, 300),
      en_horario: tipo === 'Historia' && hora ? enHorario_(publicado) : '', promo_evento: texto_(d.promo_evento, 60), agenda_id: '',
      pieza: d.pieza === 'distribuida' ? 'distribuida' : (c.red === 'Instagram' ? 'original' : ''), fuente: 'manual',
      registrado_por: u.id, registrado: ahora_(), estado: 'activo' };
    agregarFila_('Auditoria_items', it);
    log_(u.id, 'pieza_manual', it.id, c.marca + ' ' + c.red + ' ' + tipo);
    return it.id;
  });
}

/** Marca (o desmarca) una historia como promoción de un evento próximo. Borrado lógico de piezas manuales. */
function editarPiezaAuditoria(token, id, cambios) {
  const u = sesion_(token);
  exigirOficina_(u);
  cambios = cambios || {};
  return conLock_(() => {
    const it = leerTabla_('Auditoria_items').find(x => x.id === id);
    if (!it) throw new Error('Pieza no encontrada.');
    if (cambios.promo_evento !== undefined) it.promo_evento = texto_(cambios.promo_evento, 60);
    if (cambios.pieza !== undefined) it.pieza = cambios.pieza === 'distribuida' ? 'distribuida' : 'original';
    if (cambios.eliminar) {
      if (it.fuente !== 'manual') throw new Error('Solo se pueden quitar las piezas registradas a mano.');
      it.estado = 'eliminado';
    }
    escribirFila_('Auditoria_items', it);
    log_(u.id, 'editar_pieza', it.id, JSON.stringify(cambios).slice(0, 200));
    return true;
  });
}

/** Responsable y meta de historias por cuenta. */
function guardarAjustesCuenta(token, d) {
  const u = sesion_(token);
  exigirOficina_(u);
  d = d || {};
  return conLock_(() => {
    const c = leerTabla_('Redes_cuentas').find(x => x.id === d.id);
    if (!c) throw new Error('Cuenta no encontrada.');
    if (d.meta_historias !== undefined) {
      const m = String(d.meta_historias).trim();
      if (m && !/^\d{1,2}$/.test(m)) throw new Error('La meta debe ser un número.');
      c.meta_historias = m;
    }
    if (d.plataforma_id !== undefined && c.red === 'YouTube') c.plataforma_id = texto_(d.plataforma_id, 60);
    if (d.responsable !== undefined) c.responsable = texto_(d.responsable, 60);
    escribirFila_('Redes_cuentas', c);
    log_(u.id, 'ajustes_cuenta', c.id, JSON.stringify(d).slice(0, 200));
    return true;
  });
}

/** Indicadores (Etapa 4): cumplimiento de historias y publicaciones por marca en un rango, y contenido destacado. */
function getIndicadoresOficina(token, desde, hasta) {
  const u = sesion_(token);
  exigirOficina_(u);
  hasta = esFecha_(hasta || '') ? hasta : hoy_();
  desde = esFecha_(desde || '') ? desde : sumarDias_(hasta, -29);
  const res = leerTabla_('Auditoria_resumen').filter(r => r.fecha >= desde && r.fecha <= hasta);
  const marcas = {};
  const m = k => (marcas[k] = marcas[k] || { marca: k, diasHist: 0, diasCumple: 0, diasNoVerif: 0, historias: 0, publicaciones: 0, planificadas: 0 });
  res.forEach(r => {
    if (r.auditoria === 'historias' && r.red === 'Instagram') {
      const x = m(r.marca);
      if (r.estado === ESTADOS_AUDITORIA.no_verificable) x.diasNoVerif++;
      else { x.diasHist++; if (r.estado === ESTADOS_AUDITORIA.cumplio) x.diasCumple++; }
      x.historias += Number(r.cantidad) || 0;
    }
    if (r.auditoria === 'publicaciones_marca') {
      const x = m(r.marca);
      x.publicaciones += Number(r.cantidad) || 0;
      x.planificadas += Number(r.meta) || 0;
    }
  });
  const porSemana = {};
  res.filter(r => r.auditoria === 'historias' && r.red === 'Instagram' && r.estado !== ESTADOS_AUDITORIA.no_verificable).forEach(r => {
    const d = new Date(r.fecha + 'T12:00:00');
    const lunes = sumarDias_(r.fecha, -((d.getDay() + 6) % 7));
    const k = lunes + '|' + r.marca;
    porSemana[k] = porSemana[k] || { semana: lunes, marca: r.marca, dias: 0, cumple: 0 };
    porSemana[k].dias++;
    if (r.estado === ESTADOS_AUDITORIA.cumplio) porSemana[k].cumple++;
  });
  const metricas = leerTabla_('Metricas_contenido').filter(x => String(x.publicado_en).slice(0, 10) >= desde && String(x.publicado_en).slice(0, 10) <= hasta);
  const top = metricas.map(x => ({ marca: x.marca, red: x.red, tipo: x.tipo, fecha: String(x.publicado_en).slice(0, 10), enlace: x.enlace,
    texto: x.texto, alcance: Number(x.alcance) || 0, vistas: Number(x.vistas) || 0, interacciones: Number(x.interacciones) || 0,
    guardados: Number(x.guardados) || 0, compartidos: Number(x.compartidos) || 0 }))
    .sort((a, b) => b.interacciones - a.interacciones).slice(0, 15);
  const porTipo = {};
  metricas.forEach(x => {
    const k = x.tipo || 'Otro';
    porTipo[k] = porTipo[k] || { tipo: k, piezas: 0, alcance: 0, interacciones: 0 };
    porTipo[k].piezas++;
    porTipo[k].alcance += Number(x.alcance) || 0;
    porTipo[k].interacciones += Number(x.interacciones) || 0;
  });
  return {
    desde: desde, hasta: hasta,
    marcas: Object.keys(marcas).sort().map(k => Object.assign(marcas[k], {
      cumplimiento: marcas[k].diasHist ? Math.round(marcas[k].diasCumple / marcas[k].diasHist * 100) : null })),
    semanas: Object.keys(porSemana).sort().map(k => Object.assign(porSemana[k], { pct: Math.round(porSemana[k].cumple / porSemana[k].dias * 100) })),
    top: top,
    porTipo: Object.keys(porTipo).map(k => porTipo[k]).sort((a, b) => b.interacciones - a.interacciones)
  };
}
