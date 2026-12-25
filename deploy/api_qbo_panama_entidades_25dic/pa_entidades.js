// ===== QBO-PA-ENTIDADES (25-dic-2026): clientes y proveedores de Magaya Panamá completos en QBO Panamá =====
// Pedido de Andrés 25-dic: "replica todos los clientes y proveedores con su información completa".
//  1) lee la lista de entidades de Magaya Panamá (blob magaya-archivo PA/_entidades/<fecha>.xml.gz, la más nueva),
//  2) completa los clientes QBO ya creados (Notes "MAGAYA-PA:<guid>") y los proveedores QBO ya creados por el cargador
//     (estado ent|<guid>|vendor|<moneda>) con RUC, dirección, teléfono y correo actuales de Magaya,
//  3) crea en QBO los clientes (Type Client) y proveedores (Vendor, Carrier, ForwardingAgent, CustomsBroker,
//     WarehouseProvider) activos de Magaya que aún no existen, y los deja en el estado del cargador para que los use.
// Idempotente: solo escribe lo distinto. Correr hasta pendiente=false. No toca transacciones ni saldos.
// Reversa: versión anterior de cada cliente/proveedor en qbo-panama/clientes/reversa/<fecha>.jsonl (creados: creado:true).
// POST /api/qbo-panama-clientes { soloVer?, segundos?, crear?, limite?, ids? } ; GET o {accion:'ultima'} = último resultado.
import { app as __appQPE } from '@azure/functions';
import { XMLParser as __qpeXMLParser } from 'fast-xml-parser';

