# MarketingVH — notas para Claude

Sistema de gestión del equipo de marketing (Google Sheets + Apps Script). La especificación original
está en `Sistema-gestion-equipo.pdf` (Descargas del usuario); el README resume roles, estructura y fases.

- Idioma: todo en español (interfaz, mensajes de error, commits, respuestas al usuario).
- Zona horaria: Lima, Perú (`America/Lima` en `src/appsscript.json`).
- El equipo usa Gmail personales → login con correo + PIN (hash + token en CacheService).
  Solo marketing@hilariogrp.com es cuenta de la empresa y es la dueña del script y del Sheet de datos.
- Roles: `admin` (master), `coordinador` (asigna y aprueba tareas; `Config.coordinador_puede_aprobar = SI`),
  `colaborador` (8 personas: audiovisual, diseño gráfico, CM, trafficker).
- Reglas: permisos y cálculos siempre en el servidor; lecturas con un solo getValues() por hoja;
  escrituras y log_ dentro de conLock_; nunca borrar filas; reglas editables en la hoja Config.
- Publicar: `clasp push` y luego
  `clasp update-deployment AKfycbxC0JaVmHVuQJ78YXGwEpIAYHhY-v7x3nQzhRLDbi5bvK-P_76Bq81SKrnqGNoIHyWQ -d "<descripción>"`
  para mantener la misma URL:
  https://script.google.com/macros/s/AKfycbxC0JaVmHVuQJ78YXGwEpIAYHhY-v7x3nQzhRLDbi5bvK-P_76Bq81SKrnqGNoIHyWQ/exec
- Ojo: `clasp create`/`clone` sobrescriben `src/appsscript.json`; revisar que siga en America/Lima.
- Verificar sintaxis antes de subir: concatenar `src/*.gs` y pasar `node --check` (igual con los `<script>` de `src/*.html`).
- Columnas nuevas: agregarlas SIEMPRE al final de su lista en `ESQUEMA` (Utils.gs); `setup()` las migra.
- Interfaz: `App.html` es el núcleo (estado `S`, `api`, `modal`, `barras`, barra lateral); cada `Vista*.html` registra
  sus pantallas en `VISTAS`. Rol extra `practicante` (Renzo, Abigail).
- NO se conecta la API de Meta Ads (decisión del usuario). La pauta se lee de sus Google Sheets (Fuentes_pauta),
  reconociendo columnas por encabezado (`COLUMNAS_PAUTA` en Pauta.gs).
- Equipo actual (oct 2026): Rodrigo, Jefferson (coord.), Gabriela (coord.), Blue, Antony, Renzo y Abigail (practicantes),
  Chris, Deysi (CM y coordinadora, desde 29/10/2026). Fran, Jorge, Challs, Henz y Cesi (desde 14/12/2026, activo = NO) ya no están. Marcas: Nexo, Academia VH Business, Vyc, Pagape, Marca Personal, EDE.
- Monedas de pauta: solo Nexo pauta en soles (PEN); el resto en dólares (USD). La cuenta «CA-Huacachina del Norte»
  es de Nexo. NUNCA convertir entre monedas (decisión del usuario): cada monto lleva el símbolo de su cuenta (S/ o $)
  y los totales que mezclan monedas se muestran por separado (`totales_().monedas`, `montoTexto_`).
- Horario: L–V 9:00–18:30, sáb 9:00–13:00; fuera de eso es sobretiempo (Sobretiempo.gs).
- Pruebas: lógica del servidor con stubs en Node (vm) y la interfaz con un `prueba-local.html` que simula google.script.run.
- Notificaciones: la hoja «Requerimiento de Diseño 2026» (Config.hoja_requerimientos) dispara alEditarRequerimientos
  (trigger instalable onEdit). Gabriela recibe todo; Blue además Nexo/V&C; Chris además Academia VHB, Marca Personal,
  Ede 2.0, VH CONSULTING (Config.notif_requerimientos_*). Recordatorios de agenda: trigger revisarRecordatorios (cada min).
- Toda notificación también va por correo (MailApp desde marketing@hilariogrp.com al correo de Usuarios): notificar_ la
  encola (Notificaciones.correo = 'pendiente') y enviarCorreosNotificaciones (llamado por revisarRecordatorios) manda un
  correo por persona; requerimientos esperan 2 min sin cambios; se omiten las ya leídas. Config.notif_correo = NO lo apaga.
- Agenda personal (privado = SI) solo la ve quien la creó; lo del equipo lo ven todos. Borrado lógico: estado
  'eliminado' (agenda/eventos) y 'eliminada' (tareas). Tareas aprobadas pueden ir al histórico (archivada = SI).
- Horas: hoja Asistencia (ingreso/salida por día). Sobretiempo compensable solo si ese día la persona tenía evento
  asignado. Practicantes: 25 h/semana. Chris y Cesi no cubren eventos ni marcan horas (Config.excluidos_*).
