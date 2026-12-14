# Parche API QBO-FACTURAR-14DIC

Base: deploy/api_wr_aviso_11dic/api_wr_notas_envio_12dic.zip (vivo desde 12-dic 15:33Z).
Agrega la función `qbo-facturar` (facturas y bills de Embarques -> QuickBooks USA). Código fuente:
GES rama claude/project-thread-p03hlr (server/functions/qbo/qbo-facturar.ts, facturar-payload.ts, client.ts qboPost).
SQL requerido: 265 (hilo Embarques) y 266_qbo_envio_documentos.sql.

- facturar.iife.js = esbuild de esa rama (iife, global __G1_QBO_FACT); patch_facturar.py lo inserta antes de
  `var CDC_MAX_DIAS, qboSync, qboTokenRefresh;` y lo agrega a fns5. Copia las demás entradas del zip tal cual (mismos permisos).
- sha256 dist/index.js: 2fb09bd1e3fcf6562a708fb91e640a6bdf5a1dd474bb89b616e27d3302d781d2
- Apagado por defecto: no corre ni con timer ni con botón hasta poner QBO_FACTURAR_ON=1 en gloval-one-api-prod
  (timer cada 5 min). Sin esa variable el API se comporta igual que el vivo.
- Reversa: volver a publicar deploy/api_wr_aviso_11dic/api_wr_notas_envio_12dic.zip.
