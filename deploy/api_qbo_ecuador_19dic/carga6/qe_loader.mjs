// ============================================================================================
// QBO PERÚ — cargador (lógica). Recibe filas crudas de Magaya Perú, crea en QBO lo que falta.
// Dependencias inyectadas: qbo {query(sql), create(tipo, payload, reqId), get(tipo,id)} y
// estado {get(k), put(k, valor)} (mapa persistente GUID Magaya -> Id QBO).
// ============================================================================================
import { qeParse, qePlan, qePartir, qeRate, qeClasificar, QE_ORDEN } from './qe_core.mjs';
import { createHash as __qeHash } from 'crypto';

const QE_HOME = 'USD';
export const QE_PUENTE_NUM = '9999901'; // cuenta puente (PEN) para asientos con cuentas en dólares
const QE_MARCA = 'MAGAYA-EC:';
// cuentas Magaya SIN número -> Id en QBO Perú (plan cargado 16-dic; algunas renombradas o inactivadas)
const QE_SIN_NUMERO = {"cuentas por pagar": ["83", "Cuentas por pagar"], "cuenta de banco": ["84", "Cuenta de Banco"], "fondos no depositados": ["85", "Fondos no depositados"], "balance inicial de capital": ["86", "Balance Inicial de Capital"], "ganancia compartida con agente (ingreso)": ["87", "Ganancia Compartida con Agente (Ingreso)"], "ganancia compartida con agente (costo)": ["88", "Ganancia Compartida con Agente (Costo)"], "comisión de ventas": ["89", "Comisión de Ventas"], "pagos de impuestos": ["90", "Pagos de Impuestos"], "sales tax preparation income": ["91", "Sales Tax Preparation Income"], "perdidas y ganacias por cambio": ["92", "Perdidas y ganacias por cambio"], "crédito sobre el iva": ["93", "Crédito sobre el IVA"], "ingresos de seguro": ["94", "Ingresos de Seguro"], "gastos de seguro": ["95", "Gastos de Seguro"], "balance inicial de gasto": ["96", "Balance Inicial de Gasto"], "balance inicial de ingreso": ["97", "Balance Inicial de Ingreso"], "costos de inventario": ["98", "Costos de Inventario"], "ingresos de inventario": ["99", "Ingresos de Inventario"], "activos de inventario": ["100", "Activos de Inventario"], "descuentos a clientes": ["101", "Descuentos a Clientes"], "descuentos de proveedores": ["102", "Descuentos de Proveedores"], "ganancias retenidas": ["78", "Ganancias Retenidas"], "documentación": ["103", "Documentación"], "ingresos de flete": ["104", "Ingresos de Flete"], "gastos de flete": ["105", "Gastos de Flete"], "costo por flete aéreo": ["106", "Costo por Flete Aéreo"], "costo por flete marítimo": ["107", "Costo por Flete Marítimo"], "costo por flete terrestre": ["108", "Costo por Flete Terrestre"], "renta de equipamiento": ["109", "Renta de equipamiento"], "renta": ["110", "Renta"], "teléfono": ["111", "Teléfono"], "utilidades": ["112", "Utilidades"], "descuento de ventas": ["113", "Descuento de Ventas"], "costo de servicios": ["115", "Costo de Servicios"], "ingresos de mensajero": ["116", "Ingresos de mensajero"], "costos de mensajero": ["117", "Costos de mensajero"], "test": ["155", "TEST"], "cuentas por cobrar - eur": ["415", "Cuentas por cobrar - EUR"], "cuentas por pagar - eur": ["416", "Cuentas por pagar - EUR"], "cuenta de banco - eur": ["417", "Cuenta de Banco - EUR"], "costo flete": ["165", "COSTO FLETE"], "ingreso fletes": ["166", "INGRESO FLETES"], "ajuste de inventario desechado": ["167", "Ajuste de inventario desechado"], "ajuste de inventario": ["168", "Ajuste de inventario"], "warehouse income": ["170", "Warehouse Income"], "freight income": ["171", "Freight Income"], "documentation income": ["172", "Documentation Income"], "freight cost": ["182", "Freight Cost"], "documentation cost": ["183", "Documentation cost"], "cost of services": ["184", "Cost of Services"], "warehouse cost": ["185", "Warehouse cost"]};
const QE_NO_DEPOSITADOS = 'N:fondos no depositados';
const QE_DIFCAMBIO = 'N:perdidas y ganacias por cambio'; // cuenta de sistema de Magaya (sin número)
// QBO no respeta ARAccountRef en facturas, notas de crédito y cobros: los manda a su CxC por defecto de la moneda.
// Para que cada cuenta quede igual a Magaya, se reclasifica con un asiento (misma moneda, mismo cliente).
export const QE_CXC_SISTEMA_NUM = { USD: '1010201001' }; // número de la cuenta donde QBO contabiliza facturas/NC/cobros
export const QE_CXC_DEFECTO = { USD: '82' };
// QBO EC: cuenta de sistema A/R (Id 82) = Magaya 1010201001; si perdió el número en QBO se le devuelve al reactivarla
const QE_NUM_POR_ID = { '82': ['1010201001', 'CTAS POR COBRAR CLIENTES'] }; // Id QBO de la CxC de sistema de cada moneda
const QE_FX_QBO = 'N:qbo ganancias o perdidas de cambio'; // cuenta de sistema de QBO (multimoneda)

