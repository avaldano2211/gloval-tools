# API qbo_peru_carga_17dic

= api_qbo_pe_connect_17dic.zip + bloque QBO-PERU al final de dist/index.js (qbo_peru_append.js).

- Cargador Magaya Perú -> QBO Perú (realm 9341458596192961), espejo al centavo.
- Fuente: dbo.qb_hist_magaya_raw company='PE'. Estado: blob contenedor qbo-peru (estado/*.log, config.json, ultima.json, corridas/).
- Timer qbo-peru--cada-10-min: trabaja solo si config.activo=true (arranca APAGADO).
- HTTP /api/qbo-peru (x-gloval-system-key): GET estado; POST accion config | correr {desde,hasta} | consulta {q} | reporte | cuadre {desde,hasta} | estado_clave.
- Fuentes: qp_core.mjs (parser), qp_loader.mjs (cargador), qp_azure.mjs (Azure), t3.mjs (prueba en seco).
- Reversa: PUBLICAR_API.txt -> deploy/api_qbo_pe_connect_17dic/api_qbo_pe_connect_17dic.zip

## carga4 (17-dic 03:4xZ)
- Pendientes con motivo: ultima.json trae pendientesDet [{g, m}] (qué documento espera y a cuál aplica).
- Acción POST {accion:"doc", guids:[...], maxXml} (solo lectura): fila cruda de qb_hist_magaya_raw PE + documento interpretado.
- Métricas QBO por corrida (qboStats, qboMs, msTotal) y respeto de Retry-After en 429.
- Asientos con número repetido en Magaya (cheques de distintos bancos): prueba número, número-rol y número-guid; requestid incluye el número.
- Reversa: PUBLICAR_API.txt -> deploy/api_qbo_peru_carga_17dic/api_qbo_peru_carga3_17dic.zip

## carga5 (17-dic 04:0xZ)
- QBO ignora ARAccountRef en facturas, notas de crédito y cobros (los manda a su CxC por defecto: USD 1211, PEN 1213).
  Cada documento nativo de CxC lleva un asiento de reclasificación (DocNumber <num>-RC1) a la cuenta de Magaya, con el mismo
  cliente; la diferencia de redondeo que QBO manda a "Ganancias o pérdidas de cambio" se anula ahí mismo. 1211/1213 quedan en 0.
  Los ya creados se reclasifican solos al inicio de cada corrida (estado rc).
- Acción {accion:"comparar", hasta}: balance de comprobación de QBO por número Magaya vs mayor de Magaya (cargado y total).
- Cuadre por FECHA del documento (no por ventana de extracción).
- Reversa: PUBLICAR_API.txt -> deploy/api_qbo_peru_carga_17dic/api_qbo_peru_carga4_17dic.zip
