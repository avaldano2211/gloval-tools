// ---------------------------------------------------------------- importar desde la copia de Magaya EC (blob magaya-archivo)
// Lee EC/<TIPO>/<año>/<desde>_<hasta>/pNNNN.xml.gz (copia completa desde 2012 del hilo "Copiar todo Magaya") y sube cada
// documento a dbo.qb_hist_magaya_raw (company EC, range_day = CreatedOn del documento) con qb_hist_magaya_raw_upsert.
// Avance en qbo-ecuador/importar.json: carpetas (ventanas) ya importadas. Orden: por fecha de inicio de ventana.
// frontera = primer día que todavía puede faltar (el cargador no pasa de ahí).
import { gunzipSync as __qeGunzip } from 'zlib';
const __QE_TIPOS = ['IN', 'BI', 'PM', 'CK', 'DP', 'JE'];
function __qeArchivo() {
  const acc = process.env.AZURE_STORAGE_ACCOUNT, key = process.env.AZURE_STORAGE_KEY;
  return new __BSCQE(process.env.MAGAYA_ARCHIVO_BLOB_URL || `https://${acc}.blob.core.windows.net`, new __SKCQE(acc, key))
    .getContainerClient(process.env.MAGAYA_ARCHIVO_CONTAINER || 'magaya-archivo');
}
// Se quita del XML lo que el cargador no usa (direcciones, campos propios, adjuntos, datos de entidades, límites de
// impuestos): queda ~16% del tamaño. Comprobado: el documento interpretado (montos, cuentas, entidades) es idéntico.
const __QE_QUITAR_B = /<(CustomFields|Address|BillingAddress|ShippingAddress|RelatedEntities|Attachments|PaymentTermsRef|CreatedBy|IssuedBy|Division|ParentAccount|HomeCurrency|DivisionInfo|TaxAuthority)\b[^>]*>[\s\S]*?<\/\1>/g;
const __QE_QUITAR_S = /<(MinimumAmount|MaximumAmount|MinimumAppliedToInvoiceTotal|MinimumAppliedToTaxableTotal|DecimalPlaces|IsHomeCurrency|IsPrepaid|ShowInDocuments|IsFromSegment|IsThirdPartyCharge|Enforce3rdPartyBilling|PriceInCurrency|Price|Quantity|Email|Phone|EntityID|Balance|TransactionDueDays)\b[^>]*>[^<]*<\/\1>/g;
function __qeAchicar(x) {
  let y = x.replace(__QE_QUITAR_B, '').replace(__QE_QUITAR_B, '').replace(__QE_QUITAR_S, '');
  return y.replace(/<Currency Code="(\w+)"><Name>[^<]*<\/Name><ExchangeRate>[^<]*<\/ExchangeRate><\/Currency>/g, '<Currency Code="$1"/>');
}
function __qeDocsXml(xml, tipo) {
  const rows = [];
  const re = /<(\/?)([A-Za-z_][\w.:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  let depth = 0, st = -1, tag = '', attrs = '', m;
  while ((m = re.exec(xml)) !== null) {
    if (m[2].startsWith('?') || m[2].startsWith('!')) continue;
    const close = m[1] === '/', selfc = m[4] === '/';
    if (!close) {
      if (depth === 1) { st = m.index; tag = m[2]; attrs = m[3]; }
      if (!selfc) depth++;
      else if (depth === 1) st = -1;
    } else {
      depth--;
      if (depth === 1 && st >= 0) {
        const doc = __qeAchicar(xml.substring(st, re.lastIndex));
        const guid = (attrs.match(/GUID="([^"]+)"/) || [])[1];
        st = -1;
        if (!guid) continue;
        let dia = null;
        try { const o = __qeParser.parse(doc); const r = o[Object.keys(o).find((k) => !k.startsWith('?'))]; dia = __qeDate(r && r.CreatedOn); } catch {}
        if (!dia) continue;
        const number = (doc.match(/<Number>([^<]*)<\/Number>/) || [])[1] || null;
        rows.push({ company: 'EC', tx_type: tipo, guid, root_tag: tag, number, range_day: dia, xml: doc });
      }
    }
  }
  return rows;
}
async function __qeImportar(hastaMs, { soloVer = false } = {}) {
  await __qeAsegurar();
  // protección: la base de producción no puede llenarse (con 85% de su tamaño máximo no se importa más)
  const tam = (await (await __qePool()).request().query("SELECT CAST(DATABASEPROPERTYEX(DB_NAME(), 'MaxSizeInBytes') AS bigint) AS maxb, (SELECT SUM(CAST(size AS bigint)) * 8192 FROM sys.database_files WHERE type = 0) AS asignado, (SELECT SUM(CAST(FILEPROPERTY(name, 'SpaceUsed') AS bigint)) * 8192 FROM sys.database_files WHERE type = 0) AS usado")).recordset[0];
  if (tam && tam.maxb && tam.usado / tam.maxb > 0.85) return { error: 'base de datos sobre 85% de su tamaño máximo: importación detenida', tam, frontera: '2012-01-01', terminado: false };
  const cont = __qeArchivo();
  const est = await __qeLeerJson('importar.json', { hechas: {} });
  // carpetas de ventana por tipo (se listan una vez y se guardan; la copia de 2012-2026 ya está completa)
  if (!est.carpetas || soloVer) {
    const carpetas = [];
    for (const tipo of __QE_TIPOS) {
      const vistas = new Map();
      for await (const it of cont.listBlobsFlat({ prefix: `EC/${tipo}/` })) {
        const mm = it.name.match(/^EC\/(\w+)\/(\d{4})\/(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})\/(p\d+\.xml\.gz)$/);
        if (!mm) continue;
        const k = `EC/${tipo}/${mm[2]}/${mm[3]}_${mm[4]}/`;
        if (!vistas.has(k)) vistas.set(k, { k, tipo, s: mm[3], e: mm[4], p: [] });
        vistas.get(k).p.push(mm[5]);
      }
      carpetas.push(...vistas.values());
    }
    carpetas.sort((a, b) => (a.s < b.s ? -1 : a.s > b.s ? 1 : a.tipo < b.tipo ? -1 : 1));
    est.carpetas = carpetas.map((c) => ({ ...c, p: c.p.sort() }));
    if (!soloVer) await __qeEscribirJson('importar.json', est);
  }
  const res = { tam, carpetas: est.carpetas.length, paginas: est.carpetas.reduce((t, c) => t + c.p.length, 0), hechasAntes: Object.keys(est.hechas).length, hechas: 0, docs: 0, errores: [] };
  if (soloVer) { res.porTipo = {}; for (const c of est.carpetas) { const x = (res.porTipo[c.tipo] ||= { carpetas: 0, paginas: 0, desde: c.s, hasta: c.e }); x.carpetas++; x.paginas += c.p.length; x.hasta = c.e; } return res; }
  const subir = async (rows) => {
    for (let i = 0; i < rows.length; i += 100) {
      const lote = rows.slice(i, i + 100);
      for (let intento = 0; ; intento++) {
        try { await genericRpc(null, 'qb_hist_magaya_raw_upsert', { p_rows: lote }); break; } catch (e) { if (intento >= 2) throw e; await new Promise((r) => setTimeout(r, 3000)); }
      }
    }
  };
  for (const c of est.carpetas) {
    if (Date.now() > hastaMs) break;
    if (est.hechas[c.k]) continue;
    try {
      const pend = [...c.p];
      const hechasP = new Set(est.parcial && est.parcial.k === c.k ? est.parcial.p : []);
      for (let i = 0; i < pend.length; i += 4) {
        if (Date.now() > hastaMs) break;
        const lote = pend.slice(i, i + 4).filter((p) => !hechasP.has(p));
        await Promise.all(lote.map(async (p) => {
          const buf = await cont.getBlobClient(c.k + p).downloadToBuffer();
          const rows = __qeDocsXml(__qeGunzip(buf).toString('utf8'), c.tipo);
          await subir(rows);
          res.docs += rows.length; hechasP.add(p);
        }));
      }
      if (hechasP.size >= c.p.length) { est.hechas[c.k] = new Date().toISOString(); est.parcial = null; res.hechas++; }
      else est.parcial = { k: c.k, p: [...hechasP] };
      await __qeEscribirJson('importar.json', est);
    } catch (e) { res.errores.push(`${c.k}: ${String(e.message || e).slice(0, 200)}`); await __qeEscribirJson('importar.json', est); break; }
  }
  // frontera: por tipo, fin de la última ventana seguida ya importada (+1 día); si el tipo terminó, no limita
  let frontera = null;
  for (const tipo of __QE_TIPOS) {
    const cs = est.carpetas.filter((c) => c.tipo === tipo);
    if (!cs.length) continue;
    const prim = cs.find((c) => !est.hechas[c.k]);
    if (!prim) continue;
    if (!frontera || prim.s < frontera) frontera = prim.s;
  }
  res.frontera = frontera; res.terminado = !frontera;
  res.hechasTotal = Object.keys(est.hechas).length;
  return res;
}
