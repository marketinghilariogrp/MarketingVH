/**
 * Chat con el Jefe de Marketing IA (Claude, API de Anthropic).
 *
 * El admin conversa con el Jefe; el Jefe consulta datos de MarketingVH y reparte encargos a los agentes:
 * - auditor / analista / planificador: ejecutan sus rutinas internas (solo lectura de redes, escriben en hojas).
 * - tendencias / creativo: el Jefe pide a Claude, con el rol de ese agente, propuestas que quedan como Hallazgos para revisar.
 * - comunicacion: el encargo queda pendiente (depende de la exportación del chat que el equipo deja en Drive).
 * Ningún agente publica, responde clientes, envía mensajes externos, toca campañas ni compromete presupuesto:
 * lo que necesite eso se convierte en una solicitud en Aprobaciones (aprobar no ejecuta nada).
 *
 * Llave: Propiedades del script → ANTHROPIC_API_KEY (la configura el admin desde el editor; nunca por chat).
 * Costo: se registra por mensaje en Jefe_chat (costo_usd) y se corta al llegar a Config.ia_tope_mensual_usd.
 */

const URL_CLAUDE = 'https://api.anthropic.com/v1/messages';
const AGENTES_EJECUTAN = {
  auditar_historias: ['auditor', 'auditoria_historias', () => auditarHistorias_(hoy_())],
  auditar_publicaciones: ['auditor', 'auditoria_publicaciones', () => auditarPublicaciones_(hoy_())],
  analizar_metricas: ['analista', 'analisis', () => analizarMetricas_()],
  planificar_dia: ['planificador', 'planificacion', () => planificacionDiaria_(hoy_())],
  // Solo desde la bandeja de encargos: marca = la marca; instruccion puede traer «desde AAAA-MM-DD» (por defecto, el 1 del mes).
  exportar_publicaciones: ['auditor', 'exportar_publicaciones', enc => exportarPublicaciones_((enc || {}).marca,
    ((String((enc || {}).instruccion || '').match(/desde (\d{4}-\d{2}-\d{2})/) || [])[1]))]
};

/* ---------- Bandeja de encargos (sin costo: los escribe Claude desde el proyecto con el conector de Sheets) ---------- */

/**
 * Ejecuta un encargo pendiente por minuto. Solo acciones internas de la lista AGENTES_EJECUTAN
 * (auditar historias/publicaciones, analizar métricas, planificar el día); lo demás queda anotado
 * en la actividad del agente para que lo vea el director. Nada sale de la empresa.
 */
function procesarEncargos_() {
  if (config_().oficina_activa === 'NO') return;
  const enc = conLock_(() => {
    const e = leerTabla_('Encargos').find(x => x.estado === 'pendiente');
    if (!e) return null;
    e.estado = 'en_curso';
    escribirFila_('Encargos', e);
    return e;
  });
  if (!enc) return;
  const agente = mapaAgentes_()[enc.agente_id];
  const ej = AGENTES_EJECUTAN[enc.accion];
  let estado = 'hecho', resultado = '';
  if (!agente) { estado = 'error'; resultado = 'Agente no encontrado: ' + enc.agente_id; }
  else if (ej && ej[0] !== enc.agente_id) { estado = 'error'; resultado = 'La acción ' + enc.accion + ' corresponde al agente ' + ej[0] + '.'; }
  else if (ej) {
    const r = registrarCorrida_(ej[1], () => ej[2](enc));
    estado = r.estado === 'error' ? 'error' : 'hecho';
    resultado = String(r.detalle || r.estado);
  } else {
    resultado = 'Anotado en la actividad del agente.';
  }
  conLock_(() => {
    const e = leerTabla_('Encargos').find(x => x.id === enc.id);
    if (!e) return;
    e.estado = estado;
    e.resultado = resultado.slice(0, 2000);
    e.fin = ahora_();
    escribirFila_('Encargos', e);
    if (agente) actividadAgente_(enc.agente_id, 'Encargo del Jefe IA: ' + String(enc.instruccion || enc.accion).slice(0, 140),
      resultado.slice(0, 1500), enc.marca || '', estado === 'error' ? 'error' : 'hecho');
  });
}

/* ---------- API para la interfaz ---------- */

