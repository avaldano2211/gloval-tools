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


// ---------------------------------------------------------------- lista de Cindy (23-dic): fuente de verdad de los clientes
// dist/lista_clientes_cindy_23dic.json (2.874 filas del Excel "Lista de Clientes.xls" de Cindy Carreño).
// Pareja de cada fila: 1) entidad Magaya Client con mismo RUC y mismo nombre, 2) mismo nombre (única), 3) mismo RUC (única)
// -> clientes QBO con la marca MAGAYA-EC:<guid> (todas las monedas); 4) si no, cliente QBO con el mismo nombre (único).
// Sin pareja -> se crea (salvo crear:false). Dos filas distintas sobre el mismo cliente QBO -> conflicto, no se toca.
import { readFileSync as __qecRead } from 'fs';
import { fileURLToPath as __qecF2P } from 'url';
import { dirname as __qecDir, join as __qecJoin } from 'path';
const __qecNorm = (s) => String(s || '').replace(/&#x([0-9a-fA-F]+);/g, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/\u00a0/g, ' ').replace(/\u2013/g, '-').replace(/[:\t\r\n]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
const __qecBase = (n) => String(n || '').replace(/ \((C|V|[A-Z]{3}|C [A-Z]{3})\)$/, '').replace(/ \[[0-9a-f]{8}[^\]]*\]$/, '');
function __qecListaLeer() {
  const f = __qecJoin(__qecDir(__qecF2P(import.meta.url)), 'lista_clientes_cindy_23dic.json');
  return JSON.parse(__qecRead(f, 'utf8'));
}
function __qecListaCampos(r, terms) {
  const id = String(r.id || '').replace(/\s/g, '');
  const t = String(r.tipoId || '').toUpperCase();
  const etq = /RUC/.test(t) ? 'RUC' : /CEDULA/.test(t) ? 'CI' : /PASAPORTE/.test(t) ? 'Pasaporte' : /EXTERIOR/.test(t) ? 'ID' : (/^\d{13}$/.test(id) ? 'RUC' : /^\d{10}$/.test(id) ? 'CI' : 'ID');
  const lineas = [];
  if (id) lineas.push(`${etq}: ${id}`);
  if (r.calle) lineas.push(r.calle);
  if (r.telefono) lineas.push(`Tel: ${r.telefono}`);
  const p = { CompanyName: __qecCorte(r.nombre, 100) };
  const a = {};
  lineas.forEach((l, i) => { a['Line' + (i + 1)] = __qecCorte(l, 500); });
  if (r.ciudad) a.City = __qecCorte(r.ciudad, 255);
  if (r.pais) a.Country = __qecCorte(r.pais, 255);
  if (Object.keys(a).length) p.BillAddr = a;
  if (r.telefono) p.PrimaryPhone = { FreeFormNumber: __qecCorte(r.telefono, 30) };
  const em = __qecCorreos(r.correosFE) || __qecCorreos(r.correoFact);
  if (em) p.PrimaryEmailAddr = { Address: em };
  if (r.contactoNombre) p.GivenName = __qecCorte(r.contactoNombre, 100);
  if (r.contactoApellido) p.FamilyName = __qecCorte(r.contactoApellido, 100);
  const dias = Number(r.dias);
  if (Number.isFinite(dias) && terms.has(dias)) p.SalesTermRef = { value: terms.get(dias) };
  if (id && (etq === 'RUC' || etq === 'CI')) p.PrimaryTaxIdentifier = id;
  const extra = [r.vendedor && `Vendedor: ${r.vendedor}`, r.tipoCliente && `Tipo: ${r.tipoCliente}`, r.tipoId && `Identificación: ${r.tipoId}`].filter(Boolean).join(' | ');
  return { campos: p, notasExtra: extra };
}
// v3: si la fila de Cindy no trae calle/teléfono/ciudad, se conserva lo que QBO ya tenía
const __qecEsId = (l) => /^(RUC|CI|ID|Pasaporte): /.test(String(l || ''));
const __qecEsTel = (l) => /^Tel: /.test(String(l || ''));
function __qecMezclarDir(cur, want, r) {
  const a0 = cur || {}, w = want.BillAddr;
  if (!w && !Object.keys(a0).some((k) => /^Line\d$/.test(k))) return want;
  const viejas = ['Line1', 'Line2', 'Line3', 'Line4', 'Line5'].map((k) => a0[k]).filter(Boolean);
  const nuevas = w ? ['Line1', 'Line2', 'Line3', 'Line4', 'Line5'].map((k) => w[k]).filter(Boolean) : [];
  const idL = nuevas.filter(__qecEsId).length ? nuevas.filter(__qecEsId) : viejas.filter(__qecEsId);
  const calle = r.calle ? nuevas.filter((l) => !__qecEsId(l) && !__qecEsTel(l)) : viejas.filter((l) => !__qecEsId(l) && !__qecEsTel(l));
  const tel = r.telefono ? nuevas.filter(__qecEsTel) : viejas.filter(__qecEsTel);
  const ls = [...idL, ...calle, ...tel];
  const a = {};
  if (ls.length > 5) { ls.splice(4, ls.length - 4, ls.slice(4).join(' / ')); }
  ls.forEach((l, i) => { a['Line' + (i + 1)] = __qecCorte(l, 500); });
  for (const k of ['City', 'Country', 'CountrySubDivisionCode', 'PostalCode']) {
    const v = (w && w[k]) || ((k === 'City' || k === 'CountrySubDivisionCode' || k === 'PostalCode') && r.ciudad ? null : k === 'Country' && r.pais ? null : a0[k]);
    if (v) a[k] = v;
  }
  return Object.keys(a).length ? { ...want, BillAddr: a } : want;
}
const __qecLlenos = (r) => Object.entries(r).filter(([k, v]) => k !== 'fila' && String(v ?? '').trim()).length;
function __qecNotas(actual, marcaNueva, extra) {
  const marca = (/^(MAGAYA-EC:\S+(?: tipo=\S+)?|LISTA-CINDY-EC)/.exec(actual || '') || [])[1] || marcaNueva;
  return __qecCorte(extra ? `${marca} | ${extra}` : marca, 2000);
}
async function __qecLista(body) {
  const t0 = Date.now(), fin = t0 + Math.min(Number(body.segundos) || 180, 210) * 1000;
  const soloVer = !!body.soloVer;
  const filas = __qecListaLeer();
  const E = await __qecEntidades();
  const qbo = new __QeQbo(await __qeConectar());
  // plazos de pago: por días (se crean los que falten como "CRÉDITO N DÍAS")
  const terms = new Map();
  for (const t of await qbo.query('select * from Term')) if (t.Active !== false && t.DueDays !== undefined && !terms.has(Number(t.DueDays))) terms.set(Number(t.DueDays), String(t.Id));
  const faltan = [...new Set(filas.map((r) => Number(r.dias)).filter((x) => Number.isFinite(x) && !terms.has(x)))];
  const res = { filas: filas.length, soloVer, plazosCreados: [], plazosFaltan: faltan, porRegla: {}, conflictos: [], sinPareja: [], aActualizar: 0, actualizados: 0, yaIguales: 0, aCrear: 0, creados: 0, rucRechazado: 0, correoRechazado: 0, errores: [] };
  if (!soloVer) for (const dd of faltan) {
    const r = await qbo.create('Term', { Name: dd === 0 ? 'CONTADO' : `CRÉDITO ${dd} DÍAS`, Type: 'STANDARD', DueDays: dd });
    terms.set(dd, String(r.Id)); res.plazosCreados.push(`${r.Id} ${r.Name}`);
  }
  // índices
  const custs = await qbo.query('select * from Customer where Active in (true,false)');
  const porGuidQ = new Map(), porNombreQ = new Map();
  for (const c of custs) {
    const m = /MAGAYA-EC:(\S+)/.exec(c.Notes || '');
    if (m) { if (!porGuidQ.has(m[1])) porGuidQ.set(m[1], []); porGuidQ.get(m[1]).push(c); }
    for (const k of new Set([__qecNorm(c.CompanyName), __qecNorm(__qecBase(c.DisplayName))])) if (k) { if (!porNombreQ.has(k)) porNombreQ.set(k, []); porNombreQ.get(k).push(c); }
  }
  const entN = new Map(), entR = new Map();
  for (const x of E.clientes) {
    const n = __qecNorm(x.nombre); if (!entN.has(n)) entN.set(n, []); entN.get(n).push(x);
    const r = String(x.det?.ruc || '').replace(/\s/g, ''); if (r) { if (!entR.has(r)) entR.set(r, []); entR.get(r).push(x); }
  }
  const entG = new Map(E.clientes.map((x) => [x.guid, x]));
  const rucDe = (x) => String(x?.det?.ruc || '').replace(/\s/g, '');
  // un cliente QBO hallado solo por nombre que es de OTRA entidad Magaya entra solo si esa entidad no tiene RUC distinto
  const nombreSirve = (c, id) => { const g = (/MAGAYA-EC:(\S+)/.exec(c.Notes || '') || [])[1]; const e = g && entG.get(g); return !e || !id || !rucDe(e) || rucDe(e) === id; };
  const qDe = (ent) => [...(porGuidQ.get(ent.guid) || []), ...(porGuidQ.get('NAME:' + __qecNorm(ent.nombre)) || [])];
  const plan = new Map(); // Id QBO -> { c, filas:[...], campos, notas }
  const crear = [];
  for (const r of filas) {
    const n = __qecNorm(r.nombre), id = String(r.id || '').replace(/\s/g, '');
    let ents = (entN.get(n) || []).filter((x) => id && String(x.det?.ruc || '').replace(/\s/g, '') === id), regla = 'magaya_nombre_ruc';
    if (ents.length !== 1) { ents = entN.get(n) || []; regla = 'magaya_nombre'; }
    if (ents.length !== 1) { ents = id ? (entR.get(id) || []) : []; regla = 'magaya_ruc'; }
    // clientes QBO: los de la entidad Magaya (todas las monedas) + los que tienen exactamente el mismo nombre
    const byN = (porNombreQ.get(n) || []).filter((c) => nombreSirve(c, id));
    let qs = ents.length === 1 ? qDe(ents[0]) : [];
    if (!qs.length) regla = byN.length > 1 ? 'qbo_nombre_varios' : byN.length === 1 ? 'qbo_nombre' : (ents.length > 1 ? 'magaya_varios' : 'sin_pareja');
    qs = [...new Map([...qs, ...byN].map((c) => [String(c.Id), c])).values()];
    const { campos, notasExtra } = __qecListaCampos(r, terms);
    res.porRegla[qs.length ? regla : (regla + '_sin_qbo')] = (res.porRegla[qs.length ? regla : (regla + '_sin_qbo')] || 0) + 1;
    if (!qs.length) {
      if (/\bPRUEBA\b/i.test(r.nombre)) { res.conflictos.push({ fila: r.fila, nombre: r.nombre, motivo: 'cliente de prueba: no se crea' }); continue; }
      crear.push({ r, campos, notasExtra, guid: ents.length === 1 ? ents[0].guid : null }); continue;
    }
    for (const c of qs) {
      const k = String(c.Id);
      const ya = plan.get(k);
      if (ya) {
        if (JSON.stringify(ya.campos) !== JSON.stringify(campos) || ya.notasExtra !== notasExtra) {
          // misma identificación repetida en la lista: gana la fila con más datos
          if (String(ya.r.id || '').replace(/\s/g, '') === id && id && __qecLlenos(ya.r) !== __qecLlenos(r)) {
            if (__qecLlenos(r) > __qecLlenos(ya.r)) Object.assign(ya, { r, nombre: r.nombre, campos, notasExtra });
            ya.repetida = true; ya.filas.push(r.fila);
          } else { ya.conflicto = true; ya.filas.push(r.fila); }
        } else ya.filas.push(r.fila);
        continue;
      }
      plan.set(k, { c, r, filas: [r.fila], nombre: r.nombre, regla, campos, notasExtra });
    }
  }
  const tareas = [];
  for (const x of plan.values()) {
    if (x.conflicto) { res.conflictos.push({ qbo: x.c.Id, nombreQbo: x.c.DisplayName, filas: x.filas, motivo: 'filas distintas de la lista apuntan al mismo cliente QBO' }); continue; }
    const notas = __qecNotas(x.c.Notes, 'LISTA-CINDY-EC', x.notasExtra);
    const want = __qecMezclarDir(x.c.BillAddr, { ...x.campos, Notes: notas }, x.r);
    if (__qecIgual(x.c, want)) { res.yaIguales++; continue; }
    tareas.push({ ...x, want });
  }
  // filas sin pareja: no crear duplicados de una misma fila repetida (mismo nombre)
  const vistos = new Set(), crear2 = [];
  const idsQbo = new Map();
  for (const x of plan.values()) { const i = String(x.r.id || '').replace(/\s/g, ''); if (i) idsQbo.set(i, x.c); }
  for (const c of custs) for (const l of ['Line1', 'Line2'].map((k) => c.BillAddr?.[k]).filter(__qecEsId)) { const i = l.replace(/^[^:]+: /, '').replace(/\s/g, ''); if (i && !idsQbo.has(i)) idsQbo.set(i, c); }
  res.noCreadosMismaId = [];
  for (const x of crear) {
    const i = String(x.r.id || '').replace(/\s/g, '');
    const c = i.length >= 6 && idsQbo.get(i);
    if (c) { res.noCreadosMismaId.push({ fila: x.r.fila, nombre: x.r.nombre, id: i, qbo: c.Id, nombreQbo: c.DisplayName }); continue; }
    const k = __qecNorm(x.r.nombre); if (vistos.has(k)) continue; vistos.add(k); crear2.push(x);
  }
  res.aActualizar = tareas.length; res.aCrear = body.crear === false ? 0 : crear2.length;
  res.sinPareja = crear2.map((x) => ({ fila: x.r.fila, nombre: x.r.nombre, id: x.r.id, guidMagaya: x.guid }));
  res.qboSinFila = custs.filter((c) => c.Active !== false && !plan.has(String(c.Id))).map((c) => ({ id: c.Id, nombre: c.DisplayName }));
  if (soloVer) {
    res.plan = tareas.map((t) => ({ qbo: t.c.Id, nombreQbo: t.c.DisplayName, moneda: t.c.CurrencyRef?.value, filas: t.filas, regla: t.regla,
      antes: { CompanyName: t.c.CompanyName, BillAddr: t.c.BillAddr || null, PrimaryPhone: t.c.PrimaryPhone?.FreeFormNumber || null, PrimaryEmailAddr: t.c.PrimaryEmailAddr?.Address || null, SalesTermRef: t.c.SalesTermRef?.value || null, GivenName: t.c.GivenName || null, FamilyName: t.c.FamilyName || null, Notes: t.c.Notes || null },
      despues: t.want }));
    res.crearPlan = crear2.map((x) => ({ fila: x.r.fila, nombre: x.r.nombre, guidMagaya: x.guid, campos: x.campos, notasExtra: x.notasExtra }));
    res.segundos = Math.round((Date.now() - t0) / 1000);
    return res;
  }
  const reversa = [];
  const anota = (sin) => { if (sin.includes('PrimaryTaxIdentifier')) res.rucRechazado++; if (sin.includes('PrimaryEmailAddr')) res.correoRechazado++; };
  await __qecParalelo(tareas, 4, async (t) => {
    try {
      reversa.push({ t: 'Customer', id: t.c.Id, antes: Object.fromEntries(['CompanyName', 'BillAddr', 'ShipAddr', 'PrimaryPhone', 'Mobile', 'PrimaryEmailAddr', 'GivenName', 'FamilyName', 'SalesTermRef', 'Notes'].map((k) => [k, t.c[k] ?? null])) });
      const { sin } = await __qecGuardar((p) => qbo.update('Customer', p), { Id: t.c.Id, SyncToken: t.c.SyncToken, sparse: true }, t.want);
      anota(sin); res.actualizados++;
    } catch (e) { res.errores.push({ id: t.c.Id, nombre: t.c.DisplayName, e: String(e.message || e).slice(0, 300) }); }
  }, fin);
  if (body.crear !== false) {
    const nombres = new Set(custs.map((c) => String(c.DisplayName).toLowerCase()));
    for (const t of ['Vendor', 'Employee']) for (const e of await qbo.query(`select Id, DisplayName from ${t} where Active in (true,false)`)) nombres.add(String(e.DisplayName).toLowerCase());
    const estado = new __QeEstado();
    await __qecParalelo(crear2, 3, async (x) => {
      try {
        const base = __qe_limpio(x.r.nombre, 80);
        const nombre = [base, `${base} (C)`, `${base} [${String(x.r.id || x.r.fila).slice(-8)}]`].find((n) => !nombres.has(n.toLowerCase()));
        nombres.add(nombre.toLowerCase());
        const marca = x.guid ? `${QE_MARCA}${x.guid} tipo=Client` : 'LISTA-CINDY-EC';
        const { r, sin } = await __qecGuardar((p, i) => qbo.create('Customer', p, __qe_reqId('lista', x.r.fila, x.r.nombre, String(i || ''))),
          { DisplayName: nombre, Notes: __qecNotas('', marca, x.notasExtra) }, x.campos);
        if (x.guid) await estado.put(`ent|${x.guid}|customer|${QE_HOME}`, { t: 'Customer', id: r.Id });
        reversa.push({ t: 'Customer', id: r.Id, creado: true, fila: x.r.fila });
        anota(sin); res.creados++;
      } catch (e) { res.errores.push({ fila: x.r.fila, nombre: x.r.nombre, e: String(e.message || e).slice(0, 300) }); }
    }, fin);
    await estado.flush();
  }
  await __qecReversa(reversa);
  res.pendiente = res.actualizados < res.aActualizar || res.creados < res.aCrear;
  res.errores = res.errores.slice(0, 50); res.sinPareja = res.sinPareja.slice(0, 300);
  res.llamadasQbo = qbo.llamadas; res.segundos = Math.round((Date.now() - t0) / 1000);
  await __qeEscribirJson('clientes/lista_ultima.json', { ...res, qboSinFila: res.qboSinFila.length, fecha: new Date().toISOString() });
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
      if (body.accion === 'lista') return { jsonBody: await __qecLista(body) };
      if (body.accion === 'proveedores') return { jsonBody: await __qepProveedores(body) };
      if (body.accion === 'facturas') return { jsonBody: await __qecFacturas(body) };
      if (!body.magaya) return { status: 400, jsonBody: { error: 'desde el 23-dic la fuente es la lista de Cindy: usar accion "lista" (o magaya:true para la carga desde Magaya)' } };
      return { jsonBody: await __qecCorrer(body) };
    } catch (e) {
      return { status: 500, jsonBody: { error: String(e.message || e).slice(0, 800) } };
    }
  },
});
// ===== fin QBO-EC-CLIENTES =====
