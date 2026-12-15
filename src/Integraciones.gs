/**
 * Integraciones gratuitas y oficiales de la oficina de marketing (Etapa 3):
 * - Telegram (Bot API): alertas urgentes y el reporte ejecutivo al grupo de coordinación.
 * - TikTok (Display API, modo sandbox): videos publicados de cada cuenta que autorice su dueño.
 * - YouTube: canal público por RSS (sin llave ni cuota).
 * Las llaves viven solo en las Propiedades del script, nunca en las hojas ni en el chat:
 *   TELEGRAM_TOKEN                          → lo entrega @BotFather al crear el bot
 *   TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET → developers.tiktok.com → la app → Sandbox
 */

/* ---------- Telegram ---------- */

function telegram_(metodo, payload) {
  const tk = propMeta_('TELEGRAM_TOKEN');
  if (!tk) return null;
  const r = UrlFetchApp.fetch('https://api.telegram.org/bot' + tk + '/' + metodo, {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(payload || {}), muteHttpExceptions: true });
  const j = JSON.parse(r.getContentText() || '{}');
  if (!j.ok) throw new Error('Telegram: ' + (j.description || 'error'));
  return j.result;
}

/** Envía un aviso al chat configurado. Si Telegram no está configurado, no hace nada. */
function enviarTelegram_(texto) {
  const chat = config_().telegram_chat_id;
  if (!chat || !propMeta_('TELEGRAM_TOKEN')) return false;
  telegram_('sendMessage', { chat_id: chat, text: String(texto).slice(0, 4000), disable_web_page_preview: true });
  return true;
}

/**
 * Ejecutar desde el editor: 1) crea el bot con @BotFather y pega su token en TELEGRAM_TOKEN;
 * 2) agrega el bot al grupo de coordinación y escribe /start en el grupo; 3) ejecuta esto.
 * Guarda el chat en Config.telegram_chat_id y manda un mensaje de prueba.
 */
function configurarTelegram() {
  if (!propMeta_('TELEGRAM_TOKEN')) throw new Error('Falta TELEGRAM_TOKEN en las Propiedades del script.');
  const upd = telegram_('getUpdates', { limit: 50 }) || [];
  const msgs = upd.map(x => x.message || x.channel_post || x.my_chat_member).filter(Boolean);
  if (!msgs.length) throw new Error('El bot no ha recibido mensajes: escribe /start en el grupo (o al bot) y vuelve a ejecutar.');
  const chat = msgs[msgs.length - 1].chat;
  conLock_(() => {
    const cfg = leerTabla_('Config').find(c => c.clave === 'telegram_chat_id');
    if (cfg) { cfg.valor = String(chat.id); escribirFila_('Config', cfg); }
    else agregarFila_('Config', { clave: 'telegram_chat_id', valor: String(chat.id), descripcion: 'Chat de Telegram que recibe las alertas urgentes y el reporte' });
    log_('sistema', 'configurar_telegram', String(chat.id), chat.title || chat.username || '');
  });
  invalidar_('config');
  enviarTelegram_('✅ MarketingVH conectado. Aquí llegarán las alertas urgentes, lo que requiere aprobación y el reporte de las 6:45 pm.');
  console.log('Telegram conectado al chat «' + (chat.title || chat.username || chat.id) + '».');
}

/* ---------- TikTok (Display API) ---------- */

const TIKTOK_API = 'https://open.tiktokapis.com/v2/';

function urlApp_() {
  try { return ScriptApp.getService().getUrl() || ''; } catch (e) { return ''; }
}

/** Enlace para que el dueño de la cuenta de TikTok autorice la lectura (solo gestores). */
function urlConexionTikTok(token, cuentaId) {
  const u = sesion_(token);
  exigirOficina_(u);
  const key = propMeta_('TIKTOK_CLIENT_KEY');
  if (!key) throw new Error('Falta configurar TIKTOK_CLIENT_KEY y TIKTOK_CLIENT_SECRET en las Propiedades del script.');
  const c = leerTabla_('Redes_cuentas').find(x => x.id === cuentaId && x.red === 'TikTok');
  if (!c) throw new Error('Cuenta de TikTok no encontrada.');
  const estado = uuid_().replace(/-/g, '');
  CacheService.getScriptCache().put('tt_' + estado, cuentaId, 900);
  return 'https://www.tiktok.com/v2/auth/authorize/?client_key=' + encodeURIComponent(key) +
    '&scope=' + encodeURIComponent('user.info.basic,video.list') + '&response_type=code' +
    '&redirect_uri=' + encodeURIComponent(urlApp_()) + '&state=' + estado;
}

