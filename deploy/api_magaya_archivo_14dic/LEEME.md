# API: copia completa de Magaya a Azure Blob (MAGAYA-ARCHIVO, 14-dic-2026)

Zip = vivo `deploy/api_wr_aviso_11dic/api_wr_notas_envio_12dic.zip` (rama claude/project-thread-hsg316)
+ `magaya_archivo_append.js` agregado al final de `dist/index.js` (nada más cambia).
sha256 dist/index.js: ce2be88acd57417dfe230116f6f75659ae77d5b171fcdff4d18ab02f84d125dd

Agrega 2 funciones:
- timer `magaya-archivo--cada-10-min` (solo 23:00-12:59 UTC = 18:00-07:59 NY; USA solo :00-:27 y nunca 04-09 UTC).
- http `GET/POST /api/magaya-archivo` (header x-gloval-system-key): avance; `{"accion":"prueba",...}` una ventana; `{"accion":"mover",...}` reposiciona un cursor.

Guarda en el contenedor `magaya-archivo` (cuenta AZURE_STORAGE_ACCOUNT):
`<OF>/<TIPO>/<AÑO>/<desde>_<hasta>/pNNNN.xml.gz` (páginas de 50 documentos, XML completo de Magaya) + `manifest.json`;
`<OF>/_entidades/<fecha>.xml.gz`; `_estado/<OF>.json`.

Pausar sin publicar: app setting TIMERS_PAUSADOS += `magaya-archivo--cada-10-min` (y POST syncfunctiontriggers).
Reversa: volver a publicar `deploy/api_wr_aviso_11dic/api_wr_notas_envio_12dic.zip`.

## Zip combinado para publicar (14-dic ~6:05 p.m. NY)
`api_magaya_archivo_qbo_facturar_14dic.zip` = `api_magaya_archivo_14dic.zip` + parche QBO-FACTURAR-14DIC
(`patch_facturar.py` de la rama claude/project-thread-p03hlr, deploy/api_qbo_facturar_14dic/; qbo-facturar apagada
hasta QBO_FACTURAR_ON=1). sha256 dist/index.js: 1764024bbdbfff776ac9c413f4bec6ddc66d36565a14d1fd195a32af410bb4b1.
PRÓXIMO deploy parte de este zip. Reversa: `deploy/api_wr_aviso_11dic/api_wr_notas_envio_12dic.zip`.
