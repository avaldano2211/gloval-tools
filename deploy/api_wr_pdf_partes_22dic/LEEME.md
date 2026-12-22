# WR-PDF-PARTES-22DIC

PDF del WR (wh-wr-pdf / avisos) con direccion y contacto de Shipper y Consignee, nombre del Supplier,
numero de factura del proveedor y nombre del chofer, como el PDF de Magaya. Pedido de Andres 22-dic (WR 783653).

- PUBLICADO 22-dic (Andres "publicalo ya"): api_wr_pdf_partes_22dic.zip = api_qbo_ecuador_carga7_21dic.zip + este parche.
- Para el portal: api_wr_pdf_partes_tracking18_22dic.zip = deploy/api_portal_tracking_18dic/api_portal_tracking18_22dic.zip (= carga7_21dic + Gloval Tracking v18) + este parche. Solo cambia dist/index.js (patch_partes.py).
- fetchFullWr guarda las partes en blob wh-notices/_partes/<wr>.json. Si un WR no las tiene, el PDF las pide a Magaya una vez (1 GetTransaction) y las guarda.
- Nunca usa <Notes> de las entidades (regla 18-dic).
- Reversa: apuntar deploy/PUBLICAR_API.txt a deploy/api_qbo_ecuador_19dic/api_qbo_ecuador_carga7_21dic.zip (vivo antes; quita tambien Tracking v18) o a api_portal_tracking18_22dic.zip (solo quita el PDF).
