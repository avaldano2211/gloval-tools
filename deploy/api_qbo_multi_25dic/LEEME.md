# api_qbo_multi_25dic (25-dic-2026, hilo "Mostrar las cuatro empresas en QuickBooks")
= api_magaya_wr_orch_25dic/api_magaya_wr_orch_25dic.zip (vivo, hsg316 fa93c0f) + qm_block.js al final de dist/index.js.
Copia de lectura QBO Ecuador/Perú/Panamá a dbo.qbo_* (timer qbo-multi--cada-10-min, ruta POST api/qbo-multi).
Token: usa __qeConectar/__qpConectar/__qaConectar (los de los cargadores): no hay dueño nuevo.
Pausar: TIMERS_PAUSADOS += qbo-multi--cada-10-min  (o QBO_MULTI_OFF=1).
Front que lo usa: GES 01ed60a (filtra todas las consultas por realm_id).
Reversa: apuntar deploy/PUBLICAR_API.txt a deploy/api_magaya_wr_orch_25dic/api_magaya_wr_orch_25dic.zip
multi2 (20:46Z): números en notación científica a 8 decimales + documento por documento si una tanda falla (QBO Perú daba "Error converting nvarchar to decimal"). Reversa de multi2 = api_qbo_multi_25dic.zip.
(los datos copiados quedan en qbo_* con su realm_id; no molestan a USA con el front 01ed60a).
multi3 (25-dic ~21:5xZ): QBO-EMPRESAS-POR-USUARIO. policy de qbo_* filtra realm_id por correo (__QBO_EMPRESAS_POR_EMAIL:
Andrés 4, janeth@ EC/PE/PA, contable2@ [Fabiola] EC; sin entrada = nada) y api/qbo-multi 'actualizar' solo empresas permitidas.
Reversa de multi3 = api_qbo_multi2_25dic.zip (front: GES 4660d9a).
