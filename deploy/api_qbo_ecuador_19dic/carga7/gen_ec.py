#!/usr/bin/env python3
# Genera el cargador QBO ECUADOR (qe_*.mjs) a partir del de Perú (qp_*.mjs): renombra identificadores y cambia constantes.
import re, json, csv, sys
SRC = '/tmp/pe/js'; DST = '/tmp/ec/js'
import os; os.makedirs(DST, exist_ok=True)

def ren(t):
    t = re.sub(r'__qp', '__qe', t)
    t = re.sub(r'__QP', '__QE', t)
    t = re.sub(r'__Qp', '__Qe', t)
    t = re.sub(r'\bQP_', 'QE_', t)
    t = re.sub(r'\bQp([A-Z])', r'Qe\1', t)
    t = re.sub(r'\bqp([A-Z])', r'qe\1', t)
    t = re.sub(r'QP\b', 'QE', t)  # __appQP, __BSCQP, __SKCQP, __mssqlQP
    for n in ['__docnum', '__limpio', '__nota', '__reqId', '__v', '__m']:
        t = re.sub(r'(?<![\w$.])' + re.escape(n) + r'(?![\w$])', '__qe_' + n[2:], t)
    t = t.replace("'./qp_core.mjs'", "'./qe_core.mjs'").replace("'./qp_loader.mjs'", "'./qe_loader.mjs'")
    return t

def rep(t, a, b, n=1):
    c = t.count(a)
    if (n == 'all' and c < 1) or (n != 'all' and c != n):
        sys.exit(f'reemplazo: {a!r} aparece {c} veces (esperaba {n})')
    return t.replace(a, b)

# ---------------------------------------------------------------- core
core = ren(open(f'{SRC}/qp_core.mjs').read())
core = rep(core, "|| 'PEN';", "|| 'USD';")
core = rep(core, "doc.cur === 'PEN' ? l.h : null", "doc.cur === 'USD' ? l.h : null")
core = rep(core, "doc.cur === 'PEN' ? a.h : null", "doc.cur === 'USD' ? a.h : null")
core = core.replace('QBO PERÚ — núcleo', 'QBO ECUADOR — núcleo (copia del de Perú, moneda base USD)')
open(f'{DST}/qe_core.mjs', 'w').write(core)

# ---------------------------------------------------------------- mapa de cuentas Magaya EC sin número -> Id QBO
pl = json.load(open('/mnt/project-files/quickbooks/ec_pe_plan_cuentas/plan_EC.json'))
rs = list(csv.DictReader(open('/mnt/project-files/quickbooks/ec_pe_plan_cuentas/resultado_EC.csv')))
sin = {}
for x, y in zip(pl, rs):
    if x['magaya_number'] or not y['qbo_id']: continue
    sin[x['magaya_name'].strip().lower()] = [y['qbo_id'], x['magaya_name'].strip()]

# ---------------------------------------------------------------- loader
ld = ren(open(f'{SRC}/qp_loader.mjs').read())
ld = rep(ld, "const QE_HOME = 'PEN';", "const QE_HOME = 'USD';")
ld = rep(ld, "const QE_MARCA = 'MAGAYA-PE:';", "const QE_MARCA = 'MAGAYA-EC:';")
ld = re.sub(r'^const QE_SIN_NUMERO = \{.*\};$', 'const QE_SIN_NUMERO = ' + json.dumps(sin, ensure_ascii=False) + ';', ld, count=1, flags=re.M)
ld = rep(ld, "const QE_NO_DEPOSITADOS = 'N:undeposited funds';", "const QE_NO_DEPOSITADOS = 'N:fondos no depositados';")
ld = rep(ld, "const QE_DIFCAMBIO = 'N:exchange gains and losses';", "const QE_DIFCAMBIO = 'N:perdidas y ganacias por cambio';")
ld = rep(ld, "export const QE_CXC_SISTEMA_NUM = { USD: '1211', PEN: '1213' };", "export const QE_CXC_SISTEMA_NUM = { USD: '1010201001' };")
ld = rep(ld, "export const QE_CXC_DEFECTO = { USD: '582', PEN: '224' };", "export const QE_CXC_DEFECTO = { USD: '82' };\n// QBO EC: cuenta de sistema A/R (Id 82) = Magaya 1010201001; si perdió el número en QBO se le devuelve al reactivarla\nconst QE_NUM_POR_ID = { '82': ['1010201001', 'CTAS POR COBRAR CLIENTES'] };")
ld = rep(ld, "update('qbo-pe|'", "update('qbo-ec|'")
ld = rep(ld, "no está en QBO Perú (columna Número)", "no está en QBO Ecuador (columna Número)")
# catálogo: cuenta de sistema sin número -> su número Magaya
ld = rep(ld, "      const key = a.AcctNum || null;\n",
         "      const key = a.AcctNum || (QE_NUM_POR_ID[String(a.Id)] ? QE_NUM_POR_ID[String(a.Id)][0] : null);\n")
