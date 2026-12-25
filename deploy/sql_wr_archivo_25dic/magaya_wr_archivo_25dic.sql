-- magaya_wr_archivo · Histórico de Warehouse Receipts de Magaya que NO están en dbo.magaya_warehouse_receipts.
-- Hilo "Copiar todo Magaya antes del corte" (25-dic-2026). Aditivo y re-ejecutable. sqlcmd -I.
--
-- El cotejo del archivo (blob magaya-archivo US/WH/...) contra Gloval One dio ~59.200 WR de USA que faltan en
-- dbo.magaya_warehouse_receipts (2017-2019 completos y parte de 2020, 2024, 2025). Meterlos en esa tabla dispararía
-- avisos al cliente (wh_wrs_pendientes_de_aviso), la cola wr_saldo_queue, wh-bonded-backfill y el reporte de
-- inventario (respuesta de los hilos Bodega Miami y Billing, 25-dic). Por eso van a tablas APARTE, sin triggers,
-- que ningún timer, aviso, saldo ni Billing lee:
--   dbo.magaya_wr_archivo        = cabecera de cada WR (una fila por GUID).
--   dbo.magaya_wr_archivo_items  = sus ítems (WHRItemID = n.º de pieza dentro del WR).
-- El proc se salta los WR cuyo GUID ya está en dbo.magaya_warehouse_receipts (solo carga los que faltan).
-- Pesos en lb y volúmenes en ft3 según el atributo Unit del XML.
--
-- REVERSA: DROP PROCEDURE dbo.job_wr_archivo_importar_magaya_xml; DROP TABLE dbo.magaya_wr_archivo_items; DROP TABLE dbo.magaya_wr_archivo;

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF OBJECT_ID(N'dbo.magaya_wr_archivo', N'U') IS NULL
CREATE TABLE dbo.magaya_wr_archivo (
  wr_guid              NVARCHAR(64)   NOT NULL CONSTRAINT pk_magaya_wr_archivo PRIMARY KEY,
  oficina              NVARCHAR(10)   NOT NULL,
  wr_number            NVARCHAR(50)   NOT NULL,
  created_on           DATETIMEOFFSET NULL,
  created_by           NVARCHAR(200)  NULL,
  status               NVARCHAR(50)   NULL,
  shipper_name         NVARCHAR(300)  NULL,
  consignee_name       NVARCHAR(300)  NULL,
  consignee_guid       NVARCHAR(64)   NULL,
  billing_client       NVARCHAR(300)  NULL,
  billing_client_guid  NVARCHAR(64)   NULL,
  issued_by            NVARCHAR(300)  NULL,
  destination_agent    NVARCHAR(300)  NULL,
  carrier_name         NVARCHAR(300)  NULL,
  supplier_name        NVARCHAR(300)  NULL,
  supplier_invoice     NVARCHAR(200)  NULL,
  driver_name          NVARCHAR(200)  NULL,
  pro_number           NVARCHAR(200)  NULL,
  tracking_number      NVARCHAR(400)  NULL,
  destination_port     NVARCHAR(200)  NULL,
  destination_country  NVARCHAR(10)   NULL,
  total_pieces         INT            NULL,
  total_weight_lb      DECIMAL(18,3)  NULL,
  total_volume_ft3     DECIMAL(18,4)  NULL,
  chargeable_weight_lb DECIMAL(18,3)  NULL,
  total_value          DECIMAL(18,2)  NULL,
  notes                NVARCHAR(2000) NULL,
  has_attachments      BIT            NULL,
  version              INT            NULL,
  importado_at         DATETIMEOFFSET NOT NULL CONSTRAINT df_mg_wr_arch_at DEFAULT SYSDATETIMEOFFSET()
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'ix_mg_wr_arch_numero' AND object_id = OBJECT_ID(N'dbo.magaya_wr_archivo'))
  CREATE INDEX ix_mg_wr_arch_numero ON dbo.magaya_wr_archivo (oficina, wr_number);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'ix_mg_wr_arch_fecha' AND object_id = OBJECT_ID(N'dbo.magaya_wr_archivo'))
  CREATE INDEX ix_mg_wr_arch_fecha ON dbo.magaya_wr_archivo (created_on);
