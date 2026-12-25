# api_qbo_ec_pagos_25dic (25-dic-2026)

= deploy/api_qbo_multi_25dic/api_qbo_multi3_25dic.zip (vivo b89da52) + qbo_ec_pagos_block.js al final de dist/index.js
(bloque "QBO-EC-PAGOS ... fin QBO-EC-PAGOS"). Zip armado copiando cada entrada del zip vivo (mismos permisos), solo cambia dist/index.js.

Ruta nueva POST api/qbo-ec-pagos (pantalla Finanzas → QuickBooks → "Ecuador · Aplicar pagos", front GES 20f4a82):
acciones config | clientes {q} | cliente {id} | registrar {...soloVer} | recientes. Lo abierto del cliente = reporte
AgedReceivableDetail de QBO EC (facturas y créditos sin aplicar: asientos TRANSF-/CRUCE- del cargador, notas de crédito).
registrar crea un Payment con LinkedTxn (Invoice / JournalEntry / CreditMemo).

Seguridad (app settings):
- QBO_EC_PAGOS_EMAILS (por defecto Andrés y Cindy).
- QBO_EC_PAGOS_ESCRIBIR = '1' para escribir en QBO. Sin eso, todo es simulación.
- QBO_EC_PAGOS_DESDE (por defecto 2027-01-01): cobros con dinero solo con fecha >= esa (hasta 31-dic entran desde Magaya).
- Bitácora: blob qbo-ecuador/pagos/log/<fecha>.jsonl.

Reversa: apuntar PUBLICAR_API.txt a deploy/api_qbo_multi_25dic/api_qbo_multi3_25dic.zip

pagos2 (25-dic 22:1xZ, Andrés eligió "Ya, solo para cruzar créditos"): escritura ENCENDIDA por defecto
(QBO_EC_PAGOS_ESCRIBIR = '0' la apaga sin publicar). Cobros con dinero siguen solo desde QBO_EC_PAGOS_DESDE (2027-01-01).
api_qbo_ec_pagos2_25dic.zip = multi3 + bloque actual. Reversa: api_qbo_ec_pagos_25dic.zip (escritura apagada).

pagos3 (25-dic 22:2xZ, Andrés: "aplica las facturas viejas"): acciones de sistema (x-gloval-system-key, vía n8n 9awz6D6K3fUqmnJ5
body {ruta:'qbo-ec-pagos', accion:...}): cruzar_lote {hasta, segundos, soloVer, clientes?, reiniciar?} cruza por cliente créditos
y facturas con fecha <= hasta (FIFO, Payments de US$ 0; verifica saldo del cliente antes/después y para si cambia);
cruzar_revertir {ids}; cruzar_estado {hasta}. Log de pagos creados: blob qbo-ecuador/pagos/cruce/log.jsonl.
Reversa del API: api_qbo_ec_pagos2_25dic.zip. Reversa de los cruces: cruzar_revertir con los ids del log.

pagos4 (25-dic 22:2xZ): arreglo "Property CurrencyRef not found for Entity Customer" (consultas con select *) + lectura (config/clientes/cliente) con system key para pruebas. Reversa: api_qbo_ec_pagos3_25dic.zip.

pagos5 (25-dic 22:3xZ): un asiento con varias líneas de C/C (el reporte lo trae en varias filas con el mismo id) se suma en un solo documento (antes la pantalla lo mostraba repetido y "registrar" rechazaba montos). Reversa: api_qbo_ec_pagos4_25dic.zip.