function tiktokToken_(params) {
  const r = UrlFetchApp.fetch(TIKTOK_API + 'oauth/token/', { method: 'post', contentType: 'application/x-www-form-urlencoded',
    payload: Object.assign({ client_key: propMeta_('TIKTOK_CLIENT_KEY'), client_secret: propMeta_('TIKTOK_CLIENT_SECRET') }, params),
    muteHttpExceptions: true });
  const j = JSON.parse(r.getContentText() || '{}');
  if (!j.access_token) throw new Error('TikTok: ' + (j.error_description || j.error || 'no se pudo obtener el permiso'));
  return { access_token: j.access_token, refresh_token: j.refresh_token, open_id: j.open_id,
    expira: Date.now() + (Number(j.expires_in) || 0) * 1000 - 60000,
    refresh_expira: Date.now() + (Number(j.refresh_expires_in) || 0) * 1000 };
}

/** Vuelta de TikTok a la web app (doGet con ?code=&state=). */
function retornoTikTok_(e) {
  const cuentaId = CacheService.getScriptCache().get('tt_' + e.parameter.state);
  let msg;
  if (!cuentaId) msg = 'El enlace venció. Vuelve a generarlo desde MarketingVH → Auditoría.';
  else if (e.parameter.error) msg = 'TikTok no autorizó la conexión: ' + e.parameter.error;
  else {
    try {
      const t = tiktokToken_({ code: e.parameter.code, grant_type: 'authorization_code', redirect_uri: urlApp_() });
      PropertiesService.getScriptProperties().setProperty('TIKTOK_' + cuentaId, JSON.stringify(t));
      conLock_(() => {
        const c = leerTabla_('Redes_cuentas').find(x => x.id === cuentaId);
        if (c) { c.fuente = 'api'; c.plataforma_id = t.open_id || c.plataforma_id; escribirFila_('Redes_cuentas', c); }
        log_('sistema', 'conectar_tiktok', cuentaId, c ? c.marca : '');
      });
      msg = '✅ TikTok conectado. Ya puedes cerrar esta pestaña.';
    } catch (err) { msg = err.message; }
  }
  return HtmlService.createHtmlOutput('<p style="font-family:Arial;font-size:16px;padding:24px">' + escHtml_(msg) + '</p>').setTitle('MarketingVH · TikTok');
}

/** Permiso guardado de una cuenta (sin renovar). */
function tokenTikTok_(cuentaId) {
  try { return JSON.parse(propMeta_('TIKTOK_' + cuentaId) || 'null'); } catch (e) { return null; }
}

function accesoTikTok_(cuentaId) {
  let t = tokenTikTok_(cuentaId);
  if (!t) throw new Error('Cuenta de TikTok sin conectar.');
  if (Date.now() < t.expira) return t.access_token;
  if (Date.now() > t.refresh_expira) throw new Error('El permiso de TikTok venció: vuelve a conectar la cuenta.');
  const nuevo = tiktokToken_({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
  PropertiesService.getScriptProperties().setProperty('TIKTOK_' + cuentaId, JSON.stringify(nuevo));
  return nuevo.access_token;
}

/** Últimos videos publicados (TikTok no entrega borradores ni programados). */
function videosTikTok_(cuentaId) {
  const r = UrlFetchApp.fetch(TIKTOK_API + 'video/list/?fields=id,create_time,share_url,title,video_description,view_count,like_count,comment_count,share_count', {
    method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + accesoTikTok_(cuentaId) },
    payload: JSON.stringify({ max_count: 20 }), muteHttpExceptions: true });
  const j = JSON.parse(r.getContentText() || '{}');
  if (j.error && j.error.code && j.error.code !== 'ok') throw new Error('TikTok: ' + (j.error.message || j.error.code));
  return ((j.data || {}).videos || []).map(v => Object.assign(
    piezaMeta_(v.id, 'Video', new Date(Number(v.create_time) * 1000).toISOString(), v.share_url, v.title || v.video_description),
    { me_gusta: v.like_count, comentarios: v.comment_count, vistas: v.view_count, compartidos: v.share_count }));
}

/* ---------- YouTube (RSS público) ---------- */

/** Videos recientes de un canal (plataforma_id = ID del canal, empieza con UC). */
function videosYouTube_(canalId) {
  const r = UrlFetchApp.fetch('https://www.youtube.com/feeds/videos.xml?channel_id=' + encodeURIComponent(canalId), { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('YouTube: no se pudo leer el canal (' + r.getResponseCode() + ')');
  const raiz = XmlService.parse(r.getContentText()).getRootElement();
  const atom = XmlService.getNamespace('http://www.w3.org/2005/Atom');
  const yt = XmlService.getNamespace('yt', 'http://www.youtube.com/xml/schemas/2015');
  return raiz.getChildren('entry', atom).map(en => {
    const link = en.getChild('link', atom);
    const href = link ? link.getAttribute('href').getValue() : '';
    return piezaMeta_(en.getChildText('videoId', yt), href.indexOf('/shorts/') >= 0 ? 'Short' : 'Video',
      en.getChildText('published', atom), href, en.getChildText('title', atom));
  });
}