GO

IF OBJECT_ID(N'dbo.magaya_wr_archivo_items', N'U') IS NULL
CREATE TABLE dbo.magaya_wr_archivo_items (
  id                BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT pk_magaya_wr_archivo_items PRIMARY KEY,
  oficina           NVARCHAR(10)   NOT NULL,
  wr_guid           NVARCHAR(64)   NOT NULL,
  wr_number         NVARCHAR(50)   NOT NULL,
  item_guid         NVARCHAR(64)   NULL,
  whr_item_id       INT            NULL,
  status            NVARCHAR(50)   NULL,
  pieces            INT            NULL,
  package_name      NVARCHAR(100)  NULL,
  description       NVARCHAR(1000) NULL,
  length_in         DECIMAL(18,3)  NULL,
  width_in          DECIMAL(18,3)  NULL,
  height_in         DECIMAL(18,3)  NULL,
  weight_lb         DECIMAL(18,3)  NULL,
  piece_weight_lb   DECIMAL(18,3)  NULL,
  volume_ft3        DECIMAL(18,4)  NULL,
  tracking_number   NVARCHAR(200)  NULL,
  tracking_externo  NVARCHAR(400)  NULL,
  supplier_invoice  NVARCHAR(200)  NULL,
  location_code     NVARCHAR(100)  NULL,
  warehouse_zone    NVARCHAR(200)  NULL,
  cr_guid           NVARCHAR(64)   NULL,
  cr_number         NVARCHAR(40)   NULL,
  entry_date        DATETIMEOFFSET NULL,
  out_date          DATETIMEOFFSET NULL,
  is_pallet         BIT            NULL,
  is_container      BIT            NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'ix_mg_wr_arch_items_wr' AND object_id = OBJECT_ID(N'dbo.magaya_wr_archivo_items'))
  CREATE INDEX ix_mg_wr_arch_items_wr ON dbo.magaya_wr_archivo_items (wr_guid);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'ix_mg_wr_arch_items_num' AND object_id = OBJECT_ID(N'dbo.magaya_wr_archivo_items'))
  CREATE INDEX ix_mg_wr_arch_items_num ON dbo.magaya_wr_archivo_items (oficina, wr_number);
GO

-- Carga una página del archivo (<WarehouseReceipts> con N <WarehouseReceipt>). Idempotente: cada WR reemplaza su
-- cabecera e ítems. Se salta los GUID que ya están en dbo.magaya_warehouse_receipts. Devuelve { wrs, items, ya_en_principal }.
CREATE OR ALTER PROCEDURE dbo.job_wr_archivo_importar_magaya_xml
  @p_xml NVARCHAR(MAX),
  @p_oficina NVARCHAR(10) = N'US'
