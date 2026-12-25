# QBO Panamá — cargador Magaya PA → QuickBooks Panamá (24-dic-2026)

Hilo "Abrir compañía de Panamá en QuickBooks". Pedido de Andrés: reconstruir la contabilidad de Panamá como en EC/PE.

## api_qbo_panama1_24dic.zip
- Base: `deploy/api_magaya_partes_24dic/api_magaya_partes_24dic.zip` (vivo, c945d2a). Solo cambia `dist/index.js`.
- `qbo-connect-finish`: `OTRAS_EMPRESAS_G1` agrega `"9341458976507464": "qbo-pa-"` (token propio de Panamá en Key Vault; no toca USA).
- Bloque `QBO-PANAMA` insertado tras `fin QBO-ECUADOR`: copia generada del de Ecuador (`fuente/gen_pa.py` sobre `fuente/ec_block_base.js`).
  - Ruta `api/qbo-panama` (x-gloval-system-key), timer `qbo-panama--cada-10-min` ('0 5-55/10 * * * *'), contenedor blob `qbo-panama`,
    raw `dbo.qb_hist_magaya_raw` company `PA`, copia `magaya-archivo` prefijo `PA/`, marca `MAGAYA-PA:`, realm 9341458976507464.
  - Sin TaxCodeRef (QBO PA sin impuesto a las ventas). CxC de sistema supuesta = Id 74 (#1002) — VERIFICAR con la primera factura.
  - Cuentas Magaya sin número: se crean en QBO al primer uso (QA_AUTOCREAR, MAYÚSCULAS); el doc entra en la corrida siguiente.
  - config por defecto `activo: false`: no hace nada hasta conectar el token y activar.
- Prueba en seco: `node --check` OK; carga del módulo: 92 funciones, 0 duplicadas.
- Reversa: apuntar `deploy/PUBLICAR_API.txt` a `deploy/api_magaya_partes_24dic/api_magaya_partes_24dic.zip`.

## api_qbo_panama2_24dic.zip (24-dic 23:2xZ)
- carga1 no importaba nada: la regex del listado seguía con `^EC\/` (y el timer marcó config.importado con 0 carpetas).
- Ahora: regex `^PA\/`, estado `importar_pa.json`, marca `config.importadoPa`; re-lista y re-importa cada ~hora lo nuevo de la copia
  (ventanas nuevas de magaya-archivo). `config.hastaHoy: true` mueve `hasta` a hoy (hora Panamá) en cada corrida.
- Reversa: api_qbo_panama1_24dic.zip (o api_magaya_partes_24dic.zip).

## api_qbo_panama3_24dic.zip (25-dic 00:2xZ)
- Cobros: QBO los descarga de la CxC de sistema 74 (#1002) pero Magaya usa 10020; la copia de Ecuador saltaba el RC del cobro
  cuando la CxC "vieja" = la de sistema (en EC no importaba porque sistema = cuenta Magaya). Ahora el cobro se reclasifica.
- Paso 0: cobros ya cargados con rc 'no' (rv 4) se rehacen; rv 5 = cobro revisado sin nada que mover.
- Reversa: api_qbo_panama2_24dic.zip.