const __qe_m = (c) => Number((c / 100).toFixed(2));
const __qe_limpio = (s, n) => String(s || '').replace(/[:\t\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
function __qe_docnum(n) {
  n = String(n || '').trim();
  if (n.length <= 21) return n;
  return n.slice(0, 13) + '~' + __qeHash('sha1').update(n).digest('hex').slice(0, 7);
}
function __qe_nota(d, rol, extra = []) {
  return [QE_MARCA + d.guid + (rol ? '#' + rol : ''), `${d.rt} NUM:${d.number}`, d.memo, ...extra].filter(Boolean).join(' | ').slice(0, 4000);
}
function __qe_reqId(...p) { return __qeHash('sha1').update('qbo-ec|' + p.join('|')).digest('hex').slice(0, 36); }
// carga22: versión del documento (rehecho tras edición en Magaya) y huella de lo contable del documento
function __qe_v(d) { return d.guid + (d.ver ? '#v' + d.ver : ''); }
export function qeHuella(d) {
  const L = (d.lines || []).map((l) => [l.acct?.num || l.acct?.name || null, l.h, l.f, l.taxH ?? null, l.taxF ?? null, l.taxAcct?.num || null, l.entity?.guid || null, l.taxes ? l.taxes.map((x) => [x.acct?.num || x.acct?.name || null, x.h, x.f]) : null]);
  const A = (d.apps || []).map((x) => [x.guid, x.h, x.f]);
  const o = { n: d.number || null, dt: d.date, c: d.cur, th: d.th, tf: d.tf, hd: d.hdr?.num || d.hdr?.name || null, b: d.bank?.num || d.bank?.name || null, e: d.entity?.guid || null, L, A, v: !!d.void, ch: d.credH ?? null, cf: d.credF ?? null, st: d.subtype || null };
  return __qeHash('sha1').update(JSON.stringify(o)).digest('hex').slice(0, 20);
}

export class QeError extends Error { constructor(code, msg) { super(code + ': ' + msg); this.code = code; } }
export class QeEspera extends QeError {} // depende de algo aún no cargado

export class QeCargador {
  constructor({ qbo, estado, log = () => {}, dry = false }) {
    this.qbo = { query: (q) => qbo.query(q), update: (t, p) => qbo.update(t, p), http: (...a) => qbo.http(...a), get llamadas() { return qbo.llamadas; },
      create: async (t, p, rid) => { await this.reactivarPendientes(); return qbo.create(t, p, rid); } };
    this.estado = estado; this.log = log; this.dry = dry;
    this.reactivar = new Set();
    this.corrida = new Date().toISOString(); // carga12
    this.borrados = new Set(); // Ids de asientos borrados en esta corrida (no reutilizarlos)
    this.sistemaIds = null; // Ids de facturas/NC que QBO contabilizó en la CxC de sistema (1211/1213)
    this.cuentas = null; // AcctNum -> {Id, AccountType, cur, Name}
    this.nombres = null; // nombres de entidades ya usados (minúsculas)
    this.res = { creados: 0, ya: 0, errores: 0, esperas: 0, porTipo: {}, errs: [] };
  }

  // ---------------------------------------------------------------- catálogos
  async cargarCatalogos() {
    const cs = await this.qbo.query("select * from Account where Active in (true,false)");
    this.cuentas = new Map();
    this.porId = new Map(); // carga18: Id QBO -> cuenta (para reactivar la cuenta padre primero)
    for (const a of cs) this.porId.set(String(a.Id), { Id: a.Id, Name: a.Name, Active: a.Active, SyncToken: a.SyncToken, parent: a.ParentRef?.value || null });
    for (const a of cs) {
      const key = a.AcctNum || (QE_NUM_POR_ID[String(a.Id)] ? QE_NUM_POR_ID[String(a.Id)][0] : null);
      for (const [nm, [id]] of Object.entries(QE_SIN_NUMERO)) if (id === a.Id) this.cuentas.set('N:' + nm, { Id: a.Id, type: a.AccountType, sub: a.AccountSubType, cur: a.CurrencyRef?.value || QE_HOME, Name: a.Name, Active: a.Active, SyncToken: a.SyncToken, nombreMagaya: QE_SIN_NUMERO[nm][1] });
      if (!a.AcctNum && /^ganancias o p[ée]rdidas de cambio/i.test(a.Name || '')) this.cuentas.set(QE_FX_QBO, { Id: a.Id, type: a.AccountType, cur: a.CurrencyRef?.value || QE_HOME, Name: a.Name, Active: a.Active, SyncToken: a.SyncToken });
      // carga21: cuenta QBO sin número = cuenta de sistema Magaya del mismo nombre (ej. "Cuentas por cobrar - USD")
      if (!key && a.Name && !Object.values(QE_SIN_NUMERO).some(([id]) => id === a.Id) && !this.cuentas.has('N:' + String(a.Name).trim().toLowerCase())) this.cuentas.set('N:' + String(a.Name).trim().toLowerCase(), { Id: a.Id, type: a.AccountType, sub: a.AccountSubType, cur: a.CurrencyRef?.value || QE_HOME, Name: a.Name, Active: a.Active, SyncToken: a.SyncToken, nombreMagaya: a.Name });
      if (!key) continue;
      const prev = this.cuentas.get(key);
      if (prev && prev.Active !== false && a.Active === false) continue;
      this.cuentas.set(key, { Id: a.Id, type: a.AccountType, sub: a.AccountSubType, cur: a.CurrencyRef?.value || QE_HOME, Name: a.Name, Active: a.Active, SyncToken: a.SyncToken, ...(!a.AcctNum && QE_NUM_POR_ID[String(a.Id)] ? { numMagaya: QE_NUM_POR_ID[String(a.Id)][0], nombreMagaya: QE_NUM_POR_ID[String(a.Id)][1] } : {}) });
    }
    this.nombres = new Set();
    for (const t of ['Customer', 'Vendor', 'Employee']) {
      for (const e of await this.qbo.query(`select Id, DisplayName from ${t} where Active in (true,false)`)) this.nombres.add(String(e.DisplayName).toLowerCase());
    }
  }
  // clave de cuenta: número Magaya; si la cuenta Magaya no tiene número (de sistema), su nombre
  ck(acct) { if (!acct) return null; if (acct.num) return String(acct.num); return acct.name ? 'N:' + String(acct.name).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&').trim().toLowerCase() : null; }
  cuenta(num) {
    const a = num && this.cuentas.get(String(num));
    if (!a) throw new QeError('cuenta_no_existe', `cuenta Magaya ${num} no está en QBO Ecuador (columna Número)`);
    if (a.noReactiva) throw new QeError('cuenta_inactiva', `cuenta ${num} (Id ${a.Id}) inactiva en QBO y no se pudo reactivar: ${a.noReactiva}`);
    if (a.Active === false) this.reactivar.add(String(num));
    return a;
  }
  // Cuentas que Magaya usa pero que están inactivas en QBO: se reactivan (con su nombre de Magaya) antes de crear.
  async reactivarPendientes() {
    for (const k of [...this.reactivar]) {
      const a = this.cuentas.get(k);
      if (!a || a.Active !== false) { this.reactivar.delete(k); continue; }
      // carga18: QBO no deja activar una subcuenta con la cuenta padre inactiva: se activan primero los padres.
      // Si igual falla, la cuenta se marca y solo fallan los documentos que la usan (antes trababa toda la corrida).
      try {
        const cadena = [];
        let pid = (this.porId.get(String(a.Id)) || {}).parent;
        while (pid) { const pa = this.porId.get(String(pid)); if (!pa) break; if (pa.Active === false) cadena.unshift(pa); pid = pa.parent; }
        for (const pa of cadena) {
          const nm = Object.values(QE_SIN_NUMERO).find(([id]) => id === String(pa.Id));
          const pp = { Id: pa.Id, SyncToken: pa.SyncToken, sparse: true, Active: true };
          if (nm) pp.Name = nm[1]; else if (/ \(eliminado\)$/i.test(pa.Name)) pp.Name = pa.Name.replace(/ \(eliminado\)$/i, '');
          const rp = await this.qbo.update('Account', pp);
          pa.Active = true; pa.SyncToken = rp.SyncToken; pa.Name = rp.Name;
          for (const c of this.cuentas.values()) if (String(c.Id) === String(pa.Id)) { c.Active = true; c.SyncToken = rp.SyncToken; c.Name = rp.Name; }
          this.res.reactivadas = [...(this.res.reactivadas || []), `${pa.Id} ${rp.Name} (padre)`];
        }
        const p = { Id: a.Id, SyncToken: a.SyncToken, sparse: true, Active: true };
        if (a.numMagaya) p.AcctNum = a.numMagaya;
        if (a.nombreMagaya) p.Name = a.nombreMagaya; else if (/ \(eliminado\)$/i.test(a.Name)) p.Name = a.Name.replace(/ \(eliminado\)$/i, '');
        const r = await this.qbo.update('Account', p);
        a.Active = true; a.SyncToken = r.SyncToken; a.Name = r.Name;
        const pi = this.porId.get(String(a.Id)); if (pi) { pi.Active = true; pi.SyncToken = r.SyncToken; }
        this.res.reactivadas = [...(this.res.reactivadas || []), `${a.Id} ${r.Name}`];
      } catch (e) {
        a.noReactiva = String(e.message || e).slice(0, 200);
        this.res.reactivarErr = [...(this.res.reactivarErr || []), `${a.Id}: ${a.noReactiva}`];
      }
      this.reactivar.delete(k);
    }
  }
  esAR(num) { return this.cuentas.get(String(num))?.type === 'Accounts Receivable'; }
  esAP(num) { return this.cuentas.get(String(num))?.type === 'Accounts Payable'; }
  curCuenta(num) { return this.cuentas.get(String(num))?.cur || QE_HOME; }

  // ---------------------------------------------------------------- entidades e items
  // carga14: facturas/bills en paralelo -> crear cada cliente/proveedor/item una sola vez aunque lo pidan dos a la vez
  async entidad(ent, rol, cur) {
    const kk = `ent|${ent && ent.guid}|${rol}|${cur}`;
    const m = (this.enCurso ||= new Map());
    if (m.has(kk)) return m.get(kk);
    const pr = this.entidad0(ent, rol, cur).finally(() => m.delete(kk));
    m.set(kk, pr); return pr;
  }
  async item(code, num, desc) {
    const kk = `item|${code}|${num}`;
    const m = (this.enCurso ||= new Map());
    if (m.has(kk)) return m.get(kk);
    const pr = this.item0(code, num, desc).finally(() => m.delete(kk));
    m.set(kk, pr); return pr;
  }
  async entidad0(ent, rol, cur) {
    if (!ent) throw new QeError('sin_entidad', 'documento sin cliente/proveedor');
    const k = `ent|${ent.guid}|${rol}|${cur}`;
    const hit = await this.estado.get(k);
    if (hit) return hit.id;
    let base = __qe_limpio(ent.name, 80) || ent.guid.slice(0, 8);
    const cands = [base, `${base} (${rol === 'vendor' ? 'V' : 'C'})`, `${base} (${cur})`, `${base} (${rol === 'vendor' ? 'V' : 'C'} ${cur})`,
      `${base} [${ent.guid.replace('NAME:', '').slice(0, 8)}]`, `${base} [${ent.guid.replace('NAME:', '').slice(0, 8)} ${rol[0]} ${cur}]`];
    const nombre = cands.find((c) => !this.nombres.has(c.toLowerCase()));
    const p = { DisplayName: nombre, CompanyName: __qe_limpio(ent.name, 100) };
    if (rol === 'customer') p.Notes = `${QE_MARCA}${ent.guid} tipo=${ent.type}`.slice(0, 2000);
    else p.PrintOnCheckName = __qe_limpio(ent.name, 100);
    if (cur !== QE_HOME) p.CurrencyRef = { value: cur };
    const tipo = rol === 'customer' ? 'Customer' : 'Vendor';
    const r = await this.qbo.create(tipo, p, __qe_reqId(k));
    this.nombres.add(nombre.toLowerCase());
    await this.estado.put(k, { t: tipo, id: r.Id });
    this.res.porTipo[tipo] = (this.res.porTipo[tipo] || 0) + 1;
    return r.Id;
  }
  async item0(code, num, desc) {
    const k = `item|${code}|${num}`;
    const hit = await this.estado.get(k);
    if (hit) return hit.id;
    const a = this.cuenta(num);
    const nombre = __qe_limpio(`${code || 'CARGO'} ${num}`, 100);
    const p = { Name: nombre, Type: 'Service', Description: __qe_limpio(desc || code, 4000), IncomeAccountRef: { value: a.Id }, Taxable: false };
    let r;
    try { r = await this.qbo.create('Item', p, __qe_reqId(k)); }
    catch (e) {
      if (!/Duplicate|duplicad|6240/i.test(String(e.message))) throw e;
      const q = await this.qbo.query(`select Id from Item where Name = '${nombre.replace(/'/g, "\\'")}'`);
      if (!q.length) throw e;
      r = q[0];
    }
    await this.estado.put(k, { t: 'Item', id: r.Id });
    return r.Id;
  }
  async enlazado(app, permitidos) {
    const hit = await this.estado.get(`doc|${app.guid}|`);
    if (!hit) throw new QeEspera('enlace_pendiente', `aplica ${app.type} ${app.number} (${app.guid}) que aún no está en QBO`);
    if (!permitidos.includes(hit.t)) throw new QeError('enlace_tipo', `aplica ${hit.t} ${app.number}; permitido ${permitidos}`);
    return hit;
  }

  // ---------------------------------------------------------------- utilidades de moneda
  // Encabezado: moneda y tasa. pairs = [{f,h}] de las líneas que QBO convertirá con la tasa.
  plan(d, pairs) {
    if (d.cur === QE_HOME) return { R: null, partes: pairs.map((p) => [p.h]) };
    const p = qePlan(pairs, d.mrate ? 1 / d.mrate : null);
    if (!p) throw new QeError('tasa_imposible', `no hay tasa que reproduzca los soles de Magaya (${JSON.stringify(pairs).slice(0, 300)})`);
    return p;
  }
  // QBO descarga la CxC/CxP de cada documento al TC de ese documento: debe dar lo mismo que Magaya.
  alivioExacto(d, hit, f, a) {
    if (d.cur === QE_HOME) return Math.abs(a.h) === f;
    if (!hit.R) return false;
    return Math.round(f * hit.R + 1e-9) === Math.abs(a.h);
  }
  cab(d, R, rol, numField = 'DocNumber') {
    const h = { TxnDate: d.date, PrivateNote: __qe_nota(d, rol) };
    if (numField && d.number) h[numField] = __qe_docnum(d.number);
    if (d.cur !== QE_HOME) { h.CurrencyRef = { value: d.cur }; h.ExchangeRate = R; }
    return h;
  }

  // ---------------------------------------------------------------- un documento
  async procesar(row) {
    let d;
    try { d = qeParse(row); } catch (e) { return this.err(row.guid, row.tx_type, 'xml_invalido', String(e.message || e)); }
    const k = `doc|${d.guid}|`;
    const v0 = await this.estado.get(k);
    if (v0) {
      // carga22: con revisarEdiciones, un documento ya cargado que cambió en Magaya se rehace en QBO
      if (!this.revisarEdiciones) { this.res.ya++; return 'ya'; }
      const hx = qeHuella(d);
      if (!v0.hx) { await this.estado.put(k, { ...v0, hx }); this.res.ya++; return 'ya'; }
      if (v0.hx === hx) { this.res.ya++; return 'ya'; }
      try { const r = await this.rehacer(d, v0, k); this.res.rehechos = (this.res.rehechos || 0) + 1; (this.res.rehechosDet ||= []).push(`${d.rt} ${d.number} ${d.date}`); return r; }
      catch (e) { return this.err(d.guid, d.rt, e.code || 'error', 'rehacer: ' + String(e.message || e), d); }
    }
    if (d.void) { this.res.anulados = (this.res.anulados || 0) + 1; await this.estado.put(`anulado|${d.guid}|`, { t: d.rt }); return 'anulado'; }
    try {
      const r = await this.construirYCrear(d);
      this.res.creados++;
      const v2 = await this.estado.get(k); if (v2) await this.estado.put(k, { ...v2, hx: qeHuella(d), ...(d.ver ? { ver: d.ver } : {}) });
      return r;
    } catch (e) {
      if (e instanceof QeEspera) { this.res.esperas++; (this.esperaMsg ||= {})[row.guid] = `${d.rt} ${d.number} ${d.date}: ${String(e.message || e).slice(0, 200)}`; return 'espera'; }
      return this.err(d.guid, d.rt, e.code || 'error', String(e.message || e), d);
    }
  }
  // carga22: crea el objeto principal del documento, o lo actualiza en su lugar si se está rehaciendo (mantiene enlaces de cobros)
  async crearDoc(tipo, p, d) {
    if (d.upd && d.upd.t === tipo && d.upd.id) {
      const q = await this.qbo.query(`select Id, SyncToken from ${tipo} where Id = '${d.upd.id}'`);
      if (q[0]) { d.upd.usado = true; return this.qbo.create(tipo, { ...p, Id: q[0].Id, SyncToken: q[0].SyncToken, sparse: false }, null); }
    }
    try { return await this.qbo.create(tipo, p, __qe_reqId('doc', __qe_v(d))); }
    catch (e) {
      if (!p.DocNumber || !/6140|n\u00famero de documento duplicado|Duplicate Document Number/i.test(String(e.message))) throw e;
      const p2 = { ...p, DocNumber: String(p.DocNumber).slice(0, 16) + '-' + String(d.guid).slice(0, 4) };
      return this.qbo.create(tipo, p2, __qe_reqId('doc', __qe_v(d), 'dup'));
    }
  }
  async borrarQbo(tipo, id) {
    const q = await this.qbo.query(`select Id, SyncToken from ${tipo} where Id = '${id}'`);
    if (!q[0]) return false;
    await this.qbo.http('POST', tipo.toLowerCase(), { operation: 'delete' }, { Id: q[0].Id, SyncToken: q[0].SyncToken });
    return true;
  }
  // carga22: documento editado (o anulado) en Magaya después de cargarlo: borra sus asientos (AJ, RC, asiento) y
  // actualiza en su lugar el objeto principal (factura, bill, cobro...) con requestid de versión nueva.
  async rehacer(d, v, k) {
    const jes = new Set();
    for (const x of [v.aj, v.rc, v.cx, v.asiento ? v.ids : null]) {
      if (Array.isArray(x)) x.forEach((i) => i && jes.add(String(i)));
      else if (x && /^\d+$/.test(String(x))) jes.add(String(x));
    }
    if (v.t === 'JournalEntry' && v.id) jes.add(String(v.id));
    // carga23: las partes guardadas (parte|guid|RC1, AJ1, asiento...) apuntaban a los asientos borrados y comoAsiento
    // las reutilizaba: el RC nuevo no se creaba. Se borran sus asientos y se limpian las claves.
    const m = this.estado.map;
    if (m) for (const [kk, vv] of [...m.entries()]) if (kk.startsWith(`parte|${d.guid}|`)) { if (vv && vv.id) jes.add(String(vv.id)); await this.estado.put(kk, null); }
    for (const id of jes) { await this.borrarQbo('JournalEntry', id); if (this.borrados) this.borrados.add(String(id)); }
    const principal = v.id && v.t !== 'JournalEntry' && v.t !== 'Vacio' ? { t: v.t, id: String(v.id) } : null;
    d.ver = (v.ver || 0) + 1;
    if (d.void) {
      if (principal) await this.borrarQbo(principal.t, principal.id);
      await this.estado.put(k, null);
      await this.estado.put(`anulado|${d.guid}|`, { t: d.rt, antes: v.t, id: v.id || null });
      return 'anulado';
    }
    if (principal) d.upd = { ...principal };
    await this.estado.put(k, null);
    const r = await this.construirYCrear(d);
    if (principal && !d.upd.usado) await this.borrarQbo(principal.t, principal.id); // cambió de tipo: el viejo sobra
    const v2 = await this.estado.get(k); if (v2) await this.estado.put(k, { ...v2, hx: qeHuella(d), ver: d.ver });
    return r;
  }
  err(guid, rt, code, msg, d) {
    this.res.errores++;
    if (this.res.errs.length < 300) this.res.errs.push({ guid, rt, num: d?.number, fecha: d?.date, code, msg: msg.slice(0, 400) });
    return 'error';
  }
  async guardar(d, t, id, extra = {}) {
    await this.estado.put(`doc|${d.guid}|`, { t, id, ...extra });
    this.res.porTipo[t] = (this.res.porTipo[t] || 0) + 1;
  }

  async construirYCrear(d) {
    const c = qeClasificar(d);
    if (['Invoice', 'CreditMemo'].includes(c)) return this.venta(d, c);
    if (['Bill', 'VendorCredit'].includes(c)) return this.compra(d, c);
    if (c === 'Payment') return (await this.pagoSimple(d)) || this.comoAsiento(d);
    if (c === 'Check') return (await this.chequeSimple(d)) || this.comoAsiento(d);
    if (c === 'Deposit' || c === 'Refund' || c === 'JournalEntry') return this.comoAsiento(d);
    throw new QeError('tipo_no_soportado', d.rt);
  }

  // Líneas "naturales" de una factura/bill: cargos + IGV. Signo: positivo suma al total.
  lineasDoc(d, flip) {
    const out = [];
    const s = flip ? -1 : 1;
    for (const l of d.lines) {
      if (!this.ck(l.acct)) throw new QeError('linea_sin_cuenta', l.desc || l.code);
      out.push({ num: this.ck(l.acct), h: s * l.h, f: s * (l.f ?? l.h), desc: l.desc || l.itemDesc || l.code, code: l.code, itemDesc: l.itemDesc });
      if (l.taxes) {
        for (const x of l.taxes) {
          if (!this.ck(x.acct)) throw new QeError('igv_sin_cuenta', `impuesto/retención ${x.code} sin cuenta en ${l.code}`);
          out.push({ num: this.ck(x.acct), h: s * x.h, f: s * (x.f ?? x.h), desc: `${x.code} ${l.desc || l.itemDesc || l.code}`.trim().slice(0, 300), code: 'IMP', itemDesc: 'Impuesto' });
        }
      } else if (l.taxH) {
        if (!this.ck(l.taxAcct)) throw new QeError('igv_sin_cuenta', `IGV sin cuenta en ${l.code}`);
        out.push({ num: this.ck(l.taxAcct), h: s * l.taxH, f: s * (l.taxF ?? l.taxH), desc: `IGV ${l.desc || l.itemDesc || l.code}`.trim(), code: 'IGV', itemDesc: 'IGV' });
      }
    }
    {
      const dh = s * d.th - out.reduce((t, x) => t + x.h, 0);
      const df = d.cur !== QE_HOME ? s * d.tf - out.reduce((t, x) => t + x.f, 0) : dh;
      if ((dh || df) && Math.abs(dh) <= 2 && Math.abs(df) <= 2 && out.length) {
        const imps = out.filter((x) => x.code === 'IMP' || x.code === 'IGV');
        const pool = imps.length ? imps : out;
        const y = pool.reduce((a, b) => (Math.abs(b.h) > Math.abs(a.h) ? b : a));
        y.h += dh; y.f += df;
      }
    }
    const sh = out.reduce((t, x) => t + x.h, 0), sf = out.reduce((t, x) => t + x.f, 0);
    if (sh !== s * d.th) throw new QeError('no_cuadra', `líneas ${sh} != total ${s * d.th} (soles, centavos)`);
    if (d.cur !== QE_HOME && sf !== s * d.tf) throw new QeError('no_cuadra_usd', `líneas ${sf} != total ${s * d.tf} (dólares, centavos)`);
    return out;
  }

  async venta(d, tipo) {
    const flip = (d.rt === 'Invoice' && tipo === 'CreditMemo') || (d.rt === 'CreditMemo' && tipo === 'Invoice');
    const ls = this.lineasDoc(d, flip);
    // carga19: si ninguna tasa reproduce los soles de Magaya en todas las líneas, tasa de la línea mayor y asiento
    // "AJ" que lleva la diferencia de soles de cada línea a su cuenta contra la cuenta FX de QBO (el RC de la CxC
    // manda la misma diferencia al revés a esa cuenta, así que FX queda en 0 y cada ingreso igual a Magaya).
    let pl0;
    try { pl0 = this.plan(d, ls.map((l) => ({ f: l.f, h: l.h }))); }
    catch (e) {
      if (e.code !== 'tasa_imposible') throw e;
      pl0 = this.planAprox(d, ls.map((l) => ({ f: l.f, h: l.h })));
      if (!pl0) throw e;
    }
    const { R, partes } = pl0;
    const Line = [];
    const QE_TAXCODE = process.env.QBO_EC_TAXCODE || '10';
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i];
      const itemId = await this.item(l.code, l.num, l.itemDesc || l.desc);
      for (const p of partes[i]) {
        if (!p) continue;
        Line.push({ DetailType: 'SalesItemLineDetail', Amount: __qe_m(p), Description: __qe_limpio(l.desc, 4000) || undefined,
          SalesItemLineDetail: { ItemRef: { value: itemId }, Qty: 1, UnitPrice: __qe_m(p), TaxCodeRef: { value: QE_TAXCODE } } });
      }
    }
    if (!Line.length) { await this.guardar(d, 'Vacio', null, { R: null }); return 'vacio'; } // documento en 0: no mueve saldos
    const p = this.cab(d, R, '');
    p.CustomerRef = { value: await this.entidad(d.entity, 'customer', d.cur) };
    p.Line = Line;
    if (d.due && tipo === 'Invoice') p.DueDate = d.due;
    if (this.ck(d.hdr) && this.esAR(this.ck(d.hdr))) p.ARAccountRef = { value: this.cuenta(this.ck(d.hdr)).Id };
    const r = await this.crearDoc(tipo, p, d);
    if (this.sistemaIds) this.sistemaIds.add(String(r.Id));
    let aj;
    if (pl0.deltas && pl0.deltas.some((x) => x)) {
      const sg = tipo === 'Invoice' ? 1 : -1;
      const P = [];
      let tot = 0;
      for (let i = 0; i < ls.length; i++) if (pl0.deltas[i]) { P.push({ num: ls[i].num, h: -sg * pl0.deltas[i], f: 0, ent: d.entity, desc: 'Ajuste soles Magaya' }); tot += pl0.deltas[i]; }
      if (tot) P.push({ num: QE_FX_QBO, h: sg * tot, f: 0, ent: null, desc: 'Ajuste soles Magaya' });
      aj = await this.comoAsiento(d, P, 'AJ');
    }
    await this.guardar(d, tipo, r.Id, { R, f: flip ? -d.tf : d.tf, h: flip ? -d.th : d.th, ht: r.HomeTotalAmt != null ? Math.round(Number(r.HomeTotalAmt) * 100) : null, ar: r.ARAccountRef?.value || null, ...(aj ? { aj } : {}) });
    await this.reclasificarCxc(d);
    return 'creado';
  }

  // Asiento que lleva la CxC de la CxC por defecto de QBO a la cuenta de Magaya (y anula la diferencia de redondeo
  // que QBO manda a su cuenta de cambio). Se marca rc en el estado del documento.
  cxcSistema(cur) {
    const num = QE_CXC_SISTEMA_NUM[cur];
    const a = num && this.cuentas.get(num);
    if (!a) throw new QeError('rc_sin_cxc', `no está la CxC de sistema ${num} (${cur})`);
    return a.Id;
  }

  async reclasificarCxc(d) {
    const k = `doc|${d.guid}|`;
    const st = await this.estado.get(k);
    if (!st || !['Invoice', 'CreditMemo', 'Payment'].includes(st.t)) return null;
    if (st.rc && (st.rc !== 'no' || st.rv >= 2)) return null;
    if (!st.h && !st.f && st.t !== 'Payment') { await this.estado.put(k, { ...st, rc: 'no', rv: 3 }); return null; } // carga20: documento en 0
    const mag = this.ck(d.hdr);
    // CxC que QBO usa de verdad: la de la moneda que lleva el número 1211 (USD) / 1213 (PEN). QBO devuelve en
    // ARAccountRef la cuenta pedida aunque contabilice en la otra (comprobado 17-dic en el mayor), así que no se usa.
    let q0 = null;
    const defId = this.cxcSistema(d.cur);
    if (st.t !== 'Payment' && st.ht == null) {
      const q = await this.qbo.query(`select * from ${st.t} where Id = '${st.id}'`);
      q0 = q[0] || null;
      if (!q0) throw new QeError('rc_sin_doc', `${st.t} ${st.id} no se encontró en QBO`);
    }
    let def = null; for (const [kk, a] of this.cuentas) if (a.Id === defId && /^\d/.test(kk)) { def = kk; break; }
    if (mag && def && this.esAR(mag) && this.cuenta(mag).Id === defId && st.t !== 'Payment') {
      // misma CxC: solo se corrige el redondeo de soles de QBO (QBO calcula los soles con su tasa redondeada)
      const ht = st.ht ?? (q0 ? Math.round(Number(q0.HomeTotalAmt ?? q0.TotalAmt) * 100) : null);
      const sg = st.t === 'Invoice' ? 1 : -1, th = Math.abs(st.h ?? d.th), hq = Math.abs(ht ?? th);
      if (ht != null && hq !== th && Math.abs(hq - th) <= 100) {
        const ids = await this.comoAsiento(d, [{ num: mag, h: sg * (th - hq), f: 0, ent: d.entity, desc: 'Redondeo TC de QBO' }, { num: QE_FX_QBO, h: -sg * (th - hq), f: 0, ent: null, desc: 'Redondeo TC de QBO' }], 'RC');
        await this.estado.put(k, { ...st, ar: defId, rc: ids, rv: 3 });
        return ids;
      }
    }
    if (!mag || !def || !this.esAR(mag) || this.cuenta(mag).Id === defId || this.curCuenta(mag) !== this.curCuenta(def)) { await this.estado.put(k, { ...st, ar: defId, rc: 'no', rv: st.t === 'Payment' ? 4 : 3 }); return null; }
    let P;
    if (st.t === 'Payment') {
      // QBO descarga cada factura/NC aplicada en la CxC donde ESA factura quedó: la de sistema (1211/1213) si se creó
      // después del intercambio de cuentas, o la vieja de sistema (582/224 = hoy 121200002/121300001) si es anterior.
      // Se reparte el cobro por cuenta real y se lleva a la de Magaya lo que no esté ya en ella.
      const q = (await this.qbo.query(`select * from Payment where Id = '${st.id}'`))[0];
      if (!q) throw new QeError('rc_sin_doc', `Payment ${st.id} no se encontró en QBO`);
      if (!this.sistemaIds) throw new QeError('rc_sin_mayor', 'falta el mayor de la CxC de sistema');
      let fS = 0;
      for (const l of q.Line || []) for (const lt of l.LinkedTxn || []) {
        if (!['Invoice', 'CreditMemo'].includes(lt.TxnType)) continue;
        if (this.sistemaIds.has(String(lt.TxnId))) fS += (lt.TxnType === 'CreditMemo' ? -1 : 1) * Math.round(Number(l.Amount) * 100);
      }
      // carga15: si el mayor de la CxC de sistema da lo que QBO descargó de verdad (factura a su propia tasa), se usa eso
      const hG = this.pagoHome && this.pagoHome.has(String(st.id)) ? -this.pagoHome.get(String(st.id)) : null;
      const hS = hG != null && fS ? hG : fS === d.tf ? d.th : Math.round(d.th * fS / d.tf);
      const viejoId = QE_CXC_DEFECTO[d.cur];
      let viejo = null; for (const [kk, a] of this.cuentas) if (a.Id === viejoId && /^\d/.test(kk)) { viejo = kk; break; }
      P = [];
      const magId = this.cuenta(mag).Id;
      for (const [num, id, h, f] of [[def, defId, hS, fS], [viejo, viejoId, d.th - hS, d.tf - fS]]) {
        if ((!h && !f) || id === magId || (num === viejo && viejoId === defId)) continue;
        if (!num) throw new QeError('rc_sin_cxc', `cuenta ${id} sin número`);
        P.push({ num, h, f, ent: d.entity, desc: 'Reclasificación CxC (cobro)' }, { num: mag, h: -h, f: -f, ent: d.entity, desc: 'Reclasificación CxC (cobro)' });
      }
      if (!P.length) { await this.estado.put(k, { ...st, ar: defId, rc: 'no', rv: 4 }); return null; }
    } else {
      // carga13: factura/NC que QBO dejó fuera de la CxC de sistema (anterior al intercambio): ya está en la cuenta de Magaya
      if (this.sistemaIds && !this.sistemaIds.has(String(st.id))) { await this.estado.put(k, { ...st, ar: null, rc: 'no', rv: 3 }); return null; }
      let ht = st.ht;
      if (ht == null) ht = Math.round(Number(q0.HomeTotalAmt ?? q0.TotalAmt) * 100);
      const sg = st.t === 'Invoice' ? 1 : -1; // factura QBO: CxC al debe; nota de crédito QBO: al haber (Magaya mueve igual)
      const th = Math.abs(st.h ?? d.th), tf = Math.abs(st.f ?? d.tf), hq = Math.abs(ht);
      P = [{ num: mag, h: sg * th, f: sg * tf, ent: d.entity, desc: 'Reclasificación CxC' }, { num: def, h: -sg * hq, f: -sg * tf, ent: d.entity, desc: 'Reclasificación CxC' }];
      if (hq !== th) P.push({ num: QE_FX_QBO, h: sg * (hq - th), f: sg * (hq - th), ent: null, desc: 'Redondeo TC de QBO' });
    }
    const ids = await this.comoAsiento(d, P, 'RC');
    await this.estado.put(k, { ...st, ar: defId, rc: ids, rv: st.t === 'Payment' ? 4 : 3 });
    return ids;
  }

  // carga17: si ninguna tasa reproduce los soles de Magaya línea por línea, se usa la tasa de la línea más grande y la
  // diferencia de soles de cada línea se lleva con un asiento aparte (gasto/ingreso contra la CxP del proveedor).
  planAprox(d, pairs) {
    const big = [...pairs].filter((p) => p.f).sort((a, b) => Math.abs(b.f) - Math.abs(a.f))[0];
    if (!big) return null;
    const hint = d.mrate && d.mrate !== 1 ? 1 / d.mrate : null;
    const R = qeRate([big], hint) || Number((Math.abs(big.h) / Math.abs(big.f)).toFixed(7));
    const partes = [], deltas = [];
    for (const p of pairs) {
      if (!p.f) { partes.push([]); deltas.push(p.h); continue; }
      const x = qePartir(p.f, p.h, R) || [p.f];
      partes.push(x);
      deltas.push(p.h - x.reduce((t, q) => t + Math.sign(q) * Math.round(Math.abs(q) * R + 1e-9), 0));
    }
    return { R, partes, deltas };
  }

  async compra(d, tipo) {
    const flip = ((d.rt === 'Bill') && tipo === 'VendorCredit') || (d.rt !== 'Bill' && tipo === 'Bill');
    const ls = this.lineasDoc(d, flip);
    let pl0;
    try { pl0 = this.plan(d, ls.map((l) => ({ f: l.f, h: l.h }))); }
    catch (e) {
      if (e.code !== 'tasa_imposible' || !this.ck(d.hdr) || !this.esAP(this.ck(d.hdr))) throw e;
      pl0 = this.planAprox(d, ls.map((l) => ({ f: l.f, h: l.h })));
      if (!pl0) throw e;
    }
    const { R, partes } = pl0;
    const Line = [];
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i];
      const a = this.cuenta(l.num);
      for (const p of partes[i]) {
        if (!p) continue;
        Line.push({ DetailType: 'AccountBasedExpenseLineDetail', Amount: __qe_m(p), Description: __qe_limpio(l.desc, 4000) || undefined,
          AccountBasedExpenseLineDetail: { AccountRef: { value: a.Id }, BillableStatus: 'NotBillable' } });
      }
    }
    if (!Line.length) { await this.guardar(d, 'Vacio', null, { R: null }); return 'vacio'; }
    const p = this.cab(d, R, '');
    p.VendorRef = { value: await this.entidad(d.entity, 'vendor', d.cur) };
    p.Line = Line;
    if (d.due && tipo === 'Bill') p.DueDate = d.due;
    if (this.ck(d.hdr) && this.esAP(this.ck(d.hdr))) p.APAccountRef = { value: this.cuenta(this.ck(d.hdr)).Id };
    const r = await this.crearDoc(tipo, p, d);
    if (pl0.deltas && pl0.deltas.some((x) => x)) {
      // ajuste de soles: Bill = gasto al debe / CxP al haber; VendorCredit al revés
      const s = tipo === 'Bill' ? 1 : -1, ap = this.ck(d.hdr);
      const P = [];
      let tot = 0;
      for (let i = 0; i < ls.length; i++) if (pl0.deltas[i]) { P.push({ num: ls[i].num, h: s * pl0.deltas[i], f: 0, ent: d.entity, desc: 'Ajuste soles Magaya' }); tot += pl0.deltas[i]; }
      if (tot) P.push({ num: ap, h: -s * tot, f: 0, ent: d.entity, desc: 'Ajuste soles Magaya' });
      const aj = await this.comoAsiento(d, P, 'AJ');
      await this.guardar(d, tipo, r.Id, { R, f: flip ? -d.tf : d.tf, h: flip ? -d.th : d.th, aj });
      return 'creado';
    }
    await this.guardar(d, tipo, r.Id, { R, f: flip ? -d.tf : d.tf, h: flip ? -d.th : d.th });
    return 'creado';
  }

  // Cobro simple: solo facturas/notas de crédito aplicadas, sin líneas, total > 0, misma moneda.
  async pagoSimple(d) {
    if (d.lines.some((l) => l.h || l.f) || !(d.tf > 0) || !(d.th > 0)) return null;
    if (!d.apps.length || d.apps.some((a) => !['Invoice', 'CreditMemo'].includes(a.type))) return null;
    if (!this.ck(d.hdr) || !this.esAR(this.ck(d.hdr))) return null;
    const Line = []; let net = 0, rel = 0;
    for (const a of d.apps) {
      const hit = await this.enlazado(a, ['Invoice', 'CreditMemo']);
      const f = Math.abs(a.f ?? a.h);
      if (!this.alivioExacto(d, hit, f, a)) return null;
      rel += (hit.t === 'CreditMemo' ? -1 : 1) * Math.abs(a.h);
      net += hit.t === 'CreditMemo' ? -f : f;
      if (f) Line.push({ Amount: __qe_m(f), LinkedTxn: [{ TxnId: hit.id, TxnType: hit.t }] });
    }
    if (net !== d.tf || rel !== d.th) return null; // sin diferencia de cambio ni crédito suelto: si no, va como asiento
    const R = d.cur === QE_HOME ? null : qeRate([{ f: d.tf, h: d.th }], 1 / d.mrate);
    if (d.cur !== QE_HOME && !R) return null;
    const p = this.cab(d, R, '', 'PaymentRefNum');
    p.CustomerRef = { value: await this.entidad(d.entity, 'customer', d.cur) };
    p.TotalAmt = __qe_m(d.tf);
    p.Line = Line;
    p.ARAccountRef = { value: this.cuenta(this.ck(d.hdr)).Id };
    if (this.ck(d.bank)) p.DepositToAccountRef = { value: this.cuenta(this.ck(d.bank)).Id };
    const r = await this.crearDoc('Payment', p, d);
    await this.guardar(d, 'Payment', r.Id, { R, ar: r.ARAccountRef?.value || null });
    await this.reclasificarCxc(d);
    return 'creado';
  }

  // Cheque simple: o solo bills aplicados (BillPayment) o solo líneas positivas (Purchase).
  async chequeSimple(d) {
    if (!this.ck(d.bank)) return null;
    const conLineas = d.lines.some((l) => l.h || l.f);
    if (d.apps.length && !conLineas && d.tf > 0 && d.th > 0 && this.ck(d.hdr) && this.esAP(this.ck(d.hdr))
        && d.apps.every((a) => ['Bill', 'BillCredit', 'CreditBill', 'VendorCredit'].includes(a.type))) {
      const Line = []; let net = 0, rel = 0;
      for (const a of d.apps) {
        const hit = await this.enlazado(a, ['Bill', 'VendorCredit']);
        const f = Math.abs(a.f ?? a.h);
        if (!this.alivioExacto(d, hit, f, a)) return null;
        rel += (hit.t === 'VendorCredit' ? -1 : 1) * Math.abs(a.h);
        net += hit.t === 'VendorCredit' ? -f : f;
        if (f) Line.push({ Amount: __qe_m(f), LinkedTxn: [{ TxnId: hit.id, TxnType: hit.t }] });
      }
      if (net !== d.tf || rel !== d.th) return null;
      const R = d.cur === QE_HOME ? null : qeRate([{ f: d.tf, h: d.th }], 1 / d.mrate);
      if (d.cur !== QE_HOME && !R) return null;
      const banco = this.cuenta(this.ck(d.bank));
      if (banco.type !== 'Bank') return null;
      const p = this.cab(d, R, '');
      p.VendorRef = { value: await this.entidad(d.entity, 'vendor', d.cur) };
      p.PayType = 'Check';
      p.CheckPayment = { BankAccountRef: { value: banco.Id }, PrintStatus: 'NotSet' };
      p.TotalAmt = __qe_m(d.tf);
      p.Line = Line;
      p.APAccountRef = { value: this.cuenta(this.ck(d.hdr)).Id };
      const r = await this.crearDoc('BillPayment', p, d);
      await this.guardar(d, 'BillPayment', r.Id, { R });
      return 'creado';
    }
    if (!d.apps.length && conLineas && d.th > 0 && d.lines.every((l) => l.h > 0 && !l.taxH)
        && d.lines.every((l) => !this.esAR(this.ck(l.acct)) && !this.esAP(this.ck(l.acct)))) {
      const banco = this.cuenta(this.ck(d.bank));
      if (banco.type !== 'Bank') return null;
      const ls = d.lines.map((l) => ({ num: this.ck(l.acct), h: l.h, f: l.f ?? l.h, desc: l.desc }));
      if (ls.reduce((t, x) => t + x.h, 0) !== d.th) return null;
      const pl = d.cur === QE_HOME ? { R: null, partes: ls.map((l) => [l.h]) } : qePlan(ls.map((l) => ({ f: l.f, h: l.h })), 1 / d.mrate);
      if (!pl) return null;
      const Line = [];
      ls.forEach((l, i) => { for (const p of pl.partes[i]) if (p) Line.push({ DetailType: 'AccountBasedExpenseLineDetail', Amount: __qe_m(p), Description: __qe_limpio(l.desc, 4000) || undefined,
        AccountBasedExpenseLineDetail: { AccountRef: { value: this.cuenta(l.num).Id }, BillableStatus: 'NotBillable' } }); });
      const p = this.cab(d, pl.R, '');
      p.AccountRef = { value: banco.Id };
      p.PaymentType = 'Check';
      if (d.entity) p.EntityRef = { value: await this.entidad(d.entity, 'vendor', d.cur), type: 'Vendor' };
      p.Line = Line;
      const r = await this.crearDoc('Purchase', p, d);
      await this.guardar(d, 'Purchase', r.Id, { R: pl.R });
      return 'creado';
    }
    return null;
  }

  // ---------------------------------------------------------------- asiento(s) equivalente(s)
  // Libro mayor exacto del documento Magaya: [{num, h (debe +), f (en la moneda de la cuenta), ent, rol, desc}]
  asientoDe(d) {
    const P = [];
    const curDoc = d.cur;
    const fx = (l) => (l.f ?? null);
    const add = (num, h, f, ent, desc) => { if (h || f) P.push({ num, h, f, ent, desc: desc || '' }); };
    if (d.rt === 'JournalEntry') {
      for (const l of d.lines) {
        const kk = this.ck(l.acct); if (!kk) throw new QeError('linea_sin_cuenta', l.desc);
        const ac = this.curCuenta(kk);
        let f = l.h;
        if (ac !== QE_HOME) f = Math.round(l.h * (l.rate || 1)); // Magaya: soles x (USD por sol)
        add(kk, l.h, f, l.entity || ((this.esAR(kk) || this.esAP(kk)) ? d.entity : null), l.desc);
      }
      return P;
    }
    const banco = this.ck(d.bank);
    const gl = this.ck(d.hdr);
    const fdoc = (h, f) => (curDoc === QE_HOME ? h : f);
    if (d.rt === 'Payment' || d.rt === 'RefundPayment') {
      // Cobro: banco (debe) = total; CxC (haber) = aplicaciones; líneas al haber de su cuenta.
      const s = d.rt === 'RefundPayment' && gl && this.esAP(gl) ? 1 : (d.rt === 'RefundPayment' ? -1 : 1);
      const bco = banco || QE_NO_DEPOSITADOS; // sin banco: Magaya lo deja en fondos no depositados
      add(bco, s * d.th, s * fdoc(d.th, d.tf), null, banco ? 'Banco' : 'Fondos no depositados');
      for (const a of d.apps) add(gl, -s * a.h, -s * fdoc(a.h, a.f), d.entity, `Aplica ${a.type} ${a.number}`);
      for (const l of d.lines) add(this.ck(l.acct), -s * l.h, -s * fdoc(l.h, fx(l)), l.entity || ((this.esAR(this.ck(l.acct)) || this.esAP(this.ck(l.acct))) ? d.entity : null), l.desc);
      if (d.credH) add(gl, -s * d.credH, -s * fdoc(d.credH, d.credF), d.entity, 'Crédito no aplicado');
    } else if (d.rt === 'Check') {
      if (!banco) throw new QeError('cheque_sin_banco', 'cheque sin cuenta de banco');
      add(banco, -d.th, -fdoc(d.th, d.tf), null, 'Banco');
      for (const a of d.apps) add(gl, a.h, fdoc(a.h, a.f), d.entity, `Paga ${a.type} ${a.number}`);
      for (const l of d.lines) {
        add(this.ck(l.acct), l.h, fdoc(l.h, fx(l)), l.entity || ((this.esAR(this.ck(l.acct)) || this.esAP(this.ck(l.acct))) ? d.entity : null), l.desc);
        if (l.taxH) add(this.ck(l.taxAcct), l.taxH, fdoc(l.taxH, l.taxF), null, 'IGV');
      }
    } else if (d.rt === 'Deposit') {
      if (!banco && !d.hdr) throw new QeError('deposito_sin_banco', 'depósito sin banco');
      const b = banco || gl;
      add(b, d.th, fdoc(d.th, d.tf), null, 'Banco');
      // cobros depositados: salen de fondos no depositados (cuenta en soles) por sus soles
      for (const a of d.apps) add(QE_NO_DEPOSITADOS, -a.h, -a.h, null, `Deposita cobro ${a.number}`);
      for (const l of d.lines) add(this.ck(l.acct), -l.h, -fdoc(l.h, fx(l)), l.entity, l.desc);
    } else throw new QeError('tipo_no_soportado', d.rt);
    return P;
  }

  // Publica un libro mayor como 1 asiento PEN + 1 asiento por moneda extranjera (+ ajustes solo-soles).
  async comoAsiento(d, P0 = null, pre = '') {
    const P = P0 || this.asientoDe(d);
    let sh = P.reduce((t, x) => t + x.h, 0);
    if (!P0 && sh !== 0 && d.cur !== QE_HOME && (d.rt === 'Payment' || d.rt === 'Check' || d.rt === 'RefundPayment' || d.rt === 'Deposit')) {
      // Magaya descarga CxC/CxP al TC de la factura y el banco al TC del pago: la diferencia la
      // lleva Magaya a su cuenta de sistema "Exchange Gains and Losses" (diferencia de cambio realizada).
      const fd = P.filter((x) => this.curCuenta(x.num) !== QE_HOME).reduce((t, x) => t + (x.f || 0), 0);
      P.push({ num: QE_DIFCAMBIO, h: -sh, f: -sh, ent: null, desc: 'Diferencia de cambio realizada (Magaya)' });
      if (fd) this.log(`aviso ${d.rt} ${d.number}: dólares no cuadran (${fd})`);
      sh = 0;
    }
    // carga21: Magaya guarda algunos documentos descuadrados por 1-2 centavos (ej. cheque 750 2024-03-30):
    // el centavo va a la cuenta puente (no toca ingresos, gastos, CxC ni CxP).
    if (sh !== 0 && Math.abs(sh) <= 2) { P.push({ num: QE_PUENTE_NUM, h: -sh, f: -sh, ent: null, desc: 'Centavo descuadrado en Magaya' }); sh = 0; }
    if (sh !== 0) throw new QeError('asiento_descuadrado', `debe-haber = ${sh} centavos`);
    for (const x of P) {
      if (!x.num) throw new QeError('linea_sin_cuenta', x.desc);
      x.cta = this.cuenta(x.num); x.cur = x.cta.cur;
      if (x.cur !== QE_HOME && x.cur !== d.cur && d.cur !== QE_HOME) throw new QeError('moneda_cruzada', `cuenta ${x.num} en ${x.cur} y documento en ${d.cur}`);
      if (x.cur === QE_HOME) x.f = x.h;
    }
    const puente = this.cuenta(QE_PUENTE_NUM);
    const pen = P.filter((x) => x.cur === QE_HOME).map((x) => ({ ...x }));
    const porMon = new Map();
    for (const x of P.filter((x) => x.cur !== QE_HOME)) { if (!porMon.has(x.cur)) porMon.set(x.cur, []); porMon.get(x.cur).push(x); }
    const ids = [];
    let n = 0;
    const lineaJE = async (x, monto, cur) => {
      const det = { PostingType: monto > 0 ? 'Debit' : 'Credit', AccountRef: { value: x.cta ? x.cta.Id : puente.Id } };
      if (x.cta && (x.cta.type === 'Accounts Receivable' || x.cta.type === 'Accounts Payable')) {
        const rol = x.cta.type === 'Accounts Receivable' ? 'customer' : 'vendor';
        const ent = x.ent || d.entity;
        if (!ent) throw new QeError('cxc_cxp_sin_entidad', `línea en ${x.num} sin cliente/proveedor`);
        det.Entity = { Type: rol === 'customer' ? 'Customer' : 'Vendor', EntityRef: { value: await this.entidad(ent, rol, cur) } };
      }
      return { DetailType: 'JournalEntryLineDetail', Amount: __qe_m(Math.abs(monto)), Description: __qe_limpio(x.desc, 4000) || undefined, JournalEntryLineDetail: det };
    };
    const crear = async (rol, cur, R, lineas) => {
      if (!lineas.length) return;
      // Un documento Magaya puede ser varios asientos QBO: cada parte queda guardada al crearse (si la corrida se corta,
      // al reintentar no se duplica). Número: el 1º lleva el de Magaya; los demás, número-2, número-3...
      rol = pre + rol;
      const kp = `parte|${d.guid}|${rol}`;
      const ya = await this.estado.get(kp);
      if (ya) { ids.push(ya.id); return; }
      const p = { TxnDate: d.date, PrivateNote: __qe_nota(d, rol), Line: lineas };
      const num = d.number ? (pre ? __qe_docnum(`${d.number}-${pre}${ids.length + 1}`) : ids.length ? __qe_docnum(`${d.number}-${ids.length + 1}`) : __qe_docnum(d.number)) : null;
      if (num) {
        // Números repetidos en Magaya (p. ej. cheques de distintos bancos con el mismo número): se prueba el número,
        // luego número-<rol> y al final número-<guid>. Si una parte creada antes y no guardada lleva nuestra marca
        // (MAGAYA-PE:<guid>#<rol>), se reutiliza.
        const cands = [num, __qe_docnum(`${d.number}-${rol || 'S'}`), __qe_docnum(`${String(d.number).slice(0, 12)}-${d.guid.replace(/-/g, '').slice(0, 8)}`), __qe_docnum(`${String(d.number).slice(0, 6)}-${d.guid.replace(/-/g, '').slice(0, 8)}-${rol || 'S'}`), __qe_docnum(`${d.guid.replace(/-/g, '').slice(0, 14)}-${rol || 'S'}`)];
        p.DocNumber = cands[cands.length - 1];
        for (const c of cands) {
          const ex = (await this.qbo.query(`select Id, PrivateNote from JournalEntry where DocNumber = '${c.replace(/'/g, "\\'")}'`))
            .filter((x) => !(this.borrados && this.borrados.has(String(x.Id)))); // carga11: QBO sigue devolviendo un rato los asientos recién borrados
          const hit = ex.find((x) => String(x.PrivateNote || '').startsWith(QE_MARCA + d.guid + (rol ? '#' + rol : '') + ' '));
          if (hit) { await this.estado.put(kp, { id: hit.Id }); ids.push(hit.Id); return; }
          if (!ex.length) { p.DocNumber = c; break; }
        }
      }
      if (cur !== QE_HOME) { p.CurrencyRef = { value: cur }; p.ExchangeRate = R; }
      const r = await this.qbo.create('JournalEntry', p, pre ? __qe_reqId('doc', __qe_v(d), rol, p.DocNumber || '', this.corrida) : __qe_reqId('doc', __qe_v(d), rol, p.DocNumber || ''));
      // carga12: los RC llevan la corrida en el requestid; con el mismo requestid QBO devuelve el asiento ya creado aunque se haya borrado
      if (this.borrados.has(String(r.Id))) throw new QeError('rc_id_borrado', `QBO devolvió el asiento borrado ${r.Id}`);
      await this.estado.put(kp, { id: r.Id });
      ids.push(r.Id);
    };
    for (const [cur, xs] of porMon) {
      // líneas con dólares; las que tienen soles sin dólares van por ajuste aparte
      const conF = xs.filter((x) => x.f), soloH = xs.filter((x) => !x.f && x.h);
      if (conF.length) {
        const sf = conF.reduce((t, x) => t + x.f, 0), shh = conF.reduce((t, x) => t + x.h, 0);
        const pairs = conF.map((x) => ({ f: x.f, h: x.h }));
        if (sf || shh) pairs.push({ f: -sf, h: -shh, puente: true });
        const hint = d.mrate && d.mrate !== 1 ? 1 / d.mrate : null;
        const pl = qePlan(pairs.map((p) => ({ f: p.f, h: p.h })), hint);
        if (pl) {
          const L = [];
          for (let i = 0; i < pairs.length; i++) {
            const x = pairs[i].puente ? { num: QE_PUENTE_NUM, cta: null, desc: 'Puente TC Magaya' } : conF[i];
            for (const pf of pl.partes[i]) if (pf) L.push(await lineaJE(x, pf, cur));
          }
          await crear(`${cur}${n++}`, cur, pl.R, L);
        } else {
          // varias tasas en un mismo documento: un asiento por línea (cada uno con su puente)
          for (const x of conF) {
            let p1 = x.h ? qePlan([{ f: x.f, h: x.h }, { f: -x.f, h: -x.h }], x.h / x.f) : null;
            let delta = 0;
            if (!p1) {
              // carga17: dólares sin soles (h=0) van a tasa ~0; si no hay tasa exacta, tasa aproximada + ajuste solo en soles
              const R = x.h ? Number((Math.abs(x.h) / Math.abs(x.f)).toFixed(7)) : 0.0000001;
              p1 = { R, partes: [[x.f], [-x.f]] };
              delta = x.h - Math.sign(x.f) * Math.round(Math.abs(x.f) * R + 1e-9);
            }
            const L = [];
            for (const pf of p1.partes[0]) if (pf) L.push(await lineaJE(x, pf, cur));
            for (const pf of p1.partes[1]) if (pf) L.push(await lineaJE({ num: QE_PUENTE_NUM, cta: null, desc: 'Puente TC Magaya' }, pf, cur));
            await crear(`${cur}${n++}`, cur, p1.R, L);
            if (delta) {
              const sg = Math.sign(delta);
              await crear(`${cur}${n++}a`, cur, Math.abs(delta), [await lineaJE(x, sg, cur), await lineaJE({ num: QE_PUENTE_NUM, desc: 'Puente TC Magaya' }, -sg, cur)]);
              await crear(`${cur}${n++}b`, cur, 0.0000001, [await lineaJE(x, -sg, cur), await lineaJE({ num: QE_PUENTE_NUM, desc: 'Puente TC Magaya' }, sg, cur)]);
            }
          }
        }
        if (sf || shh) pen.push({ num: QE_PUENTE_NUM, cta: puente, h: shh, f: shh, desc: 'Puente TC Magaya' });
      }
      for (const x of soloH) {
        // ajuste solo en soles sobre una cuenta en dólares: +0.01 USD a tasa h/0.01 y -0.01 USD a tasa ~0
        const R1 = Math.abs(x.h); // h en centavos / 1 centavo
        const s = Math.sign(x.h);
        await crear(`${cur}${n++}a`, cur, R1, [await lineaJE(x, s, cur), await lineaJE({ num: QE_PUENTE_NUM, desc: 'Puente TC Magaya' }, -s, cur)]);
        await crear(`${cur}${n++}b`, cur, 0.0000001, [await lineaJE(x, -s, cur), await lineaJE({ num: QE_PUENTE_NUM, desc: 'Puente TC Magaya' }, s, cur)]);
        pen.push({ num: QE_PUENTE_NUM, cta: puente, h: x.h, f: x.h, desc: 'Puente TC Magaya (ajuste solo soles)' });
      }
    }
    // asiento en soles (cuentas PEN + contrapartida de la puente); se juntan líneas de la puente
    const L = [];
    let puenteNeto = 0;
    for (const x of pen) {
      if (x.num === QE_PUENTE_NUM) { puenteNeto += x.h; continue; }
      if (x.h) L.push(await lineaJE(x, x.h, QE_HOME));
    }
    if (puenteNeto) L.push(await lineaJE({ num: QE_PUENTE_NUM, cta: puente, desc: 'Puente TC Magaya' }, puenteNeto, QE_HOME));
    await crear('', QE_HOME, null, L);
    if (!ids.length) {
      // carga19: cobro/cheque/asiento con todo en 0: no mueve saldos (igual que una factura en 0)
      if (!P0) { await this.guardar(d, 'Vacio', null, { R: null }); return 'vacio'; }
      throw new QeError('sin_lineas', 'documento sin montos');
    }
    if (P0) return ids;
    await this.guardar(d, 'JournalEntry', ids[ids.length - 1], { ids, asiento: true });
    return 'creado';
  }
}

export function qeOrdenar(rows) {
  const pri = (r) => { const m = /<(\w+) GUID/.exec(r.xml.slice(0, 200)); return QE_ORDEN[m ? m[1] : ''] || 9; };
  return rows.map((r) => ({ r, p: pri(r), f: (/<CreatedOn>([^<]{10})/.exec(r.xml) || [])[1] || r.range_day }))
    .sort((a, b) => (a.f < b.f ? -1 : a.f > b.f ? 1 : a.p - b.p)).map((x) => x.r);
}