const __qpeParser = new __qpeXMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@', parseTagValue: false, parseAttributeValue: false, trimValues: true,
  processEntities: false, isArray: (name, jpath) => name === 'Street' || name === 'CustomField' || /^Entities\.[A-Za-z]+$/.test(jpath),
});
const __QPE_PROV = new Set(['Vendor', 'Carrier', 'ForwardingAgent', 'CustomsBroker', 'WarehouseProvider']);
let __qpeCache = null;
async function __qpeEntidades() {
  const c = __maCont();
  let ultima = null;
  for await (const it of c.listBlobsFlat({ prefix: 'PA/_entidades/' })) if (/\.xml\.gz$/.test(it.name) && (!ultima || it.name > ultima)) ultima = it.name;
  if (!ultima) throw new Error('no hay PA/_entidades en magaya-archivo');
  if (__qpeCache && __qpeCache.ruta === ultima) return __qpeCache;
  const xml = __gunzipMA(await c.getBlockBlobClient(ultima).downloadToBuffer()).toString('utf8');
  const j = __qpeParser.parse(xml);
  const raiz = j.Entities || {};
  const porGuid = new Map(), porNombre = new Map(), clientes = [], proveedores = [], tipos = {};
  for (const [tag, lista] of Object.entries(raiz)) {
    if (!Array.isArray(lista)) continue;
    for (const e of lista) {
      if (!e || typeof e !== 'object' || !e['@GUID']) continue;
      const x = { guid: e['@GUID'], tipo: __qacDec(e.Type) || tag, nombre: __qacDec(e.Name), det: __qaEntDet(e), inactivo: /^true$/i.test(__qacDec(e.IsInactive)) };
      tipos[x.tipo] = (tipos[x.tipo] || 0) + 1;
      porGuid.set(x.guid, x);
      const nk = x.nombre.toUpperCase();
      porNombre.set(nk, porNombre.has(nk) ? null : x);
      if (x.tipo === 'Client') clientes.push(x);
      else if (__QPE_PROV.has(x.tipo)) proveedores.push(x);
    }
  }
  __qpeCache = { ruta: ultima, porGuid, porNombre, clientes, proveedores, tipos };
  return __qpeCache;
}
function __qpeIgual(cur, want) {
  for (const [k, v] of Object.entries(want)) {
    if (k === 'PrimaryTaxIdentifier') continue; // QBO lo devuelve enmascarado
    const c = cur[k];
    if (v && typeof v === 'object') {
      if (!c || typeof c !== 'object') return false;
      const ks = new Set([...Object.keys(v), ...Object.keys(c).filter((x) => /^(Line\d|City|Country|CountrySubDivisionCode|PostalCode|FreeFormNumber|Address)$/.test(x))]);
      for (const kk of ks) if (String(v[kk] ?? '').trim() !== String(c[kk] ?? '').trim()) return false;
    } else if (String(c ?? '').trim() !== String(v ?? '').trim()) return false;
  }
  return true;
}
// QBO guarda solo Line1-Line3 en la dirección del PROVEEDOR: juntar el resto en la línea 3
function __qpe3(p) {
  const ba = p && p.BillAddr;
  if (!ba) return p;
  const ls = ['Line1', 'Line2', 'Line3', 'Line4', 'Line5'].map((k) => ba[k]).filter((x) => x && String(x).trim());
  if (ls.length <= 3) return p;
  const out = { ...ba }; for (const k of ['Line1', 'Line2', 'Line3', 'Line4', 'Line5']) delete out[k];
  [ls[0], ls[1], ls.slice(2).join(' - ')].forEach((l, i) => { out['Line' + (i + 1)] = String(l).slice(0, 500); });
  return { ...p, BillAddr: out };
}
function __qpeCamposProv(det, nombre) {
  const p = __qacCampos(det, nombre, 'vendor');
  if (!p) return null;
  p.PrintOnCheckName = __qa_limpio(nombre, 100);
  const ruc = String((det && det.ruc) || '').replace(/\s/g, '');
  if (ruc) p.TaxIdentifier = ruc.slice(0, 20);
  return __qpe3(p);
}
async function __qpeGuardarProv(fn, base, extra) {
  const intentos = [extra, { ...extra, TaxIdentifier: undefined }, { ...extra, TaxIdentifier: undefined, PrimaryEmailAddr: undefined }];
  if (!base.Id) intentos.push({});
  let ultimo = null;
  for (const x of intentos) {
    const p = { ...base };
    for (const [k, v] of Object.entries(x || {})) if (v !== undefined) p[k] = v;
    try { return { r: await fn(p, intentos.indexOf(x)), sin: Object.keys(extra || {}).filter((k) => !(k in p)) }; }
    catch (e) { ultimo = e; if (!/qbo_400/.test(String(e.message || e))) throw e; }
  }
  throw ultimo;
}
async function __qpeReversa(filas) {
  if (!filas.length) return;
  const b = __qaCont().getAppendBlobClient(`clientes/reversa/${new Date().toISOString().slice(0, 10)}.jsonl`);
  await b.createIfNotExists();
  const s = filas.map((x) => JSON.stringify(x)).join('\n') + '\n';
  for (let i = 0; i < s.length; i += 3_000_000) { const t = s.slice(i, i + 3_000_000); await b.appendBlock(t, Buffer.byteLength(t)); }
}
async function __qpeParalelo(items, n, fn, fin) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length && Date.now() < fin) { const x = items[i++]; await fn(x); } }));
  return i;
}

