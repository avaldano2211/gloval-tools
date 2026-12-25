// ===== QBO-PA-BORRADOS (25-dic-2026) =====
// Documentos que se BORRARON en Magaya Panamá después de la copia: siguen en dbo.qb_hist_magaya_raw (el upsert no borra)
// y en QBO, y el cuadre (que compara contra raw) no los ve. La recopia completa del 25-dic (carpetas importadas desde
// `desdeImport`) es la foto actual de Magaya: un GUID de raw con fecha dentro de una ventana recopiada de su tipo que no
// aparece en ninguna carpeta recopiada = borrado en Magaya.
// POST /api/qbo-panama-borrados { desdeImport?, aplicar?: [guids] }
//  - sin aplicar: lista candidatos (tipo, número, fecha, total, entidad, objeto QBO).
//  - aplicar: guarda el XML original en qbo-panama borrados/reversa/<fecha>.jsonl, marca <Status>Voided</Status> en raw
//    (queda anulado para el cuadre) y pone los GUID en config.rehacer: el timer borra en QBO el objeto y sus asientos
//    (mismo camino que un documento anulado en Magaya) y lo marca anulado|guid|.
import { app as __appQPB } from '@azure/functions';

async function __qpbCandidatos(desdeImport) {
  await __qaAsegurar();
  const est = await __qaLeerJson('importar_pa.json', { hechas: {} });
  const nuevas = (est.carpetas || []).filter((c) => est.hechas[c.k] && est.hechas[c.k] >= desdeImport);
  const cob = {};
  for (const c of nuevas) (cob[c.tipo] ||= []).push([c.s, c.e]);
  const cont = __qaArchivo();
  const vistos = new Set();
  let paginas = 0;
  const lista = nuevas.flatMap((c) => c.p.map((p) => c.k + p));
  let i = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (i < lista.length) {
      const ruta = lista[i++];
      const xml = __qaGunzip(await cont.getBlobClient(ruta).downloadToBuffer()).toString('utf8');
      // GUID de documentos de primer nivel (profundidad 1 bajo la lista)
      const re = /<(\/?)([A-Za-z_][\w.:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
      let depth = 0, m;
      while ((m = re.exec(xml)) !== null) {
        if (m[2].startsWith('?') || m[2].startsWith('!')) continue;
        if (m[1] === '/') { depth--; continue; }
        if (depth === 1) { const g = (m[3].match(/GUID="([^"]+)"/) || [])[1]; if (g) vistos.add(g.toLowerCase()); }
        if (m[4] !== '/') depth++;
      }
      paginas++;
    }
  }));
  const pool = await __qaPool();
  const filas = (await pool.request().query("SELECT guid, tx_type, number, CONVERT(varchar(10), range_day, 23) AS range_day FROM dbo.qb_hist_magaya_raw WHERE company = 'PA'")).recordset;
  const cand = new Map();
  for (const r of filas) {
    const g = String(r.guid).toLowerCase();
    if (vistos.has(g)) continue;
    const vs = cob[r.tx_type] || [];
    if (!vs.some(([s, e]) => r.range_day >= s && r.range_day <= e)) continue;
    if (!cand.has(g)) cand.set(g, { guid: r.guid, tipo: r.tx_type, numero: r.number, fecha: r.range_day });
  }
  return { carpetasRecopia: nuevas.length, paginas, guidsRecopia: vistos.size, filasRaw: filas.length, cobertura: Object.fromEntries(Object.entries(cob).map(([t, v]) => [t, { ventanas: v.length, desde: v.map((x) => x[0]).sort()[0], hasta: v.map((x) => x[1]).sort().pop() }])), candidatos: [...cand.values()] };
}

