/**
 * Bandeja de aprobaciones (control humano). Aquí llega todo lo que un agente o una persona propone y que
 * necesita una decisión antes de ejecutarse: publicar algo, responder a un cliente, enviar un mensaje externo,
 * cambiar una campaña, gastar presupuesto o tomar una decisión comercial.
 * Aprobar NO ejecuta nada por sí solo: deja el registro y, si se pide, crea la tarea para la persona que lo hará.
 * Presupuesto, campañas, estrategia y decisiones comerciales: solo el administrador.
 */

const TIPOS_APROBACION = ['contenido', 'publicacion', 'respuesta_cliente', 'mensaje_externo', 'campana', 'presupuesto', 'estrategia', 'comercial', 'otro'];
const TIPOS_SOLO_ADMIN = ['campana', 'presupuesto', 'estrategia', 'comercial'];
const TIPO_APROBACION_TXT = { contenido: 'Contenido', publicacion: 'Publicación', respuesta_cliente: 'Respuesta a cliente',
  mensaje_externo: 'Mensaje externo', campana: 'Campaña publicitaria', presupuesto: 'Presupuesto', estrategia: 'Estrategia',
  comercial: 'Decisión comercial', otro: 'Otro' };

function puedeDecidir_(u, a) {
  if (u.rol === 'admin') return true;
  if (oficinaSoloAdmin_()) return false;
  if (u.rol !== 'coordinador' || TIPOS_SOLO_ADMIN.indexOf(a.tipo) >= 0) return false;
  return config_().coordinador_puede_aprobar === 'SI';
}

/** Crea la solicitud y avisa a quien puede decidir. Llamar dentro de conLock_. */
function crearAprobacion_(autor, d) {
  const tipo = TIPOS_APROBACION.indexOf(d.tipo) >= 0 ? d.tipo : 'otro';
  const monto = String(d.monto || '').trim();
  if (monto && !/^\d+(\.\d{1,2})?$/.test(monto)) throw new Error('El monto debe ser un número (sin símbolo).');
  const moneda = monto ? (['PEN', 'USD'].indexOf(d.moneda) >= 0 ? d.moneda : '') : '';
  if (monto && !moneda) throw new Error('Elige la moneda (PEN o USD). Los montos no se convierten entre monedas.');
  const a = { id: uuid_(), tipo: tipo, titulo: texto_(d.titulo, 200), detalle: texto_(d.detalle, 3000), marca: texto_(d.marca, 60),
    monto: monto, moneda: moneda, prioridad: ['alta', 'media', 'baja'].indexOf(d.prioridad) >= 0 ? d.prioridad : 'media',
    solicitante: autor.id, origen: texto_(d.origen || 'manual', 40), origen_id: texto_(d.origen_id, 60), estado: 'pendiente',
    decidido_por: '', decidido_en: '', comentario: '', creado: ahora_(), tarea_id: '' };
  if (!a.titulo) throw new Error('Escribe qué se necesita aprobar.');
  agregarFila_('Aprobaciones', a);
  const deciden = oficinaSoloAdmin_() || TIPOS_SOLO_ADMIN.indexOf(tipo) >= 0 || config_().coordinador_puede_aprobar !== 'SI' ? admins_() : gestores_();
  alertar_('aprobacion', 'Requiere aprobación: ' + a.titulo, TIPO_APROBACION_TXT[tipo] + (a.marca ? ' · ' + a.marca : '') +
    (monto ? ' · ' + (moneda === 'PEN' ? 'S/ ' : '$ ') + monto : ''), deciden.filter(id => id !== autor.id), 'aprob:' + a.id);
  log_(autor.id, 'crear_aprobacion', a.id, a.titulo);
  return a;
}

