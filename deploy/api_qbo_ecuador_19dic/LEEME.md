# QBO Ecuador: carga de la contabilidad de Magaya EC (19-dic-2026)

Hilo "Migrar contabilidad de Perú de Magaya a QuickBooks" (pedido de Andrés 19-dic: Ecuador completo desde el inicio, cuadre al centavo).

## carga1 (19-dic) — api_qbo_ecuador_carga1_19dic.zip
- Base: deploy/api_portal_tracking_18dic/api_portal_tracking12_19dic.zip (vivo 7e80b34) + bloque nuevo "QBO-ECUADOR núcleo ... fin QBO-ECUADOR"
  insertado después de "fin QBO-PERU". El bloque de Perú no cambia.
- Código: carga1/ (gen_ec.py genera qe_*.mjs desde el cargador de Perú qp_*.mjs: nombres __qe/QE_, moneda base USD,
  realm 9341458596113935, Key Vault qbo-ec-*, blob qbo-ecuador, company EC, marca MAGAYA-EC, ruta api/qbo-ecuador,
  timer qbo-ecuador--cada-10-min a :07/:17/...). Prueba en seco: `node te3.mjs <jsonl>` (1-dic: 0 errores, 67 cuentas, 0 diferencias).
- Ecuador: impuestos y retenciones por componente del grupo (IVA a 2010103009, retenciones a 1010302xxx / 2010103xxx);
  CxC de sistema QBO = Id 82 (Magaya 1010201001; si perdió el número se le devuelve al reactivarla).
- Importación: lee la copia blob magaya-archivo EC/<TIPO>/<año>/<s>_<e>/pNNNN.xml.gz (IN, BI, PM, CK, DP, JE desde 2012),
  achica el XML (~16%, documento interpretado idéntico) y lo sube a dbo.qb_hist_magaya_raw (company EC, range_day = CreatedOn)
  con qb_hist_magaya_raw_upsert. Se detiene si la base pasa 85% de su tamaño máximo. Avance qbo-ecuador/importar.json.
- Acciones POST /api/qbo-ecuador: las mismas de Perú + importar {segundos, soloVer} + conteo.
- Reversa: publicar api_portal_tracking12_19dic.zip (el bloque EC no toca nada más). Pausar: config activo=false.

## carga2 (19-dic ~01:05Z)
- QBO Ecuador tiene impuesto a las ventas activo: facturas/NC fallaban ("tasa impositiva a las ventas", 6000). Cada línea de venta lleva TaxCodeRef "No VAT" (Id 10, 0%; env QBO_EC_TAXCODE). El IVA/retenciones siguen como líneas propias.
- Base: deploy/api_portal_tracking_18dic/api_portal_tracking15_19dic.zip. Reversa: ese zip.

## carga3 (19-dic ~01:50Z)
- config.paralelo (1-8, defecto 3): facturas/bills simultáneos. Acción config {paralelo}.
- Base: api_qbo_ecuador_carga2_19dic.zip. Reversa: ese zip.

## carga4 (19-dic ~02:35Z)
- Nombres de cuenta Magaya sin número con entidades XML (&#x00e9;) se decodifican antes de buscar (ej. "Ingreso por Flete Aéreo", creada en QBO EC Id 424).
- Factura con número repetido en Magaya (QBO 6140): reintenta con DocNumber + "-" + 4 primeros del GUID.
- Base/reversa: api_qbo_ecuador_carga3_19dic.zip.

## carga5 (20-dic ~03Z) api_qbo_ecuador_carga5_20dic.zip
Base = api_portal_tracking17_19dic.zip (vivo). Reversa = api_portal_tracking17_19dic.zip.
Cambio: facturas/bills cuyo total Magaya difiere 1-2 centavos de cargos+IVA-retención (11 docs ene-2024, no_cuadra):
la diferencia se suma a la línea de impuesto mayor (o línea mayor sin impuesto). CxC/CxP quedan iguales al total Magaya.
Prueba en seco dia_2026-12-01: 0 diferencias, 67 cuentas, 584 docs.

## carga6 (21-dic ~11Z) api_qbo_ecuador_carga6_21dic.zip
Base = api_qbo_ecuador_carga5_20dic.zip (vivo). Reversa = carga5.
Cambio: barrido (docs con fecha < cursor que no están en QBO) en orden de fecha, facturas/bills en paralelo (config.paralelo),
y con todo el tiempo de la corrida cuando cursor > hasta. Motivo: ventanas cortadas por tiempo avanzaban el cursor y dejaron
~10k docs atrasados que el barrido serial cargaba a ~150 por corrida.

## carga7 (21-dic ~17Z) api_qbo_ecuador_carga7_21dic.zip
Base = carga6 (vivo). Reversa = carga6.
Cambio: comparar_pedir (cuadre por mes/entidad) lee el mayor Magaya ano por ano; antes cargaba los ~285k XML de una vez y la funcion (tope 30 min) no terminaba.