ld = rep(ld, "      this.cuentas.set(key, { Id: a.Id, type: a.AccountType, sub: a.AccountSubType, cur: a.CurrencyRef?.value || QE_HOME, Name: a.Name, Active: a.Active, SyncToken: a.SyncToken });",
         "      this.cuentas.set(key, { Id: a.Id, type: a.AccountType, sub: a.AccountSubType, cur: a.CurrencyRef?.value || QE_HOME, Name: a.Name, Active: a.Active, SyncToken: a.SyncToken, ...(!a.AcctNum && QE_NUM_POR_ID[String(a.Id)] ? { numMagaya: QE_NUM_POR_ID[String(a.Id)][0], nombreMagaya: QE_NUM_POR_ID[String(a.Id)][1] } : {}) });")
ld = rep(ld, "        if (a.nombreMagaya) p.Name = a.nombreMagaya; else if",
         "        if (a.numMagaya) p.AcctNum = a.numMagaya;\n        if (a.nombreMagaya) p.Name = a.nombreMagaya; else if")
# cobro: en EC la CxC "vieja" es la misma de sistema -> no se reparte el resto
ld = rep(ld, "        if ((!h && !f) || id === magId) continue;", "        if ((!h && !f) || id === magId || (num === viejo && viejoId === defId)) continue;")
open(f'{DST}/qe_loader.mjs', 'w').write(ld)

# ---------------------------------------------------------------- azure
az = ren(open(f'{SRC}/qp_azure.mjs').read())
az = rep(az, "const __QEC = { container: process.env.QBO_PERU_CONTAINER || 'qbo-peru', pref: 'qbo-pe-', timer: 'qbo-peru--cada-10-min' };",
         "const __QEC = { container: process.env.QBO_EC_CONTAINER || 'qbo-ecuador', pref: 'qbo-ec-', timer: 'qbo-ecuador--cada-10-min' };")
az = rep(az, "if (realm !== '9341458596192961') throw new Error(`qbo-peru: ${p}realm-id = ${realm}, no es QBO Perú`);",
         "if (realm !== '9341458596113935') throw new Error(`qbo-ecuador: ${p}realm-id = ${realm}, no es QBO Ecuador`);")
az = az.replace('conectar QBO Perú', 'conectar QBO Ecuador').replace('volver a conectar QBO Perú', 'volver a conectar QBO Ecuador')
az = az.replace("'qbo-peru: ", "'qbo-ecuador: ").replace('`qbo-peru: ', '`qbo-ecuador: ')
az = az.replace("'gloval-one-api-qbo-peru'", "'gloval-one-api-qbo-ecuador'")
az = rep(az, "company = 'PE'", "company = 'EC'", 'all')
az = rep(az, "'qbo-peru-cargador'", "'qbo-ecuador-cargador'")
az = rep(az, "if (t && d.cur !== 'PEN') out.push(['N:exchange gains and losses', -t]);", "if (t && d.cur !== 'USD') out.push([QE_DIFCAMBIO, -t]);")
az = rep(az, "Cuenta técnica de la carga Magaya Perú: lleva el tipo de cambio exacto de Magaya. Saldo siempre 0.", "Cuenta técnica carga Magaya Ecuador. Saldo siempre 0.")
az = rep(az, "cur: 'PEN', Name: a.Name, Active: true", "cur: 'USD', Name: a.Name, Active: true")
az = rep(az, "for (const cur of ['USD', 'PEN']) {", "for (const cur of ['USD']) {")
az = rep(az, "curCuenta = () => 'PEN'", "curCuenta = () => 'USD'", 'all')
az = rep(az, "curK.get(k) || 'PEN'", "curK.get(k) || 'USD'")
az = az.replace('/MAGAYA-PE', '/MAGAYA-EC')
az = rep(az, "cursor: '2023-04-01'", "cursor: '2012-01-01'")
az = rep(az, "const QE_PARALELO = 2;", "const QE_PARALELO = 3;")
az = az.replace("'[qbo-peru]", "'[qbo-ecuador]")
az = rep(az, "schedule: '0 3-53/10 * * * *'", "schedule: '0 7-57/10 * * * *'")
az = rep(az, "__appQE.http('qbo-peru', {\n  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'api/qbo-peru',",
         "__appQE.http('qbo-ecuador', {\n  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'api/qbo-ecuador',")
