# api_qbo_ec_ar_22dic (22-dic-2026)

= api_wr_pdf_partes_22dic.zip (vivo 19f2cd5) + qbo_ec_ar_append.js al final de dist/index.js
(bloque "QBO-EC-AR ... fin QBO-EC-AR"). Ruta nueva POST api/qbo-ec-ar: cuentas por cobrar de QBO Ecuador
en vivo (facturas, notas de crédito y cobros sin aplicar con saldo), solo QBO_EC_AR_EMAILS
(Andrés, Gad, Cindy). Front GES 439cb4f (rama claude/project-thread-pmbhwa).
Zip armado copiando cada entrada del zip vivo (mismos permisos) y cambiando solo dist/index.js.
Reversa: apuntar PUBLICAR_API.txt a deploy/api_wr_pdf_partes_22dic/api_wr_pdf_partes_22dic.zip

ar2 (22-dic 23:1xZ): QBO no deja filtrar Payment por UnappliedAmt (4001). Ahora lee todos los cobros
(count + páginas de 1000, 6 en paralelo) y filtra en el API. Mismo bloque QBO-EC-AR (reemplazarlo entero).
api_qbo_ec_ar2_22dic.zip = api_wr_pdf_partes_22dic + qbo_ec_ar_append.js actual. Reversa: api_qbo_ec_ar_22dic.zip
