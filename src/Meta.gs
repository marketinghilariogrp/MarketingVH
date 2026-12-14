/**
 * Conexión oficial y de solo lectura con Meta (Graph API) para la auditoría de redes.
 * App de Meta: «MarketingVH Auditoria» (modo desarrollo), permisos instagram_basic, instagram_manage_insights,
 * pages_read_engagement, pages_show_list y business_management (para ver las páginas de los portafolios).
 *
 * Las llaves NUNCA van en las hojas ni en el chat: viven en las Propiedades del script
 * (Configuración del proyecto → Propiedades de la secuencia de comandos), que solo ve la cuenta dueña:
 *   META_APP_ID, META_APP_SECRET  → de developers.facebook.com → la app → Configuración → Básica
 *   META_TOKEN                    → token de usuario (Explorador de la API Graph); conectarMeta() lo cambia por uno de 60 días
 * Los tokens de cada página (que no vencen mientras el de usuario sea válido) se guardan en META_PAGINAS.
 */

const META_VERSION_DEF = 'v27.0';

function metaVersion_() {
  return config_().meta_api_version || META_VERSION_DEF;
}

function propMeta_(clave) {
  return PropertiesService.getScriptProperties().getProperty(clave) || '';
}

/** GET a la Graph API. Devuelve el JSON o lanza un error legible (sin mostrar la llave). */
function metaGet_(ruta, params, token) {
  const q = Object.keys(params || {}).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(params[k])).join('&');
  const url = 'https://graph.facebook.com/' + metaVersion_() + '/' + ruta + '?' + (q ? q + '&' : '') +
    'access_token=' + encodeURIComponent(token || propMeta_('META_TOKEN'));
  const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  const j = JSON.parse(r.getContentText() || '{}');
  if (j.error) {
    const e = new Error('Meta: ' + (j.error.message || 'error') + ' (código ' + j.error.code + ')');
    e.codigo = j.error.code;
    throw e;
  }
  return j;
}

/** Recorre la paginación de un borde (data + paging.next) hasta max elementos. */
function metaTodos_(ruta, params, token, max) {
  let j = metaGet_(ruta, params, token);
  const out = (j.data || []).slice();
  while (j.paging && j.paging.next && out.length < (max || 200)) {
    j = JSON.parse(UrlFetchApp.fetch(j.paging.next, { muteHttpExceptions: true }).getContentText() || '{}');
    if (j.error) break;
    (j.data || []).forEach(x => out.push(x));
  }
  return out;
}

/**
 * Ejecutar desde el editor después de pegar META_APP_ID, META_APP_SECRET y META_TOKEN en las Propiedades del script.
 * Cambia el token por uno de larga duración, guarda los tokens de página y vincula las cuentas de Redes_cuentas.
 */
function conectarMeta() {
  const id = propMeta_('META_APP_ID');
  const secreto = propMeta_('META_APP_SECRET');
  if (!id || !secreto || !propMeta_('META_TOKEN')) {
    throw new Error('Faltan META_APP_ID, META_APP_SECRET o META_TOKEN en las Propiedades del script.');
  }
  const j = metaGet_('oauth/access_token', { grant_type: 'fb_exchange_token', client_id: id, client_secret: secreto,
    fb_exchange_token: propMeta_('META_TOKEN') }, propMeta_('META_TOKEN'));
  const props = PropertiesService.getScriptProperties();
  props.setProperty('META_TOKEN', j.access_token);
  // Si Meta no informa el vencimiento (el token ya era de larga duración), se consulta con debug_token.
  let vence = j.expires_in ? Date.now() + j.expires_in * 1000 : 0;
  if (!vence) {
    try {
      const d = metaGet_('debug_token', { input_token: j.access_token }, id + '|' + secreto).data || {};
      vence = Number(d.expires_at || d.data_access_expires_at || 0) * 1000;
    } catch (e) { /* sin dato: se conserva el anterior */ }
  }
  if (vence) props.setProperty('META_TOKEN_VENCE', fmt_(new Date(vence), 'yyyy-MM-dd'));
  const r = vincularCuentasMeta_();
  console.log('Meta conectado. Token válido hasta ' + (props.getProperty('META_TOKEN_VENCE') || 'sin fecha (no vence)') + '. ' + r);
  return r;
}