function getChatJefe(token) {
  const u = sesion_(token);
  exigirOficina_(u);
  const filas = leerTabla_('Jefe_chat').filter(x => x.usuario_id === u.id).slice(-60);
  return {
    mensajes: filas.map(x => ({ id: x.id, fecha: x.fecha, rol: x.rol, texto: x.texto, acciones: parsear_(x.acciones, []) })),
    configurado: !!llaveClaude_(),
    encargos: leerTabla_('Encargos').slice(-15).reverse().map(e => ({ fecha: e.fecha, agente_id: e.agente_id, instruccion: e.instruccion,
      estado: e.estado, resultado: String(e.resultado || '').slice(0, 300) })),
    uso: usoMes_()
  };
}

function enviarChatJefe(token, texto) {
  const u = sesion_(token);
  exigirOficina_(u);
  texto = texto_(texto, 4000);
  if (!texto) throw new Error('Escribe tu mensaje.');
  if (!llaveClaude_()) throw new Error('Falta conectar Claude: guarda la llave ANTHROPIC_API_KEY en Propiedades del script.');
  const uso = usoMes_();
  if (uso.tope > 0 && uso.gastado >= uso.tope) {
    throw new Error('Se llegó al tope mensual de IA ($' + uso.tope.toFixed(2) + '). Súbelo en Config (ia_tope_mensual_usd) si quieres seguir.');
  }
  const historial = leerTabla_('Jefe_chat').filter(x => x.usuario_id === u.id).slice(-16);
  conLock_(() => agregarFila_('Jefe_chat', { id: uuid_(), fecha: ahora_(), usuario_id: u.id, rol: 'usuario', texto: texto,
    acciones: '', tokens_entrada: '', tokens_salida: '', costo_usd: '' }));

  const r = conversarJefe_(u, historial, texto);
  conLock_(() => {
    agregarFila_('Jefe_chat', { id: uuid_(), fecha: ahora_(), usuario_id: u.id, rol: 'jefe', texto: r.texto,
      acciones: JSON.stringify(r.acciones), tokens_entrada: String(r.uso.entrada), tokens_salida: String(r.uso.salida),
      costo_usd: r.uso.costo.toFixed(4) });
    log_(u.id, 'chat_jefe_ia', '', texto.slice(0, 200));
  });
  return getChatJefe(token);
}

/* ---------- Conversación con herramientas ---------- */

function conversarJefe_(u, historial, texto) {
  const mensajes = [];
  historial.forEach(x => {
    const rol = x.rol === 'jefe' ? 'assistant' : 'user';
    const ult = mensajes[mensajes.length - 1];
    if (ult && ult.role === rol) ult.content += '\n\n' + x.texto;
    else mensajes.push({ role: rol, content: x.texto });
  });
  while (mensajes.length && mensajes[0].role !== 'user') mensajes.shift();
  const ult = mensajes[mensajes.length - 1];
  if (ult && ult.role === 'user') ult.content += '\n\n' + texto;
  else mensajes.push({ role: 'user', content: texto });

  const uso = { entrada: 0, salida: 0, costo: 0 };
  const acciones = [];
  const cfg = config_();
  for (let vuelta = 0; vuelta < 8; vuelta++) {
    const resp = llamarClaude_({
      model: cfg.ia_modelo || 'claude-opus-5-5',
      max_tokens: 8000,
      output_config: { effort: cfg.ia_esfuerzo || 'low' },
      system: sistemaJefe_(u),
      tools: herramientasJefe_(),
      messages: mensajes
    }, uso);
    if (resp.stop_reason === 'refusal') return { texto: 'No puedo ayudar con ese pedido. Prueba a plantearlo de otra forma.', acciones: acciones, uso: uso };
    const usos = resp.content.filter(b => b.type === 'tool_use');
    if (resp.stop_reason !== 'tool_use' || !usos.length) {
      const txt = resp.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
      return { texto: txt || 'Listo.', acciones: acciones, uso: uso };
    }
    mensajes.push({ role: 'assistant', content: resp.content });
    const resultados = usos.map(b => {
      let salida;
      let error = false;
      try {
        salida = ejecutarHerramientaJefe_(u, b.name, b.input || {}, uso, acciones);
      } catch (e) {
        salida = { error: e.message };
        error = true;
      }
      return { type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(salida).slice(0, 12000), is_error: error };
    });
    mensajes.push({ role: 'user', content: resultados });
  }
  return { texto: 'Hice varias consultas y no alcancé a cerrar la respuesta. ¿Me lo pides de nuevo, más concreto?', acciones: acciones, uso: uso };
}

