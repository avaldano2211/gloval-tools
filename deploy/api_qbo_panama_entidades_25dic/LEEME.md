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
