      if (body.accion === 'wr_orch_lista') {
        // 25-dic (Andrés): recibos On Hand de Magaya USA que pasan a Orchestrator. Lista = vista del cuadre (todos los OnHand).
        const pool = await __poolSisMA();
        const r = await pool.request().query(`SELECT wr_number, estado, CONVERT(NVARCHAR(30), entrada_magaya, 127) AS entrada FROM dbo.v_bodega_cuadre_magaya_orch ORDER BY entrada_magaya DESC, wr_number DESC;`);
        const filas = r.recordset || [];
        let hechos = null;
        if (body.con_hechos) {
          hechos = new Set();
          for await (const b of __maCont().listBlobsFlat({ prefix: 'US/_orch_onhand/' })) {
            const m = b.name.match(/^US\/_orch_onhand\/([^/]+)\/index\.json$/); if (m) hechos.add(m[1]);
          }
        }
        return { jsonBody: { ok: true, total: filas.length, wrs: filas.map((f) => ({ wr: f.wr_number, estado: f.estado, entrada: f.entrada, hecho: hechos ? hechos.has(String(f.wr_number)) : undefined })) } };
      }
      if (body.accion === 'wr_orch') {
        // Copia COMPLETA de recibos (WH) para Orchestrator: XML, notas por commodity, adjuntos del recibo y de cada commodity (WI).
        // Blob: US/_orch_onhand/<WR>/recibo/<id>__<archivo>, US/_orch_onhand/<WR>/<línea>/<id>__<archivo>, wr.xml.gz, index.json.
        // Adjuntos que Magaya lista en el recibo y también en un commodity quedan SOLO en el commodity (mismo id o mismo nombre+tamaño).
        // Idempotente: salta WR con index.json sin errores (forzar=true rehace). Corta a los ~200 s y devuelve pendientes.
        const nums = (Array.isArray(body.numeros) ? body.numeros : []).map(String).filter((n) => /^[\w-]{1,30}$/.test(n)).slice(0, 40);
        if (!nums.length) return { status: 400, jsonBody: { error: 'numeros[]' } };
        const cfg = __MA.oficinas.US;
        const limite = Date.now() + Math.min(Number(body.segundos) || 200, 220) * 1000;
        const res = { ok: true, wrs: nums.length, hechos: 0, ya: 0, no_existe: [], archivos: 0, bytes: 0, fallidos: 0, pendientes: [], errores: [] };
        const cli = new __MaCliente(cfg.url, process.env[cfg.u], process.env[cfg.p]);
        await cli.start();
        const lstAdj = async (tipo, numero, dueno) => {
          const tl = await cli.call('GetAllAttachments', `<s0:GetAllAttachments>${__maXi('access_key', cli.ak)}${__maXi('flags', '0')}${__maXs('type', tipo)}${__maXs('number', numero)}</s0:GetAllAttachments>`, 60000);
          const lx = __maDec((tl.match(/<(?:\w+:)?attach_list_xml[^>]*>([\s\S]*?)<\/(?:\w+:)?attach_list_xml>/) || [])[1] || '');
          const out = []; const reA = /<Attachment>([\s\S]*?)<\/Attachment>/g; let am;
          while ((am = reA.exec(lx)) !== null) {
            const v = (t) => __maDec((am[1].match(new RegExp('<' + t + '>([^<]*)</' + t + '>')) || [])[1] || '');
            if (v('Identifier')) out.push({ id: v('Identifier'), nombre: v('Name') || ('adjunto-' + v('Identifier')), ext: v('Extension'), es_imagen: v('IsImage') === 'true', interno: v('IsInternal') === 'true', tam: Number(v('Size')) || 0, owner_tipo: v('OwnerType') || tipo, owner: v('OwnerGUID') || dueno });
          }
          return out;
        };
        const bajar = async (a) => {
          const pedir = async (cuerpo) => {
            const t1 = await cli.call('GetAttachment', `<s0:GetAttachment>${cuerpo}</s0:GetAttachment>`, 120000);
            const ax = __maDec((t1.match(/<(?:\w+:)?attach_xml[^>]*>([\s\S]*?)<\/(?:\w+:)?attach_xml>/) || [])[1] || t1);
            const dd = (ax.match(/<(?:\w+:)?Data(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?Data>/) || [])[1] || '';
            return dd.replace(/&#x0*[dDaA];/g, '').replace(/[^A-Za-z0-9+/=]/g, '');
          };
          let b64 = await pedir(`${__maXs('app', a.owner_tipo)}${__maXs('trans_uuid', a.owner)}${__maXi('attach_id', a.id)}`);
          if (b64.length < 8 && a.owner_tipo !== 'WH' && a.wr_guid) b64 = await pedir(`${__maXs('app', 'WH')}${__maXs('trans_uuid', a.wr_guid)}${__maXi('attach_id', a.id)}`);
          if (b64.length < 8) b64 = await pedir(`${__maXi('access_key', cli.ak)}${__maXs('app', a.owner_tipo)}${__maXs('trans_uuid', a.owner)}${__maXi('attach_id', a.id)}`);
          return b64.length < 8 ? null : Buffer.from(b64, 'base64');
        };
        let denegados = 0;
        try {
          for (let k = 0; k < nums.length; k++) {
            const wr = nums[k];
            if (Date.now() > limite) { res.pendientes.push(...nums.slice(k)); break; }
            const base = `US/_orch_onhand/${wr}/`;
            const idx = __maCont().getBlockBlobClient(base + 'index.json');
            if (!body.forzar && (await idx.exists())) {
              const ij = JSON.parse((await idx.downloadToBuffer()).toString('utf8'));
              if (!(ij.archivos || []).some((a) => a.error)) { res.ya++; continue; }
            }
            try {
              const t = await cli.call('GetTransaction', `<s0:GetTransaction>${__maXi('access_key', cli.ak)}${__maXs('type', 'WH')}${__maXi('flags', '0')}${__maXs('number', wr)}</s0:GetTransaction>`, 60000);
              const m = t.match(/<(?:\w+:)?trans_xml[^>]*>([\s\S]*?)<\/(?:\w+:)?trans_xml>/);
              const xml = m ? __maDec(m[1]) : '';
              if (!xml) { res.no_existe.push(wr); continue; }
              await __maPut(base + 'wr.xml.gz', __gzipMA(Buffer.from(xml, 'utf8')), 'application/gzip');
              const wrGuid = (xml.match(/GUID="([^"]+)"/) || [])[1] || '';
              const cab = (tg) => __maDec((xml.match(new RegExp('<' + tg + '>([^<]*)</' + tg + '>')) || [])[1] || '');
              // Commodities (Items Type="WI"), también anidados: cada uno desde su <Item ...> hasta el siguiente.
              const items = []; const reI = /<Item GUID="([^"]+)" Type="WI">/g; const pos = []; let im;
              while ((im = reI.exec(xml)) !== null) pos.push({ g: im[1], i: im.index });
              for (let j = 0; j < pos.length; j++) {
                const seg = xml.slice(pos[j].i, j + 1 < pos.length ? pos[j + 1].i : xml.length);
                const v = (tg) => __maDec((seg.match(new RegExp('<' + tg + '>([^<]*)</' + tg + '>')) || [])[1] || '');
                items.push({ guid: pos[j].g, linea: v('WHRItemID') || String(j + 1), estado: v('Status'), piezas: v('Pieces'), descripcion: v('Description'), notas: v('Notes'), tracking: v('TrackingNumber'), paquete: v('PackageName'), ubicacion: v('LocationCode'), factura: v('SupplierInvoiceNumber'), po: v('SupplierPONumber') });
              }
              const archivos = [];
              const vistos = new Set();
              const guardar = async (a, carpeta, nivel, linea) => {
                if (Date.now() > limite) throw new Error('__tiempo');
                try {
                  const buf = await bajar(a);
                  if (!buf) { res.fallidos++; archivos.push({ ...a, nivel, linea, error: 'sin datos' }); return; }
                  const pdf = buf[0] === 0x25 && buf[1] === 0x50, jpg = buf[0] === 0xff && buf[1] === 0xd8, png = buf[0] === 0x89 && buf[1] === 0x50;
                  const mime = pdf ? 'application/pdf' : jpg ? 'image/jpeg' : png ? 'image/png' : 'application/octet-stream';
                  let nom = a.nombre.replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 120);
                  if (a.ext && !nom.toLowerCase().endsWith('.' + a.ext.toLowerCase().replace(/^\./, ''))) nom += '.' + a.ext.replace(/^\./, '');
                  const ruta = `${base}${carpeta}/${a.id}__${nom}`;
                  await __maPut(ruta, buf, mime);
                  archivos.push({ id: a.id, nivel, linea, nombre: a.nombre, archivo: nom, mime, bytes: buf.length, es_imagen: a.es_imagen, interno: a.interno, ruta });
                  res.archivos++; res.bytes += buf.length;
                } catch (e) {
                  if (e instanceof __MaDenied || e.message === '__tiempo') throw e;
                  res.fallidos++; archivos.push({ ...a, nivel, linea, error: String(e.message || e).slice(0, 200) });
                }
              };
              for (const it of items) {
                const la = await lstAdj('WI', it.guid, it.guid);
                for (const a of la) { vistos.add('id:' + a.id); vistos.add('nt:' + a.nombre + '|' + a.tam); }
                const carpeta = String(it.linea).replace(/[^\w-]/g, '_');
                for (const a of la) await guardar({ ...a, wr_guid: wrGuid }, carpeta, 'commodity', it.linea);
              }
              const lr = await lstAdj('WH', wr, wrGuid);
              for (const a of lr) {
                if (vistos.has('id:' + a.id) || vistos.has('nt:' + a.nombre + '|' + a.tam)) continue;
                await guardar({ ...a, wr_guid: wrGuid }, 'recibo', 'recibo', '');
              }
              const ij = { wr, guid: wrGuid, estado: cab('Status'), creado: cab('CreatedOn'), consignatario: cab('ConsigneeName'), shipper: cab('ShipperName'), notas: cab('Notes'), copiado: new Date().toISOString(), items, archivos };
              await __maPut(base + 'index.json', Buffer.from(JSON.stringify(ij)), 'application/json');
              res.hechos++;
            } catch (e) {
              if (e.message === '__tiempo') { res.pendientes.push(...nums.slice(k)); break; }
              if (e instanceof __MaDenied && ++denegados <= 4) {
                await cli.end(); await new Promise((r) => setTimeout(r, 10000)); await cli.start(); k--; continue;
              }
              res.errores.push({ wr, error: String(e.message || e).slice(0, 200) });
              if (e instanceof __MaDenied) { res.pendientes.push(...nums.slice(k + 1)); break; }
            }
          }
        } finally { await cli.end(); }
        return { jsonBody: res };
      }
      if (body.accion === 'wr_orch_indice') {
        // Índice CSV de todo lo copiado (US/_orch_onhand/_indice.csv) + notas por commodity (_notas.csv).
        const q = (v) => '"' + String(v ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ') + '"';
        const idxs = [];
        for await (const b of __maCont().listBlobsFlat({ prefix: 'US/_orch_onhand/' })) if (/\/index\.json$/.test(b.name)) idxs.push(b.name);
        const filas = ['wr,nivel,linea,nombre,tipo,bytes,ruta,error'], notas = ['wr,linea,tracking,piezas,paquete,descripcion,notas,notas_recibo'];
        let wrs = 0, arch = 0, errs = 0, bytes = 0;
        for (let i = 0; i < idxs.length; i += 16) {
          const lote = await Promise.all(idxs.slice(i, i + 16).map(async (n) => JSON.parse((await __maCont().getBlockBlobClient(n).downloadToBuffer()).toString('utf8'))));
          for (const ij of lote) {
            wrs++;
            for (const a of ij.archivos || []) {
              filas.push([ij.wr, a.nivel, a.linea, a.nombre, a.mime || a.ext || '', a.bytes || '', a.ruta || '', a.error || ''].map(q).join(','));
              if (a.error) errs++; else { arch++; bytes += a.bytes || 0; }
            }
            for (const it of ij.items || []) notas.push([ij.wr, it.linea, it.tracking, it.piezas, it.paquete, it.descripcion, it.notas, ij.notas].map(q).join(','));
          }
        }
        await __maPut('US/_orch_onhand/_indice.csv', Buffer.from('\ufeff' + filas.join('\n'), 'utf8'), 'text/csv');
        await __maPut('US/_orch_onhand/_notas.csv', Buffer.from('\ufeff' + notas.join('\n'), 'utf8'), 'text/csv');
        return { jsonBody: { ok: true, wrs, archivos: arch, errores: errs, bytes, indice: 'US/_orch_onhand/_indice.csv', notas: 'US/_orch_onhand/_notas.csv', csv: body.devolver ? filas.join('\n') : undefined, notas_csv: body.devolver ? notas.join('\n') : undefined } };
      }
