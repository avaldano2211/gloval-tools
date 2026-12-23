// ===== QBO-EC-CLIENTES (23-dic-2026): clientes de Magaya Ecuador completos en QBO Ecuador =====
// Pedido de Andrés (Janeth): las facturas de QBO Ecuador salían sin RUC, dirección ni teléfono porque el cargador
// creaba cada cliente solo con el nombre. Esta acción:
//  1) lee la lista de entidades de Magaya Ecuador (blob magaya-archivo EC/_entidades/<fecha>.xml.gz, la más nueva),
//  2) completa los clientes QBO ya creados (Notes "MAGAYA-EC:<guid>") con RUC, dirección, teléfono y correo,
//  3) crea en QBO los clientes (Type Client) de Magaya que aún no existen,
//  4) opcional (facturas:true): copia la dirección del cliente a las facturas desde 'facturasDesde' y a las abiertas.
// Idempotente: compara lo que hay en QBO con lo que debería haber y solo escribe lo distinto. Correr hasta pendiente=false.
// Antes de cambiar, guarda la versión anterior de cada cliente/factura en qbo-ecuador/clientes/reversa/<fecha>.jsonl.
// POST /api/qbo-ecuador-clientes { soloVer?, segundos?, crear?, facturas?, facturasDesde?, facturaIds?, limite?, ids? } (x-gloval-system-key)
import { app as __appQEC } from '@azure/functions';
import { XMLParser as __qecXMLParser } from 'fast-xml-parser';

const __qecParser = new __qecXMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@', parseTagValue: false, parseAttributeValue: false, trimValues: true,
  processEntities: false, isArray: (name, jpath) => name === 'Street' || name === 'CustomField' || /^Entities\.[A-Za-z]+$/.test(jpath),
});
let __qecCache = null; // { ruta, porGuid: Map, porNombre: Map, clientes: [] }
async function __qecEntidades() {
  const c = __maCont();
  let ultima = null;
  for await (const it of c.listBlobsFlat({ prefix: 'EC/_entidades/' })) if (/\.xml\.gz$/.test(it.name) && (!ultima || it.name > ultima)) ultima = it.name;
  if (!ultima) throw new Error('no hay EC/_entidades en magaya-archivo');
  if (__qecCache && __qecCache.ruta === ultima) return __qecCache;
  const xml = __gunzipMA(await c.getBlockBlobClient(ultima).downloadToBuffer()).toString('utf8');
  const j = __qecParser.parse(xml);
  const raiz = j.Entities || {};
  const porGuid = new Map(), porNombre = new Map(), clientes = [];
  for (const [tag, lista] of Object.entries(raiz)) {
    if (!Array.isArray(lista)) continue;
    for (const e of lista) {
      if (!e || typeof e !== 'object' || !e['@GUID']) continue;
      const x = { guid: e['@GUID'], tipo: __qecDec(e.Type) || tag, nombre: __qecDec(e.Name), det: __qeEntDet(e), inactivo: /^true$/i.test(__qecDec(e.IsInactive)) };
      porGuid.set(x.guid, x);
      const nk = x.nombre.toUpperCase();
      porNombre.set(nk, porNombre.has(nk) ? null : x); // nombre repetido -> no se usa para emparejar
      if (x.tipo === 'Client') clientes.push(x);
    }
  }
  __qecCache = { ruta: ultima, porGuid, porNombre, clientes };
  return __qecCache;
}
// ¿El valor de QBO ya es igual al deseado? (compara solo los campos que se quieren poner)
function __qecIgual(cur, want) {
  for (const [k, v] of Object.entries(want)) {
    if (k === 'PrimaryTaxIdentifier') continue; // QBO lo devuelve enmascarado: no se puede comparar
    const c = cur[k];
    if (v && typeof v === 'object') {
      if (!c || typeof c !== 'object') return false;
      const ks = new Set([...Object.keys(v), ...Object.keys(c).filter((x) => /^(Line\d|City|Country|CountrySubDivisionCode|PostalCode|FreeFormNumber|Address)$/.test(x))]);
      for (const kk of ks) if (String(v[kk] ?? '').trim() !== String(c[kk] ?? '').trim()) return false;
    } else if (String(c ?? '').trim() !== String(v ?? '').trim()) return false;
  }
  return true;
}
async function __qecReversa(filas) {
  if (!filas.length) return;
  const b = __qeCont().getAppendBlobClient(`clientes/reversa/${new Date().toISOString().slice(0, 10)}.jsonl`);
  await b.createIfNotExists();
  const s = filas.map((x) => JSON.stringify(x)).join('\n') + '\n';
  for (let i = 0; i < s.length; i += 3_000_000) { const t = s.slice(i, i + 3_000_000); await b.appendBlock(t, Buffer.byteLength(t)); }
}
async function __qecParalelo(items, n, fn, fin) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length && Date.now() < fin) { const x = items[i++]; await fn(x); } }));
  return i;
}

