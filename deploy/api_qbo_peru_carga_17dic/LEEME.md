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

## carga6 (17-dic 03:5xZ)
- Arreglo de raíz de la CxC: la CxC de sistema de QBO de cada moneda (Id 582 USD, Id 224 PEN) pasa a llevar el número
  Magaya principal (121200002 / 121300001) y las cuentas que tenían ese número pasan a 1211 / 1213 (acción "cuenta").
  Las líneas de asientos ya cargados se mueven con la acción "mover_je" {de, a}. La reclasificación por documento queda
  solo para facturas cuya CxC Magaya no es la principal (p. ej. relacionadas 131200002, anticipos), con el cliente en cada línea.
- Reversa: PUBLICAR_API.txt -> carga5 (o carga4); cuentas: reversa/cuenta-*.json en el blob qbo-peru.

## carga7 (17-dic ~04:1xZ)
- Reclasificación de CxC: la consulta del total en soles usa `select *` (QBO no deja pedir HomeTotalAmt en el SELECT; daba error 4001 y dejaba 586 documentos sin reclasificar, p. ej. CxC relacionadas 131200002).
- Asientos con número repetido: dos candidatos más con el rol (`num6-guid8-rol`, `guid14-rol`); el cheque 41 (a693eefb) chocaba con su propia otra parte.
- `comparar`: las filas del TrialBalance de QBO no traen type 'Data'; ahora se leen por ColData[0].id.
- Reversa: PUBLICAR_API.txt → deploy/api_qbo_peru_carga_17dic/api_qbo_peru_carga6_17dic.zip

## carga8 (17-dic ~05:5xZ) — parte de deploy/api_magaya_transaccion_17dic (otro hilo, = carga7 + magaya-archivo transaccion)
- Armado: armar2.py <nombre> <zip base>: reemplaza solo el bloque QBO-PERU dentro de dist/index.js del zip base.
- CxC: QBO NO respeta ARAccountRef y elige la CxC de la moneda por su cuenta (hoy la que tiene número 1211 / 1213, aunque se cambie quién la tiene). Ahora el cargador guarda la CxC REAL que QBO usó (ARAccountRef de la respuesta, o se lee el documento) y si no es la de Magaya hace el asiento RC con el cliente. Si es la misma, corrige el redondeo de soles de QBO (cuenta FX de sistema) para que la CxC quede con los soles exactos de Magaya.
- Relleno: documentos ya cargados con rc 'no' sin rv=2 se revisan de nuevo (paso 0 de cada corrida, hasta la mitad del tiempo).
- Reversa: PUBLICAR_API.txt → deploy/api_magaya_transaccion_17dic/api_magaya_transaccion_17dic.zip

## carga9 (17-dic ~07:3xZ) — sobre carga8 (reversa = api_qbo_peru_carga8_17dic.zip)
- HALLAZGO: QBO devuelve en ARAccountRef la cuenta pedida (582/224) pero contabiliza facturas/NC/cobros en la CxC
  que lleva el número 1211 (USD, Id 593) / 1213 (PEN, Id 276). carga8 confiaba en ARAccountRef: no reclasificó nada
  desde el intercambio de 03:48Z (comparar al 31-dic-2023: 1211 = +3.067.821,95; 121200002 = −3.067.821,94).
- reclasificarCxc: la CxC de origen es SIEMPRE la del número 1211/1213 (cxcSistema). Marca rv 3.
- Paso 0 del timer: lee el MAYOR (GeneralLedger) de 1211 y 1213; cada factura/NC/cobro ahí con rv < 3 se rehace:
  borra sus RC anteriores (y sus "parte|guid|RC*"), y crea el RC completo cuenta real → cuenta Magaya (+ redondeo TC).
- Incluye el arreglo 2091fa9 (aplicaciones en 0 se ignoran).

## carga10 (17-dic ~09:5xZ) — sobre carga9 (reversa = api_qbo_peru_carga9_17dic.zip)
- HALLAZGO: un cobro (Payment) descarga cada factura aplicada en la CxC donde ESA factura quedó: 1211/1213 si es
  posterior al intercambio de cuentas, 582/224 (= 121200002/121300001) si es anterior. carga9 reclasificaba el cobro
  entero desde 1211 → residuo en 1211 (+152.182,34 al 31-may-2024).