az = rep(az, "// ===== fin QBO-PERU =====", "// ===== fin QBO-ECUADOR =====")
az = az.replace('// ===== QBO-PERU (17-dic-2026)', '// ===== QBO-ECUADOR (19-dic-2026, copia del cargador de Perú)')
# importador desde la copia de Magaya en blob + paso en el timer + acciones
imp = open('/tmp/ec/qe_importar.mjs').read()
az = rep(az, "const __qePausados = ", imp + "\nconst __qePausados = ")
az = rep(az, "        if (!cfg.activo) return;\n",
         "        if (!cfg.activo) return;\n"
         "        // importación desde la copia de Magaya (blob) antes de cargar: hasta 4 min por corrida; el cargador no pasa de la frontera\n"
         "        let frontera = null;\n"
         "        if (!cfg.importado) { const ri = await __qeImportar(Date.now() + 4 * 60000); console.log('[qbo-ecuador] importar', JSON.stringify(ri)); frontera = ri.frontera; if (ri.terminado) { const c3 = { ...__QE_CONFIG_DEF, ...(await __qeLeerJson('config.json', {})), importado: new Date().toISOString() }; await __qeEscribirJson('config.json', c3); cfg.importado = c3.importado; } }\n"
         "        const hastaMax = frontera ? __qeDia(frontera, -1) : null;\n"
         "        if (hastaMax && cfg.hasta > hastaMax) cfg.hasta = hastaMax;\n"
         "        if (!cfg.importado) cfg.minutos = Math.max(3, (cfg.minutos || 8) - 4);\n")
az = rep(az, "const r = await __qeCorrer({ limiteMs: (cfg.minutos || 8) * 60000, avanzarCursor: true });", "const r = await __qeCorrer({ limiteMs: (cfg.minutos || 8) * 60000, avanzarCursor: true, hastaMax });")
az = rep(az, "async function __qeCorrer({ desde, hasta, limiteMs, avanzarCursor = false, log = console.log }) {", "async function __qeCorrer({ desde, hasta, limiteMs, avanzarCursor = false, log = console.log, hastaMax = null }) {")
az = rep(az, "    const fin = hasta || cfg.hasta;", "    const fin = hasta || (hastaMax && hastaMax < cfg.hasta ? hastaMax : cfg.hasta);")
az = rep(az, "      if (body.accion === 'estado_clave') {",
         "      if (body.accion === 'importar') {\n"
         "        return { jsonBody: await __qeImportar(Date.now() + Math.min(Number(body.segundos) || 120, 200) * 1000, { soloVer: !!body.soloVer }) };\n"
         "      }\n"
         "      if (body.accion === 'conteo') {\n"
         "        const pool = await __qePool();\n"
         "        const r = await pool.request().query(\"SELECT tx_type, YEAR(range_day) AS anio, COUNT(*) AS n FROM dbo.qb_hist_magaya_raw WHERE company = 'EC' GROUP BY tx_type, YEAR(range_day) ORDER BY 2, 1\");\n"
         "        return { jsonBody: { filas: r.recordset, importar: await __qeLeerJson('importar.json', null) } };\n"
         "      }\n"
         "      if (body.accion === 'estado_clave') {")
open(f'{DST}/qe_azure.mjs', 'w').write(az)

# ---------------------------------------------------------------- prueba en seco
t3 = ren(open(f'{SRC}/t3.mjs').read())
t3 = t3.replace("'PEN'", "'USD'").replace('1211', '1010201001').replace("'1213'", "'X1213'")
open(f'{DST}/te3.mjs', 'w').write(t3)
# restos de Perú que no deberían quedar en código
for f in ['qe_core.mjs', 'qe_loader.mjs', 'qe_azure.mjs']:
    t = open(f'{DST}/{f}').read()
    for bad in ["'PEN'", 'qbo-pe-', 'qbo-peru', "company = 'PE'", 'MAGAYA-PE', '9341458596192961', 'QP_', '__qp', 'qpParse']:
        lines = [i + 1 for i, l in enumerate(t.split('\n')) if bad in l and not l.strip().startswith('//')]
        if lines: print('OJO', f, bad, lines[:10])
