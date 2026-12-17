# API qbo_peru_carga_17dic

= api_qbo_pe_connect_17dic.zip + bloque QBO-PERU al final de dist/index.js (qbo_peru_append.js).

- Cargador Magaya Perú -> QBO Perú (realm 9341458596192961), espejo al centavo.
- Fuente: dbo.qb_hist_magaya_raw company='PE'. Estado: blob contenedor qbo-peru (estado/*.log, config.json, ultima.json, corridas/).
- Timer qbo-peru--cada-10-min: trabaja solo si config.activo=true (arranca APAGADO).
- HTTP /api/qbo-peru (x-gloval-system-key): GET estado; POST accion config | correr {desde,hasta} | consulta {q} | reporte | cuadre {desde,hasta} | estado_clave.
- Fuentes: qp_core.mjs (parser), qp_loader.mjs (cargador), qp_azure.mjs (Azure), t3.mjs (prueba en seco).
- Reversa: PUBLICAR_API.txt -> deploy/api_qbo_pe_connect_17dic/api_qbo_pe_connect_17dic.zip
