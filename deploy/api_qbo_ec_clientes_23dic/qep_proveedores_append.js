// ===== QBO-EC-PROVEEDORES (23-dic-2026): proveedores de QBO Ecuador completos desde la lista de proveedores Magaya (Andrés) =====
// Mismo método que la lista de clientes de Cindy: empareja cada fila con la entidad Magaya (nombre + RUC) y con los
// proveedores QBO de esa entidad (estado del cargador ent|guid|vendor|moneda) o del mismo nombre; completa RUC, dirección,
// teléfono, correo y plazo; si la fila trae un dato en blanco se conserva lo que QBO ya tenía; crea los que faltan
// (activos en Magaya, sin RUC repetido). Reversa en qbo-ecuador/clientes/reversa/<fecha>.jsonl (t:'Vendor').
// POST /api/qbo-ecuador-clientes { accion:'proveedores', soloVer?, segundos?, crear? }
function __qepLeer() {
  const f = __qecJoin(__qecDir(__qecF2P(import.meta.url)), 'lista_proveedores_ec_23dic.json');
  return JSON.parse(__qecRead(f, 'utf8'));
}
const __qepBase = (n) => String(n || '').replace(/ \((C|V|[A-Z]{3}|[CV] [A-Z]{3})\)$/, '').replace(/ \[[0-9a-f]{8}[^\]]*\]$/, '');
const __qepCorreo = (s) => __qecCorreos(String(s || '').replace(/[<>\[\]()"']/g, ' '));
// QBO guarda solo Line1-Line3 en la dirección del PROVEEDOR (Line4/5 se pierden): juntar la calle para que entre en 3 líneas
function __qep3(ba) {
  if (!ba) return ba;
  const ls = ['Line1', 'Line2', 'Line3', 'Line4', 'Line5'].map((k) => ba[k]).filter((x) => x && String(x).trim());
  if (ls.length <= 3) return ba;
  const head = __qecEsId(ls[0]) ? [ls.shift()] : [], tail = __qecEsTel(ls[ls.length - 1]) ? [ls.pop()] : [];
  const slots = 3 - head.length - tail.length;
  const calle = ls.length > slots ? [...ls.slice(0, slots - 1), ls.slice(slots - 1).join(' ')] : ls;
  const out = { ...ba }; for (const k of ['Line1', 'Line2', 'Line3', 'Line4', 'Line5']) delete out[k];
  [...head, ...calle, ...tail].forEach((l, i) => { out['Line' + (i + 1)] = String(l).slice(0, 500); });
  return out;
}
function __qepCampos(r, terms) {
  const id = String(r.id || '').replace(/\s/g, '');
  const t = String(r.tipoId || '').toUpperCase();
  const etq = /RUC/.test(t) || /^\d{10}001$/.test(id) ? 'RUC' : /CEDULA/.test(t) ? 'CI' : /PASAPORTE/.test(t) ? 'Pasaporte' : /EXTERIOR/.test(t) ? 'ID' : (/^\d{13}$/.test(id) ? 'RUC' : /^\d{10}$/.test(id) ? 'CI' : 'ID');
  const fact = !!(r.f1 || r.f2 || r.f3 || r.fciudad || r.fpais);
  const calles = (fact ? [r.f1, r.f2, r.f3] : [r.c1, r.c2, r.c3]).map((x) => String(x || '').trim()).filter(Boolean);
  const ciudad = fact ? r.fciudad : r.ciudad, estado = fact ? r.festado : r.estado, pais = fact ? r.fpais : r.pais, postal = fact ? r.fpostal : r.postal;
  const lineas = [];
  if (id) lineas.push(`${etq}: ${id}`);
  lineas.push(...calles);
  if (r.telefono) lineas.push(`Tel: ${r.telefono}`);
  if (lineas.length > 5) lineas.splice(4, lineas.length - 4, lineas.slice(4).join(' / '));
  const p = { CompanyName: __qecCorte(r.nombre, 100) };
  const a = {};
  lineas.forEach((l, i) => { a['Line' + (i + 1)] = __qecCorte(l, 500); });
  if (ciudad) a.City = __qecCorte(ciudad, 255);
  if (estado) a.CountrySubDivisionCode = __qecCorte(estado, 255);
  if (postal) a.PostalCode = __qecCorte(postal, 30);
  if (pais) a.Country = __qecCorte(pais, 255);
  if (Object.keys(a).length) p.BillAddr = a;
  if (r.telefono) p.PrimaryPhone = { FreeFormNumber: __qecCorte(r.telefono, 30) };
  if (r.movil && r.movil !== r.telefono) p.Mobile = { FreeFormNumber: __qecCorte(r.movil, 30) };
  if (r.fax) p.Fax = { FreeFormNumber: __qecCorte(r.fax, 30) };
  const em = __qepCorreo(r.correosFE) || __qepCorreo(r.correo);
  if (em) p.PrimaryEmailAddr = { Address: em };
  if (r.contactoNombre) p.GivenName = __qecCorte(r.contactoNombre, 100);
  if (r.contactoApellido) p.FamilyName = __qecCorte(r.contactoApellido, 100);
  const dias = Number(r.dias);
  if (Number.isFinite(dias) && terms.has(dias)) p.TermRef = { value: terms.get(dias) };
  if (id && (etq === 'RUC' || etq === 'CI')) p.TaxIdentifier = id;
  // pseudo-fila para __qecMezclarDir (qué trae la fila: si viene en blanco se conserva lo de QBO)
  const rm = { calle: calles.join(' '), telefono: r.telefono, ciudad, pais };
  if (p.BillAddr) p.BillAddr = __qep3(p.BillAddr);
  return { campos: p, rm };
}
async function __qepGuardar(fn, base, extra) {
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
async function __qepProveedores(body) {
  const t0 = Date.now(), fin = t0 + Math.min(Number(body.segundos) || 180, 210) * 1000;
  const soloVer = !!body.soloVer;
  const filas = __qepLeer();
  const E = await __qecEntidades();
  const qbo = new __QeQbo(await __qeConectar());
  const estado = new __QeEstado(); await estado.cargar();
  const terms = new Map();
  for (const t of await qbo.query('select * from Term')) if (t.Active !== false && t.DueDays !== undefined && !terms.has(Number(t.DueDays))) terms.set(Number(t.DueDays), String(t.Id));
  const faltan = [...new Set(filas.map((r) => Number(r.dias)).filter((x) => Number.isFinite(x) && !terms.has(x)))];
  const res = { accion: 'proveedores', filas: filas.length, soloVer, plazosCreados: [], plazosFaltan: faltan, porRegla: {}, conflictos: [], aActualizar: 0, actualizados: 0, yaIguales: 0, aCrear: 0, creados: 0, rucRechazado: 0, correoRechazado: 0, errores: [] };
  if (!soloVer) for (const dd of faltan) {
    const r = await qbo.create('Term', { Name: dd === 0 ? 'CONTADO' : `CRÉDITO ${dd} DÍAS`, Type: 'STANDARD', DueDays: dd });
    terms.set(dd, String(r.Id)); res.plazosCreados.push(`${r.Id} ${r.Name}`);
  }
  const vends = await qbo.query('select * from Vendor where Active in (true,false)');
  const vPorId = new Map(vends.map((v) => [String(v.Id), v]));
  const guidDeV = new Map(), vDeGuid = new Map();
  for (const [k, v] of estado.map) {
    const m = /^ent\|(.+)\|vendor\|[A-Z]{3}$/.exec(k);
    if (!m || !v || v.t !== 'Vendor' || !vPorId.has(String(v.id))) continue;
    guidDeV.set(String(v.id), m[1]);
    if (!vDeGuid.has(m[1])) vDeGuid.set(m[1], []); vDeGuid.get(m[1]).push(vPorId.get(String(v.id)));
  }
  const porNombreV = new Map();
  for (const v of vends) for (const k of new Set([__qecNorm(v.CompanyName), __qecNorm(__qepBase(v.DisplayName)), __qecNorm(v.PrintOnCheckName)])) if (k) { if (!porNombreV.has(k)) porNombreV.set(k, []); porNombreV.get(k).push(v); }
  // nombre "suelto": sin puntos/espacios/sufijo societario ni caracteres rotos (S.A vs S.A., &#xFFFD;)
  const suelto = (x) => __qecNorm(x).replace(/\uFFFD/g, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z0-9]/g, '').replace(/(SAS|SA|CIALTDA|CLTDA|LTDA|SRL|INC|LLC|CORP|SAC)$/, '');
  const porSueltoV = new Map();
  for (const v of vends) for (const k of new Set([suelto(v.CompanyName), suelto(__qepBase(v.DisplayName))])) if (k && k.length >= 6) { if (!porSueltoV.has(k)) porSueltoV.set(k, []); porSueltoV.get(k).push(v); }
  const filasSuelto = new Map();
  for (const r of filas) { const k = suelto(r.nombre); if (k) { if (!filasSuelto.has(k)) filasSuelto.set(k, []); filasSuelto.get(k).push(r); } }
  const todas = [...E.porGuid.values()];
  const rucDe = (x) => String(x?.det?.ruc || '').replace(/\s/g, '');
  const entN = new Map(), entR = new Map();
  for (const x of todas) {
    const n = __qecNorm(x.nombre); if (!entN.has(n)) entN.set(n, []); entN.get(n).push(x);
    const r = rucDe(x); if (r) { if (!entR.has(r)) entR.set(r, []); entR.get(r).push(x); }
  }
  const nombreSirve = (v, id) => { const g = guidDeV.get(String(v.Id)); const e = g && E.porGuid.get(g); return !e || !id || !rucDe(e) || rucDe(e) === id; };
  const plan = new Map(), crear = [];
  for (const r of filas) {
    const n = __qecNorm(r.nombre), id = String(r.id || '').replace(/\s/g, '');
    let ents = (entN.get(n) || []).filter((x) => id && rucDe(x) === id), regla = 'magaya_nombre_ruc';
    if (!ents.length) { ents = entN.get(n) || []; regla = 'magaya_nombre'; if (ents.length > 1) ents = []; }
    if (!ents.length) { ents = id ? (entR.get(id) || []) : []; regla = 'magaya_ruc'; if (ents.length > 1) ents = []; }
    const byN = (porNombreV.get(n) || []).filter((v) => nombreSirve(v, id));
    let qs = ents.flatMap((e) => vDeGuid.get(e.guid) || []);
    let byS = [];
    if (!qs.length && !byN.length) { const k = suelto(r.nombre); byS = (k.length >= 6 && (filasSuelto.get(k) || []).length === 1 ? porSueltoV.get(k) || [] : []).filter((v) => nombreSirve(v, id)); }
    if (!qs.length) regla = byN.length > 1 ? 'qbo_nombre_varios' : byN.length === 1 ? 'qbo_nombre' : byS.length ? 'qbo_nombre_suelto' : 'sin_pareja';
    if (byS.length) byN.push(...byS);
    qs = [...new Map([...qs, ...byN].map((v) => [String(v.Id), v])).values()];
    const { campos, rm } = __qepCampos(r, terms);
    res.porRegla[regla] = (res.porRegla[regla] || 0) + 1;
    if (!qs.length) {
      if (/\bPRUEBA\b/i.test(r.nombre)) { res.conflictos.push({ fila: r.fila, nombre: r.nombre, motivo: 'proveedor de prueba: no se crea' }); continue; }
      if (/^s[ií]$/i.test(r.inactivo)) { (res.inactivosNoCreados ||= []).push({ fila: r.fila, nombre: r.nombre }); continue; }
      crear.push({ r, campos, guid: ents.length === 1 ? ents[0].guid : null }); continue;
    }
    for (const v of qs) {
      const k = String(v.Id);
      const ya = plan.get(k);
      if (ya) {
        if (JSON.stringify(ya.campos) !== JSON.stringify(campos)) {
          const idYa = String(ya.r.id || '').replace(/\s/g, ''), mismoN = __qecNorm(ya.r.nombre) === __qecNorm(r.nombre);
          const peso = (x) => __qecLlenos(x) * 10000 + JSON.stringify(x).length;
          if ((idYa === id && id) || (mismoN && (idYa === id || !idYa || !id))) {
            if (peso(r) > peso(ya.r)) Object.assign(ya, { r, campos, rm });
            ya.filas.push(r.fila);
          } else { ya.conflicto = true; ya.filas.push(r.fila); }
        } else ya.filas.push(r.fila);
        continue;
      }
      plan.set(k, { v, r, rm, filas: [r.fila], regla, campos });
    }
  }
  // proveedores QBO sin fila cuyo nombre suelto coincide con UNA sola fila (otra entidad Magaya del mismo proveedor, p.ej. "S.A (V)")
  for (const v of vends) {
    if (plan.has(String(v.Id)) || /\bPRUEBA\b/i.test(v.DisplayName || '')) continue;
    const k = suelto(__qepBase(v.DisplayName)); const fs = k.length >= 6 ? filasSuelto.get(k) || [] : [];
    if (fs.length !== 1) continue;
    const r = fs[0], id = String(r.id || '').replace(/\s/g, '');
    if (!nombreSirve(v, id) || /^s[ií]$/i.test(r.inactivo)) continue;
    const { campos, rm } = __qepCampos(r, terms);
    plan.set(String(v.Id), { v, r, rm, filas: [r.fila], regla: 'qbo_suelto_extra', campos });
    res.porRegla.qbo_suelto_extra = (res.porRegla.qbo_suelto_extra || 0) + 1;
  }
  const tareas = [];
  for (const x of plan.values()) {
    if (x.conflicto) { res.conflictos.push({ qbo: x.v.Id, nombreQbo: x.v.DisplayName, filas: x.filas, motivo: 'filas distintas de la lista apuntan al mismo proveedor QBO' }); continue; }
    const want = __qecMezclarDir(x.v.BillAddr, { ...x.campos }, x.rm);
    if (want.BillAddr) want.BillAddr = __qep3(want.BillAddr);
    // QBO pasa el país a la región cuando no hay provincia: comparar con eso deshecho
    const vb = x.v.BillAddr ? { ...x.v.BillAddr } : null;
    if (vb && want.BillAddr && want.BillAddr.Country && !want.BillAddr.CountrySubDivisionCode && !vb.Country && vb.CountrySubDivisionCode === want.BillAddr.Country) { vb.Country = vb.CountrySubDivisionCode; delete vb.CountrySubDivisionCode; }
    // QBO devuelve el TaxIdentifier enmascarado (XXXXXXXXX0001): si coincide largo y últimos 4, ya está puesto
    const ti = String(x.v.TaxIdentifier || ''), tw = String(want.TaxIdentifier || '');
    if (tw && ti && ti.length === tw.length && ti.slice(-4) === tw.slice(-4)) delete want.TaxIdentifier;
    if (__qecIgual({ ...x.v, BillAddr: vb }, want)) { res.yaIguales++; continue; }
    tareas.push({ ...x, want });
  }
  const idsQbo = new Map();
  for (const x of plan.values()) { const i = String(x.r.id || '').replace(/\s/g, ''); if (i) idsQbo.set(i, x.v); }
  for (const v of vends) for (const l of ['Line1', 'Line2'].map((k) => v.BillAddr?.[k]).filter(__qecEsId)) { const i = l.replace(/^[^:]+: /, '').replace(/\s/g, ''); if (i && !idsQbo.has(i)) idsQbo.set(i, v); }
  res.noCreadosMismaId = [];
  const vistos = new Set(), crear2 = [];
  for (const x of crear) {
    const i = String(x.r.id || '').replace(/\s/g, '');
    const v = i.length >= 6 && idsQbo.get(i);
    if (v) { res.noCreadosMismaId.push({ fila: x.r.fila, nombre: x.r.nombre, id: i, qbo: v.Id, nombreQbo: v.DisplayName }); continue; }
    const k = __qecNorm(x.r.nombre); const k2 = i || k;
    if (vistos.has(k) || vistos.has(k2)) { res.noCreadosMismaId.push({ fila: x.r.fila, nombre: x.r.nombre, id: i, repetidaEnLista: true }); continue; }
    vistos.add(k); vistos.add(k2); crear2.push(x);
  }
  res.aActualizar = tareas.length; res.aCrear = body.crear === false ? 0 : crear2.length;
  res.qboSinFila = vends.filter((v) => v.Active !== false && !plan.has(String(v.Id))).length;
  if (soloVer) {
    res.plan = tareas.map((t) => ({ qbo: t.v.Id, nombreQbo: t.v.DisplayName, moneda: t.v.CurrencyRef?.value, filas: t.filas, regla: t.regla,
      antes: { CompanyName: t.v.CompanyName, BillAddr: t.v.BillAddr || null, PrimaryPhone: t.v.PrimaryPhone?.FreeFormNumber || null, Mobile: t.v.Mobile?.FreeFormNumber || null, Fax: t.v.Fax?.FreeFormNumber || null, PrimaryEmailAddr: t.v.PrimaryEmailAddr?.Address || null, TermRef: t.v.TermRef?.value || null, GivenName: t.v.GivenName || null, FamilyName: t.v.FamilyName || null },
      despues: t.want }));
    res.crearPlan = crear2.map((x) => ({ fila: x.r.fila, nombre: x.r.nombre, guidMagaya: x.guid, campos: x.campos }));
    res.qboSinFilaLista = vends.filter((v) => v.Active !== false && !plan.has(String(v.Id))).map((v) => ({ id: v.Id, nombre: v.DisplayName }));
    res.segundos = Math.round((Date.now() - t0) / 1000);
    return res;
  }
  const reversa = [];
  const anota = (sin) => { if (sin.includes('TaxIdentifier')) res.rucRechazado++; if (sin.includes('PrimaryEmailAddr')) res.correoRechazado++; };
  await __qecParalelo(tareas, 4, async (t) => {
    try {
      reversa.push({ t: 'Vendor', id: t.v.Id, antes: Object.fromEntries(['CompanyName', 'BillAddr', 'PrimaryPhone', 'Mobile', 'Fax', 'PrimaryEmailAddr', 'GivenName', 'FamilyName', 'TermRef'].map((k) => [k, t.v[k] ?? null])) });
      const { sin } = await __qepGuardar((p) => qbo.update('Vendor', p), { Id: t.v.Id, SyncToken: t.v.SyncToken, sparse: true }, t.want);
      anota(sin); res.actualizados++;
    } catch (e) { res.errores.push({ id: t.v.Id, nombre: t.v.DisplayName, e: String(e.message || e).slice(0, 300) }); }
  }, fin);
  if (body.crear !== false) {
    const nombres = new Set(vends.map((v) => String(v.DisplayName).toLowerCase()));
    for (const t of ['Customer', 'Employee']) for (const e of await qbo.query(`select Id, DisplayName from ${t} where Active in (true,false)`)) nombres.add(String(e.DisplayName).toLowerCase());
    await __qecParalelo(crear2, 3, async (x) => {
      try {
        const base = __qe_limpio(x.r.nombre, 80);
        const nombre = [base, `${base} (V)`, `${base} [${String(x.r.id || x.r.fila).slice(-8)}]`].find((n) => !nombres.has(n.toLowerCase()));
        if (!nombre) throw new Error('sin nombre libre');
        nombres.add(nombre.toLowerCase());
        const { r, sin } = await __qepGuardar((p, i) => qbo.create('Vendor', p, __qe_reqId('prov', x.r.fila, x.r.nombre, String(i || ''))),
          { DisplayName: nombre, PrintOnCheckName: __qe_limpio(x.r.nombre, 100) }, x.campos);
        if (x.guid) await estado.put(`ent|${x.guid}|vendor|${QE_HOME}`, { t: 'Vendor', id: r.Id });
        reversa.push({ t: 'Vendor', id: r.Id, creado: true, fila: x.r.fila });
        anota(sin); res.creados++;
      } catch (e) { res.errores.push({ fila: x.r.fila, nombre: x.r.nombre, e: String(e.message || e).slice(0, 300) }); }
    }, fin);
    await estado.flush();
  }
  await __qecReversa(reversa);
  res.pendiente = res.actualizados < res.aActualizar || res.creados < res.aCrear;
  res.errores = res.errores.slice(0, 50);
  res.llamadasQbo = qbo.llamadas; res.segundos = Math.round((Date.now() - t0) / 1000);
  await __qeEscribirJson('proveedores/lista_ultima.json', { ...res, fecha: new Date().toISOString() });
  return res;
}
// ===== fin QBO-EC-PROVEEDORES =====
// ===== QBO-EC-FACTURAS (23-dic): copiar a las facturas ya emitidas la dirección completa (RUC, calle, Tel) de su cliente =====
// POST { accion:'facturas', soloVer?, facturasDesde? (def 2016-01-01), facturaIds?, segundos? }. Si un total o saldo cambia, se detiene.
async function __qecFacturas(body) {
  const t0 = Date.now(), fin = t0 + Math.min(Number(body.segundos) || 180, 210) * 1000;
  const soloVer = !!body.soloVer;
  const qbo = new __QeQbo(await __qeConectar());
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(body.facturasDesde || '') ? body.facturasDesde : '2016-01-01';
  const hasta = /^\d{4}-\d{2}-\d{2}$/.test(body.facturasHasta || '') ? body.facturasHasta : '';
  const cs = new Map((await qbo.query('select * from Customer where Active in (true,false)')).map((c) => [String(c.Id), c]));
  const qs = Array.isArray(body.facturaIds) && body.facturaIds.length
    ? [`select * from Invoice where Id in (${body.facturaIds.map((x) => `'${String(x).replace(/\D/g, '')}'`).join(',')})`]
    : [`select * from Invoice where TxnDate >= '${desde}'` + (hasta ? ` and TxnDate <= '${hasta}'` : '')];
  const vistas = new Map();
  for (const q of qs) for (const f of await qbo.query(q)) vistas.set(String(f.Id), f);
  const fs = [];
  for (const f of vistas.values()) {
    const c = cs.get(String(f.CustomerRef?.value));
    if (!c || !c.BillAddr || !c.BillAddr.Line1) continue;
    const want = { BillAddr: Object.fromEntries(Object.entries(c.BillAddr).filter(([k]) => /^(Line\d|City|Country|CountrySubDivisionCode|PostalCode)$/.test(k))) };
    if (__qecIgual(f, want)) continue;
    fs.push({ f, want });
  }
  const res = { accion: 'facturas', desde, hasta, soloVer, facturasRevisadas: vistas.size, facturasACompletar: fs.length, facturasCompletadas: 0, facturasTotalCambio: [], errores: [] };
  if (soloVer) { res.muestra = fs.slice(0, 20).map(({ f, want }) => ({ id: f.Id, num: f.DocNumber, fecha: f.TxnDate, total: f.TotalAmt, antes: f.BillAddr || null, despues: want.BillAddr })); return res; }
  const reversa = [];
  await __qecParalelo(fs, 4, async ({ f, want }) => {
    if (res.facturasTotalCambio.length) return;
    try {
      reversa.push({ t: 'Invoice', id: f.Id, antes: { BillAddr: f.BillAddr || null, TotalAmt: f.TotalAmt, Balance: f.Balance } });
      const r = await qbo.update('Invoice', { Id: f.Id, SyncToken: f.SyncToken, sparse: true, ...want });
      if (Number(r.TotalAmt) !== Number(f.TotalAmt) || Number(r.Balance) !== Number(f.Balance)) res.facturasTotalCambio.push({ id: f.Id, antes: [f.TotalAmt, f.Balance], despues: [r.TotalAmt, r.Balance] });
      else res.facturasCompletadas++;
    } catch (e) { res.errores.push({ factura: f.Id, num: f.DocNumber, e: String(e.message || e).slice(0, 300) }); }
  }, fin);
  await __qecReversa(reversa);
  res.pendiente = res.facturasCompletadas + res.errores.length < res.facturasACompletar && !res.facturasTotalCambio.length;
  res.errores = res.errores.slice(0, 30); res.llamadasQbo = qbo.llamadas; res.segundos = Math.round((Date.now() - t0) / 1000);
  await __qeEscribirJson('clientes/facturas_ultima.json', { ...res, fecha: new Date().toISOString() });
  return res;
}
// ===== fin QBO-EC-FACTURAS =====