print('ok', len(sin), 'cuentas sin número')

# ================================================================ impuestos y retenciones de Ecuador (grupos de impuesto)
IMP = r'''
// ---- EC: impuestos y retenciones por componente (grupo "TaxGroup": IVA a su pasivo, retenciones a su activo/pasivo).
// Magaya da por cargo solo TaxAmount (suma de impuestos) y RetentionAmount (suma de retenciones); se reparten entre los
// componentes según tasa x base (retención "Cascade" = sobre el impuesto) con resto mayor, para que sumen exacto.
function __qeComps(td) {
  const out = [];
  const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []);
  const visit = (t) => {
    if (!t || typeof t !== 'object') return;
    const lay = __qeTxt(t.Layout) || 'Simple';
    const hijos = arr(t.TaxDefinitions && t.TaxDefinitions.TaxDefinition);
    if (lay === 'TaxGroup') { for (const h of hijos) visit(h); return; }
    out.push({ tipo: __qeTxt(t.Type) || 'Tax', rate: __qeDec(t.Rate) || 0, cascade: lay === 'Cascade', base: hijos.map((h) => __qeDec(h.Rate) || 0),
      acct: __qeAcct(t.LiabilityAccount || t.AssetAccount), code: __qeTxt(t.Code) || '' });
  };
  visit(td);
  return out;
}
function __qeReparte(total, pesos) {
  if (!pesos.length) return [];
  const sw = pesos.reduce((t, w) => t + w, 0);
  const ws = sw > 0 ? pesos : pesos.map(() => 1);
  const S = ws.reduce((t, w) => t + w, 0);
  const raw = ws.map((w) => (total * w) / S);
  const base = raw.map((x) => Math.trunc(x));
  let rest = total - base.reduce((t, x) => t + x, 0);
  const ord = raw.map((x, i) => [Math.abs(x - base[i]), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; rest !== 0 && k < ord.length * 2; k++) { const i = ord[k % ord.length][1]; base[i] += Math.sign(rest); rest -= Math.sign(rest); }
  return base;
}
function __qeImpuestos(td, amt, amtF, tax, taxF, ret, retF) {
  tax = tax || 0; ret = ret || 0;
  if (!tax && !ret) return null;
  const cs = __qeComps(td);
  const imp = cs.filter((c) => c.tipo !== 'Retention'), rets = cs.filter((c) => c.tipo === 'Retention');
  const out = [];
  const a = Math.abs(amt || 0);
  if (tax) {
    if (!imp.length) return [{ acct: null, h: tax, f: taxF, code: 'IMP' }];
    const w = imp.map((c) => c.rate * a);
    const hs = __qeReparte(tax, w), fs = taxF == null ? hs : __qeReparte(taxF, w);
    imp.forEach((c, i) => out.push({ acct: c.acct, h: hs[i], f: fs[i], code: c.code || 'IVA' }));
  }
  if (ret) {
    if (!rets.length) return [...out, { acct: null, h: -ret, f: retF == null ? null : -retF, code: 'RET' }];
    const w = rets.map((c) => c.rate * (c.cascade ? (c.base.reduce((t, r) => t + r, 0) || 0) * a / 100 : a));
    const hs = __qeReparte(ret, w), fs = retF == null ? hs : __qeReparte(retF, w);
    rets.forEach((c, i) => out.push({ acct: c.acct, h: -hs[i], f: -fs[i], code: c.code || 'RET' }));
  }
  return out;
}
'''
core = open(f'{DST}/qe_core.mjs').read()
core = rep(core, "// ---- parseo de un documento Magaya", IMP + "\n// ---- parseo de un documento Magaya")
core = rep(core, "      lcur: ch.Currency ? ch.Currency['@Code'] : null, isCredit:",
           "      taxes: __qeImpuestos(td, __qeC(ch.Amount), __qeC(ch.AmountInCurrency), __qeC(ch.TaxAmount), __qeC(ch.TaxAmountInCurrency), __qeC(ch.RetentionAmount), __qeC(ch.RetentionAmountInCurrency)),\n      lcur: ch.Currency ? ch.Currency['@Code'] : null, isCredit:")
