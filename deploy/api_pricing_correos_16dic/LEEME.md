# API 16-dic-2026: correos de Pricing Perú (SQL 324)

api_pricing_correos_16dic.zip = deploy/api_magaya_archivo_15dic/api_magaya_archivo_adjuntos3_16dic.zip (VIVO, hsg316 d947a5a)
+ pricing_correos_append.js agregado al final de dist/index.js (no cambia nada más del zip).

Timers nuevos:
- pricing-correo-ofertas--cada-10-min: correo al comercial cuando Pricing deja una oferta lista (POR ENVIAR).
- pricing-correo-cierres--lunes: lunes 13:15-20:15 UTC (8:15 a.m. Lima, reintenta cada hora), cierres de la semana pasada
  a SUPERVISOR/CONTROLLER de prc_equipo + dbo.prc_correo_destinos. Una vez por semana (clave CS:<lunes> en dbo.prc_correos).
Pausar: app setting TIMERS_PAUSADOS=pricing-correo-ofertas,pricing-correo-cierres.

Requiere SQL 324 (GES azure/sql/324_pricing_correos.sql) aplicado antes.
Reversa: PUBLICAR_API.txt -> deploy/api_magaya_archivo_15dic/api_magaya_archivo_adjuntos3_16dic.zip