async function __qpeCorrer(body) {
  const t0 = Date.now(), fin = t0 + Math.min(Number(body.segundos) || 180, 210) * 1000;
  const soloVer = !!body.soloVer, limite = Number(body.limite) || Infinity;
  const E = await __qpeEntidades();
  const qbo = new __QaQbo(await __qaConectar());
  const estado = new __QaEstado(); await estado.cargar();
  const res = { entidades: E.ruta, magayaTipos: E.tipos, magayaClientes: E.clientes.length, magayaProveedores: E.proveedores.length, soloVer,
    clientesQbo: 0, proveedoresQbo: 0, sinMarca: 0, sinDatosMagaya: 0, yaCompletos: 0, aCompletar: 0, completados: 0, aCrear: 0, creados: 0,
    rucRechazado: 0, correoRechazado: 0, errores: [], muestra: [] };
  const custs = await qbo.query('select * from Customer where Active in (true,false)');
  const vends = await qbo.query('select * from Vendor where Active in (true,false)');
  res.clientesQbo = custs.length; res.proveedoresQbo = vends.length;
  const nombres = new Set([...custs, ...vends].map((c) => String(c.DisplayName).toLowerCase()));
  for (const e of await qbo.query('select Id, DisplayName from Employee where Active in (true,false)')) nombres.add(String(e.DisplayName).toLowerCase());
  const vPorId = new Map(vends.map((v) => [String(v.Id), v]));
  const tareas = [];
  const cliEnQbo = new Set(), provEnQbo = new Set();
  // clientes existentes (marca en Notes)
  for (const c of custs) {
    if (body.ids && !body.ids.map(String).includes(String(c.Id))) continue;
    const m = /MAGAYA-PA:(\S+)/.exec(c.Notes || '');
    if (!m) { res.sinMarca++; continue; }
    const g = m[1];
    cliEnQbo.add(g);
    const ent = g.startsWith('NAME:') ? E.porNombre.get(g.slice(5)) : E.porGuid.get(g);
    if (ent) cliEnQbo.add(ent.guid);
    const want = ent && __qacCampos(ent.det, ent.nombre, 'customer');
    if (!want) { res.sinDatosMagaya++; continue; }
    if (__qpeIgual(c, want)) { res.yaCompletos++; continue; }
    res.aCompletar++; tareas.push({ t: 'Customer', c, want, ent });
  }
  // proveedores existentes (estado del cargador ent|guid|vendor|moneda)
  for (const [k, v] of estado.map) {
    const m = /^ent\|(.+)\|vendor\|([A-Z]{3})$/.exec(k);
    if (!m || !v || v.t !== 'Vendor') continue;
    const c = vPorId.get(String(v.id));
    if (!c) continue;
    if (body.ids && !body.ids.map(String).includes(String(c.Id))) continue;
    const g = m[1];
    provEnQbo.add(g);
    const ent = g.startsWith('NAME:') ? E.porNombre.get(g.slice(5)) : E.porGuid.get(g);
    if (ent) provEnQbo.add(ent.guid);
    const want = ent && __qpeCamposProv(ent.det, ent.nombre);
    if (!want) { res.sinDatosMagaya++; continue; }
    delete want.TaxIdentifier; // QBO lo devuelve enmascarado: se compara sin él
    if (__qpeIgual(c, want)) { res.yaCompletos++; continue; }
    res.aCompletar++; tareas.push({ t: 'Vendor', c, want: __qpeCamposProv(ent.det, ent.nombre), ent });
  }
  const crear = [];
  if (body.crear !== false && !body.ids) {
    for (const x of E.clientes) if (!cliEnQbo.has(x.guid) && !x.inactivo) crear.push({ t: 'Customer', x });
    for (const x of E.proveedores) if (!provEnQbo.has(x.guid) && !x.inactivo) crear.push({ t: 'Vendor', x });
  }
  res.aCrear = crear.length;
  res.aCrearPorTipo = crear.reduce((a, y) => { a[y.t] = (a[y.t] || 0) + 1; return a; }, {});
  if (soloVer) {
    res.muestra = tareas.slice(0, 5).map((t) => ({ t: t.t, id: t.c.Id, nombre: t.c.DisplayName, antes: { BillAddr: t.c.BillAddr || null, PrimaryPhone: t.c.PrimaryPhone || null, PrimaryEmailAddr: t.c.PrimaryEmailAddr || null }, despues: t.want }));
    res.muestraCrear = crear.slice(0, 5).map((y) => ({ t: y.t, guid: y.x.guid, tipo: y.x.tipo, nombre: y.x.nombre, campos: y.t === 'Customer' ? __qacCampos(y.x.det, y.x.nombre, 'customer') : __qpeCamposProv(y.x.det, y.x.nombre) }));
    res.segundos = Math.round((Date.now() - t0) / 1000);
    return res;
  }
  const reversa = [];
  const anota = (sin) => { if (sin.includes('PrimaryTaxIdentifier') || sin.includes('TaxIdentifier')) res.rucRechazado++; if (sin.includes('PrimaryEmailAddr')) res.correoRechazado++; };
  let hechos = 0;
  await __qpeParalelo(tareas, 4, async (t) => {
    if (hechos >= limite) return;
    hechos++;
    try {
      reversa.push({ t: t.t, id: t.c.Id, antes: { CompanyName: t.c.CompanyName, PrintOnCheckName: t.c.PrintOnCheckName, BillAddr: t.c.BillAddr || null, PrimaryPhone: t.c.PrimaryPhone || null, Mobile: t.c.Mobile || null, PrimaryEmailAddr: t.c.PrimaryEmailAddr || null } });
      const base = { Id: t.c.Id, SyncToken: t.c.SyncToken, sparse: true };
      const { sin } = t.t === 'Customer'
        ? await __qacGuardar((p) => qbo.update('Customer', p), base, t.want)
        : await __qpeGuardarProv((p) => qbo.update('Vendor', p), base, t.want);
      anota(sin); res.completados++;
    } catch (e) { res.errores.push({ t: t.t, id: t.c.Id, nombre: t.c.DisplayName, e: String(e.message || e).slice(0, 300) }); }
  }, fin);
  await __qpeParalelo(crear, 3, async ({ t, x }) => {
    if (hechos >= limite) return;
    hechos++;
    try {
      const rol = t === 'Customer' ? 'customer' : 'vendor';
      const b0 = __qa_limpio(x.nombre, 80) || x.guid.slice(0, 8);
      const nombre = [b0, `${b0} (${rol === 'vendor' ? 'V' : 'C'})`, `${b0} [${x.guid.slice(0, 8)}]`].find((n) => !nombres.has(n.toLowerCase()));
      nombres.add(nombre.toLowerCase());
      const k = `ent|${x.guid}|${rol}|${QA_HOME}`;
      let r, sin;
      if (t === 'Customer') {
        const extra = __qacCampos(x.det, x.nombre, 'customer') || { CompanyName: __qa_limpio(x.nombre, 100) };
        ({ r, sin } = await __qacGuardar((p, i) => qbo.create('Customer', p, __qa_reqId('entidades', k, String(i))),
          { DisplayName: nombre, CompanyName: __qa_limpio(x.nombre, 100), Notes: `${QA_MARCA}${x.guid} tipo=${x.tipo}` }, extra));
      } else {
        const extra = __qpeCamposProv(x.det, x.nombre) || { CompanyName: __qa_limpio(x.nombre, 100), PrintOnCheckName: __qa_limpio(x.nombre, 100) };
        ({ r, sin } = await __qpeGuardarProv((p, i) => qbo.create('Vendor', p, __qa_reqId('entidades', k, String(i))),
          { DisplayName: nombre, CompanyName: __qa_limpio(x.nombre, 100) }, extra));
      }
      await estado.put(k, { t, id: r.Id });
      reversa.push({ t, id: r.Id, creado: true, guid: x.guid });
      anota(sin); res.creados++;
    } catch (e) { res.errores.push({ t, guid: x.guid, nombre: x.nombre, e: String(e.message || e).slice(0, 300) }); }
  }, fin);
  await estado.flush();
  await __qpeReversa(reversa);
  res.pendiente = res.completados + res.creados < res.aCompletar + res.aCrear;
  res.errores = res.errores.slice(0, 30);
  res.llamadasQbo = qbo.llamadas; res.segundos = Math.round((Date.now() - t0) / 1000);
  await __qaEscribirJson('clientes/ultima.json', { ...res, fecha: new Date().toISOString() });
  return res;
}

__appQPE.http('qbo-panama-clientes', {
  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'api/qbo-panama-clientes',
  handler: async (req) => {
    const k = process.env.FN_SYSTEM_KEY;
    if (!k || req.headers.get('x-gloval-system-key') !== k) return { status: 401, jsonBody: { error: 'No autorizado' } };
    try {
      await __qaAsegurar();
      const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
      if (body.accion === 'ultima' || req.method === 'GET') return { jsonBody: await __qaLeerJson('clientes/ultima.json', null) };
      return { jsonBody: await __qpeCorrer(body) };
    } catch (e) {
      return { status: 500, jsonBody: { error: String(e.message || e).slice(0, 800) } };
    }
  },
});
// ===== fin QBO-PA-ENTIDADES =====