function sistemaJefe_(u) {
  const agentes = Object.keys(mapaAgentes_()).map(id => mapaAgentes_()[id]).filter(a => a.activo === 'SI');
  const equipo = usuarios_().filter(x => x.activo === 'SI' && x.rol !== 'admin').map(x => x.nombre + ' (' + (x.area || x.rol) + ')');
  return [
    'Eres el Jefe de Marketing IA de la oficina de marketing de VH Holding (Lima, Perú). Hablas con ' + u.nombre +
      ', quien dirige el área (rol administrador). Respondes en español, claro y breve, como un jefe de marketing que reporta a su director.',
    'Tu trabajo: entender lo que te pide, consultar los datos reales de MarketingVH con tus herramientas y repartir encargos a los agentes ' +
      'según la función de cada uno. Antes de dar cifras o estados, consúltalos; no inventes datos. Si algo no se puede verificar, dilo.',
    'Agentes a tu cargo:\n' + agentes.filter(a => a.id !== 'jefe').map(a => '- ' + a.id + ': ' + a.nombre + ' — ' + a.responsabilidades).join('\n'),
    'Equipo humano: ' + equipo.join(', ') + '. Marcas: ' + lista_('marcas').join(', ') + '.',
    'Reglas que no se rompen: ningún agente (ni tú) publica contenido, responde clientes, envía mensajes fuera de la empresa, ' +
      'modifica campañas, compromete presupuesto ni ejecuta decisiones comerciales. Si algo requiere eso, crea una solicitud con pedir_aprobacion ' +
      'y explica que queda esperando la decisión humana. Los montos de pauta nunca se convierten entre monedas (Nexo en soles, el resto en dólares).',
    'Al terminar, resume en pocas líneas qué hiciste, a qué agente le encargaste qué y qué queda pendiente de decisión.',
    'Hoy es ' + hoy_() + ', hora de Lima ' + fmt_(new Date(), 'HH:mm') + '.'
  ].join('\n\n');
}

/** Herramientas del Jefe (función: las constantes de otros archivos pueden cargarse después). */
function herramientasJefe_() {
  return [
  { name: 'ver_oficina', description: 'Estado actual de la oficina: agentes (estado, última actividad), equipo (tareas abiertas, vencidas, tarea actual), aprobaciones pendientes, hallazgos nuevos y programa del día.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'ver_auditoria', description: 'Resumen de la auditoría de redes de una fecha (historias y publicaciones por marca y red, con su cumplimiento).',
    input_schema: { type: 'object', properties: { fecha: { type: 'string', description: 'AAAA-MM-DD. Por defecto, hoy.' } }, additionalProperties: false } },
  { name: 'ver_tareas', description: 'Tareas abiertas del equipo (título, persona, estado, vencimiento, marca). Se puede filtrar por persona o marca.',
    input_schema: { type: 'object', properties: { persona: { type: 'string' }, marca: { type: 'string' } }, additionalProperties: false } },
  { name: 'encargar_a_agente', description: 'Da un encargo a un agente. auditor, analista y planificador ejecutan su rutina (accion obligatoria). ' +
      'tendencias y creativo preparan propuestas que quedan como hallazgos para revisar. comunicacion deja el encargo pendiente hasta la próxima exportación del chat.',
    input_schema: { type: 'object', properties: {
      agente_id: { type: 'string', enum: ['auditor', 'analista', 'tendencias', 'creativo', 'comunicacion', 'planificador'] },
      instruccion: { type: 'string', description: 'Qué tiene que hacer, con el detalle necesario.' },
      accion: { type: 'string', enum: ['auditar_historias', 'auditar_publicaciones', 'analizar_metricas', 'planificar_dia', 'proponer'],
        description: 'auditor: auditar_historias | auditar_publicaciones; analista: analizar_metricas; planificador: planificar_dia; tendencias y creativo: proponer.' },
      marca: { type: 'string' } }, required: ['agente_id', 'instruccion'], additionalProperties: false } },
  { name: 'registrar_hallazgo', description: 'Anota un hallazgo propio (alerta, riesgo, oportunidad, pendiente) para que el director lo revise.',
    input_schema: { type: 'object', properties: {
      tipo: { type: 'string', enum: TIPOS_HALLAZGO }, titulo: { type: 'string' }, detalle: { type: 'string' },
      marca: { type: 'string' }, prioridad: { type: 'string', enum: PRIORIDADES_HALLAZGO } }, required: ['tipo', 'titulo'], additionalProperties: false } },
  { name: 'pedir_aprobacion', description: 'Crea una solicitud en Aprobaciones para lo que requiera decisión humana (contenido, campaña, presupuesto, estrategia, comercial). No ejecuta nada.',
    input_schema: { type: 'object', properties: {
      tipo: { type: 'string', enum: TIPOS_APROBACION }, titulo: { type: 'string' }, detalle: { type: 'string' }, marca: { type: 'string' },
      prioridad: { type: 'string', enum: ['alta', 'media', 'baja'] } }, required: ['tipo', 'titulo'], additionalProperties: false } }
  ];
}