core = rep(core, "        desc: __qeTxt(el.Description) || '', code: '', itemDesc: '', entity: __qeEnt(el.Entity) });",
           "        taxes: __qeImpuestos(td, __qeC(el[amt]), __qeC(el[amt + 'InCurrency']), __qeC(el.TaxAmount), __qeC(el.TaxAmountInCurrency), __qeC(el.RetentionAmount), __qeC(el.RetentionAmountInCurrency)),\n        desc: __qeTxt(el.Description) || '', code: '', itemDesc: '', entity: __qeEnt(el.Entity) });")
core = rep(core, "  for (const a of doc.apps) if (a.f === null",
           "  for (const l of doc.lines) for (const x of l.taxes || []) if (x.f === null || x.f === undefined) x.f = doc.cur === 'USD' ? x.h : null;\n  for (const a of doc.apps) if (a.f === null")
open(f'{DST}/qe_core.mjs', 'w').write(core)

ld = open(f'{DST}/qe_loader.mjs').read()
ld = rep(ld, "      if (l.taxH) {\n        if (!this.ck(l.taxAcct)) throw new QeError('igv_sin_cuenta'",
         "      if (l.taxes) {\n        for (const x of l.taxes) {\n          if (!this.ck(x.acct)) throw new QeError('igv_sin_cuenta', `impuesto/retención ${x.code} sin cuenta en ${l.code}`);\n          out.push({ num: this.ck(x.acct), h: s * x.h, f: s * (x.f ?? x.h), desc: `${x.code} ${l.desc || l.itemDesc || l.code}`.trim().slice(0, 300), code: 'IMP', itemDesc: 'Impuesto' });\n        }\n      } else if (l.taxH) {\n        if (!this.ck(l.taxAcct)) throw new QeError('igv_sin_cuenta'")
open(f'{DST}/qe_loader.mjs', 'w').write(ld)

az = open(f'{DST}/qe_azure.mjs').read()
az = rep(az, "    for (const l of d.lines) { out.push([L.ck(l.acct), s * l.h, l.entity || d.entity]); if (l.taxH) out.push([L.ck(l.taxAcct), s * l.taxH, d.entity]); }",
         "    for (const l of d.lines) { out.push([L.ck(l.acct), s * l.h, l.entity || d.entity]); if (l.taxes) { for (const x of l.taxes) out.push([L.ck(x.acct), s * x.h, d.entity]); } else if (l.taxH) out.push([L.ck(l.taxAcct), s * l.taxH, d.entity]); }")
open(f'{DST}/qe_azure.mjs', 'w').write(az)

t3 = open(f'{DST}/te3.mjs').read()
t3 = rep(t3, "for (const l of d.lines) { madd(L.ck(l.acct), s * l.h); if (l.taxH) madd(L.ck(l.taxAcct), s * l.taxH); }",
         "for (const l of d.lines) { madd(L.ck(l.acct), s * l.h); if (l.taxes) { for (const x of l.taxes) madd(L.ck(x.acct), s * x.h); } else if (l.taxH) madd(L.ck(l.taxAcct), s * l.taxH); }")
open(f'{DST}/te3.mjs', 'w').write(t3)
ld = open(f'{DST}/qe_loader.mjs').read()
ld = rep(ld, "l.taxAcct?.num || null, l.entity?.guid || null]);", "l.taxAcct?.num || null, l.entity?.guid || null, l.taxes ? l.taxes.map((x) => [x.acct?.num || x.acct?.name || null, x.h, x.f]) : null]);")
open(f'{DST}/qe_loader.mjs', 'w').write(ld)
print('impuestos EC ok')

# QBO Ecuador tiene impuesto a las ventas activo: cada línea de venta exige TaxCodeRef.
# Se usa "No VAT" (Id 10, 0%, fuera de alcance): el IVA/retenciones ya van como líneas propias a su cuenta Magaya.
ld = open(f'{DST}/qe_loader.mjs').read()
ld = rep(ld, "SalesItemLineDetail: { ItemRef: { value: itemId }, Qty: 1, UnitPrice: __qe_m(p) } });",
         "SalesItemLineDetail: { ItemRef: { value: itemId }, Qty: 1, UnitPrice: __qe_m(p), TaxCodeRef: { value: QE_TAXCODE } } });")
