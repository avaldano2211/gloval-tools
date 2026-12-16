Zip = deploy/api_cmm_vistas_14dic/api_cmm_vistas_14dic.zip (vivo d930585) con magaya-archivo nuevo: reintenta la ventana con sesión nueva ante access_denied y acción cargar_pk (hilo Pickups, proc job_pickup_importar_magaya_xml).
Reversa: PUBLICAR_API.txt -> deploy/api_cmm_vistas_14dic/api_cmm_vistas_14dic.zip

- 15-dic 02:0xZ: api_magaya_archivo_cargar_15dic.zip = reintento + accion "cargar" generica (PK -> dbo.job_pickup_importar_magaya_xml, SH -> dbo.job_emb_importar_magaya_xml). OK de Andres en tarjeta. Reversa: PUBLICAR_API.txt -> deploy/api_magaya_archivo_15dic/api_magaya_archivo_reintento_15dic.zip
- 15-dic 03:4xZ: api_magaya_archivo_cargos_15dic.zip = cargar_15dic + IN/BI en la accion cargar (dbo.job_emb_cargos_importar_magaya_xml, SQL 279). Reversa: PUBLICAR_API.txt -> deploy/api_magaya_archivo_15dic/api_magaya_archivo_cargar_15dic.zip
- 15-dic 10:5xZ: api_magaya_archivo_cr_15dic.zip = cargos_15dic + CR en la accion cargar (dbo.job_cr_items_importar_magaya_xml, oficina US->USA). Reversa: PUBLICAR_API.txt -> deploy/api_magaya_archivo_15dic/api_magaya_archivo_cargos_15dic.zip
- 15-dic 23:4xZ: api_magaya_archivo_ushora_15dic.zip = cr_15dic + USA usa la hora completa hasta 16-dic 04:00Z (QBO horario pausado, OK Andres en tarjeta). Reversa: PUBLICAR_API.txt -> deploy/api_magaya_archivo_15dic/api_magaya_archivo_cr_15dic.zip (igual a este pasado 04:00Z)
- 16-dic 00:4xZ: api_magaya_archivo_adjuntos_16dic.zip = ushora_15dic + accion adjuntos (copia adjuntos SH a <OF>/_adjuntos/SH/<GUID>/). OK de Andres en tarjeta. Reversa: PUBLICAR_API.txt -> deploy/api_magaya_archivo_15dic/api_magaya_archivo_ushora_15dic.zip

## 16-dic 01:0xZ: api_magaya_archivo_adjuntos2_16dic.zip
= adjuntos_16dic + arreglo: GetAttachment sin access_key (como magaya.ts de bodega; con access_key devolvía sin datos),
índices con fallas se rehacen, y enlace a Gloval One (SQL 300 dbo.job_emb_adjuntos_magaya: emb_adjuntos + copia a ops-documents/embarques/<carpeta>/mg-*).
Reversa: apuntar PUBLICAR_API.txt a deploy/api_magaya_archivo_15dic/api_magaya_archivo_adjuntos_16dic.zip.

## 16-dic 02:5xZ: api_magaya_archivo_adjuntos3_16dic.zip
= adjuntos2 + GetAttachment reintenta con access_key si no trae datos (Perú); devuelve muestra_sin_datos para diagnóstico.
Reversa: apuntar PUBLICAR_API.txt a deploy/api_magaya_archivo_15dic/api_magaya_archivo_adjuntos2_16dic.zip.

## 16-dic ~23:00Z: api_pricing_correos_16dic (hilo Pricing Perú)
- = adjuntos3_16dic + bloque al final de dist/index.js con 2 timers (pricing-correo-ofertas--cada-10-min, pricing-correo-cierres--lunes; SQL 324). Origen: gloval-tools arh1q8 179b988, carpeta deploy/api_pricing_correos_16dic/.
- Verificado: solo cambia dist/index.js, prefijo idéntico al vivo, node --check e import OK.
- Reversa: PUBLICAR_API.txt -> deploy/api_magaya_archivo_15dic/api_magaya_archivo_adjuntos3_16dic.zip