function ejecutarHerramientaJefe_(u, nombre, d, uso, acciones) {
  if (nombre === 'ver_oficina') {
    const o = datosOficina_(u);
    return {
      agentes: o.agentes.map(a => ({ id: a.id, nombre: a.nombre, estado: a.estado, ultima: a.ultima ? a.ultima.titulo + ' (' + a.ultima.cuando + ')' : '', hallazgosNuevos: a.hallazgosNuevos })),
      equipo: o.personas.map(p => ({ nombre: p.nombre, area: p.area, estado: p.estado, actual: p.actual, abiertas: p.abiertas, vencidas: p.vencidas, enRevision: p.revision })),
      aprobacionesPendientes: o.aprobaciones.map(a => a.tipoTxt + ': ' + a.titulo),
      hallazgosNuevos: o.hallazgos.filter(h => h.estado === 'nuevo').slice(0, 15).map(h => h.titulo),
      programaHoy: o.programa, historiasHoy: o.resumenHoy
    };
  }
  if (nombre === 'ver_auditoria') {
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(d.fecha || '') ? d.fecha : hoy_();
    return { fecha: fecha, resumen: leerTabla_('Auditoria_resumen').filter(r => r.fecha === fecha)
      .map(r => ({ auditoria: r.auditoria, marca: r.marca, red: r.red, cantidad: r.cantidad, meta: r.meta, estado: r.estado, detalle: r.detalle })) };
  }
  if (nombre === 'ver_tareas') {
    const nombres = mapaNombres_();
    const p = String(d.persona || '').toLowerCase();
    return leerTabla_('Tareas').filter(t => ['pendiente', 'en_progreso', 'pausada', 'correcciones', 'revision'].indexOf(t.estado) >= 0 && t.archivada !== 'SI')
      .filter(t => !p || String(nombres[t.usuario_id] || '').toLowerCase().indexOf(p) >= 0)
      .filter(t => !d.marca || t.marca === d.marca)
      .slice(0, 60).map(t => ({ titulo: t.titulo, persona: nombres[t.usuario_id] || '', estado: t.estado, vence: t.vence, marca: t.marca, prioridad: t.prioridad }));
  }
  if (nombre === 'encargar_a_agente') return encargar_(u, d, uso, acciones);
  if (nombre === 'registrar_hallazgo') {
    const id = conLock_(() => guardarHallazgo_('jefe', d));
    acciones.push({ agente: 'jefe', texto: 'Anotó el hallazgo «' + texto_(d.titulo, 120) + '»' });
    return { ok: true, id: id };
  }
  if (nombre === 'pedir_aprobacion') {
    const a = conLock_(() => crearAprobacion_({ id: 'jefe' }, { tipo: d.tipo, titulo: d.titulo, detalle: d.detalle, marca: d.marca,
      prioridad: d.prioridad, origen: 'jefe_ia' }));
    conLock_(() => actividadAgente_('jefe', 'Pidió aprobación: ' + a.titulo, a.detalle, a.marca, 'hecho'));
    acciones.push({ agente: 'jefe', texto: 'Pidió tu aprobación: «' + a.titulo + '»' });
    return { ok: true, estado: 'pendiente de decisión humana' };
  }
  throw new Error('Herramienta desconocida: ' + nombre);
}

