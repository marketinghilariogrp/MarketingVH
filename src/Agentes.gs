/**
 * Oficina de marketing inteligente: agentes de IA, su actividad, hallazgos y el chat central.
 *
 * Los agentes son ROLES dentro de la misma infraestructura, no programas aparte:
 * - lo que se puede calcular con datos propios corre aquí, en Apps Script (auditor, analista, planificador, jefe);
 * - lo que necesita razonar o buscar en la web (radar de tendencias, ideas y guiones, resumen de WhatsApp)
 *   lo hacen rutinas programadas de Claude dentro del plan que ya pagan, que escriben en las hojas
 *   Hallazgos y Agentes_actividad del archivo de datos (conector de Google Sheets).
 * Ningún agente publica, responde a clientes, envía mensajes externos, toca campañas ni compromete presupuesto:
 * todo eso pasa por la bandeja de Aprobaciones y lo ejecuta una persona.
 */

const AGENTES_INICIALES = [
  ['jefe', 'Jefe de Marketing IA', 'Coordinador',
    'Conversa con el director en el chat, reparte encargos a los agentes según su función, consolida lo que reportan, arma el reporte ejecutivo y prioriza qué necesita decisión humana.',
    '18:15 reporte ejecutivo', 'Hojas de datos de MarketingVH, correo, Telegram (solo avisos internos)',
    'Lectura de todas las hojas; escribe actividad, notificaciones y reporte', 'Reporte enviado a tiempo; alertas sin ruido'],
  ['auditor', 'Auditor de redes', 'Auditoría',
    'Revisa historias (2:00 pm) y publicaciones (6:00 pm) contra la meta y la parrilla. Separa «no publicó» de «no verificable» y la pieza original de la distribuida.',
    '14:00 historias · 18:00 publicaciones', 'API de Meta (solo lectura), TikTok Display API, RSS de YouTube, parrillas',
    'Solo lectura de las cuentas; escribe Auditoria_items y Auditoria_resumen', 'Cumplimiento diario por marca; cuentas no verificables'],
  ['analista', 'Analista de redes y audiencias', 'Análisis',
    'Lee el alcance, vistas, guardados y compartidos de cada pieza y detecta qué formatos y temas funcionan mejor por marca.',
    '16:00 análisis', 'Insights de Instagram (solo lectura)', 'Escribe Metricas_contenido y Hallazgos',
    'Piezas destacadas por marca; tendencias de formato'],
  ['tendencias', 'Investigador de tendencias', 'Radar',
    'Busca tendencias, fechas y conversaciones relevantes para cada marca y las deja como hallazgos para revisar.',
    '08:00 radar', 'Rutina de Claude con búsqueda web', 'Escribe Hallazgos (tipo tendencia)', 'Hallazgos útiles convertidos en tareas'],
  ['creativo', 'Creativo y guionista', 'Contenido',
    'Propone ideas, ganchos y guiones a partir de los hallazgos y la parrilla. Todo queda como propuesta para aprobar.',
    '16:00 propuestas', 'Rutina de Claude', 'Escribe Hallazgos (tipo idea) y Aprobaciones', 'Propuestas aprobadas'],
  ['comunicacion', 'Supervisor de comunicación interna', 'Comunicación',
    'Resume los acuerdos y pendientes de los grupos de WhatsApp a partir de la exportación oficial del chat que el equipo deja en Drive. No lee ni envía mensajes por su cuenta.',
    'Cuando hay una exportación nueva', 'Exportación de chat de WhatsApp (oficial) en una carpeta de Drive, rutina de Claude',
    'Solo lee la carpeta de exportaciones; escribe Hallazgos (tipo acuerdo/pendiente)', 'Pendientes detectados que se volvieron tareas'],
  ['planificador', 'Planificador', 'Planificación',
    'Cada mañana arma el plan del día: entregas que vencen, publicaciones de la parrilla, eventos próximos y carga por persona.',
    '09:00 planificación', 'Tareas, Agenda, Eventos', 'Lectura; escribe actividad y notificaciones', 'Entregas a tiempo; carga pareja']
];

const TIPOS_HALLAZGO = ['tendencia', 'idea', 'insight', 'alerta', 'acuerdo', 'pendiente', 'oportunidad', 'riesgo'];
const PRIORIDADES_HALLAZGO = ['alta', 'media', 'baja'];