ld = rep(ld, "const Line = [];\n    for (let i = 0; i < ls.length; i++) {\n      const l = ls[i];\n      const itemId",
         "const Line = [];\n    const QE_TAXCODE = process.env.QBO_EC_TAXCODE || '10';\n    for (let i = 0; i < ls.length; i++) {\n      const l = ls[i];\n      const itemId")
open(f'{DST}/qe_loader.mjs', 'w').write(ld)

# carga3: paralelo configurable (config.paralelo, 1-8; defecto QE_PARALELO)
az = open(f'{DST}/qe_azure.mjs').read()
az = rep(az, "await Promise.all(Array.from({ length: QE_PARALELO }, async",
         "await Promise.all(Array.from({ length: Math.min(8, Math.max(1, Number(cfg.paralelo) || QE_PARALELO)) }, async")
open(f'{DST}/qe_azure.mjs', 'w').write(az)
az = open(f'{DST}/qe_azure.mjs').read()
az = rep(az, "'edicionesDias', 'centavosFx']) if (c in body) cfg[c] = body[c];", "'edicionesDias', 'centavosFx', 'paralelo']) if (c in body) cfg[c] = body[c];")
open(f'{DST}/qe_azure.mjs', 'w').write(az)

# carga4: (a) nombres de cuenta Magaya con entidades XML (&#x00e9;) -> decodificar antes de buscar
ld = open(f'{DST}/qe_loader.mjs').read()
ld = rep(ld, "return acct.name ? 'N:' + String(acct.name).trim().toLowerCase() : null; }",
         "return acct.name ? 'N:' + String(acct.name).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&').trim().toLowerCase() : null; }")
# (b) número de documento repetido en Magaya (QBO 6140): se reintenta con sufijo del GUID
ld = rep(ld, "    return this.qbo.create(tipo, p, __qe_reqId('doc', __qe_v(d)));\n  }",
         "    try { return await this.qbo.create(tipo, p, __qe_reqId('doc', __qe_v(d))); }\n    catch (e) {\n      if (!p.DocNumber || !/6140|n\\u00famero de documento duplicado|Duplicate Document Number/i.test(String(e.message))) throw e;\n      const p2 = { ...p, DocNumber: String(p.DocNumber).slice(0, 16) + '-' + String(d.guid).slice(0, 4) };\n      return this.qbo.create(tipo, p2, __qe_reqId('doc', __qe_v(d), 'dup'));\n    }\n  }")
open(f'{DST}/qe_loader.mjs', 'w').write(ld)

# carga5: Magaya da total con 1-2 centavos distinto a la suma cargos+IVA-retención (redondeo del impuesto por cargo).
# Se ajusta la línea de impuesto mayor (o la línea mayor si no hay impuesto) para que QBO cuadre con el total Magaya (CxC/CxP exactas).
ld = open(f'{DST}/qe_loader.mjs').read()
ld = rep(ld, "    const sh = out.reduce((t, x) => t + x.h, 0), sf = out.reduce((t, x) => t + x.f, 0);\n    if (sh !== s * d.th) throw new QeError('no_cuadra'",
         "    {\n      const dh = s * d.th - out.reduce((t, x) => t + x.h, 0);\n      const df = d.cur !== QE_HOME ? s * d.tf - out.reduce((t, x) => t + x.f, 0) : dh;\n      if ((dh || df) && Math.abs(dh) <= 2 && Math.abs(df) <= 2 && out.length) {\n        const imps = out.filter((x) => x.code === 'IMP' || x.code === 'IGV');\n        const pool = imps.length ? imps : out;\n        const y = pool.reduce((a, b) => (Math.abs(b.h) > Math.abs(a.h) ? b : a));\n        y.h += dh; y.f += df;\n      }\n    }\n    const sh = out.reduce((t, x) => t + x.h, 0), sf = out.reduce((t, x) => t + x.f, 0);\n    if (sh !== s * d.th) throw new QeError('no_cuadra'")
open(f'{DST}/qe_loader.mjs', 'w').write(ld)
print('carga5 ok')

# carga6: barrido en orden de fecha, en paralelo (facturas/bills) y con todo el tiempo cuando no hay ventanas que correr
az = open(f'{DST}/qe_azure.mjs').read()
az = rep(az, """.query("SELECT DISTINCT guid FROM dbo.qb_hist_magaya_raw WHERE company = 'EC' AND range_day < @c")).recordset;""",
         """.query("SELECT guid, MIN(range_day) AS d FROM dbo.qb_hist_magaya_raw WHERE company = 'EC' AND range_day < @c GROUP BY guid ORDER BY MIN(range_day), guid")).recordset;""")