function encargar_(u, d, uso, acciones) {
  const agente = mapaAgentes_()[d.agente_id];
  if (!agente) throw new Error('Agente no encontrado.');
  const instruccion = texto_(d.instruccion, 2000);
  const titulo = 'Encargo del Jefe IA: ' + instruccion.slice(0, 140);

  if (AGENTES_EJECUTAN[d.accion]) {
    const [dueno, clave, fn] = AGENTES_EJECUTAN[d.accion];
    if (dueno !== d.agente_id) throw new Error('Esa acción corresponde al agente ' + dueno + '.');
    const r = registrarCorrida_(clave, fn);
    conLock_(() => actividadAgente_(d.agente_id, titulo, (r.detalle || '').slice(0, 1500), d.marca || '', r.estado === 'error' ? 'error' : 'hecho'));
    acciones.push({ agente: d.agente_id, texto: agente.nombre + ': ' + nombreAutomatizacion_(clave) + ' (' + r.estado + ')' });
    return { estado: r.estado, detalle: String(r.detalle || '').slice(0, 4000) };
  }

  if (d.agente_id === 'tendencias' || d.agente_id === 'creativo') {
    const propuestas = propuestasAgente_(agente, instruccion, d.marca, uso);
    const tipo = d.agente_id === 'tendencias' ? 'tendencia' : 'idea';
    conLock_(() => {
      propuestas.forEach(p => guardarHallazgo_(d.agente_id, Object.assign({ tipo: tipo }, p)));
      actividadAgente_(d.agente_id, titulo, propuestas.map(p => '• ' + p.titulo).join('\n'), d.marca || '', 'hecho');
    });
    acciones.push({ agente: d.agente_id, texto: agente.nombre + ': dejó ' + propuestas.length + ' propuesta(s) en Hallazgos' });
    return { propuestas: propuestas.map(p => ({ titulo: p.titulo, detalle: String(p.detalle || '').slice(0, 600), marca: p.marca })) };
  }

  // comunicacion (o cualquier otro): el encargo queda pendiente.
  conLock_(() => actividadAgente_(d.agente_id, titulo, instruccion, d.marca || '', 'pendiente'));
  acciones.push({ agente: d.agente_id, texto: agente.nombre + ': encargo anotado (pendiente)' });
  return { estado: 'pendiente', nota: 'Queda anotado; lo resolverá con la próxima exportación del chat en Drive.' };
}

/** Pide a Claude, con el rol del agente, propuestas en JSON. Tendencias puede usar búsqueda web (máx. 3). */
function propuestasAgente_(agente, instruccion, marca, uso) {
  const cfg = config_();
  const cuerpo = {
    model: cfg.ia_modelo || 'claude-opus-5-5',
    max_tokens: 8000,
    output_config: { effort: cfg.ia_esfuerzo || 'low' },
    system: 'Eres el agente «' + agente.nombre + '» de la oficina de marketing de VH Holding (Lima, Perú). Función: ' + agente.responsabilidades +
      '\nMarcas: ' + lista_('marcas').join(', ') + '. Hoy es ' + hoy_() + '. Todo lo que entregues son propuestas para que un humano las revise; ' +
      'no publicas ni contactas a nadie. Responde SOLO con un JSON válido, sin texto antes ni después, con esta forma: ' +
      '{"propuestas":[{"titulo":"...","detalle":"...","marca":"...","prioridad":"alta|media|baja","fuente":"..."}]} (entre 1 y 5 propuestas, en español).',
    messages: [{ role: 'user', content: 'Encargo del Jefe de Marketing IA' + (marca ? ' (marca: ' + marca + ')' : '') + ':\n' + instruccion }]
  };
  if (agente.id === 'tendencias') cuerpo.tools = [{ type: 'web_search_20260318', name: 'web_search', max_uses: 3 }];
  let resp = llamarClaude_(cuerpo, uso);
  for (let i = 0; i < 3 && resp.stop_reason === 'pause_turn'; i++) {
    cuerpo.messages = cuerpo.messages.concat([{ role: 'assistant', content: resp.content }]);
    resp = llamarClaude_(cuerpo, uso);
  }
  const txt = resp.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
  const ini = txt.indexOf('{');
  const fin = txt.lastIndexOf('}');
  let lista = [];
  try { lista = JSON.parse(txt.slice(ini, fin + 1)).propuestas || []; } catch (e) { lista = []; }
  if (!lista.length && txt.trim()) lista = [{ titulo: instruccion.slice(0, 120), detalle: txt.trim().slice(0, 3000), marca: marca || '' }];
  const marcas = lista_('marcas');
  return lista.slice(0, 5).map(p => ({
    titulo: texto_(p.titulo, 200) || 'Propuesta', detalle: texto_(p.detalle, 3000), fuente: texto_(p.fuente, 300),
    marca: marcas.indexOf(p.marca) >= 0 ? p.marca : (marcas.indexOf(marca) >= 0 ? marca : ''),
    prioridad: PRIORIDADES_HALLAZGO.indexOf(p.prioridad) >= 0 ? p.prioridad : 'media'
  }));
}