/** Crea los 7 agentes si no existen (lo llama setup en la migración 5). Llamar dentro de conLock_. */
function sembrarAgentes_() {
  const ya = leerTabla_('Agentes').map(a => a.id);
  agregarFilas_('Agentes', AGENTES_INICIALES.filter(a => ya.indexOf(a[0]) < 0).map((a, i) => ({
    id: a[0], nombre: a[1], rol: a[2], responsabilidades: a[3], horario: a[4], herramientas: a[5], accesos: a[6],
    indicadores: a[7], activo: 'SI', orden: String(AGENTES_INICIALES.findIndex(x => x[0] === a[0]) + 1 || i + 1)
  })));
}

/** Registra lo que hizo un agente. Llamar dentro de conLock_. */
function actividadAgente_(agenteId, titulo, detalle, marca, estado) {
  const ahora = ahora_();
  agregarFila_('Agentes_actividad', { id: uuid_(), agente_id: agenteId, inicio: ahora, fin: ahora, estado: estado || 'hecho',
    titulo: String(titulo).slice(0, 200), detalle: String(detalle || '').slice(0, 3000), marca: marca || '', enlace: '', aprobacion_id: '' });
}

/* ---------- 09:00 · Planificador ---------- */

function planificacionDiaria_(fecha) {
  const abiertas = ['pendiente', 'en_progreso', 'pausada', 'correcciones', 'revision'];
  const tareas = leerTabla_('Tareas').filter(t => abiertas.indexOf(t.estado) >= 0 && t.archivada !== 'SI');
  const nombres = mapaNombres_();
  const vencenHoy = tareas.filter(t => t.vence === fecha);
  const vencidas = tareas.filter(t => t.vence && t.vence < fecha);
  const plan = planDelDia_(fecha);
  const eventos = promoEventos_(fecha, []);
  const max = Number(config_().max_tareas_abiertas) || 8;
  const carga = {};
  tareas.forEach(t => { carga[t.usuario_id] = (carga[t.usuario_id] || 0) + 1; });
  const sobrecarga = Object.keys(carga).filter(id => carga[id] > max).map(id => (nombres[id] || '—') + ' (' + carga[id] + ')');
  const partes = [
    vencenHoy.length + ' entregas hoy' + (vencenHoy.length ? ': ' + vencenHoy.slice(0, 10).map(t => t.titulo + ' — ' + (nombres[t.usuario_id] || '?')).join('; ') : ''),
    vencidas.length ? vencidas.length + ' tareas vencidas' : '',
    Object.keys(plan).length ? 'Parrilla: ' + Object.keys(plan).map(m => m + ' ' + plan[m].length).join(', ') : 'Sin publicaciones en la parrilla hoy',
    eventos.length ? 'Eventos próximos (promoción en historias): ' + eventos.map(e => e.evento.titulo + ' ' + e.evento.fecha.slice(8) + '/' + e.evento.fecha.slice(5, 7)).join(', ') : '',
    sobrecarga.length ? 'Carga alta: ' + sobrecarga.join(', ') : ''
  ].filter(Boolean);
  conLock_(() => {
    actividadAgente_('planificador', 'Plan del día ' + fecha, partes.join('\n'), '');
    notificar_(destinosOficina_(), 'oficina', 'Plan del día', partes.join(' · '), '', 'plan:' + fecha);
    // Cada persona con entregas hoy recibe su recordatorio.
    const porPersona = {};
    vencenHoy.forEach(t => { (porPersona[t.usuario_id] = porPersona[t.usuario_id] || []).push(t.titulo); });
    if (!oficinaSoloAdmin_()) Object.keys(porPersona).forEach(id => notificar_([id], 'oficina', 'Entregas de hoy', porPersona[id].join(' · '), '', 'plan:' + fecha + ':' + id));
    if (vencidas.length) {
      alertar_('atencion', vencidas.length + ' tareas vencidas', vencidas.slice(0, 15).map(t => t.titulo + ' — ' + (nombres[t.usuario_id] || '?')).join('\n'),
        destinosOficina_(), 'vencidas:' + fecha);
    }
  });
  return { estado: 'ok', detalle: partes.join(' · ').slice(0, 1500) };
}

/* ---------- 16:00 · Analista ---------- */