- reclasificarCxc (Payment): lee el cobro en QBO, reparte por factura aplicada (sistemaIds = facturas/NC que el mayor
  de 1211/1213 muestra + las creadas en la corrida) y reclasifica a la cuenta Magaya solo lo que no esté ya en ella. rv 4.
- Paso 0: rehace cobros del mayor de 1211/1213 con rv < 4 y todos los cobros rv 3 (hechos con la regla de carga9).
- OJO: el reporte GeneralLedger de 593 incluye la subcuenta 614 (121100001, cuenta Magaya legítima).

## carga11 (17-dic ~10:5xZ) — sobre carga10
- Problema: el paso 0 de carga10 rehízo los RC de cobros, pero en el estado quedaron apuntando a asientos RC ya
  borrados (p. ej. Payment 7569 -> JE 24107 inexistente). En el mayor de 1211 hasta jun/jul-2024 no hay ningún RC
  de cobro: 1211 al 31-may-2024 = -3.437.993,96. Los cobros nuevos (ago-2024) sí quedan bien.
- Arreglo: paso 0 verifica UNA vez (config.rcVerificado11) que existan en QBO todos los asientos RC del estado;
  los documentos con RC inexistente quedan sin RC (rc/rv null, partes RC en null) y el mismo paso 0 los rehace.
- Guarda: los Ids borrados en la corrida (L.borrados) no se reutilizan aunque la consulta por DocNumber los devuelva.
- Resumen: rcVerif {asientos, faltaban, docs} y rcMuestra (8 docs rehechos con Ids borrados/nuevos).
- Reversa: api_qbo_peru_carga10_17dic.zip.

## carga12 (17-dic ~11:1xZ) — sobre carga11
- Causa real: el asiento RC se crea con requestid fijo (guid+rol+número). Tras borrarlo, QBO devuelve el asiento
  YA BORRADO para el mismo requestid (idempotencia) y no crea nada: así carga9/10/11 "rehacían" RC con Ids borrados.
  carga11 verificó 8.123 RC: faltaban 1.451 (1.449 documentos) y los volvió a rehacer con el mismo defecto.
- Arreglo: los RC llevan la corrida (fecha de inicio) en el requestid; si QBO devuelve un Id borrado -> error rc_id_borrado.
- Verificación de RC otra vez (bandera config.rcVerificado12).
- Reversa: api_qbo_peru_carga11_17dic.zip.

## carga13 (17-dic ~12:4xZ) — sobre carga12
- Tras carga12: 1211 al 31-may-2024 = -39,90 (antes -3,44 M). Queda 1213 = -4.583,82 / 121300001 = +10.325,08.
- Causa: 121300001 (Id 224) es SUBCUENTA de 1213 (Id 276); el mayor de 1213 la incluye. Las facturas/cobros
  anteriores al intercambio (que QBO dejó en 224 = cuenta de Magaya) se tomaron como "en sistema" y recibieron RC
  1213 -> 224 (facturas -14.768,28, cobros +10.184,46).
- Arreglo: el paso 0 solo toma filas de la sección propia de 1211/1213; documentos en una subcuenta con RC se
  rehacen forzados (resumen.rcForzados). Factura/NC fuera de sistemaIds -> rc 'no'.
- Reversa: api_qbo_peru_carga12_17dic.zip.

## carga14 (preparada 17-dic, NO publicada aún) — sobre carga13
- Facturas y bills seguidos se cargan de a 2 en paralelo (QP_PARALELO; QBO admite ~500 llamadas/min por empresa;
  hoy vamos ~200/min). Clientes/proveedores/items con candado para no duplicarse. Fuentes en carga14/.
- Reversa: api_qbo_peru_carga13_17dic.zip.