/** Escribe un hallazgo de un agente. Llamar dentro de conLock_. */
function guardarHallazgo_(agenteId, d) {
  const marcas = lista_('marcas');
  const h = { id: uuid_(), agente_id: agenteId, fecha: hoy_(), tipo: TIPOS_HALLAZGO.indexOf(d.tipo) >= 0 ? d.tipo : 'idea',
    marca: marcas.indexOf(d.marca) >= 0 ? d.marca : '', plataforma: texto_(d.plataforma, 40), titulo: texto_(d.titulo, 200) || 'Hallazgo',
    detalle: texto_(d.detalle, 3000), fuente: texto_(d.fuente, 300) || 'Jefe de Marketing IA',
    prioridad: PRIORIDADES_HALLAZGO.indexOf(d.prioridad) >= 0 ? d.prioridad : 'media', estado: 'nuevo', creado: ahora_(), decidido_por: '', tarea_id: '' };
  agregarFila_('Hallazgos', h);
  return h.id;
}

/* ---------- Llamada a Claude y costo ---------- */

function llaveClaude_() {
  return PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY') || '';
}

/** POST /v1/messages. Suma el uso y el costo estimado en `uso`. */
function llamarClaude_(cuerpo, uso) {
  const enviar = (conRespaldo) => UrlFetchApp.fetch(URL_CLAUDE, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: Object.assign({ 'x-api-key': llaveClaude_(), 'anthropic-version': '2026-10-21' },
      conRespaldo ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
    payload: JSON.stringify(conRespaldo ? Object.assign({ fallbacks: 'default' }, cuerpo) : cuerpo)
  });
  let r = enviar(true);
  if (r.getResponseCode() === 400 && /fallback/i.test(r.getContentText())) r = enviar(false);
  const codigo = r.getResponseCode();
  let d = {};
  try { d = JSON.parse(r.getContentText()); } catch (e) { d = {}; }
  if (codigo === 401 || codigo === 403) throw new Error('La llave de Claude no es válida o no tiene permiso. Revísala en Propiedades del script.');
  if (codigo === 429 || codigo === 529 || codigo >= 500) throw new Error('Claude está ocupado en este momento. Intenta de nuevo en un minuto.');
  if (codigo !== 200) throw new Error('Claude respondió con error ' + codigo + ': ' + ((d.error || {}).message || '').slice(0, 300));
  const us = d.usage || {};
  const cfg = config_();
  const pEnt = Number(cfg.ia_precio_entrada) || 4;
  const pSal = Number(cfg.ia_precio_salida) || 20;
  const ent = (Number(us.input_tokens) || 0) + (Number(us.cache_creation_input_tokens) || 0) + (Number(us.cache_read_input_tokens) || 0);
  const sal = Number(us.output_tokens) || 0;
  const busquedas = Number((us.server_tool_use || {}).web_search_requests) || 0;
  uso.entrada += ent;
  uso.salida += sal;
  uso.costo += ((Number(us.input_tokens) || 0) + (Number(us.cache_creation_input_tokens) || 0) * 1.25 + (Number(us.cache_read_input_tokens) || 0) * 0.1) * pEnt / 1e6 +
    sal * pSal / 1e6 + busquedas * 0.01;
  return { stop_reason: d.stop_reason, content: d.content || [] };
}

function usoMes_() {
  const mes = hoy_().slice(0, 7);
  const filas = leerTabla_('Jefe_chat').filter(x => String(x.fecha).slice(0, 7) === mes && x.rol === 'jefe');
  return { mes: mes, gastado: filas.reduce((s, x) => s + (Number(x.costo_usd) || 0), 0), mensajes: filas.length,
    tope: config_().ia_tope_mensual_usd == null || config_().ia_tope_mensual_usd === '' ? 10 : Number(config_().ia_tope_mensual_usd) || 0 };
}

function parsear_(s, def) {
  try { return s ? JSON.parse(s) : def; } catch (e) { return def; }
}