AS
BEGIN
  SET NOCOUNT ON;
  SET XACT_ABORT ON;
  IF @p_xml IS NULL OR LEN(@p_xml) = 0 BEGIN RAISERROR(N'p_xml vacío', 16, 1); RETURN; END;
  IF @p_oficina NOT IN (N'US', N'EC', N'PA', N'PE') BEGIN RAISERROR(N'oficina inválida', 16, 1); RETURN; END;

  DECLARE @t NVARCHAR(MAX) = LTRIM(@p_xml);
  IF LEFT(@t, 1) = NCHAR(65279) SET @t = SUBSTRING(@t, 2, LEN(@t));
  IF LEFT(@t, 5) = N'<?xml' SET @t = SUBSTRING(@t, CHARINDEX(N'?>', @t) + 2, LEN(@t));
  DECLARE @x XML = CAST(@t AS XML);

  DECLARE @cab TABLE (
    wr_guid NVARCHAR(64) PRIMARY KEY, wr_number NVARCHAR(50), created_on DATETIMEOFFSET, created_by NVARCHAR(200),
    status NVARCHAR(50), shipper_name NVARCHAR(300), consignee_name NVARCHAR(300), consignee_guid NVARCHAR(64),
    billing_client NVARCHAR(300), billing_client_guid NVARCHAR(64), issued_by NVARCHAR(300), destination_agent NVARCHAR(300),
    carrier_name NVARCHAR(300), supplier_name NVARCHAR(300), supplier_invoice NVARCHAR(200), driver_name NVARCHAR(200),
    pro_number NVARCHAR(200), tracking_number NVARCHAR(400), destination_port NVARCHAR(200), destination_country NVARCHAR(10),
    total_pieces INT, total_weight_lb DECIMAL(18,3), total_volume_ft3 DECIMAL(18,4), chargeable_weight_lb DECIMAL(18,3),
    total_value DECIMAL(18,2), notes NVARCHAR(2000), has_attachments BIT, version INT, nodo XML);

  ;WITH XMLNAMESPACES (DEFAULT 'http://www.magaya.com/XMLSchema/V1')
  INSERT @cab
  SELECT
    w.value('@GUID', 'nvarchar(64)'),
    w.value('(Number/text())[1]', 'nvarchar(50)'),
    TRY_CONVERT(DATETIMEOFFSET, w.value('(CreatedOn/text())[1]', 'nvarchar(40)')),
    w.value('(CreatedByName/text())[1]', 'nvarchar(200)'),
    w.value('(Status/text())[1]', 'nvarchar(50)'),
    COALESCE(w.value('(ShipperName/text())[1]', 'nvarchar(300)'), w.value('(Shipper/Name/text())[1]', 'nvarchar(300)')),
    COALESCE(w.value('(ConsigneeName/text())[1]', 'nvarchar(300)'), w.value('(Consignee/Name/text())[1]', 'nvarchar(300)')),
    w.value('(Consignee/@GUID)[1]', 'nvarchar(64)'),
    w.value('(BillingClient/Name/text())[1]', 'nvarchar(300)'),
    w.value('(BillingClient/@GUID)[1]', 'nvarchar(64)'),
    COALESCE(w.value('(IssuedByName/text())[1]', 'nvarchar(300)'), w.value('(IssuedBy/Name/text())[1]', 'nvarchar(300)')),
    COALESCE(w.value('(DestinationAgentName/text())[1]', 'nvarchar(300)'), w.value('(DestinationAgent/Name/text())[1]', 'nvarchar(300)')),
    COALESCE(w.value('(CarrierName/text())[1]', 'nvarchar(300)'), w.value('(Carrier/Name/text())[1]', 'nvarchar(300)')),
    w.value('(SupplierName/text())[1]', 'nvarchar(300)'),
    w.value('(SupplierInvoiceNumber/text())[1]', 'nvarchar(200)'),
    w.value('(DriverName/text())[1]', 'nvarchar(200)'),
    w.value('(CarrierPRONumber/text())[1]', 'nvarchar(200)'),
    w.value('(CarrierTrackingNumber/text())[1]', 'nvarchar(400)'),
    COALESCE(w.value('(DestinationPort/Name/text())[1]', 'nvarchar(200)'), w.value('(DestinationPort/@Code)[1]', 'nvarchar(200)')),
    w.value('(DestinationPort/Country/@Code)[1]', 'nvarchar(10)'),
    TRY_CONVERT(INT, w.value('(TotalPieces/text())[1]', 'nvarchar(40)')),
    CAST(TRY_CONVERT(FLOAT, w.value('(TotalWeight/text())[1]', 'nvarchar(60)'))
         * CASE WHEN w.value('(TotalWeight/@Unit)[1]', 'nvarchar(10)') = N'kg' THEN 2.20462262 ELSE 1 END AS DECIMAL(18,3)),
    CAST(TRY_CONVERT(FLOAT, w.value('(TotalVolume/text())[1]', 'nvarchar(60)'))
         * CASE WHEN w.value('(TotalVolume/@Unit)[1]', 'nvarchar(10)') = N'm3' THEN 35.3146667 ELSE 1 END AS DECIMAL(18,4)),
    CAST(TRY_CONVERT(FLOAT, w.value('(ChargeableWeight/text())[1]', 'nvarchar(60)'))
         * CASE WHEN w.value('(ChargeableWeight/@Unit)[1]', 'nvarchar(10)') = N'kg' THEN 2.20462262 ELSE 1 END AS DECIMAL(18,3)),
    TRY_CONVERT(DECIMAL(18,2), TRY_CONVERT(FLOAT, w.value('(TotalValue/text())[1]', 'nvarchar(60)'))),
    LEFT(w.value('(Notes/text())[1]', 'nvarchar(max)'), 2000),
    CASE w.value('(HasAttachments/text())[1]', 'nvarchar(10)') WHEN N'true' THEN 1 WHEN N'false' THEN 0 END,
    TRY_CONVERT(INT, w.value('(Version/text())[1]', 'nvarchar(20)')),
    w.query('.')
  FROM @x.nodes('/WarehouseReceipts/WarehouseReceipt') AS t(w)
  WHERE w.value('@GUID', 'nvarchar(64)') IS NOT NULL AND w.value('(Number/text())[1]', 'nvarchar(50)') IS NOT NULL;

  -- Solo los que faltan en la tabla principal.
  DECLARE @ya INT;
  SELECT @ya = COUNT(*) FROM @cab h WHERE EXISTS (SELECT 1 FROM dbo.magaya_warehouse_receipts k WHERE k.guid = h.wr_guid COLLATE DATABASE_DEFAULT);
  DELETE h FROM @cab h WHERE EXISTS (SELECT 1 FROM dbo.magaya_warehouse_receipts k WHERE k.guid = h.wr_guid COLLATE DATABASE_DEFAULT);

  DECLARE @it TABLE (
    wr_guid NVARCHAR(64), wr_number NVARCHAR(50), item_guid NVARCHAR(64), whr_item_id INT, status NVARCHAR(50), pieces INT,
    package_name NVARCHAR(100), description NVARCHAR(1000), length_in DECIMAL(18,3), width_in DECIMAL(18,3), height_in DECIMAL(18,3),
    weight_lb DECIMAL(18,3), piece_weight_lb DECIMAL(18,3), volume_ft3 DECIMAL(18,4), tracking_number NVARCHAR(200),
    tracking_externo NVARCHAR(400), supplier_invoice NVARCHAR(200), location_code NVARCHAR(100), warehouse_zone NVARCHAR(200),
    cr_guid NVARCHAR(64), cr_number NVARCHAR(40), entry_date DATETIMEOFFSET, out_date DATETIMEOFFSET, is_pallet BIT, is_container BIT);

  ;WITH XMLNAMESPACES (DEFAULT 'http://www.magaya.com/XMLSchema/V1')
  INSERT @it
  SELECT
    h.wr_guid, h.wr_number,
    i.value('@GUID', 'nvarchar(64)'),
    TRY_CONVERT(INT, i.value('(WHRItemID/text())[1]', 'nvarchar(20)')),
    i.value('(Status/text())[1]', 'nvarchar(50)'),
    TRY_CONVERT(INT, i.value('(Pieces/text())[1]', 'nvarchar(20)')),
    COALESCE(i.value('(PackageName/text())[1]', 'nvarchar(100)'), i.value('(Package/Name/text())[1]', 'nvarchar(100)')),
    LEFT(i.value('(Description/text())[1]', 'nvarchar(max)'), 1000),
    CAST(TRY_CONVERT(FLOAT, i.value('(Length/text())[1]', 'nvarchar(40)')) * CASE WHEN i.value('(Length/@Unit)[1]', 'nvarchar(10)') = N'cm' THEN 0.3937008 WHEN i.value('(Length/@Unit)[1]', 'nvarchar(10)') = N'm' THEN 39.370079 ELSE 1 END AS DECIMAL(18,3)),
    CAST(TRY_CONVERT(FLOAT, i.value('(Width/text())[1]', 'nvarchar(40)'))  * CASE WHEN i.value('(Width/@Unit)[1]', 'nvarchar(10)')  = N'cm' THEN 0.3937008 WHEN i.value('(Width/@Unit)[1]', 'nvarchar(10)')  = N'm' THEN 39.370079 ELSE 1 END AS DECIMAL(18,3)),
    CAST(TRY_CONVERT(FLOAT, i.value('(Height/text())[1]', 'nvarchar(40)')) * CASE WHEN i.value('(Height/@Unit)[1]', 'nvarchar(10)') = N'cm' THEN 0.3937008 WHEN i.value('(Height/@Unit)[1]', 'nvarchar(10)') = N'm' THEN 39.370079 ELSE 1 END AS DECIMAL(18,3)),
    CAST(TRY_CONVERT(FLOAT, i.value('(Weight/text())[1]', 'nvarchar(60)')) * CASE WHEN i.value('(Weight/@Unit)[1]', 'nvarchar(10)') = N'kg' THEN 2.20462262 ELSE 1 END AS DECIMAL(18,3)),
    CAST(TRY_CONVERT(FLOAT, i.value('(PieceWeight/text())[1]', 'nvarchar(60)')) * CASE WHEN i.value('(PieceWeight/@Unit)[1]', 'nvarchar(10)') = N'kg' THEN 2.20462262 ELSE 1 END AS DECIMAL(18,3)),
    CAST(TRY_CONVERT(FLOAT, i.value('(Volume/text())[1]', 'nvarchar(60)')) * CASE WHEN i.value('(Volume/@Unit)[1]', 'nvarchar(10)') = N'm3' THEN 35.3146667 ELSE 1 END AS DECIMAL(18,4)),
    i.value('(TrackingNumber/text())[1]', 'nvarchar(200)'),
    LEFT(STUFF(i.query('for $t in ExternalTrackingNumbers/TrackingNumberInfo/TrackingNumber return concat(",", string($t))').value('.', 'nvarchar(max)'), 1, 1, N''), 400),
    i.value('(SupplierInvoiceNumber/text())[1]', 'nvarchar(200)'),
    COALESCE(i.value('(LocationCode/text())[1]', 'nvarchar(100)'), i.value('(Location/@Code)[1]', 'nvarchar(100)')),
    COALESCE(i.value('(WarehouseZoneName/text())[1]', 'nvarchar(200)'), i.value('(Location/WarehouseZoneName/text())[1]', 'nvarchar(200)')),
    i.value('(CargoReleaseGUID/text())[1]', 'nvarchar(64)'),
    i.value('(CargoReleaseNumber/text())[1]', 'nvarchar(40)'),
    TRY_CONVERT(DATETIMEOFFSET, i.value('(EntryDate/text())[1]', 'nvarchar(40)')),
    TRY_CONVERT(DATETIMEOFFSET, i.value('(OutDate/text())[1]', 'nvarchar(40)')),
    CASE i.value('(IsPallet/text())[1]', 'nvarchar(10)') WHEN N'true' THEN 1 WHEN N'false' THEN 0 END,
    CASE i.value('(IsContainer/text())[1]', 'nvarchar(10)') WHEN N'true' THEN 1 WHEN N'false' THEN 0 END
  FROM @cab h
  CROSS APPLY h.nodo.nodes('/WarehouseReceipt/Items/Item') AS t(i);

  BEGIN TRAN;
    DELETE i FROM dbo.magaya_wr_archivo_items i JOIN @cab h ON h.wr_guid = i.wr_guid;
    MERGE dbo.magaya_wr_archivo AS d
    USING @cab AS s ON d.wr_guid = s.wr_guid
    WHEN MATCHED THEN UPDATE SET oficina = @p_oficina, wr_number = s.wr_number, created_on = s.created_on, created_by = s.created_by,
      status = s.status, shipper_name = s.shipper_name, consignee_name = s.consignee_name, consignee_guid = s.consignee_guid,
      billing_client = s.billing_client, billing_client_guid = s.billing_client_guid, issued_by = s.issued_by,
      destination_agent = s.destination_agent, carrier_name = s.carrier_name, supplier_name = s.supplier_name,
      supplier_invoice = s.supplier_invoice, driver_name = s.driver_name, pro_number = s.pro_number, tracking_number = s.tracking_number,
      destination_port = s.destination_port, destination_country = s.destination_country, total_pieces = s.total_pieces,
      total_weight_lb = s.total_weight_lb, total_volume_ft3 = s.total_volume_ft3, chargeable_weight_lb = s.chargeable_weight_lb,
      total_value = s.total_value, notes = s.notes, has_attachments = s.has_attachments, version = s.version, importado_at = SYSDATETIMEOFFSET()
    WHEN NOT MATCHED THEN INSERT (wr_guid, oficina, wr_number, created_on, created_by, status, shipper_name, consignee_name, consignee_guid,
      billing_client, billing_client_guid, issued_by, destination_agent, carrier_name, supplier_name, supplier_invoice, driver_name,
      pro_number, tracking_number, destination_port, destination_country, total_pieces, total_weight_lb, total_volume_ft3,
      chargeable_weight_lb, total_value, notes, has_attachments, version)
    VALUES (s.wr_guid, @p_oficina, s.wr_number, s.created_on, s.created_by, s.status, s.shipper_name, s.consignee_name, s.consignee_guid,
      s.billing_client, s.billing_client_guid, s.issued_by, s.destination_agent, s.carrier_name, s.supplier_name, s.supplier_invoice, s.driver_name,
      s.pro_number, s.tracking_number, s.destination_port, s.destination_country, s.total_pieces, s.total_weight_lb, s.total_volume_ft3,
      s.chargeable_weight_lb, s.total_value, s.notes, s.has_attachments, s.version);
    INSERT dbo.magaya_wr_archivo_items (oficina, wr_guid, wr_number, item_guid, whr_item_id, status, pieces, package_name, description,
      length_in, width_in, height_in, weight_lb, piece_weight_lb, volume_ft3, tracking_number, tracking_externo, supplier_invoice,
      location_code, warehouse_zone, cr_guid, cr_number, entry_date, out_date, is_pallet, is_container)
    SELECT @p_oficina, wr_guid, wr_number, item_guid, whr_item_id, status, pieces, package_name, description,
      length_in, width_in, height_in, weight_lb, piece_weight_lb, volume_ft3, tracking_number, NULLIF(tracking_externo, N''), supplier_invoice,
      location_code, warehouse_zone, cr_guid, cr_number, entry_date, out_date, is_pallet, is_container
    FROM @it;
  COMMIT;

  SELECT (SELECT COUNT(*) AS wrs, (SELECT COUNT(*) FROM @it) AS items, @ya AS ya_en_principal FROM @cab FOR JSON PATH, WITHOUT_ARRAY_WRAPPER) AS rpc_json;