/** Actualiza las métricas de las piezas de Instagram de los últimos 7 días y deja un hallazgo con lo más destacado. */
function analizarMetricas_() {
  const desde = sumarDias_(hoy_(), -7);
  const cuentas = cuentasActivas_().filter(c => c.red === 'Instagram' && c.fuente === 'api' && c.plataforma_id);
  if (!propMeta_('META_TOKEN') || !cuentas.length) return { estado: 'parcial', detalle: 'Meta no está conectado: no hay métricas que leer.' };
  const filas = [];
  const fallas = [];
  const inicio = Date.now();
  cuentas.forEach(c => {
    if (Date.now() - inicio > 4 * 60000) { fallas.push(c.marca + ': sin tiempo'); return; }
    try {
      mediaIG_(c.plataforma_id, 15).filter(m => String(m.publicado_en).slice(0, 10) >= desde).forEach(m => {
        const ins = insightsIG_(m.plataforma_id);
        filas.push({ plataforma_id: m.plataforma_id, cuenta_id: c.id, marca: c.marca, red: c.red, tipo: m.tipo, publicado_en: m.publicado_en,
          enlace: m.enlace, texto: m.texto, alcance: ins.reach || '', vistas: ins.views || '', me_gusta: m.me_gusta || '',
          comentarios: m.comentarios || '', guardados: ins.saved || '', compartidos: ins.shares || '', interacciones: ins.total_interactions || '',
          actualizado: ahora_() });
      });
    } catch (e) { fallas.push(c.marca + ': ' + e.message); }
  });
  const destacados = [];
  conLock_(() => {
    const ex = {};
    leerTabla_('Metricas_contenido').forEach(x => { ex[x.plataforma_id] = x; });
    const nuevas = [];
    filas.forEach(f => {
      if (ex[f.plataforma_id]) { const x = Object.assign(ex[f.plataforma_id], f); escribirFila_('Metricas_contenido', x); }
      else nuevas.push(Object.assign({ id: uuid_() }, f));
    });
    agregarFilas_('Metricas_contenido', nuevas);
    const porMarca = {};
    filas.forEach(f => { if (!porMarca[f.marca] || Number(f.interacciones) > Number(porMarca[f.marca].interacciones)) porMarca[f.marca] = f; });
    Object.keys(porMarca).forEach(m => {
      const f = porMarca[m];
      destacados.push(m + ': ' + f.tipo + ' del ' + String(f.publicado_en).slice(8, 10) + '/' + String(f.publicado_en).slice(5, 7) +
        ' — ' + (f.interacciones || 0) + ' interacciones, ' + (f.alcance || 0) + ' de alcance' + (f.texto ? ' («' + String(f.texto).slice(0, 60) + '»)' : ''));
    });
    if (destacados.length) {
      agregarFila_('Hallazgos', { id: uuid_(), agente_id: 'analista', fecha: hoy_(), tipo: 'insight', marca: '', plataforma: 'Instagram',
        titulo: 'Piezas con mejor respuesta de los últimos 7 días', detalle: destacados.join('\n'), fuente: 'Insights de Instagram',
        prioridad: 'baja', estado: 'nuevo', creado: ahora_(), decidido_por: '', tarea_id: '' });
    }
    actividadAgente_('analista', 'Análisis de métricas', filas.length + ' piezas actualizadas' + (destacados.length ? '\n' + destacados.join('\n') : ''), '');
  });
  return { estado: fallas.length ? 'parcial' : 'ok', detalle: filas.length + ' piezas con métricas' + (fallas.length ? ' · ' + fallas.join('; ') : '') };
}

/* ---------- Hallazgos ---------- */

function hallazgoCliente_(h, nombres, agentes) {
  return { id: h.id, agente: (agentes[h.agente_id] || {}).nombre || nombres[h.agente_id] || h.agente_id, agente_id: h.agente_id,
    fecha: h.fecha, tipo: h.tipo, marca: h.marca, plataforma: h.plataforma, titulo: h.titulo, detalle: h.detalle, fuente: h.fuente,
    prioridad: h.prioridad || 'media', estado: h.estado || 'nuevo', decidido_por: nombres[h.decidido_por] || '', tarea_id: h.tarea_id, creado: h.creado };
}

function mapaAgentes_() {
  const m = {};
  leerTabla_('Agentes').forEach(a => { m[a.id] = a; });
  return m;
}