/** Lee las páginas (directas y de los portafolios) con su Instagram y completa plataforma_id en Redes_cuentas. */
function vincularCuentasMeta_() {
  const paginas = {};
  const agregar = p => { if (p && p.id && !paginas[p.id]) paginas[p.id] = p; };
  const campos = 'id,name,access_token,instagram_business_account{id,username}';
  metaTodos_('me/accounts', { fields: campos, limit: 100 }).forEach(agregar);
  try {
    metaTodos_('me/businesses', { fields: 'id,name', limit: 50 }).forEach(b => {
      ['owned_pages', 'client_pages'].forEach(borde => {
        try { metaTodos_(b.id + '/' + borde, { fields: campos, limit: 100 }).forEach(agregar); } catch (e) { /* sin permiso en ese portafolio */ }
      });
    });
  } catch (e) { /* sin business_management: solo páginas directas */ }

  const tokens = {};
  Object.keys(paginas).forEach(id => { if (paginas[id].access_token) tokens[id] = paginas[id].access_token; });
  PropertiesService.getScriptProperties().setProperty('META_PAGINAS', JSON.stringify(tokens));

  const limpio = s => normal_(s).replace(/^@/, '').replace(/\s/g, '');
  const vinculadas = [];
  conLock_(() => {
    const cuentas = leerTabla_('Redes_cuentas');
    // Instagram de cada marca: sirve para reconocer su página de Facebook aunque el nombre no coincida.
    const igDeMarca = {};
    cuentas.filter(c => c.activo === 'SI' && c.red === 'Instagram').forEach(c => { igDeMarca[c.marca] = limpio(c.usuario); });
    cuentas.filter(c => c.activo === 'SI' && (c.red === 'Facebook' || c.red === 'Instagram')).forEach(c => {
      const usuario = limpio(c.usuario);
      let id = '';
      let fuente = 'manual';
      Object.keys(paginas).forEach(pid => {
        const p = paginas[pid];
        const ig = p.instagram_business_account;
        if (c.red === 'Instagram' && ig && limpio(ig.username) === usuario) { id = ig.id; fuente = 'api'; }
        if (c.red === 'Facebook' && (limpio(p.name) === usuario || (c.url && c.url.indexOf(pid) >= 0))) { id = pid; fuente = 'api'; }
      });
      if (!id && c.red === 'Facebook' && igDeMarca[c.marca]) {
        const pid = Object.keys(paginas).find(k => paginas[k].instagram_business_account &&
          limpio(paginas[k].instagram_business_account.username) === igDeMarca[c.marca]);
        if (pid) { id = pid; fuente = 'api'; }
      }
      // Instagram de una cuenta profesional ajena (p. ej. Vyc): solo publicaciones públicas.
      if (!id && c.red === 'Instagram') { fuente = 'publica'; }
      c.plataforma_id = id;
      c.fuente = fuente;
      escribirFila_('Redes_cuentas', c);
      vinculadas.push(c.marca + ' ' + c.red + ': ' + (fuente === 'api' ? 'conectada' : fuente === 'publica' ? 'solo lo público' : 'manual'));
    });
    log_('sistema', 'vincular_meta', '', vinculadas.join('; '));
  });
  return vinculadas.join(' · ');
}

function tokenPagina_(pageId) {
  try { return JSON.parse(propMeta_('META_PAGINAS') || '{}')[pageId] || ''; } catch (e) { return ''; }
}

/** Una cuenta de Instagram propia cualquiera (para consultar cuentas públicas con Business Discovery). */
function igPropio_() {
  const c = leerTabla_('Redes_cuentas').find(x => x.activo === 'SI' && x.red === 'Instagram' && x.fuente === 'api' && x.plataforma_id);
  return c ? c.plataforma_id : '';
}

/* ---------- Lecturas (todas devuelven objetos con el mismo formato) ---------- */

/** { plataforma_id, tipo, publicado_en (yyyy-MM-dd HH:mm:ss en Lima), enlace, texto } */
function piezaMeta_(id, tipo, isoFecha, enlace, texto) {
  return { plataforma_id: String(id), tipo: tipo, publicado_en: isoFecha ? fmt_(new Date(isoFecha), 'yyyy-MM-dd HH:mm:ss') : '',
    enlace: enlace || '', texto: String(texto || '').slice(0, 300) };
}

function tipoIG_(m) {
  if (m.media_product_type === 'STORY') return 'Historia';
  if (m.media_product_type === 'REELS') return 'Reel';
  if (m.media_type === 'CAROUSEL_ALBUM') return 'Carrusel';
  if (m.media_type === 'VIDEO') return 'Video';
  return 'Estática';
}

