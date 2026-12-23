#!/usr/bin/env python3
# Arma dist/index.js nuevo: zip base (vivo) + ayudantes QBO-EC-CLIENTES en el núcleo EC + entidad0 completa + acción clientes.
import sys, zipfile, shutil, os
base, salida = sys.argv[1], sys.argv[2]
aqui = os.path.dirname(os.path.abspath(__file__))
z = zipfile.ZipFile(base)
s = z.read('dist/index.js').decode('utf8')
M = '// ===== QBO-ECUADOR núcleo (parser Magaya Ecuador + cargador) ====='
assert s.count(M) == 1
i = s.index(M)
pre, ec = s[:i], s[i:]
ec = open(os.path.join(aqui, 'qec_nucleo_patch.js')).read() + '\n' + ec
def rep(txt, a, b):
    assert txt.count(a) == 1, a[:80]
    return txt.replace(a, b)
ec = rep(ec, "  return { guid: g || ('NAME:' + String(n).trim().toUpperCase()), name: (n || g).trim(), type: __qeTxt(e.Type) || '' };\n}",
         "  return { guid: g || ('NAME:' + String(n).trim().toUpperCase()), name: (n || g).trim(), type: __qeTxt(e.Type) || '', det: __qeEntDet(e) };\n}")
a = """    this.nombres = new Set();
    for (const t of ['Customer', 'Vendor', 'Employee']) {
      for (const e of await this.qbo.query(`select Id, DisplayName from ${t} where Active in (true,false)`)) this.nombres.add(String(e.DisplayName).toLowerCase());
    }"""
b = """    this.nombres = new Set();
    this.porGuid = new Map(); // QBO-EC-CLIENTES: "<guid>|<moneda>" -> Id del cliente QBO con la marca MAGAYA-EC:<guid>
    for (const t of ['Customer', 'Vendor', 'Employee']) {
      for (const e of await this.qbo.query(t === 'Customer' ? 'select * from Customer where Active in (true,false)' : `select Id, DisplayName from ${t} where Active in (true,false)`)) {
        this.nombres.add(String(e.DisplayName).toLowerCase());
        const m = t === 'Customer' && e.Active !== false && /MAGAYA-EC:(\\S+)/.exec(e.Notes || '');
        if (m && !this.porGuid.has(`${m[1]}|${e.CurrencyRef?.value || QE_HOME}`)) this.porGuid.set(`${m[1]}|${e.CurrencyRef?.value || QE_HOME}`, String(e.Id));
      }
    }"""
ec = rep(ec, a, b)
a = """    const hit = await this.estado.get(k);
    if (hit) return hit.id;
    let base = __qe_limpio(ent.name, 80) || ent.guid.slice(0, 8);"""
b = """    const hit = await this.estado.get(k);
    if (hit) return hit.id;
    // QBO-EC-CLIENTES: cliente ya creado en QBO (migración de clientes) con la marca del GUID y la misma moneda
    if (rol === 'customer' && this.porGuid) { const ya = this.porGuid.get(`${ent.guid}|${cur}`); if (ya) { await this.estado.put(k, { t: 'Customer', id: ya }); return ya; } }
    let base = __qe_limpio(ent.name, 80) || ent.guid.slice(0, 8);"""
ec = rep(ec, a, b)
a = """    const tipo = rol === 'customer' ? 'Customer' : 'Vendor';
    const r = await this.qbo.create(tipo, p, __qe_reqId(k));
    this.nombres.add(nombre.toLowerCase());"""
b = """    const tipo = rol === 'customer' ? 'Customer' : 'Vendor';
    // QBO-EC-CLIENTES: se crea con RUC, dirección, teléfono y correo de Magaya (si QBO rechaza un campo, sin ese campo)
    const { r } = await __qecGuardar((pp, i) => this.qbo.create(tipo, pp, i ? __qe_reqId(k, 'qec' + i) : __qe_reqId(k)), p, __qecCampos(ent.det, ent.name, rol) || {});
    this.nombres.add(nombre.toLowerCase());"""
ec = rep(ec, a, b)
s = pre + ec.rstrip('\n') + '\n\n' + open(os.path.join(aqui, 'qec_clientes_append.js')).read() + '\n\n' + open(os.path.join(aqui, 'qep_proveedores_append.js')).read()
# reescribir zip
zo = zipfile.ZipFile(salida, 'w', zipfile.ZIP_DEFLATED)
for it in z.infolist():
    data = s.encode('utf8') if it.filename == 'dist/index.js' else z.read(it.filename)
    zi = zipfile.ZipInfo(it.filename, it.date_time); zi.external_attr = it.external_attr; zi.compress_type = zipfile.ZIP_DEFLATED
    zo.writestr(zi, data)
    if it.filename == 'dist/index.js':
        zj = zipfile.ZipInfo('dist/lista_clientes_cindy_23dic.json', it.date_time); zj.external_attr = it.external_attr; zj.compress_type = zipfile.ZIP_DEFLATED
        zo.writestr(zj, open(os.path.join(aqui, 'lista_clientes_cindy_23dic.json'), 'rb').read())
        zp = zipfile.ZipInfo('dist/lista_proveedores_ec_23dic.json', it.date_time); zp.external_attr = it.external_attr; zp.compress_type = zipfile.ZIP_DEFLATED
        zo.writestr(zp, open(os.path.join(aqui, 'lista_proveedores_ec_23dic.json'), 'rb').read())
zo.close()
print('ok', len(s))
