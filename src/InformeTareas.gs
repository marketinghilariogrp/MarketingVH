/**
 * Informe de tareas asignadas (PDF desde la plataforma): títulos y cantidad de piezas por persona en un rango.
 * - Cuenta por fecha de asignación (creada); no incluye retrasos ni tiempos.
 * - Una tarea que enlaza varios guiones/documentos vale tantas piezas como enlaces; un título genérico en plural
 *   («CLIPS NEXO») vale un número estimado de piezas.
 * - Piezas extra (Informe_extras): trabajo hecho fuera de la plataforma (Excel de requerimientos, pedidos de palabra)
 *   que se suma a la persona en los informes cuyo rango incluya su fecha.
 * Solo admin y coordinación.
 */

const GENERICO_INFORME = /^(clips|guiones|ads|posts|piezas|reels|carruseles|flyers|historias|volantes|videos|disenos|diseños)\b/i;

function piezasTarea_(t, estimado) {
  const links = {};
  (String(t.descripcion || '').match(/https?:\/\/\S+/g) || []).forEach(l => { links[l] = true; });
  const n = Object.keys(links).length;
  if (n > 1) return { cant: n, regla: n + ' guiones/piezas enlazados en la descripción' };
  if (GENERICO_INFORME.test(String(t.titulo || '').trim())) return { cant: estimado, regla: 'título genérico: se estiman ' + estimado + ' piezas' };
  return { cant: 1, regla: '' };
}

function areaInforme_(u) {
  const extra = u.rol === 'practicante' ? 'Practicante' : u.rol === 'coordinador' ? 'Coordinación' : '';
  return [u.area, extra].filter(Boolean).join(' · ');
}

/**
 * f: { desde, hasta, personas: [ids] (vacío = todos), marcas: [] (vacío = todas), soloAprobadas, contarPiezas, estimado }
 */
function getInformeTareas(token, f) {
  const u = sesion_(token);
  exigirGestor_(u);
  f = f || {};
  if (!esFecha_(f.desde) || !esFecha_(f.hasta) || f.desde > f.hasta) throw new Error('Elige un rango de fechas válido.');
  const estimado = Math.max(1, Math.min(20, Math.round(Number(f.estimado) || 4)));
  const personas = Array.isArray(f.personas) ? f.personas : [];
  const marcas = Array.isArray(f.marcas) ? f.marcas : [];
  const okPersona = id => !personas.length || personas.indexOf(id) >= 0;
  const okMarca = m => !marcas.length || marcas.indexOf(m) >= 0;
  const enRango = fecha => fecha >= f.desde && fecha <= f.hasta;

  const items = {};
  const agregar = (id, it) => { (items[id] = items[id] || []).push(it); };
  leerTabla_('Tareas').forEach(t => {
    if (t.estado === 'eliminada' || t.estado === 'cancelada' || !t.usuario_id) return;
    if (!enRango(String(t.creada).slice(0, 10)) || !okPersona(t.usuario_id) || !okMarca(t.marca)) return;
    if (f.soloAprobadas && t.estado !== 'aprobada') return;
    const pz = f.contarPiezas === false ? { cant: 1, regla: '' } : piezasTarea_(t, estimado);
    agregar(t.usuario_id, { k: 't' + t.id, tipo: 'tarea', fecha: String(t.creada).slice(0, 10), marca: t.marca,
      titulo: String(t.titulo).replace(/\s+/g, ' ').trim(), estado: t.estado, cant: pz.cant, regla: pz.regla, nota: '' });
  });
  leerTabla_('Informe_extras').forEach(x => {
    if (x.estado === 'eliminado' || !enRango(x.fecha) || !okPersona(x.usuario_id) || !okMarca(x.marca)) return;
    agregar(x.usuario_id, extraCliente_(x));
  });

  const lista = usuarios_().filter(x => items[x.id]).map(x => ({
    id: x.id, nombre: x.nombre, area: areaInforme_(x),
    items: items[x.id].sort((a, b) => (a.tipo === 'extra') - (b.tipo === 'extra') || a.fecha.localeCompare(b.fecha))
  }));
  return { desde: f.desde, hasta: f.hasta, generado: hoy_(), personas: lista };
}

function extraCliente_(x) {
  return { k: 'x' + x.id, id: x.id, tipo: 'extra', fecha: x.fecha, marca: x.marca, titulo: x.titulo, estado: 'realizado',
    cant: Number(x.cantidad) || 1, regla: Number(x.cantidad) > 1 ? x.cantidad + ' piezas' : '', nota: x.nota || 'Pieza extra' };
}

/** Pieza extra (trabajo fuera de la plataforma) que se suma a una persona en los informes. */
function guardarExtraInforme(token, d) {
  const u = sesion_(token);
  exigirGestor_(u);
  d = d || {};
  const x = {
    id: uuid_(), fecha: texto_(d.fecha, 10), usuario_id: texto_(d.usuario_id, 40), titulo: texto_(d.titulo, 200),
    marca: texto_(d.marca, 60), cantidad: String(Math.round(Number(d.cantidad) || 1)), nota: texto_(d.nota, 200),
    creado_por: u.id, creado: ahora_(), estado: 'activo'
  };
  if (!esFecha_(x.fecha)) throw new Error('Elige la fecha.');
  if (!x.titulo) throw new Error('Escribe qué se hizo.');
  if (!(Number(x.cantidad) >= 1 && Number(x.cantidad) <= 999)) throw new Error('La cantidad debe ser entre 1 y 999.');
  if (!usuarios_().some(p => p.id === x.usuario_id)) throw new Error('Persona no válida.');
  conLock_(() => {
    agregarFila_('Informe_extras', x);
    log_(u.id, 'extra_informe', x.id, x.fecha + ' ' + x.titulo + ' ×' + x.cantidad);
  });
  return extraCliente_(x);
}

function eliminarExtraInforme(token, id) {
  const u = sesion_(token);
  exigirGestor_(u);
  conLock_(() => {
    const x = leerTabla_('Informe_extras').find(e => e.id === id && e.estado !== 'eliminado');
    if (!x) throw new Error('No encontrado.');
    x.estado = 'eliminado';
    escribirFila_('Informe_extras', x);
    log_(u.id, 'eliminar_extra_informe', x.id, x.titulo);
  });
  return true;
}