## carga15 (17-dic ~13:2xZ)
- Base: deploy/api_magaya_dia_17dic/api_carga14_magaya_dia_17dic.zip (vivo bc89598), solo cambia el bloque QBO-PERU.
- Problema: 1211 al 31-may-2024 = -39,90. QBO descarga la factura pagada completa por su saldo en soles a la tasa de la FACTURA,
  no a la del cobro; el RC del cobro usaba los soles de Magaya prorrateados -> 9 cobros 2023 dejaban centavos/soles en 1211.
- Arreglo: el paso 0 pide el mayor de la CxC de sistema con importe (subt_nat_home_amount); si cobro + sus RC no dan 0,
  rehace el RC (forzado) con el importe real del mayor (L.pagoHome). Resumen: rcPagosDescuadre.
- Reversa: publicar deploy/api_magaya_dia_17dic/api_carga14_magaya_dia_17dic.zip.
- carga15b = carga15 + MAGAYA-ARCHIVO de siuela 4efccd3 (acción diag_adjunto, pedido del hilo Copiar Magaya). ESTE es el que se publica.

## carga16b (17-dic, armado, SIN publicar)
- Base: carga15b (vivo 54e67aa). Cambia el bloque QBO-PERU y el MAGAYA-ARCHIVO pasa a siuela 27262ea (arreglo adjuntos PE, hilo Copiar Magaya).
- Problema: documentos que fallaron en versiones anteriores nunca se reintentaban (solo los enlace_pendiente). Ej.: factura
  F001-7710 (2024-01-07) y bill F103-864794 (2023-10-01) no están en QBO; sus cobros/cheques quedan en pendientes para siempre.
- Arreglo: paso 1b "barrido": GUID de Magaya PE con range_day < cursor que no estén en estado (ni anulados ni pendientes)
  se procesan, hasta 1/4 del tiempo de la corrida. Anulados quedan marcados (anulado|guid|). Resumen: barrido{faltan,hechos,errores}.
- Reversa: publicar api_qbo_peru_carga15b_17dic.zip.

## carga17 (17-dic)
- tasa_imposible ya no frena: Bill/VendorCredit sin tasa exacta usan la tasa de la línea más grande y la diferencia de soles por línea va en un asiento "AJ" (cuenta de la línea contra la CxP del proveedor). En asientos, líneas con dólares sin soles (h=0) van a tasa ~0 y líneas sin tasa exacta llevan ajuste solo-soles (+0,01/-0,01 contra la puente).
- Barrido usa hasta la mitad de la corrida (antes 1/4).
- Zip: api_qbo_peru_carga17_17dic.zip (= carga16b + carga17). Reversa: api_qbo_peru_carga16b_17dic.zip.

## carga18 (17-dic)
- Desde ago-2025 Magaya usa cuentas de sistema "Ocean/Air/Ground Freight Income/Cost" (QBO 266-271), subcuentas de 104/105 inactivas: QBO rechazaba la reactivación ("Active el cuenta principal primero") y eso trababa TODA la corrida (1.663 errores 17:21Z). Ahora se reactiva primero la cuenta padre; si una reactivación falla solo fallan los documentos que usan esa cuenta (cuenta_inactiva).
- Zip api_qbo_peru_carga18_17dic.zip (= carga17 + esto). Reversa: api_qbo_peru_carga17_17dic.zip.

## carga19 (18-dic)
- Facturas/NC sin tasa exacta (F001-12748, F001-10030): tasa de la línea mayor + asiento "AJ" (diferencia de soles por línea de ingreso contra la cuenta FX de QBO; el RC de la CxC manda lo mismo al revés a FX, que queda en 0).
- Cobros/cheques/asientos con todo en 0 se marcan Vacio (antes error sin_lineas).
- Zip api_qbo_peru_carga19_18dic.zip (= carga18 + esto). Reversa: api_qbo_peru_carga18_17dic.zip.

## carga20 (18-dic) — parte de api_portal_tracking3_18dic.zip (portal Gloval Tracking)
- Cuadre por MES y por ENTIDAD: acción comparar_pedir {hasta} -> el timer (siguiente tick) calcula y guarda comparar/<hasta>.json; comparar_leer {hasta, parte: meses|mes|entidades}.
- Factura/NC en 0: RC marcado 'no' (antes rcErr sin_lineas cada corrida).
- Reversa: deploy/api_portal_tracking_18dic/api_portal_tracking3_18dic.zip.

