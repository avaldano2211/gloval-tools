# api_qbo_panama_diario2_25dic.zip (25-dic-2026)

= deploy/api_sin_webhook_pruebas_25dic/api_sin_pruebas.zip (vivo f29c4aa6, sin funciones de pruebas Orchestrator; hilo bodega, e2980cf)
+ bloque QBO-PA-ENTIDADES-REFRESCAR (pa_ref.js) insertado tras "// ===== fin QBO-PA-BORRADOS =====" en dist/index.js.

Ruta nueva: POST api/qbo-panama-entidades-refrescar -> GetEntities Magaya PA a magaya-archivo PA/_entidades/<hoy>.xml.gz (no toca _estado).
Probado: node --check y carga de funciones (qbo-panama, -clientes, -borrados, -entidades-refrescar). Único cambio frente a la base: +41 líneas.
Reversa: apuntar PUBLICAR_API.txt a deploy/api_sin_webhook_pruebas_25dic/api_sin_pruebas.zip.
Lo usa n8n 8sat2rkRP6cbYYcr (QBO Panamá diario, 3:30 a.m. NY hasta 31-dic).