async function __qecCorrer(body) {
  const t0 = Date.now(), fin = t0 + Math.min(Number(body.segundos) || 180, 210) * 1000;
  const soloVer = !!body.soloVer, limite = Number(body.limite) || Infinity;
  const E = await __qecEntidades();
  const qbo = new __QeQbo(await __qeConectar());
  const res = { entidades: E.ruta, magayaEntidades: E.porGuid.size, magayaClientes: E.clientes.length, soloVer,
    clientesQbo: 0, sinMarca: 0, sinDatosMagaya: 0, yaCompletos: 0, aCompletar: 0, completados: 0, aCrear: 0, creados: 0,
    rucRechazado: 0, correoRechazado: 0, errores: [], muestra: [] };
  const custs = await qbo.query('select * from Customer where Active in (true,false)');
  res.clientesQbo = custs.length;
  const nombres = new Set(custs.map((c) => String(c.DisplayName).toLowerCase()));
  for (const t of ['Vendor', 'Employee']) for (const e of await qbo.query(`select Id, DisplayName from ${t} where Active in (true,false)`)) nombres.add(String(e.DisplayName).toLowerCase());
  const guidsEnQbo = new Set();
  const tareas = [];
  for (const c of custs) {
    if (body.ids && !body.ids.map(String).includes(String(c.Id))) continue;
    const m = /MAGAYA-EC:(\S+)/.exec(c.Notes || '');
    if (!m) { res.sinMarca++; continue; }
    const g = m[1];
    guidsEnQbo.add(g);
    const ent = g.startsWith('NAME:') ? E.porNombre.get(g.slice(5)) : E.porGuid.get(g);
    if (ent) guidsEnQbo.add(ent.guid);
    const want = ent && __qecCampos(ent.det, ent.nombre, 'customer');
    if (!want) { res.sinDatosMagaya++; continue; }
    if (__qecIgual(c, want)) { res.yaCompletos++; continue; }
    res.aCompletar++;
    tareas.push({ c, want, ent });
  }
  const crear = [];
  if (body.crear !== false && !body.ids) for (const x of E.clientes) if (!guidsEnQbo.has(x.guid) && !x.inactivo) crear.push(x);
  res.aCrear = crear.length;
  if (soloVer) {
    res.muestra = tareas.slice(0, 5).map((t) => ({ id: t.c.Id, nombre: t.c.DisplayName, antes: { BillAddr: t.c.BillAddr || null, PrimaryPhone: t.c.PrimaryPhone || null, PrimaryEmailAddr: t.c.PrimaryEmailAddr || null }, despues: t.want }));
    res.muestraCrear = crear.slice(0, 5).map((x) => ({ guid: x.guid, nombre: x.nombre, campos: __qecCampos(x.det, x.nombre, 'customer') }));
    res.segundos = Math.round((Date.now() - t0) / 1000);
    return res;
  }
  const reversa = [];
  const anota = (k, sin) => { if (sin.includes('PrimaryTaxIdentifier')) res.rucRechazado++; if (sin.includes('PrimaryEmailAddr')) res.correoRechazado++; };
  let hechos = 0;
  await __qecParalelo(tareas, 4, async (t) => {
    if (hechos >= limite) return;
    hechos++;
    try {
      reversa.push({ t: 'Customer', id: t.c.Id, antes: { CompanyName: t.c.CompanyName, BillAddr: t.c.BillAddr || null, PrimaryPhone: t.c.PrimaryPhone || null, Mobile: t.c.Mobile || null, PrimaryEmailAddr: t.c.PrimaryEmailAddr || null } });
      const { sin } = await __qecGuardar((p) => qbo.update('Customer', p), { Id: t.c.Id, SyncToken: t.c.SyncToken, sparse: true }, t.want);
      anota('c', sin); res.completados++;
    } catch (e) { res.errores.push({ id: t.c.Id, nombre: t.c.DisplayName, e: String(e.message || e).slice(0, 300) }); }
  }, fin);
  const estado = new __QeEstado();
  await __qecParalelo(crear, 3, async (x) => {
    if (hechos >= limite) return;
    hechos++;
    try {
      const base = __qe_limpio(x.nombre, 80) || x.guid.slice(0, 8);
      const nombre = [base, `${base} (C)`, `${base} [${x.guid.slice(0, 8)}]`].find((n) => !nombres.has(n.toLowerCase()));
      nombres.add(nombre.toLowerCase());
      const extra = __qecCampos(x.det, x.nombre, 'customer') || { CompanyName: __qe_limpio(x.nombre, 100) };
      const { r, sin } = await __qecGuardar((p) => qbo.create('Customer', p, __qe_reqId(`clientes|${x.guid}`)),
        { DisplayName: nombre, CompanyName: __qe_limpio(x.nombre, 100), Notes: `${QE_MARCA}${x.guid} tipo=Client` }, extra);
      await estado.put(`ent|${x.guid}|customer|${QE_HOME}`, { t: 'Customer', id: r.Id });
      reversa.push({ t: 'Customer', id: r.Id, creado: true });
      anota('n', sin); res.creados++;
    } catch (e) { res.errores.push({ guid: x.guid, nombre: x.nombre, e: String(e.message || e).slice(0, 300) }); }
  }, fin);
  await estado.flush();
  // Facturas: copiar la dirección completa del cliente (las nuevas la toman solas del cliente al crearse)
  if (body.facturas && Date.now() < fin - 20000) {
    const desde = /^\d{4}-\d{2}-\d{2}$/.test(body.facturasDesde || '') ? body.facturasDesde : '2026-12-01';
    const cs = new Map((await qbo.query('select * from Customer where Active in (true,false)')).map((c) => [String(c.Id), c]));
    const vistas = new Map();
    const qs = Array.isArray(body.facturaIds) && body.facturaIds.length
      ? [`select * from Invoice where Id in (${body.facturaIds.map((x) => `'${String(x).replace(/\D/g, '')}'`).join(',')})`]
      : [`select * from Invoice where TxnDate >= '${desde}'`, "select * from Invoice where Balance > '0'"];
    for (const q of qs) for (const f of await qbo.query(q)) vistas.set(String(f.Id), f);
    const fs = [];
    for (const f of vistas.values()) {
      const c = cs.get(String(f.CustomerRef?.value));
      if (!c || !c.BillAddr || !c.BillAddr.Line1) continue;
      const want = { BillAddr: Object.fromEntries(Object.entries(c.BillAddr).filter(([k]) => /^(Line\d|City|Country|CountrySubDivisionCode|PostalCode)$/.test(k))) };
      if (__qecIgual(f, want)) continue;
      fs.push({ f, want });
    }
    res.facturasRevisadas = vistas.size; res.facturasACompletar = fs.length; res.facturasCompletadas = 0; res.facturasTotalCambio = [];
    await __qecParalelo(fs, 4, async ({ f, want }) => {
      if (res.facturasTotalCambio.length) return; // seguridad: si cambia un total, se detiene
      try {
        reversa.push({ t: 'Invoice', id: f.Id, antes: { BillAddr: f.BillAddr || null, TotalAmt: f.TotalAmt } });
        const r = await qbo.update('Invoice', { Id: f.Id, SyncToken: f.SyncToken, sparse: true, ...want });
        if (Number(r.TotalAmt) !== Number(f.TotalAmt) || Number(r.Balance) !== Number(f.Balance)) res.facturasTotalCambio.push({ id: f.Id, antes: f.TotalAmt, despues: r.TotalAmt });
        else res.facturasCompletadas++;
      } catch (e) { res.errores.push({ factura: f.Id, num: f.DocNumber, e: String(e.message || e).slice(0, 300) }); }
    }, fin);
  }
  await __qecReversa(reversa);
  res.pendiente = res.completados + res.creados < res.aCompletar + res.aCrear || (res.facturasACompletar || 0) > (res.facturasCompletadas || 0) + (res.facturasTotalCambio || []).length;
  res.errores = res.errores.slice(0, 30);
  res.llamadasQbo = qbo.llamadas; res.segundos = Math.round((Date.now() - t0) / 1000);
  await __qeEscribirJson('clientes/ultima.json', { ...res, fecha: new Date().toISOString() });
  return res;
}