- Informes = solo pauta. El crecimiento de redes va en Redes sociales → Reporte (exporta a Google Sheets).
- Logística por evento (Logistica.gs): catálogo en hoja Inventario (buscador), ítems en hoja Logistica; los alquilados
  se incluyen siempre. Exporta a Google Sheet (carpeta «MarketingVH · Logística», mismo archivo al regenerar).
- Las hojas/columnas nuevas del ESQUEMA se crean solas al primer uso (hoja_ llama a prepararHoja_).
- Tareas: estado 'pausada' (motivo en pausa_motivo). Cada cambio de estado se guarda en Tareas_historial; el admin ve
  inicio, trabajo efectivo y pausas (solo en horario laboral) y el historial de cada tarea.
- Pendientes (Pendientes.gs, VistaPendientes.html): checklist por día y prioridad, solo admin/coordinación. El admin ve y
  edita su lista y la de cada coordinador; un coordinador solo la suya y puede dejarle al admin un pendiente (título +
  prioridad) del que solo ve la confirmación («enviados»). «Pasar al calendario» crea agenda privada de su dueño.
  Lo no hecho pasa solo a hoy (al abrir la lista y en alertasDiarias); fecha_original guarda el día en que se anotó.
- Otros calendarios (OtrosCalendarios.gs): Calendario → «Otros calendarios» lee con CalendarApp los calendarios suscritos de
  marketing@hilariogrp.com listados en Config.calendarios_externos (solo admin/coordinación, solo lectura, caché 5 min).
  Las casillas de qué calendarios ver se guardan en localStorage. Requiere el scope de Calendar (autorizarCalendarios).
- Informe de tareas PDF (InformeTareas.gs, VistaInformeTareas.html; botón en Histórico de tareas, solo gestores): por fecha de
  asignación, varias piezas si la descripción enlaza varios documentos o el título es genérico en plural; piezas extra en la hoja
  Informe_extras. El PDF se imprime desde #zonaImpresion.informe-pdf (diálogo «Guardar como PDF»).
- OJO HtmlService: al servir la página altera algunos regex como `/\//g` dentro de template literals (rompió todo un <script>).
  Evitarlos (usar split/join). Tras publicar, verificar la página servida: descargar /exec, decodificar userHtml y
  pasar cada <script> por `node --check`.
- Oficina de marketing inteligente (dic 2026): Meta.gs (Graph API solo lectura; llaves META_APP_ID/META_APP_SECRET/META_TOKEN en
  Propiedades del script, conectarMeta() desde el editor), Auditoria.gs (programador a hora exacta dentro de revisarRecordatorios:
  8:00 foto parrilla, 9:00 plan, 14:00 historias, 16:00 análisis, 18:00 publicaciones, 18:15 reporte; >3 h tarde no corre;
  registro en Automatizaciones), Agentes.gs (7 agentes, Hallazgos, chat central en Agentes_actividad), Aprobaciones.gs
  (campaña/presupuesto/estrategia/comercial solo admin; aprobar no ejecuta nada), Integraciones.gs (Telegram, TikTok Display API
  con retorno OAuth en doGet, YouTube por RSS), VistaOficina.html (Oficina virtual, Auditoría de redes, Aprobaciones).
  Historias: meta 3 solo en Instagram desde 00:00 Lima, ventana 9–12; «No verificable» ≠ «No cumplió»; promoción de evento 5 días antes.
  Tareas: estados nuevos correcciones, programada, publicada (APROBADAS / esAprobada_ en Tareas.gs) y agente_id de apoyo IA.
  Avisos de la oficina (tipo 'oficina': auditorías, reporte ejecutivo, plan, aprobaciones) SOLO en la campana: notificar_ los deja
  con correo = 'omitido' y el reporte no se manda por MailApp, salvo Config.oficina_correo = SI (decisión del usuario, 14/12/2026).
  Modo privado (Config.oficina_solo_admin = SI, por defecto): solo el admin ve la oficina y recibe sus avisos (veOficina_,
  exigirOficina_, destinosOficina_); el tablero sigue con el flujo de siempre (transiciones_) hasta que se cambie a NO.
- Oficina en vivo (VistaOficina3D.html, menú Oficina IA → Oficina en vivo): UNA sola vista (decisión del usuario, 15/12/2026: sin modo
  Pixel ni 3D antiguo), oficina 3D isométrica con aspecto pixel art (three.js r128 desde cdnjs, cámara ortográfica, render a 1/2 de
  resolución con image-rendering: pixelated; letras VT323 en capas HTML). Plano por celdas de 1 m con A* (armarPlano/camino):
  salas arriba (Oficina de Jeff, Jefe IA, reuniones, pausas activas y café), pasillo azul, cubículos del equipo y de agentes.
  Tu personaje: WASD/flechas, clic o toque en el piso, E = ficha del más cercano; el admin maneja a Jefferson. El resto camina
  solo (escritorio, reunión, café/agua, pizarra, pausa activa); pausa activa grupal con botón y sola a las 11:00 y 16:00 Lima.
  Los paseos son animación; estados, tareas y aprobaciones vienen de getOficina (refresco cada minuto sin rearmar la escena).
  Ojo: Object3D.add() devuelve el PADRE; para agregar y ubicar usar pon(padre, hijo, x, y, z). Clic en el Jefe IA abre el chat.