function aprobacionCliente_(a, u, nombres, agentes) {
  return { id: a.id, tipo: a.tipo, tipoTxt: TIPO_APROBACION_TXT[a.tipo] || a.tipo, titulo: a.titulo, detalle: a.detalle, marca: a.marca,
    monto: a.monto, moneda: a.moneda, prioridad: a.prioridad, estado: a.estado, creado: a.creado, comentario: a.comentario,
    solicitante: nombres[a.solicitante] || (agentes[a.solicitante] || {}).nombre || a.solicitante,
    decidido_por: nombres[a.decidido_por] || '', decidido_en: a.decidido_en, tarea_id: a.tarea_id,
    puedeDecidir: a.estado === 'pendiente' && puedeDecidir_(u, a), soloAdmin: TIPOS_SOLO_ADMIN.indexOf(a.tipo) >= 0 };
}

function aprobacionesPara_(u) {
  const nombres = mapaNombres_();
  const agentes = mapaAgentes_();
  return leerTabla_('Aprobaciones').sort((a, b) => String(b.creado).localeCompare(String(a.creado)))
    .map(a => aprobacionCliente_(a, u, nombres, agentes));
}

function listarAprobaciones(token) {
  const u = sesion_(token);
  exigirOficina_(u);
  return { lista: aprobacionesPara_(u).slice(0, 200), tipos: TIPOS_APROBACION.map(t => [t, TIPO_APROBACION_TXT[t]]), soloAdmin: TIPOS_SOLO_ADMIN };
}

function crearAprobacion(token, d) {
  const u = sesion_(token);
  exigirOficina_(u);
  return conLock_(() => crearAprobacion_(u, d || {}).id);
}

/** decision: aprobada | rechazada | cambios. Aprobar no ejecuta nada: queda registrado quién y cuándo. */
function decidirAprobacion(token, id, decision, comentario) {
  const u = sesion_(token);
  exigirOficina_(u);
  if (['aprobada', 'rechazada', 'cambios'].indexOf(decision) < 0) throw new Error('Decisión no válida.');
  comentario = texto_(comentario, 1000);
  if (decision !== 'aprobada' && !comentario) throw new Error('Escribe el motivo.');
  return conLock_(() => {
    const a = leerTabla_('Aprobaciones').find(x => x.id === id);
    if (!a) throw new Error('Solicitud no encontrada.');
    if (a.estado !== 'pendiente') throw new Error('Esta solicitud ya fue decidida.');
    if (!puedeDecidir_(u, a)) throw new Error(TIPOS_SOLO_ADMIN.indexOf(a.tipo) >= 0 ? 'Solo el administrador decide ' + TIPO_APROBACION_TXT[a.tipo].toLowerCase() + '.' : 'No tienes permiso para decidir esto.');
    a.estado = decision;
    a.decidido_por = u.id;
    a.decidido_en = ahora_();
    a.comentario = comentario;
    escribirFila_('Aprobaciones', a);
    if (a.origen === 'hallazgo' && a.origen_id) {
      const h = leerTabla_('Hallazgos').find(x => x.id === a.origen_id);
      if (h) { h.estado = decision === 'aprobada' ? 'aprobado' : decision === 'rechazada' ? 'descartado' : 'nuevo'; h.decidido_por = u.id; escribirFila_('Hallazgos', h); }
    }
    const txt = { aprobada: 'Aprobado', rechazada: 'Rechazado', cambios: 'Pide cambios' }[decision];
    if (usuarios_().some(x => x.id === a.solicitante) && a.solicitante !== u.id) {
      notificar_([a.solicitante], 'oficina', txt + ': ' + a.titulo, (comentario ? comentario + ' · ' : '') + 'Decidió ' + u.nombre, '', 'aprob-dec:' + a.id);
    }
    actividadAgente_('jefe', txt + ': ' + a.titulo, 'Decidió ' + u.nombre + (comentario ? ' · ' + comentario : ''), a.marca);
    log_(u.id, 'decidir_aprobacion', a.id, decision + (comentario ? ' · ' + comentario : ''));
    return aprobacionCliente_(a, u, mapaNombres_(), mapaAgentes_());
  });
}