## carga21 (18-dic ~04:58Z) — api_qbo_peru_carga21_18dic.zip (base: carga20 vivo, con portal tracking3)
- Cuadre 2026-12-16 (comparar): ingresos, costo y utilidad bruta IGUALES al centavo en los 43 meses. Diferencias: cobro 3057124 (9.870,32) y cheque 750 (1.630,43) sin cargar; centavos de TC en CxP USD y cuenta FX de QBO.
- Cuenta QBO nueva id 633 "Cuentas por cobrar - USD" (AR, USD, número 9999902) = cuenta de sistema Magaya sin número; QP_SIN_NUMERO la mapea. Comparación usa la clave N: para la 633.
- comoAsiento: descuadre de 1-2 centavos guardado así en Magaya va a la puente 9999901.
- Cuentas QBO sin número se mapean por nombre a la cuenta Magaya sin número del mismo nombre.
- Reversa: publicar api_qbo_peru_carga20_18dic.zip.

## carga22 (18-dic ~06:00Z) — api_qbo_peru_carga22_18dic.zip (base: carga21 vivo)
- Ediciones en Magaya: huella contable por documento (qpHuella) guardada en estado (hx). Paso 1c del timer revisa los
  documentos con range_day >= hasta-8 (config.edicionesDias): si la huella cambió, rehacer(): borra sus asientos (AJ/RC/
  asiento) y ACTUALIZA en su lugar el objeto principal (factura/bill/cobro: mantiene enlaces), requestid con versión (#vN).
  Anulado después de cargado: se borra en QBO. La primera vez sin hx solo guarda la huella (línea base).
- config.rehacer = [GUIDs] fuerza rehacer en la próxima corrida (acción config acepta rehacer y edicionesDias).
- Acción comparar_cuenta {num, desde, hasta}: mayor QBO por GUID vs mayor Magaya por documento.
- Alias de cuentas sin número no pisa las de QP_SIN_NUMERO (el cuadre mostraba fondos no depositados duplicado).
- Reversa: publicar api_qbo_peru_carga21_18dic.zip.

## carga23 (18-dic)
- rehacer (carga22) no limpiaba las claves parte|guid|* (RC1, AJ1, partes de asiento): comoAsiento reutilizaba los Id de asientos ya borrados y el RC nuevo no se creaba (F001-19544 y F001-19546 quedaron con su CxC en 1211). Ahora borra esos asientos y limpia las claves.
- Zip: api_qbo_peru_carga23_18dic.zip (= carga22 vivo + este cambio). Reversa: api_qbo_peru_carga22_18dic.zip.

## carga24 (18-dic)
- Centavos de TC: QBO manda a su cuenta FX de sistema ("ganancias o pérdidas de cambio") centavos de redondeo; en Magaya están en la CxP. Acción centavos_fx_ver {desde,hasta} (solo muestra) y config.centavosFx={desde,hasta}: el timer (paso 1d) hace por documento un asiento "CX" (solo soles) de la cuenta FX a la CxP del documento (cabecera o la CxP de mayor importe). Se guarda en estado .cx y rehacer lo borra.
- Zip: api_qbo_peru_carga24_18dic.zip (= carga23 vivo + esto). Reversa: api_qbo_peru_carga23_18dic.zip. Para deshacer los CX: borrar los asientos con DocNumber *-CX*.

## carga25 (18-dic)
- El timer ya no sale temprano (cursor > hasta) si hay config.centavosFx o config.rehacer pendientes: los procesa cada 10 min en vez de una vez por hora.
- Zip: api_qbo_peru_carga25_18dic.zip (= carga24 vivo + esto). Reversa: api_qbo_peru_carga24_18dic.zip.

## 19-dic: fuente qp_azure.mjs con route 'api/qbo-peru' (igual al vivo desde portal v12). Ecuador sigue en deploy/api_qbo_ecuador_19dic/.
