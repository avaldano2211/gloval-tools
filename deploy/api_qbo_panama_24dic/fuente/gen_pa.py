import re, json, sys
src = open('/tmp/pa/ec_block.js', encoding='utf8').read()
s = src
# --- 1. identificadores
s = s.replace('__qe', '__qa').replace('__Qe', '__Qa').replace('__QE', '__QA')
s = re.sub(r'\bQE_', 'QA_', s)
s = re.sub(r'\bqe([A-Z])', r'qa\1', s)
s = re.sub(r'\bQe([A-Z])', r'Qa\1', s)
s = re.sub(r'([A-Za-z_])QE\b', r'\1QA', s)
# --- 2. textos / rutas
rep = [
 ("company = 'EC'", "company = 'PA'"), ("company: 'EC'", "company: 'PA'"),
 ('MAGAYA-EC', 'MAGAYA-PA'), ("'qbo-ec|'", "'qbo-pa|'"), ("pref: 'qbo-ec-'", "pref: 'qbo-pa-'"),
 ('QBO_EC_CONTAINER', 'QBO_PA_CONTAINER'), ('QBO_EC_TAXCODE', 'QBO_PA_TAXCODE'),
 ('qbo-ecuador', 'qbo-panama'), ("'9341458596113935'", "'9341458976507464'"),
 ('QBO Ecuador', 'QBO Panamá'), ('Magaya Ecuador', 'Magaya Panamá'), ('QBO-ECUADOR', 'QBO-PANAMA'), ('QBO-EC-CLIENTES', 'QBO-PA-CLIENTES'),
 ("schedule: '0 7-57/10 * * * *'", "schedule: '0 5-55/10 * * * *'"),
]
for a, b in rep:
    if a not in s: print('NO ENCONTRADO', a); sys.exit(1)
    s = s.replace(a, b)
# blob prefijo EC/ de magaya-archivo
n = len(re.findall(r"'EC/", s)) + len(re.findall(r"`EC/", s))
s = s.replace("'EC/", "'PA/").replace("`EC/", "`PA/")
print('prefijos EC/ cambiados', n)
# --- 3. sin impuesto a las ventas en QBO PA
a = ", TaxCodeRef: { value: QA_TAXCODE } }"
assert s.count(a) == 1; s = s.replace(a, " }")
# --- 4. constantes PA
def setc(nombre, valor):
    global s
    m = re.search(r'^const ' + nombre + r' = .*$', s, re.M); assert m, nombre
    s = s[:m.start()] + f'const {nombre} = {valor};' + s[m.end():]
setc('QA_SIN_NUMERO', json.dumps({"ganancias retenidas": ["70", "GANANCIAS RETENIDAS"]}, ensure_ascii=False))
setc('QA_CXC_SISTEMA_NUM', "{ USD: '1002' }")
setc('QA_CXC_DEFECTO', "{ USD: '74' }")
setc('QA_NUM_POR_ID', "{ '74': ['1002', 'CUENTAS POR COBRAR'] }")
# --- 5. cuentas Magaya sin número: se crean en QBO al primer uso (MAYÚSCULAS, tipo de Magaya)
tipos = {'AccountPayable':('Accounts Payable','AccountsPayable'),'AccountReceivable':('Accounts Receivable','AccountsReceivable'),
 'BankAccount':('Bank','Checking'),'CostOfGoodsSold':('Cost of Goods Sold','OtherCostsOfServiceCos'),'Equity':('Equity','OwnersEquity'),
 'Expense':('Expense','OtherMiscellaneousServiceCost'),'FixedAssets':('Fixed Asset','OtherFixedAssets'),'Income':('Income','ServiceFeeIncome'),
 'LongTermLiability':('Long Term Liability','OtherLongTermLiabilities'),'OtherAssets':('Other Asset','OtherLongTermAssets'),
 'OtherCurrentAssets':('Other Current Asset','OtherCurrentAssets'),'OtherCurrentLiability':('Other Current Liability','OtherCurrentLiabilities'),
 'OtherIncome':('Other Income','OtherMiscellaneousIncome'),'OtherExpense':('Other Expense','OtherMiscellaneousExpense')}
auto = {}
for c in json.load(open('/mnt/project-files/quickbooks/pa_plan_cuentas/magaya_PA_sin_crear_minuscula.json', encoding='utf8')):
    nm = re.sub(r'\s+', ' ', c['magaya_name']).strip()
    t = tipos.get(c['magaya_type'])
    if not t: print('tipo sin mapa', c['magaya_type'], nm); continue
    if nm.lower() == 'ganancias retenidas': continue
    auto['N:' + nm.lower()] = [nm.upper()[:100], t[0], t[1], c.get('currency') or 'USD']
