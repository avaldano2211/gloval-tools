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