/** Un gestor deja un hallazgo a mano (o lo pega desde una rutina). */
function crearHallazgo(token, d) {
  const u = sesion_(token);
  exigirOficina_(u);
  d = d || {};
  const titulo = texto_(d.titulo, 200);
  if (!titulo) throw new Error('Escribe el título.');
  return conLock_(() => {
    const h = { id: uuid_(), agente_id: texto_(d.agente_id, 40) || u.id, fecha: hoy_(), tipo: opcion_(d.tipo || 'idea', TIPOS_HALLAZGO, 'Tipo no válido.'),
      marca: d.marca ? opcion_(d.marca, lista_('marcas'), 'Marca no válida.') : '', plataforma: texto_(d.plataforma, 40),
      titulo: titulo, detalle: texto_(d.detalle, 3000), fuente: texto_(d.fuente, 300),
      prioridad: opcion_(d.prioridad || 'media', PRIORIDADES_HALLAZGO, 'Prioridad no válida.'), estado: 'nuevo', creado: ahora_(), decidido_por: '', tarea_id: '' };
    agregarFila_('Hallazgos', h);
    log_(u.id, 'crear_hallazgo', h.id, titulo);
    return h.id;
  });
}

/** accion: revisado | descartado | tarea (con datos de la tarea) | aprobacion (pasa a la bandeja). */
function decidirHallazgo(token, id, accion, datos) {
  const u = sesion_(token);
  exigirOficina_(u);
  let conTarea = false;
  const r = conLock_(() => {
    const h = leerTabla_('Hallazgos').find(x => x.id === id);
    if (!h) throw new Error('Hallazgo no encontrado.');
    if (accion === 'tarea') {
      const t = crearTareaInterna_(u, validarTarea_(Object.assign({ titulo: h.titulo, descripcion: h.detalle, marca: h.marca }, datos || {})), '');
      h.tarea_id = t.id;
      h.estado = 'en_tarea';
      conTarea = true;
    } else if (accion === 'aprobacion') {
      const a = crearAprobacion_(u, { tipo: 'contenido', titulo: h.titulo, detalle: h.detalle, marca: h.marca, prioridad: h.prioridad === 'alta' ? 'alta' : 'media',
        origen: 'hallazgo', origen_id: h.id });
      h.estado = 'en_aprobacion';
      h.tarea_id = h.tarea_id || '';
      log_(u.id, 'hallazgo_a_aprobacion', h.id, a.id);
    } else if (accion === 'revisado' || accion === 'descartado') {
      h.estado = accion;
    } else throw new Error('Acción no válida.');
    h.decidido_por = u.id;
    escribirFila_('Hallazgos', h);
    log_(u.id, 'decidir_hallazgo', h.id, accion);
    return true;
  });
  if (conTarea) correoTareaNueva_();
  return r;
}

/* ---------- Chat central ---------- */

/** Mensaje de una persona a un agente (o a toda la oficina). Las rutinas de Claude lo leen y responden en la misma hoja. */
function enviarMensajeOficina(token, agenteId, texto) {
  const u = sesion_(token);
  exigirOficina_(u);
  texto = texto_(texto, 2000);
  if (!texto) throw new Error('Escribe el mensaje.');
  const agentes = mapaAgentes_();
  if (agenteId && !agentes[agenteId]) throw new Error('Agente no encontrado.');
  return conLock_(() => {
    const ahora = ahora_();
    agregarFila_('Agentes_actividad', { id: uuid_(), agente_id: agenteId || 'jefe', inicio: ahora, fin: '', estado: 'mensaje',
      titulo: texto.slice(0, 200), detalle: texto, marca: '', enlace: '', aprobacion_id: '', autor: u.id });
    log_(u.id, 'mensaje_oficina', agenteId || 'jefe', texto.slice(0, 200));
    return true;
  });
}

/* ---------- Oficina virtual ---------- */

function getOficina(token) {
  const u = sesion_(token);
  exigirOficina_(u);
  return datosOficina_(u);
}