function historiasIG_(igId) {
  return metaTodos_(igId + '/stories', { fields: 'id,timestamp,media_type,permalink,caption', limit: 100 }, null, 200)
    .map(m => piezaMeta_(m.id, 'Historia', m.timestamp, m.permalink, m.caption));
}

function mediaIG_(igId, max) {
  return metaGet_(igId + '/media', { fields: 'id,timestamp,media_type,media_product_type,permalink,caption,like_count,comments_count', limit: max || 25 }).data
    .map(m => Object.assign(piezaMeta_(m.id, tipoIG_(m), m.timestamp, m.permalink, m.caption),
      { me_gusta: m.like_count, comentarios: m.comments_count }));
}

/** Cuenta profesional ajena: publicaciones y reels públicos (las historias no se pueden ver). */
function mediaPublicaIG_(usuario, max) {
  const propio = igPropio_();
  if (!propio) throw new Error('No hay una cuenta de Instagram propia conectada para consultar cuentas públicas.');
  const u = String(usuario).replace(/^@/, '').trim();
  const j = metaGet_(propio, { fields: 'business_discovery.username(' + u + '){media.limit(' + (max || 25) +
    '){id,timestamp,media_type,media_product_type,permalink,caption,like_count,comments_count}}' });
  return ((j.business_discovery.media || {}).data || [])
    .map(m => Object.assign(piezaMeta_(m.id, tipoIG_(m), m.timestamp, m.permalink, m.caption),
      { me_gusta: m.like_count, comentarios: m.comments_count }));
}

function historiasFB_(pageId, desdeUnix) {
  const tk = tokenPagina_(pageId);
  if (!tk) throw new Error('Sin token de la página (ejecuta conectarMeta).');
  return metaTodos_(pageId + '/stories', { since: desdeUnix, limit: 100 }, tk, 200)
    .filter(s => s.status !== 'ARCHIVED' || Number(s.creation_time) >= desdeUnix)
    .map(s => piezaMeta_(s.post_id || s.media_id, 'Historia', new Date(Number(s.creation_time) * 1000).toISOString(), s.url, ''));
}

function publicacionesFB_(pageId) {
  const tk = tokenPagina_(pageId);
  if (!tk) throw new Error('Sin token de la página (ejecuta conectarMeta).');
  const posts = metaGet_(pageId + '/published_posts', { fields: 'id,created_time,permalink_url,message,status_type', limit: 25 }, tk).data
    .map(p => piezaMeta_(p.id, /video/.test(p.status_type || '') ? 'Video' : 'Publicación', p.created_time, p.permalink_url, p.message));
  let reels = [];
  try {
    reels = metaGet_(pageId + '/video_reels', { fields: 'id,created_time,permalink_url,description', limit: 25 }, tk).data
      .map(v => piezaMeta_(v.id, 'Reel', v.created_time, v.permalink_url ? 'https://www.facebook.com' + v.permalink_url : '', v.description));
  } catch (e) { /* páginas sin reels */ }
  // Un reel también aparece como publicación de video: se queda la versión «Reel».
  const idsReel = reels.map(r => r.plataforma_id);
  return reels.concat(posts.filter(p => !idsReel.some(id => p.plataforma_id.indexOf(id) >= 0)));
}

/** Métricas de una pieza de Instagram propia. Cada métrica se pide aparte para que una no soportada no tumbe las demás. */
function insightsIG_(mediaId) {
  const out = {};
  ['reach', 'views', 'saved', 'shares', 'total_interactions'].forEach(m => {
    try {
      const d = metaGet_(mediaId + '/insights', { metric: m }).data;
      if (d && d[0] && d[0].values && d[0].values[0]) out[m] = d[0].values[0].value;
    } catch (e) { /* métrica no disponible para ese tipo de pieza */ }
  });
  return out;
}

/** Revisión diaria: avisa al admin 7 días antes de que venza el token de Meta. */
function revisarTokenMeta_() {
  const vence = propMeta_('META_TOKEN_VENCE');
  if (!vence || !propMeta_('META_TOKEN')) return;
  const dias = Math.round((new Date(vence + 'T12:00:00') - new Date(hoy_() + 'T12:00:00')) / 864e5);
  if (dias > 7) return;
  const admins = usuarios_().filter(x => x.rol === 'admin' && x.activo === 'SI').map(x => x.id);
  conLock_(() => notificar_(admins, 'sistema', 'La conexión con Meta vence ' + (dias <= 0 ? 'hoy' : 'en ' + dias + ' días'),
    'Genera un token nuevo en el Explorador de la API Graph, pégalo en META_TOKEN y ejecuta conectarMeta().', '', 'meta-token'));
}
