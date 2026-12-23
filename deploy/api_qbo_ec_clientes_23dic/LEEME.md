# api_qbo_ec_clientes_23dic

Base: `deploy/api_qbo_ec_ar_22dic/api_qbo_ec_ar3_22dic.zip`. clientes2 = + acción "lista" (lista de Cindy, dist/lista_clientes_cindy_23dic.json). Reversa: api_qbo_ec_clientes_23dic.zip (o la base).

Pedido (Andrés/Janeth, 23-dic): facturas de QBO Ecuador salían sin RUC, dirección ni teléfono. Causa: el cargador
Magaya→QBO EC creaba cada cliente solo con el nombre.

Cambios (`armar.py base.zip salida.zip`):
- `qec_nucleo_patch.js` (antes del núcleo EC): `__qeEntDet` (RUC=EntityID, dirección de facturación, teléfono,
  correo fact. electrónica), `__qecCampos` (RUC como 1ª línea de la dirección, Tel como línea, PrimaryPhone,
  PrimaryEmailAddr, PrimaryTaxIdentifier), `__qecGuardar` (reintenta sin RUC/correo si QBO los rechaza).
- `__qeEnt` lleva `det`; `entidad0` crea clientes/proveedores con esos datos y reusa clientes ya creados
  con la marca `MAGAYA-EC:<guid>` (mapa `porGuid` en `cargarCatalogos`).
- `qec_clientes_append.js`: POST `/api/qbo-ecuador-clientes` `{soloVer, segundos, crear, facturas, facturasDesde,
  facturaIds, limite, ids}`; `{accion:'cliente', id}` solo lectura; GET = última corrida.
  Lee la lista de entidades `magaya-archivo/EC/_entidades/<fecha>.xml.gz` (la más nueva).
  Reversa por registro en `qbo-ecuador/clientes/reversa/<fecha>.jsonl`.


## clientes3 (23-dic)
Sobre la misma base. Revisiones de la lista de Cindy: (1) si la fila no trae calle/teléfono/ciudad se conserva lo que QBO tenía; (2) no se crea un cliente si su identificación ya está en un cliente QBO (sale en noCreadosMismaId); (3) nombres QBO con entidades &#x..; se decodifican al comparar; (4) un cliente hallado solo por nombre de OTRA entidad Magaya con RUC distinto no se toca (ANKER Colombia/Panamá); (5) misma identificación repetida en la lista: gana la fila con más datos (CEDAL). Reversa: api_qbo_ec_clientes2_23dic.zip.

## clientes4 (23-dic, sin publicar hasta 6 p.m.)
+ accion 'proveedores' (lista PROVEEDORES-MAGAYA.xlsx de Andrés -> lista_proveedores_ec_23dic.json, 2.503 filas; empareja por estado ent|guid|vendor|moneda y nombre) y accion 'facturas' (copia BillAddr del cliente a facturas emitidas; se detiene si cambia total/saldo). Correos: se quitan <>[]() antes de validar. Reversa: api_qbo_ec_clientes3_23dic.zip.
- clientes5: proveedores con filas repetidas del mismo nombre -> gana la más completa; nombre suelto (S.A vs S.A., caracteres rotos) para emparejar y para proveedores QBO extra del mismo nombre; 13 dígitos terminados en 001 = RUC. Reversa: clientes4.
- clientes6: TaxIdentifier enmascarado por QBO se toma como igual (si no, re-actualizaba todo). Reversa: clientes5.
- clientes7: proveedores con dirección en máx 3 líneas (QBO pierde Line4/5 en Vendor) y país-en-región de QBO cuenta como igual. Reversa: clientes6.
- clientes8: facturas con facturasHasta (ventanas). Reversa: clientes7.
