# Parche API WR-AVISO-11DIC + WR-NOTAS-11DIC

Paquete completo para gloval-one-api-prod: el vivo 07e3b717 con `dist/index.js` parchado.
sha256 de dist/index.js: dad46e35ae9e41000d810ac467e166221c8613c6452c7bde2a9f2b004df16111

Publicar (desde una máquina con az y buena subida):

    az functionapp deployment source config-zip -g RG-Gloval-One -n gloval-one-api-prod --src api_wr_aviso_notas.zip

El API queda 2-12 min sin responder. Verificar: POST https://gloval-one-api-prod.azurewebsites.net/api/azure {"op":"whoami"} -> 401,
y que exista la función wh-onhand-verify--wr-refetch-avisos-pendientes (76 funciones).
Reversa: publicar el zip vivo anterior (api_261.zip en la Mac de Andrés, wr_aviso_11dic/reversa_vivo_07e3b717.zip).