/** Datos de la oficina para un usuario que ya tiene permiso (también los usa el Jefe IA). */
function datosOficina_(u) {
  const nombres = mapaNombres_();
  const agentes = mapaAgentes_();
  const act = leerTabla_('Agentes_actividad');
  const corridas = leerTabla_('Automatizaciones');
  const hoy = hoy_();
  const ahora = fmt_(new Date(), 'HH:mm');
  const programa = programaDiario_();
  const clavesAgente = { auditor: ['auditoria_historias', 'auditoria_publicaciones'], analista: ['analisis'], planificador: ['planificacion', 'foto_parrilla'],
    jefe: ['reporte_ejecutivo'] };
  const cfg = config_();
  const horaDe = (claveHora, def) => (esHora_(cfg[claveHora] || '') ? cfg[claveHora] : def);

  const tarjetas = Object.keys(agentes).map(id => agentes[id]).filter(a => a.activo === 'SI')
    .sort((a, b) => Number(a.orden) - Number(b.orden)).map(a => {
      const propias = act.filter(x => x.agente_id === a.id && x.estado !== 'mensaje');
      const ultima = propias[propias.length - 1];
      const claves = clavesAgente[a.id] || [];
      const enCurso = corridas.some(c => claves.indexOf(c.nombre) >= 0 && c.estado === 'en_curso' && String(c.inicio).slice(0, 10) === hoy) ||
        propias.some(x => x.estado === 'en_curso');
      const fallo = corridas.filter(c => claves.indexOf(c.nombre) >= 0 && String(c.inicio).slice(0, 10) === hoy).some(c => c.estado === 'error');
      const proxima = programa.filter(p => claves.indexOf(p[0]) >= 0).map(p => horaDe(p[1], p[2])).filter(h => h > ahora).sort()[0] || '';
      return { id: a.id, nombre: a.nombre, rol: a.rol, responsabilidades: a.responsabilidades, horario: a.horario, herramientas: a.herramientas,
        accesos: a.accesos, indicadores: a.indicadores,
        estado: enCurso ? 'trabajando' : fallo ? 'con_error' : ultima && String(ultima.inicio).slice(0, 10) === hoy ? 'al_dia' : 'en_espera',
        ultima: ultima ? { titulo: ultima.titulo, detalle: ultima.detalle, cuando: ultima.inicio } : null, proxima: proxima,
        hallazgosNuevos: leerTabla_('Hallazgos').filter(h => h.agente_id === a.id && h.estado === 'nuevo').length };
    });

  const tareas = leerTabla_('Tareas').filter(t => ['pendiente', 'en_progreso', 'pausada', 'correcciones', 'revision'].indexOf(t.estado) >= 0 && t.archivada !== 'SI');
  const personas = usuarios_().filter(x => x.activo === 'SI' && x.rol !== 'admin').map(x => {
    const suyas = tareas.filter(t => t.usuario_id === x.id);
    const actual = suyas.find(t => t.estado === 'en_progreso');
    return { id: x.id, nombre: x.nombre, area: x.area, abiertas: suyas.length, actual: actual ? actual.titulo : '',
      vencidas: suyas.filter(t => t.vence && t.vence < hoy).length, revision: suyas.filter(t => t.estado === 'revision').length,
      estado: actual ? 'trabajando' : suyas.some(t => t.estado === 'pausada') ? 'en_pausa' : suyas.length ? 'con_pendientes' : 'libre' };
  });

  const feed = act.slice(-60).reverse().map(x => ({ id: x.id, agente_id: x.agente_id, agente: (agentes[x.agente_id] || {}).nombre || x.agente_id,
    cuando: x.inicio, estado: x.estado, titulo: x.titulo, detalle: x.detalle,
    autor: x.autor ? nombres[x.autor] || '' : '' }));

  const hallazgos = leerTabla_('Hallazgos').filter(h => h.estado === 'nuevo' || h.fecha >= sumarDias_(hoy, -7))
    .sort((a, b) => String(b.creado).localeCompare(String(a.creado))).slice(0, 60).map(h => hallazgoCliente_(h, nombres, agentes));

  return {
    hoy: hoy, ahora: ahora, agentes: tarjetas, personas: personas, feed: feed, hallazgos: hallazgos,
    aprobaciones: aprobacionesPara_(u).filter(a => a.estado === 'pendiente'),
    programa: programa.map(p => ({ nombre: nombreAutomatizacion_(p[0]), hora: horaDe(p[1], p[2]),
      hecha: PropertiesService.getScriptProperties().getProperty('AUTO_' + p[0]) === hoy })),
    resumenHoy: leerTabla_('Auditoria_resumen').filter(r => r.fecha === hoy && (r.auditoria === 'historias' && r.red === 'Instagram'))
      .map(r => ({ marca: r.marca, cantidad: Number(r.cantidad) || 0, meta: r.meta, estado: r.estado })),
    tiposHallazgo: TIPOS_HALLAZGO,
    buzon: (b => ({ borradores: b.borradores, esperando: b.esperando,
      ultima: b.mensajes.filter(m => m.estado === 'respondido').slice(-1).map(m => ({ texto: m.texto, respuesta: m.respuesta, respondido: m.respondido }))[0] || null }))(buzonCliente_(u))
  };
}