END;
GO

DECLARE @p NVARCHAR(128), @s NVARCHAR(400);
DECLARE c CURSOR LOCAL FAST_FORWARD FOR
  SELECT name FROM sys.database_principals WHERE name IN (N'gloval-one-api-prod', N'gloval_one_api', N'gloval_one_sistema');
OPEN c; FETCH NEXT FROM c INTO @p;
WHILE @@FETCH_STATUS = 0
BEGIN
  SET @s = N'GRANT EXECUTE ON dbo.job_wr_archivo_importar_magaya_xml TO ' + QUOTENAME(@p) + N';'; EXEC (@s);
  SET @s = N'GRANT SELECT ON dbo.magaya_wr_archivo TO ' + QUOTENAME(@p) + N';'; EXEC (@s);
  SET @s = N'GRANT SELECT ON dbo.magaya_wr_archivo_items TO ' + QUOTENAME(@p) + N';'; EXEC (@s);
  FETCH NEXT FROM c INTO @p;
END;
CLOSE c; DEALLOCATE c;
GO

-- Verificación
SELECT OBJECT_ID(N'dbo.magaya_wr_archivo') AS t1, OBJECT_ID(N'dbo.magaya_wr_archivo_items') AS t2,
       OBJECT_ID(N'dbo.job_wr_archivo_importar_magaya_xml') AS p1,
       (SELECT COUNT(*) FROM sys.triggers WHERE parent_id IN (OBJECT_ID(N'dbo.magaya_wr_archivo'), OBJECT_ID(N'dbo.magaya_wr_archivo_items'))) AS triggers;