async function __qpbCorrer(body) {
  const desdeImport = body.desdeImport || '2026-12-25T16:40:00Z';
  const r = await __qpbCandidatos(desdeImport);
  const estado = new __QaEstado(); await estado.cargar();
  const ps = {}; const gs = r.candidatos.map((c) => c.guid);
  const det = new Map();
  for (let i = 0; i < gs.length; i += 500) {
    const lote = gs.slice(i, i + 500); const rq = (await __qaPool()).request();
    lote.forEach((g, j) => rq.input('g' + j, __mssqlQA.NVarChar(80), String(g)));
    const rs = (await rq.query(`SELECT guid, tx_type, root_tag, number, CONVERT(varchar(10), range_day, 23) AS range_day, xml FROM dbo.qb_hist_magaya_raw WHERE company = 'PA' AND guid IN (${lote.map((_, j) => '@g' + j).join(',')})`)).recordset;
    for (const x of rs) (det.get(String(x.guid).toLowerCase()) || det.set(String(x.guid).toLowerCase(), []).get(String(x.guid).toLowerCase())).push(x);
  }
  for (const c of r.candidatos) {
    const rows = det.get(String(c.guid).toLowerCase()) || [];
    try { const d = qaParse(rows[0]); c.rt = d.rt; c.total = (d.th || 0) / 100; c.entidad = d.entity && d.entity.name; c.anulado = !!d.void; c.memo = (d.memo || '').slice(0, 80); } catch (e) { c.error = String(e.message || e).slice(0, 100); }
    const v = estado.map.get(`doc|${c.guid}|`); c.qbo = v ? { t: v.t, id: v.id } : null;
  }
  r.candidatos = r.candidatos.filter((c) => !c.anulado);
  r.enQbo = r.candidatos.filter((c) => c.qbo).length;
  const aplicar = Array.isArray(body.aplicar) ? body.aplicar.map((g) => String(g).toLowerCase()) : [];
  if (aplicar.length) {
    const ok = r.candidatos.filter((c) => aplicar.includes(String(c.guid).toLowerCase()));
    const rev = [];
    for (const c of ok) for (const x of det.get(String(c.guid).toLowerCase()) || []) rev.push({ guid: x.guid, range_day: x.range_day, xml: x.xml });
    if (rev.length) {
      const b = __qaCont().getAppendBlobClient(`borrados/reversa/${new Date().toISOString().slice(0, 10)}.jsonl`);
      await b.createIfNotExists();
      const s = rev.map((x) => JSON.stringify(x)).join('\n') + '\n';
      for (let i = 0; i < s.length; i += 3_000_000) { const t = s.slice(i, i + 3_000_000); await b.appendBlock(t, Buffer.byteLength(t)); }
    }
    const pool = await __qaPool();
    for (const x of rev) {
      const raiz = (x.xml.match(/^<\w+[^>]*>/) || [])[0];
      if (!raiz) continue;
      const nuevo = /<Status>[^<]*<\/Status>/.test(x.xml) ? x.xml.replace(/<Status>[^<]*<\/Status>/, '<Status>Voided</Status>') : x.xml.replace(raiz, raiz + '<Status>Voided</Status>');
      await pool.request().input('g', __mssqlQA.NVarChar(80), String(x.guid)).input('d', __mssqlQA.VarChar(10), x.range_day).input('x', __mssqlQA.NVarChar(__mssqlQA.MAX), nuevo)
        .query("UPDATE dbo.qb_hist_magaya_raw SET xml = @x WHERE company = 'PA' AND guid = @g AND range_day = @d");
    }
    const cfg = await __qaLeerJson('config.json', {});
    cfg.rehacer = [...new Set([...(cfg.rehacer || []), ...ok.filter((c) => c.qbo).map((c) => c.guid)])];
    await __qaEscribirJson('config.json', cfg);
    r.aplicados = ok.length; r.filasMarcadas = rev.length; r.rehacer = cfg.rehacer.length;
  }
  r.candidatos = r.candidatos.slice(0, 400);
  await __qaEscribirJson('borrados/ultima.json', { ...r, fecha: new Date().toISOString() });
  return r;
}

__appQPB.http('qbo-panama-borrados', {
  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'api/qbo-panama-borrados',
  handler: async (req) => {
    const k = process.env.FN_SYSTEM_KEY;
    if (!k || req.headers.get('x-gloval-system-key') !== k) return { status: 401, jsonBody: { error: 'No autorizado' } };
    try {
      await __qaAsegurar();
      const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
      if (body.accion === 'ultima' || req.method === 'GET') return { jsonBody: await __qaLeerJson('borrados/ultima.json', null) };
      return { jsonBody: await __qpbCorrer(body) };
    } catch (e) {
      return { status: 500, jsonBody: { error: String(e.message || e).slice(0, 800) } };
    }
  },
});
// ===== fin QBO-PA-BORRADOS =====