az = rep(az, """      const e0 = L.res.errores;
      for (let i = 0; i < falt.length && Date.now() - t0 < limiteMs / 2; i += 200) {
        const lote = falt.slice(i, i + 200);
        const ps = {}; lote.forEach((g, j) => { ps['g' + j] = [__mssqlQE.NVarChar(80), g]; });
        const filas = await __qeFilas(`guid IN (${lote.map((_, j) => '@g' + j).join(',')})`, ps);
        for (let pasada = 0; pasada < 2; pasada++) for (const r of qeOrdenar(filas)) {
          if (Date.now() - t0 >= limiteMs / 2) break;
          if (estado.map.get(`doc|${r.guid}|`)) continue;
          const x = await L.procesar(r);
          if (x !== 'ya' && x !== 'espera' && x !== 'error') resumen.barrido.hechos++;
        }
        await estado.flush();
      }""",
"""      const e0 = L.res.errores;
      const tope = cfg.cursor > (cfg.hasta || '') ? limiteMs : limiteMs / 2; // carga6: sin ventanas pendientes, todo el tiempo al barrido
      const nPar = Math.min(8, Math.max(1, Number(cfg.paralelo) || QE_PARALELO));
      const raizB = (r) => (/<(\\w+) GUID/.exec(r.xml.slice(0, 200)) || [])[1] || '';
      for (let i = 0; i < falt.length && Date.now() - t0 < tope; i += 200) {
        const lote = falt.slice(i, i + 200);
        const ps = {}; lote.forEach((g, j) => { ps['g' + j] = [__mssqlQE.NVarChar(80), g]; });
        const filas = await __qeFilas(`guid IN (${lote.map((_, j) => '@g' + j).join(',')})`, ps);
        const anotaB = (x) => { if (x !== 'ya' && x !== 'espera' && x !== 'error') resumen.barrido.hechos++; };
        for (let pasada = 0; pasada < 2; pasada++) {
          const orden = qeOrdenar(filas).filter((r) => !estado.map.get(`doc|${r.guid}|`));
          for (let k = 0; k < orden.length;) {
            if (Date.now() - t0 >= tope) break;
            if (!['Invoice', 'Bill'].includes(raizB(orden[k]))) { anotaB(await L.procesar(orden[k])); k++; continue; }
            let j = k; while (j < orden.length && ['Invoice', 'Bill'].includes(raizB(orden[j])) && j - k < 40) j++;
            const grupo = orden.slice(k, j); let pos = 0;
            await Promise.all(Array.from({ length: nPar }, async () => { while (pos < grupo.length) { const g = grupo[pos++]; anotaB(await L.procesar(g)); } }));
            k = j;
          }
        }
        await estado.flush();
      }""")
open(f'{DST}/qe_azure.mjs', 'w').write(az)
print('carga6 ok')

# carga7: comparar por mes lee el mayor Magaya año por año (antes cargaba los ~285k XML de una vez: la función no terminaba)
az = open(f'{DST}/qe_azure.mjs').read()
i0 = az.index('async function __qeCompararMes(hasta) {')
cab, cuerpo = az[:i0], az[i0:]
cuerpo = rep(cuerpo, "  const filas = await __qeFilas('range_day <= @h', { h: [__mssqlQE.VarChar(10), hasta] });\n", "")
cuerpo = rep(cuerpo, "  for (const r of filas) {\n    let d; try { d = qeParse(r); }",
         "  for (let yy = 2012; yy <= Number(hasta.slice(0, 4)); yy++) { const hY = `${yy}-12-31` < hasta ? `${yy}-12-31` : hasta;\n  const filas = await __qeFilas('range_day >= @d AND range_day <= @h', { d: [__mssqlQE.VarChar(10), `${yy}-01-01`], h: [__mssqlQE.VarChar(10), hY] });\n  for (const r of filas) {\n    let d; try { d = qeParse(r); }")
cuerpo = rep(cuerpo, "e: String(e.message || e) }); }\n  }\n  const num = (v)", "e: String(e.message || e) }); }\n  } }\n  const num = (v)")
open(f'{DST}/qe_azure.mjs', 'w').write(cab + cuerpo)
print('carga7 ok')