GO

-- ===== Parte 2 (25-dic): búsqueda de solo lectura para la app (Recepción Magaya › Histórico) =====
-- RPC genérica: dbo.wr_historico_buscar @p_q = n.º de WR (exacto o prefijo), consignatario, shipper,
-- cliente o tracking de pieza. Devuelve hasta 50 WR con sus ítems. NO toca avisos, saldos ni Billing.
-- REVERSA parte 2: DROP PROCEDURE dbo.wr_historico_buscar;
CREATE OR ALTER PROCEDURE dbo.wr_historico_buscar
  @p_q NVARCHAR(200)
AS
BEGIN
  SET NOCOUNT ON;
  DECLARE @q NVARCHAR(200) = LTRIM(RTRIM(ISNULL(@p_q, N'')));
  IF LEN(@q) < 3 BEGIN SELECT N'[]' AS rpc_json; RETURN; END;
  DECLARE @like NVARCHAR(210) = N'%' + REPLACE(REPLACE(REPLACE(@q, N'[', N'[[]'), N'%', N'[%]'), N'_', N'[_]') + N'%';

  DECLARE @ids TABLE (wr_guid NVARCHAR(64) PRIMARY KEY);
  INSERT @ids
  SELECT TOP (50) w.wr_guid FROM dbo.magaya_wr_archivo w
   WHERE w.wr_number = @q OR w.wr_number LIKE @q + N'%'
      OR w.consignee_name LIKE @like OR w.shipper_name LIKE @like OR w.billing_client LIKE @like
      OR w.supplier_invoice = @q OR w.tracking_number LIKE @like
      OR EXISTS (SELECT 1 FROM dbo.magaya_wr_archivo_items i WHERE i.wr_guid = w.wr_guid AND (i.tracking_number = @q OR i.tracking_externo LIKE @like))
   ORDER BY CASE WHEN w.wr_number = @q THEN 0 ELSE 1 END, w.created_on DESC;

  SELECT ISNULL((
    SELECT w.wr_guid, w.oficina, w.wr_number, w.created_on, w.created_by, w.status, w.shipper_name, w.consignee_name,
           w.billing_client, w.issued_by, w.destination_agent, w.carrier_name, w.supplier_name, w.supplier_invoice,
           w.driver_name, w.pro_number, w.tracking_number, w.destination_port, w.destination_country, w.total_pieces,
           w.total_weight_lb, w.total_volume_ft3, w.chargeable_weight_lb, w.total_value, w.notes, w.has_attachments,
           JSON_QUERY(ISNULL((
             SELECT i.whr_item_id, i.status, i.pieces, i.package_name, i.description, i.length_in, i.width_in, i.height_in,
                    i.weight_lb, i.volume_ft3, i.tracking_number, i.tracking_externo, i.location_code, i.warehouse_zone,
                    i.cr_number, i.entry_date, i.out_date
               FROM dbo.magaya_wr_archivo_items i WHERE i.wr_guid = w.wr_guid
              ORDER BY i.whr_item_id FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]')) AS items
      FROM dbo.magaya_wr_archivo w JOIN @ids x ON x.wr_guid = w.wr_guid
     ORDER BY CASE WHEN w.wr_number = @q THEN 0 ELSE 1 END, w.created_on DESC
     FOR JSON PATH, INCLUDE_NULL_VALUES), N'[]') AS rpc_json;
END;
GO
DECLARE @p2 NVARCHAR(128), @s2 NVARCHAR(400);
DECLARE c2 CURSOR LOCAL FAST_FORWARD FOR
  SELECT name FROM sys.database_principals WHERE name IN (N'gloval-one-api-prod', N'gloval_one_sistema');
OPEN c2; FETCH NEXT FROM c2 INTO @p2;
WHILE @@FETCH_STATUS = 0
BEGIN
  SET @s2 = N'GRANT EXECUTE ON dbo.wr_historico_buscar TO ' + QUOTENAME(@p2) + N';'; EXEC (@s2);
  FETCH NEXT FROM c2 INTO @p2;
END;
CLOSE c2; DEALLOCATE c2;
GO
