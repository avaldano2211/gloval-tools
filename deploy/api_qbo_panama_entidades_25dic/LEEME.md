# QBO Panamá: clientes y proveedores completos (25-dic-2026)

Pedido de Andrés: "replica todos los clientes y proveedores con su información completa".

- Base: `deploy/api_magaya_wr_25dic/api_magaya_wr_25dic.zip` (el vivo según PUBLICAR_API.txt).
- Cambio: se agrega el bloque `pa_entidades.js` (QBO-PA-ENTIDADES) después de `===== fin QBO-PANAMA =====` en `dist/index.js`. Nada más cambia.
- Ruta nueva: `POST /api/qbo-panama-clientes` `{ soloVer?, segundos?, crear?, limite?, ids? }` (x-gloval-system-key).
  Lee `PA/_entidades/` (lista de entidades de Magaya Panamá), completa clientes (Notes MAGAYA-PA:<guid>) y proveedores
  (estado del cargador `ent|guid|vendor|USD`) con RUC, dirección, teléfono y correo, y crea los que faltan
  (clientes: Client; proveedores: Vendor, Carrier, ForwardingAgent, CustomsBroker, WarehouseProvider; solo activos).
- Reversa de datos: `qbo-panama/clientes/reversa/<fecha>.jsonl` (versión anterior de cada cliente/proveedor; creados con creado:true).
- Reversa del API: volver PUBLICAR_API.txt a `deploy/api_magaya_wr_25dic/api_magaya_wr_25dic.zip`.

## api_qbo_panama_borrados_25dic.zip (25-dic, sobre api_qbo_panama_entidades_25dic.zip)
- Agrega `pa_borrados.js` (QBO-PA-BORRADOS) después de `===== fin QBO-PA-ENTIDADES =====`.
- `POST /api/qbo-panama-borrados { desdeImport?, aplicar?: [guids] }`: documentos borrados en Magaya PA (están en raw pero no
  en la recopia completa del 25-dic). Con `aplicar`: respaldo del XML en `qbo-panama/borrados/reversa/`, marca Voided en raw y
  pone los GUID en config.rehacer (el timer borra el objeto QBO y sus asientos).
- Caso que lo motivó: cheque 1954 (2-nov-2026) está dos veces; la versión a "JESSICA SANTAMARIA" (vendedora) se borró en Magaya.
- Reversa del API: volver PUBLICAR_API.txt a `api_qbo_panama_entidades_25dic.zip`.

## api_qbo_panama_diario_25dic.zip (25-dic, sobre api_qbo_panama_borrados_25dic.zip)
- Agrega `pa_ref.js` (QBO-PA-ENTIDADES-REFRESCAR) después de `===== fin QBO-PA-BORRADOS =====`.
- `POST /api/qbo-panama-entidades-refrescar {}`: GetEntities de Magaya PA -> magaya-archivo `PA/_entidades/<hoy>.xml.gz` (no toca _estado).
- Lo usa el n8n diario de Panamá (Andrés: "actualizar todos los días hasta el 31 de diciembre").
- Reversa del API: volver PUBLICAR_API.txt a `api_qbo_panama_borrados_25dic.zip`.