/* ---------- Buzón del Jefe IA (sin costo de API) ---------- */
// El director escribe varios mensajes (borrador). Con «Claude, revisa el buzón» pasan a enviado con un mismo lote y se
// abre Claude; el Jefe IA (skill jefe-marketing-ia) los lee con el conector de Sheets, reparte encargos y escribe la
// respuesta en la misma fila (estado = respondido). Las filas nunca se borran: un borrador quitado queda «eliminado».

const ESTADOS_BUZON = ['borrador', 'enviado', 'respondido'];

function buzonDe_(u) {
  return leerTabla_('Buzon_jefe').filter(x => x.usuario_id === u.id && ESTADOS_BUZON.indexOf(x.estado) >= 0);
}

function buzonCliente_(u) {
  const filas = buzonDe_(u);
  return {
    mensajes: filas.slice(-40).map(x => ({ id: x.id, fecha: x.fecha, texto: x.texto, estado: x.estado, enviado: x.enviado,
      respuesta: x.respuesta, respondido: x.respondido })),
    borradores: filas.filter(x => x.estado === 'borrador').length,
    esperando: filas.filter(x => x.estado === 'enviado').length
  };
}

function getBuzonJefe(token) {
  const u = sesion_(token);
  exigirOficina_(u);
  return buzonCliente_(u);
}

function escribirBuzonJefe(token, texto) {
  const u = sesion_(token);
  exigirOficina_(u);
  texto = texto_(texto, 4000);
  if (!texto) throw new Error('Escribe el mensaje.');
  conLock_(() => {
    agregarFila_('Buzon_jefe', { id: uuid_(), fecha: ahora_(), usuario_id: u.id, texto: texto, estado: 'borrador',
      enviado: '', lote: '', respuesta: '', respondido: '', avisado: '' });
    log_(u.id, 'buzon_escribir', '', texto.slice(0, 200));
  });
  return buzonCliente_(u);
}

function quitarBuzonJefe(token, id) {
  const u = sesion_(token);
  exigirOficina_(u);
  conLock_(() => {
    const f = leerTabla_('Buzon_jefe').find(x => x.id === id && x.usuario_id === u.id);
    if (!f) throw new Error('Mensaje no encontrado.');
    if (f.estado !== 'borrador') throw new Error('Ese mensaje ya se envió a Claude.');
    f.estado = 'eliminado';
    escribirFila_('Buzon_jefe', f);
    log_(u.id, 'buzon_quitar', id, '');
  });
  return buzonCliente_(u);
}

/** «Claude, revisa el buzón»: todos los borradores pasan a enviado con el mismo lote. */
function enviarBuzonJefe(token) {
  const u = sesion_(token);
  exigirOficina_(u);
  const r = conLock_(() => {
    const borradores = leerTabla_('Buzon_jefe').filter(x => x.usuario_id === u.id && x.estado === 'borrador');
    const ahora = ahora_();
    const lote = fmt_(new Date(), 'yyyyMMdd-HHmmss');
    borradores.forEach(f => { f.estado = 'enviado'; f.enviado = ahora; f.lote = lote; escribirFila_('Buzon_jefe', f); });
    if (borradores.length) log_(u.id, 'buzon_enviar', lote, borradores.length + ' mensajes');
    return { lote: borradores.length ? lote : '', cantidad: borradores.length };
  });
  return Object.assign(buzonCliente_(u), r);
}

/** Cada minuto: avisa en la campana cuando Claude respondió mensajes del buzón (solo lee si hay algo nuevo). */
function avisarRespuestasBuzon_() {
  const nuevas = leerTabla_('Buzon_jefe').filter(x => x.estado === 'respondido' && x.avisado !== 'SI');
  if (!nuevas.length) return;
  conLock_(() => {
    const filas = leerTabla_('Buzon_jefe').filter(x => x.estado === 'respondido' && x.avisado !== 'SI');
    const porUsuario = {};
    filas.forEach(f => { (porUsuario[f.usuario_id] = porUsuario[f.usuario_id] || []).push(f); });
    Object.keys(porUsuario).forEach(uid => {
      const fs = porUsuario[uid];
      notificar_([uid], 'oficina', '🧭 El Jefe IA respondió ' + (fs.length === 1 ? 'tu mensaje' : fs.length + ' mensajes') + ' del buzón',
        fs.map(f => '• ' + String(f.texto).slice(0, 80) + '\n  → ' + String(f.respuesta || '').slice(0, 300)).join('\n'), '', '');
    });
    filas.forEach(f => { f.avisado = 'SI'; escribirFila_('Buzon_jefe', f); });
  });
}