ancla = 'const QA_FX_QBO = '
assert s.count(ancla) == 1
s = s.replace(ancla, '// PA: cuentas Magaya sin número que no están en QBO Panamá se crean al primer uso (nombre en MAYÚSCULAS)\nconst QA_AUTOCREAR = ' + json.dumps(auto, ensure_ascii=False) + ';\n' + ancla)
a = "    if (!a) throw new QaError('cuenta_no_existe',"
assert s.count(a) == 1
s = s.replace(a, "    if (!a && QA_AUTOCREAR[String(num)]) { (this.crearCuentas ||= new Set()).add(String(num)); throw new QaError('cuenta_por_crear', `cuenta Magaya ${num} se crea en QBO al final de esta corrida; el documento entra en la próxima`); }\n" + a)
a = "    resumen.fin = new Date().toISOString();"
assert s.count(a) == 1
s = s.replace(a, """    for (const k of [...(L.crearCuentas || [])]) {
      if (L.cuentas.has(k)) continue;
      const [nm, ty, sub, cur] = QA_AUTOCREAR[k];
      try {
        const p = { Name: nm, AccountType: ty, AccountSubType: sub, Description: 'Magaya PA (cuenta sin número)' };
        if (cur && cur !== QA_HOME) p.CurrencyRef = { value: cur };
        const a = await qbo.create('Account', p, null);
        L.cuentas.set(k, { Id: a.Id, type: a.AccountType, sub: a.AccountSubType, cur: a.CurrencyRef?.value || QA_HOME, Name: a.Name, Active: true, SyncToken: a.SyncToken });
        (resumen.cuentasCreadas ||= []).push(`${a.Id} ${a.Name}`);
      } catch (e) { (resumen.cuentasCreadasErr ||= []).push(`${k}: ${String(e.message || e).slice(0, 200)}`); }
    }
""" + a)
open('/tmp/pa/gen/pa_block.js', 'w', encoding='utf8').write(s)
print('ok', len(s.splitlines()), 'lineas; autocrear', len(auto))
# --- 6. importación PA (carga2): regex del prefijo, re-listar y re-importar cada hora (ventanas nuevas de la copia continua)
s = open('/tmp/pa/gen/pa_block.js', encoding='utf8').read()
def r1(a, b, n=1):
    global s
    assert s.count(a) == n, (a, s.count(a)); s = s.replace(a, b)
r1(r"it.name.match(/^EC\/(\w+)", r"it.name.match(/^PA\/(\w+)")
r1("'importar.json'", "'importar_pa.json'", 5)
r1("if (!est.carpetas || soloVer) {", "if (!est.carpetas || !est.carpetas.length || soloVer || !est.listado || Date.now() - Date.parse(est.listado) > 50 * 60000) {\n    est.listado = new Date().toISOString();")
r1("if (!cfg.importado) { const ri", "const importarYa = !cfg.importadoPa || Date.now() - Date.parse(cfg.importadoPa) > 55 * 60000; // PA: re-importa cada hora lo nuevo de la copia\n        if (cfg.hastaHoy) { const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10); if (cfg.hasta < hoy) cfg.hasta = hoy; }\n        if (importarYa) { const ri")
r1("importado: new Date().toISOString() }; await __qaEscribirJson('config.json', c3); cfg.importado = c3.importado; }", "importadoPa: new Date().toISOString() }; await __qaEscribirJson('config.json', c3); cfg.importadoPa = c3.importadoPa; }")
r1("if (!cfg.importado) cfg.minutos", "if (!cfg.importadoPa) cfg.minutos")
r1("for (const c of ['activo', 'cursor', 'hasta',", "for (const c of ['hastaHoy', 'activo', 'cursor', 'hasta',")
open('/tmp/pa/gen/pa_block.js', 'w', encoding='utf8').write(s)
print('carga2 ok')
# --- 7. carga3: RC de cobros. En PA la CxC de sistema (74 #1002) no es la de Magaya (10020): el cobro también se reclasifica.
s = open('/tmp/pa/gen/pa_block.js', encoding='utf8').read()
r1("for (const [num, id, h, f] of [[def, defId, hS, fS], [viejo, viejoId, d.th - hS, d.tf - fS]]) {\n        if ((!h && !f) || id === magId || (num === viejo && viejoId === defId)) continue;",
   "for (const [num, id, h, f] of [[def, defId, hS, fS], ...(viejoId === defId ? [] : [[viejo, viejoId, d.th - hS, d.tf - fS]])]) {\n        if ((!h && !f) || id === magId) continue;")
r1("if (!P.length) { await this.estado.put(k, { ...st, ar: defId, rc: 'no', rv: 4 }); return null; }",
   "if (!P.length) { await this.estado.put(k, { ...st, ar: defId, rc: 'no', rv: 5 }); return null; }")
r1("if (t === 'Payment') { pagosGL.add(k); if (!(v && v.rv >= 4)) malos.add(k); }",
   "if (t === 'Payment') { pagosGL.add(k); if (!(v && v.rv >= 4)) malos.add(k); else if (v.rc === 'no' && v.rv !== 5) { malos.add(k); forzar.add(k); } }")
open('/tmp/pa/gen/pa_block.js', 'w', encoding='utf8').write(s)
print('carga3 ok')
s = open('/tmp/pa/gen/pa_block.js', encoding='utf8').read()
r1("this.curCuenta(mag) !== this.curCuenta(def)) { await this.estado.put(k, { ...st, ar: defId, rc: 'no', rv: st.t === 'Payment' ? 4 : 3 }); return null; }",
   "this.curCuenta(mag) !== this.curCuenta(def)) { await this.estado.put(k, { ...st, ar: defId, rc: 'no', rv: st.t === 'Payment' ? 5 : 3 }); return null; }")
a = "  const etiqueta = /^\\d{13}$/.test(rucNum) ? 'RUC' : (/^\\d{10}$/.test(rucNum) ? 'CI' : 'ID');"
r1(a, "  const etiqueta = rucNum ? 'RUC' : 'ID'; // Panamá: el identificador de Magaya es el RUC")
open('/tmp/pa/gen/pa_block.js', 'w', encoding='utf8').write(s)
print('carga3b ok')