__appQEC.http('qbo-ecuador-clientes', {
  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'api/qbo-ecuador-clientes',
  handler: async (req) => {
    const k = process.env.FN_SYSTEM_KEY;
    if (!k || req.headers.get('x-gloval-system-key') !== k) return { status: 401, jsonBody: { error: 'No autorizado' } };
    try {
      await __qeAsegurar();
      const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
      if (body.accion === 'ultima' || req.method === 'GET') return { jsonBody: await __qeLeerJson('clientes/ultima.json', null) };
      if (body.accion === 'cliente') {
        // Solo lectura: cliente QBO + entidad Magaya correspondiente (para revisar uno)
        const E = await __qecEntidades();
        const qbo = new __QeQbo(await __qeConectar());
        const c = (await qbo.query(`select * from Customer where Id = '${String(body.id).replace(/\D/g, '')}'`))[0] || null;
        const g = c && (/MAGAYA-EC:(\S+)/.exec(c.Notes || '') || [])[1];
        const ent = g ? (g.startsWith('NAME:') ? E.porNombre.get(g.slice(5)) : E.porGuid.get(g)) : null;
        return { jsonBody: { qbo: c, magaya: ent || null, deseado: ent ? __qecCampos(ent.det, ent.nombre, 'customer') : null } };
      }
      return { jsonBody: await __qecCorrer(body) };
    } catch (e) {
      return { status: 500, jsonBody: { error: String(e.message || e).slice(0, 800) } };
    }
  },
});
// ===== fin QBO-EC-CLIENTES =====
