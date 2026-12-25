# API sin el webhook de pruebas de Orchestrator (25-dic-2026)

Lo pidió Andrés: dejar en Gloval 1 solo la API de producción de Orchestrator.

- **api_sin_pruebas.zip**: es el vivo f29c4aa6, publicado el 25-dic a las 18:39Z.
  - Parte del zip real de ce759b99, que es idéntico a deploy/api_qbo_panama_entidades_25dic/api_qbo_panama_borrados_25dic.zip y ya trae QBO-PA-ENTIDADES y QBO-PA-BORRADOS.
  - Solo cambia dist/index.js, en 3 líneas con la marca SIN-WEBHOOK-PRUEBAS-25DIC. Cada una pone `if (false)` delante de una función:
    - `app.http("orchestrator-webhook-pruebas")`: la ruta /api/orchestrator/webhook-pruebas ahora da 404.
    - `app.timer("orch-pruebas-adjuntos--cada-5-min")`.
    - `app.timer("orch-pruebas-a-bodega--cada-5-min")`.
  - Siguen activos el webhook de producción, orch-procesar y orch-mcp-sync.
  - sha256 c9a2aca32feb333a5862716d9bbc01eaad750529948b5b8333c2996bd2ec8db3
- **reversa_vivo_ce759b99.zip**: el vivo anterior, que todavía tiene el webhook de pruebas.
  - sha256 a6c476dbec1f125540b779ce795f90dba9e718450894b41daa59c7857fe347c6

**El próximo deploy de la API tiene que partir de api_sin_pruebas.zip**, o volver a aplicar esas 3 líneas; si no, el webhook de pruebas vuelve.
Esta carpeta no toca deploy/PUBLICAR_API.txt, así que no publica nada.
