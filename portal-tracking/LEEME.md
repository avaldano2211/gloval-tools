# Gloval Tracking (portal de clientes) — 18-dic-2026

- `portal.html`: la página (se sirve desde el API en https://api.gloval1.com/api/portal/).
- `portal_server.js`: rutas del API (portal, portal-api/{accion}, timer de pre-alertas). Se AGREGA al final de dist/index.js del zip VIVO.
- `build.py` arma `portal_append.js` (mete la página y el logo en base64); `mkzip.py <zip_vivo> portal_append.js <zip_nuevo>` copia el zip vivo y solo cambia dist/index.js (no rearmar zips desde archivos sueltos).
- Zip: `deploy/api_portal_tracking_18dic/api_portal_tracking_18dic.zip` = api_qbo_peru_carga19_18dic.zip (vivo 18-dic 00:37Z) + portal. Reversa = volver a publicar carga19.
- Tablas (las crea el API si faltan): portal_codigos, portal_sesiones, portal_vigilar, portal_ingresos.
- Acceso: correos con rol TO en client_notify_contacts (los que reciben el aviso de bodega) ven los WR cuyo consignee contiene su consignee_hint; usuarios activos de dbo.users con correo Gloval entran como personal y eligen cliente.