- Chat con el Jefe IA (JefeIA.gs, VistaJefeIA.html; menú Oficina IA → Chat con el Jefe IA): API de Claude por UrlFetchApp
  (anthropic-version 2026-10-21, Config.ia_modelo = claude-opus-5-5, ia_esfuerzo = low, fallback de rechazo del servidor).
  Llave en Propiedades del script ANTHROPIC_API_KEY (la pone el admin; nunca por chat). Herramientas: ver_oficina, ver_auditoria,
  ver_tareas, encargar_a_agente (auditor/analista/planificador ejecutan su rutina; tendencias con búsqueda web y creativo
  dejan Hallazgos; comunicacion queda pendiente), registrar_hallazgo, pedir_aprobacion. Nada se publica ni se envía afuera.
  Costo estimado por respuesta en Jefe_chat.costo_usd; se corta al llegar a Config.ia_tope_mensual_usd (10 por defecto).
  DECISIÓN DEL USUARIO (14/12/2026): no paga la API; el Jefe IA conversa en Claude (proyecto MARKETING VH, su plan actual) y
  reparte con el conector de Sheets: filas en la hoja Encargos (agente_id, accion, instruccion, marca, estado = pendiente,
  creado_por = Claude). procesarEncargos_ (cada minuto) ejecuta auditar_historias / auditar_publicaciones (auditor),
  analizar_metricas (analista), planificar_dia (planificador); sin acción solo se anota. Las ideas de creativo/tendencias las
  escribe Claude directo en Hallazgos (agente_id, tipo idea/tendencia, estado nuevo). Sin llave, la pantalla del chat muestra los encargos.
- Buzón del Jefe IA (JefeIA.gs, hoja Buzon_jefe; sin llave de la API reemplaza al chat en Oficina en vivo y en Chat con el Jefe IA):
  el director escribe varios mensajes (estado borrador; «Quitar» → eliminado). «📨 Claude, revisa el buzón» los pasa a enviado con
  un lote y abre claude.ai/new?q=<pedido> (gratis, con su plan); el Jefe IA (skill jefe-marketing-ia + conector de Sheets) escribe
  respuesta, respondido y estado = respondido en la misma fila. avisarRespuestasBuzon_ (cada minuto) avisa en la campana (avisado = SI).
  No hay respuesta automática: Claude solo lee el buzón cuando el director envía el pedido en Claude.
- Oficina en vivo, modos: «Todos a trabajar» (nadie deja el escritorio, sin pausa automática) y «Relax» (localStorage
  vh_oficina_ambiente). Etiquetas cortas: iniciales solo para los agentes IA (el Jefe IA
  con nombre completo; las personas con su primer nombre) + color de estado + ícono de actividad; clic = ficha completa.
- Exportar publicaciones (exportarPublicaciones_ en Auditoria.gs): encargo auditor / exportar_publicaciones, marca y «desde AAAA-MM-DD»
  en instruccion; escribe en la hoja Exportaciones (IG por API o Business Discovery, FB por API; historias no). marcarLectura_ deja
  ultima_lectura en Redes_cuentas tanto en historias como en publicaciones.
- Interacciones (Interacciones.gs, dic 2026): cuenta cada día (trigger propio conteoInteraccionesDiario, 8:00, día anterior)
  mensajes directos (conversaciones de Messenger e Instagram vía la página) y comentarios de terceros con y sin respuesta, por
  marca y red, en la hoja Interacciones_diarias (se agrega a ESQUEMA en tiempo de ejecución). Se instala con
  instalarConteoInteracciones(). Requiere los permisos instagram_manage_messages, instagram_manage_comments, pages_messaging y
  pages_read_user_content en la app «MarketingVH Auditoria» y un META_TOKEN generado con ellos (conectarMeta()).
- Alcance de historias (Interacciones.gs): trigger alcanceHistoriasCadaHora lee cada hora las historias activas de cada Instagram
  conectado (reach, views, replies) y las guarda/actualiza en la hoja Historias_alcance (una fila por historia). Se instala con
  instalarAlcanceHistorias(); resumenAlcanceHistorias() da el promedio por marca, entre semana/fin de semana y franja horaria,
  para ajustar cada mes las horas de historias recomendadas a las community managers.
