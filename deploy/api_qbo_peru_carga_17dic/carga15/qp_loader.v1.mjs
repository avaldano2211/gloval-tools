// ============================================================================================
// QBO PERÚ — cargador (lógica). Recibe filas crudas de Magaya Perú, crea en QBO lo que falta.
// Dependencias inyectadas: qbo {query(sql), create(tipo, payload, reqId), get(tipo,id)} y
// estado {get(k), put(k, valor)} (mapa persistente GUID Magaya -> Id QBO).
// ============================================================================================
import { qpParse, qpPlan, qpPartir, qpRate, qpClasificar, QP_ORDEN } from './qp_core.mjs';
import { createHash as __qpHash } from 'crypto';

const QP_HOME = 'PEN';
export const QP_PUENTE_NUM = '9999901'; // cuenta puente (PEN) para asientos con cuentas en dólares
const QP_MARCA = 'MAGAYA-PE:';

const __m = (c) => Number((c / 100).toFixed(2));
const __limpio = (s, n) => String(s || '').replace(/[:\t\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
function __docnum(n) {
  n = String(n || '').trim();
  if (n.length <= 21) return n;
  return n.slice(0, 13) + '~' + __qpHash('sha1').update(n).digest('hex').slice(0, 7);
}
function __nota(d, rol, extra = []) {
  return [QP_MARCA + d.guid + (rol ? '#' + rol : ''), `${d.rt} NUM:${d.number}`, d.memo, ...extra].filter(Boolean).join(' | ').slice(0, 4000);
}
function __reqId(...p) { return __qpHash('sha1').update('qbo-pe|' + p.join('|')).digest('hex').slice(0, 36); }

export class QpError extends Error { constructor(code, msg) { super(code + ': ' + msg); this.code = code; } }
export class QpEspera extends QpError {} // depende de algo aún no cargado

export class QpCargador {
  constructor({ qbo, estado, log = () => {}, dry = false }) {
    this.qbo = qbo; this.estado = estado; this.log = log; this.dry = dry;
    this.cuentas = null; // AcctNum -> {Id, AccountType, cur, Name}
    this.nombres = null; // nombres de entidades ya usados (minúsculas)
    this.res = { creados: 0, ya: 0, errores: 0, esperas: 0, porTipo: {}, errs: [] };
  }

  // ---------------------------------------------------------------- catálogos
  async cargarCatalogos() {
    const cs = await this.qbo.query("select * from Account where Active in (true,false)");
    this.cuentas = new Map();
    for (const a of cs) {
      if (!a.AcctNum) continue;
      const prev = this.cuentas.get(a.AcctNum);
      if (prev && prev.Active !== false && a.Active === false) continue;
      this.cuentas.set(a.AcctNum, { Id: a.Id, type: a.AccountType, sub: a.AccountSubType, cur: a.CurrencyRef?.value || QP_HOME, Name: a.Name, Active: a.Active });
    }
    this.nombres = new Set();
    for (const t of ['Customer', 'Vendor', 'Employee']) {
      for (const e of await this.qbo.query(`select Id, DisplayName from ${t}`)) this.nombres.add(String(e.DisplayName).toLowerCase());
    }
  }
  cuenta(num) {
    const a = num && this.cuentas.get(String(num));
    if (!a) throw new QpError('cuenta_no_existe', `cuenta Magaya ${num} no está en QBO Perú (columna Número)`);
    if (a.Active === false) throw new QpError('cuenta_inactiva', `cuenta ${num} ${a.Name} está inactiva en QBO`);
    return a;
  }
  esAR(num) { return this.cuentas.get(String(num))?.type === 'Accounts Receivable'; }
  esAP(num) { return this.cuentas.get(String(num))?.type === 'Accounts Payable'; }
  curCuenta(num) { return this.cuentas.get(String(num))?.cur || QP_HOME; }

  // ---------------------------------------------------------------- entidades e items
  async entidad(ent, rol, cur) {
    if (!ent) throw new QpError('sin_entidad', 'documento sin cliente/proveedor');
    const k = `ent|${ent.guid}|${rol}|${cur}`;
    const hit = await this.estado.get(k);
    if (hit) return hit.id;
    let base = __limpio(ent.name, 80) || ent.guid.slice(0, 8);
    const cands = [base, `${base} (${rol === 'vendor' ? 'V' : 'C'})`, `${base} (${cur})`, `${base} (${rol === 'vendor' ? 'V' : 'C'} ${cur})`,
      `${base} [${ent.guid.replace('NAME:', '').slice(0, 8)}]`, `${base} [${ent.guid.replace('NAME:', '').slice(0, 8)} ${rol[0]} ${cur}]`];
    const nombre = cands.find((c) => !this.nombres.has(c.toLowerCase()));
    const p = { DisplayName: nombre, CompanyName: __limpio(ent.name, 100) };
    if (rol === 'customer') p.Notes = `${QP_MARCA}${ent.guid} tipo=${ent.type}`.slice(0, 2000);
    else p.PrintOnCheckName = __limpio(ent.name, 100);
    if (cur !== QP_HOME) p.CurrencyRef = { value: cur };
    const tipo = rol === 'customer' ? 'Customer' : 'Vendor';
    const r = await this.qbo.create(tipo, p, __reqId(k));
    this.nombres.add(nombre.toLowerCase());
    await this.estado.put(k, { t: tipo, id: r.Id });
    this.res.porTipo[tipo] = (this.res.porTipo[tipo] || 0) + 1;
    return r.Id;
  }
  async item(code, num, desc) {
    const k = `item|${code}|${num}`;
    const hit = await this.estado.get(k);
    if (hit) return hit.id;
    const a = this.cuenta(num);
    const nombre = __limpio(`${code || 'CARGO'} ${num}`, 100);
    const p = { Name: nombre, Type: 'Service', Description: __limpio(desc || code, 4000), IncomeAccountRef: { value: a.Id }, Taxable: false };
    const r = await this.qbo.create('Item', p, __reqId(k));
    await this.estado.put(k, { t: 'Item', id: r.Id });
    return r.Id;
  }
  async enlazado(app, permitidos) {
    const hit = await this.estado.get(`doc|${app.guid}|`);
    if (!hit) throw new QpEspera('enlace_pendiente', `aplica ${app.type} ${app.number} (${app.guid}) que aún no está en QBO`);
    if (!permitidos.includes(hit.t)) throw new QpError('enlace_tipo', `aplica ${hit.t} ${app.number}; permitido ${permitidos}`);
    return hit;
  }

  // ---------------------------------------------------------------- utilidades de moneda
  // Encabezado: moneda y tasa. pairs = [{f,h}] de las líneas que QBO convertirá con la tasa.
  plan(d, pairs) {
    if (d.cur === QP_HOME) return { R: null, partes: pairs.map((p) => [p.h]) };
    const p = qpPlan(pairs, d.mrate ? 1 / d.mrate : null);
    if (!p) throw new QpError('tasa_imposible', `no hay tasa que reproduzca los soles de Magaya (${JSON.stringify(pairs).slice(0, 300)})`);
    return p;
  }
  cab(d, R, rol, numField = 'DocNumber') {
    const h = { TxnDate: d.date, PrivateNote: __nota(d, rol) };
    if (numField && d.number) h[numField] = __docnum(d.number);
    if (d.cur !== QP_HOME) { h.CurrencyRef = { value: d.cur }; h.ExchangeRate = R; }
    return h;
  }

  // ---------------------------------------------------------------- un documento
  async procesar(row) {
    let d;
    try { d = qpParse(row); } catch (e) { return this.err(row.guid, row.tx_type, 'xml_invalido', String(e.message || e)); }
    const k = `doc|${d.guid}|`;
    if (await this.estado.get(k)) { this.res.ya++; return 'ya'; }
    if (d.void) return this.err(d.guid, d.rt, 'anulado', 'anulado en Magaya (no se carga)', d);
    try {
      const r = await this.construirYCrear(d);
      this.res.creados++;
      return r;
    } catch (e) {
      if (e instanceof QpEspera) { this.res.esperas++; return 'espera'; }
      return this.err(d.guid, d.rt, e.code || 'error', String(e.message || e), d);
    }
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
    const c = qpClasificar(d);
    if (['Invoice', 'CreditMemo'].includes(c)) return this.venta(d, c);
    if (['Bill', 'VendorCredit'].includes(c)) return this.compra(d, c);
    if (c === 'Payment') return (await this.pagoSimple(d)) || this.comoAsiento(d);
    if (c === 'Check') return (await this.chequeSimple(d)) || this.comoAsiento(d);
    if (c === 'Deposit' || c === 'Refund' || c === 'JournalEntry') return this.comoAsiento(d);
    throw new QpError('tipo_no_soportado', d.rt);
  }

  // Líneas "naturales" de una factura/bill: cargos + IGV. Signo: positivo suma al total.
  lineasDoc(d, flip) {
    const out = [];
    const s = flip ? -1 : 1;
    for (const l of d.lines) {
      if (!l.acct?.num) throw new QpError('linea_sin_cuenta', l.desc || l.code);
      out.push({ num: l.acct.num, h: s * l.h, f: s * (l.f ?? l.h), desc: l.desc || l.itemDesc || l.code, code: l.code, itemDesc: l.itemDesc });
      if (l.taxH) {
        if (!l.taxAcct?.num) throw new QpError('igv_sin_cuenta', `IGV sin cuenta en ${l.code}`);
        out.push({ num: l.taxAcct.num, h: s * l.taxH, f: s * (l.taxF ?? l.taxH), desc: `IGV ${l.desc || l.itemDesc || l.code}`.trim(), code: 'IGV', itemDesc: 'IGV' });
      }
    }
    const sh = out.reduce((t, x) => t + x.h, 0), sf = out.reduce((t, x) => t + x.f, 0);
    if (sh !== s * d.th) throw new QpError('no_cuadra', `líneas ${sh} != total ${s * d.th} (soles, centavos)`);
    if (d.cur !== QP_HOME && sf !== s * d.tf) throw new QpError('no_cuadra_usd', `líneas ${sf} != total ${s * d.tf} (dólares, centavos)`);
    return out;
  }

  async venta(d, tipo) {
    const flip = (d.rt === 'Invoice' && tipo === 'CreditMemo') || (d.rt === 'CreditMemo' && tipo === 'Invoice');
    const ls = this.lineasDoc(d, flip);
    const { R, partes } = this.plan(d, ls.map((l) => ({ f: l.f, h: l.h })));
    const Line = [];
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i];
      const itemId = await this.item(l.code, l.num, l.itemDesc || l.desc);
      for (const p of partes[i]) {
        if (!p) continue;
        Line.push({ DetailType: 'SalesItemLineDetail', Amount: __m(p), Description: __limpio(l.desc, 4000) || undefined,
          SalesItemLineDetail: { ItemRef: { value: itemId }, Qty: 1, UnitPrice: __m(p) } });
      }
    }
    const p = this.cab(d, R, '');
    p.CustomerRef = { value: await this.entidad(d.entity, 'customer', d.cur) };
    p.Line = Line;
    if (d.due && tipo === 'Invoice') p.DueDate = d.due;
    if (d.hdr?.num && this.esAR(d.hdr.num)) p.ARAccountRef = { value: this.cuenta(d.hdr.num).Id };
    const r = await this.qbo.create(tipo, p, __reqId('doc', d.guid));
    await this.guardar(d, tipo, r.Id, { R, f: flip ? -d.tf : d.tf, h: flip ? -d.th : d.th });
    return 'creado';
  }

  async compra(d, tipo) {
    const flip = ((d.rt === 'Bill') && tipo === 'VendorCredit') || (d.rt !== 'Bill' && tipo === 'Bill');
    const ls = this.lineasDoc(d, flip);
    const { R, partes } = this.plan(d, ls.map((l) => ({ f: l.f, h: l.h })));
    const Line = [];
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i];
      const a = this.cuenta(l.num);
      for (const p of partes[i]) {
        if (!p) continue;
        Line.push({ DetailType: 'AccountBasedExpenseLineDetail', Amount: __m(p), Description: __limpio(l.desc, 4000) || undefined,
          AccountBasedExpenseLineDetail: { AccountRef: { value: a.Id }, BillableStatus: 'NotBillable' } });
      }
    }
    const p = this.cab(d, R, '');
    p.VendorRef = { value: await this.entidad(d.entity, 'vendor', d.cur) };
    p.Line = Line;
    if (d.due && tipo === 'Bill') p.DueDate = d.due;
    if (d.hdr?.num && this.esAP(d.hdr.num)) p.APAccountRef = { value: this.cuenta(d.hdr.num).Id };
    const r = await this.qbo.create(tipo, p, __reqId('doc', d.guid));
    await this.guardar(d, tipo, r.Id, { R, f: flip ? -d.tf : d.tf, h: flip ? -d.th : d.th });
    return 'creado';
  }

  // Cobro simple: solo facturas/notas de crédito aplicadas, sin líneas, total > 0, misma moneda.
  async pagoSimple(d) {
    if (d.lines.some((l) => l.h || l.f) || !(d.tf > 0) || !(d.th > 0)) return null;
    if (!d.apps.length || d.apps.some((a) => !['Invoice', 'CreditMemo'].includes(a.type))) return null;
    if (!d.hdr?.num || !this.esAR(d.hdr.num)) return null;
    const Line = []; let net = 0;
    for (const a of d.apps) {
      const hit = await this.enlazado(a, ['Invoice', 'CreditMemo']);
      const f = Math.abs(a.f ?? a.h);
      net += hit.t === 'CreditMemo' ? -f : f;
      if (f) Line.push({ Amount: __m(f), LinkedTxn: [{ TxnId: hit.id, TxnType: hit.t }] });
    }
    if (net > d.tf) return null;
    const R = d.cur === QP_HOME ? null : qpRate([{ f: d.tf, h: d.th }], 1 / d.mrate);
    if (d.cur !== QP_HOME && !R) return null;
    const p = this.cab(d, R, '', 'PaymentRefNum');
    p.CustomerRef = { value: await this.entidad(d.entity, 'customer', d.cur) };
    p.TotalAmt = __m(d.tf);
    p.Line = Line;
    p.ARAccountRef = { value: this.cuenta(d.hdr.num).Id };
    if (d.bank?.num) p.DepositToAccountRef = { value: this.cuenta(d.bank.num).Id };
    const r = await this.qbo.create('Payment', p, __reqId('doc', d.guid));
    await this.guardar(d, 'Payment', r.Id, { R });
    return 'creado';
  }

  // Cheque simple: o solo bills aplicados (BillPayment) o solo líneas positivas (Purchase).
  async chequeSimple(d) {
    if (!d.bank?.num) return null;
    const conLineas = d.lines.some((l) => l.h || l.f);
    if (d.apps.length && !conLineas && d.tf > 0 && d.th > 0 && d.hdr?.num && this.esAP(d.hdr.num)
        && d.apps.every((a) => ['Bill', 'BillCredit', 'CreditBill', 'VendorCredit'].includes(a.type))) {
      const Line = []; let net = 0;
      for (const a of d.apps) {
        const hit = await this.enlazado(a, ['Bill', 'VendorCredit']);
        const f = Math.abs(a.f ?? a.h);
        net += hit.t === 'VendorCredit' ? -f : f;
        if (f) Line.push({ Amount: __m(f), LinkedTxn: [{ TxnId: hit.id, TxnType: hit.t }] });
      }
      if (net !== d.tf) return null;
      const R = d.cur === QP_HOME ? null : qpRate([{ f: d.tf, h: d.th }], 1 / d.mrate);
      if (d.cur !== QP_HOME && !R) return null;
      const banco = this.cuenta(d.bank.num);
      if (banco.type !== 'Bank') return null;
      const p = this.cab(d, R, '');
      p.VendorRef = { value: await this.entidad(d.entity, 'vendor', d.cur) };
      p.PayType = 'Check';
      p.CheckPayment = { BankAccountRef: { value: banco.Id }, PrintStatus: 'NotSet' };
      p.TotalAmt = __m(d.tf);
      p.Line = Line;
      p.APAccountRef = { value: this.cuenta(d.hdr.num).Id };
      const r = await this.qbo.create('BillPayment', p, __reqId('doc', d.guid));
      await this.guardar(d, 'BillPayment', r.Id, { R });
      return 'creado';
    }
    if (!d.apps.length && conLineas && d.th > 0 && d.lines.every((l) => l.h > 0 && !l.taxH)
        && d.lines.every((l) => !this.esAR(l.acct?.num) && !this.esAP(l.acct?.num))) {
      const banco = this.cuenta(d.bank.num);
      if (banco.type !== 'Bank') return null;
      const ls = d.lines.map((l) => ({ num: l.acct.num, h: l.h, f: l.f ?? l.h, desc: l.desc }));
      if (ls.reduce((t, x) => t + x.h, 0) !== d.th) return null;
      const pl = d.cur === QP_HOME ? { R: null, partes: ls.map((l) => [l.h]) } : qpPlan(ls.map((l) => ({ f: l.f, h: l.h })), 1 / d.mrate);
      if (!pl) return null;
      const Line = [];
      ls.forEach((l, i) => { for (const p of pl.partes[i]) if (p) Line.push({ DetailType: 'AccountBasedExpenseLineDetail', Amount: __m(p), Description: __limpio(l.desc, 4000) || undefined,
        AccountBasedExpenseLineDetail: { AccountRef: { value: this.cuenta(l.num).Id }, BillableStatus: 'NotBillable' } }); });
      const p = this.cab(d, pl.R, '');
      p.AccountRef = { value: banco.Id };
      p.PaymentType = 'Check';
      if (d.entity) p.EntityRef = { value: await this.entidad(d.entity, 'vendor', d.cur), type: 'Vendor' };
      p.Line = Line;
      const r = await this.qbo.create('Purchase', p, __reqId('doc', d.guid));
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
        if (!l.acct?.num) throw new QpError('linea_sin_cuenta', l.desc);
        const ac = this.curCuenta(l.acct.num);
        let f = l.h;
        if (ac !== QP_HOME) f = Math.round(l.h * (l.rate || 1)); // Magaya: soles x (USD por sol)
        add(l.acct.num, l.h, f, l.entity || ((this.esAR(l.acct.num) || this.esAP(l.acct.num)) ? d.entity : null), l.desc);
      }
      return P;
    }
    const banco = d.bank?.num || null;
    const gl = d.hdr?.num || null;
    const fdoc = (h, f) => (curDoc === QP_HOME ? h : f);
    if (d.rt === 'Payment' || d.rt === 'RefundPayment') {
      // Cobro: banco (debe) = total; CxC (haber) = aplicaciones; líneas al haber de su cuenta.
      const s = d.rt === 'RefundPayment' && gl && this.esAP(gl) ? 1 : (d.rt === 'RefundPayment' ? -1 : 1);
      if (!banco) throw new QpError('pago_sin_banco', 'cobro sin cuenta de banco (fondos no depositados)');
      add(banco, s * d.th, s * fdoc(d.th, d.tf), null, 'Banco');
      for (const a of d.apps) add(gl, -s * a.h, -s * fdoc(a.h, a.f), d.entity, `Aplica ${a.type} ${a.number}`);
      for (const l of d.lines) add(l.acct?.num, -s * l.h, -s * fdoc(l.h, fx(l)), l.entity || ((this.esAR(l.acct?.num) || this.esAP(l.acct?.num)) ? d.entity : null), l.desc);
      if (d.credH) add(gl, -s * d.credH, -s * fdoc(d.credH, d.credF), d.entity, 'Crédito no aplicado');
    } else if (d.rt === 'Check') {
      if (!banco) throw new QpError('cheque_sin_banco', 'cheque sin cuenta de banco');
      add(banco, -d.th, -fdoc(d.th, d.tf), null, 'Banco');
      for (const a of d.apps) add(gl, a.h, fdoc(a.h, a.f), d.entity, `Paga ${a.type} ${a.number}`);
      for (const l of d.lines) {
        add(l.acct?.num, l.h, fdoc(l.h, fx(l)), l.entity || ((this.esAR(l.acct?.num) || this.esAP(l.acct?.num)) ? d.entity : null), l.desc);
        if (l.taxH) add(l.taxAcct?.num, l.taxH, fdoc(l.taxH, l.taxF), null, 'IGV');
      }
    } else if (d.rt === 'Deposit') {
      if (!banco && !d.hdr) throw new QpError('deposito_sin_banco', 'depósito sin banco');
      const b = banco || gl;
      add(b, d.th, fdoc(d.th, d.tf), null, 'Banco');
      for (const a of d.apps) {
        // el cobro depositado estaba en fondos no depositados: se toma la cuenta del cobro original
        throw new QpEspera('deposito_con_cobros', 'depósito de cobros (fondos no depositados) aún no soportado');
      }
      for (const l of d.lines) add(l.acct?.num, -l.h, -fdoc(l.h, fx(l)), l.entity, l.desc);
    } else throw new QpError('tipo_no_soportado', d.rt);
    return P;
  }

  // Publica un libro mayor como 1 asiento PEN + 1 asiento por moneda extranjera (+ ajustes solo-soles).
  async comoAsiento(d) {
    const P = this.asientoDe(d);
    const sh = P.reduce((t, x) => t + x.h, 0);
    if (sh !== 0) throw new QpError('asiento_descuadrado', `debe-haber = ${sh} centavos`);
    for (const x of P) {
      if (!x.num) throw new QpError('linea_sin_cuenta', x.desc);
      x.cta = this.cuenta(x.num); x.cur = x.cta.cur;
      if (x.cur !== QP_HOME && x.cur !== d.cur && d.cur !== QP_HOME) throw new QpError('moneda_cruzada', `cuenta ${x.num} en ${x.cur} y documento en ${d.cur}`);
      if (x.cur === QP_HOME) x.f = x.h;
    }
    const puente = this.cuenta(QP_PUENTE_NUM);
    const pen = P.filter((x) => x.cur === QP_HOME).map((x) => ({ ...x }));
    const porMon = new Map();
    for (const x of P.filter((x) => x.cur !== QP_HOME)) { if (!porMon.has(x.cur)) porMon.set(x.cur, []); porMon.get(x.cur).push(x); }
    const ids = [];
    let n = 0;
    const lineaJE = async (x, monto, cur) => {
      const det = { PostingType: monto > 0 ? 'Debit' : 'Credit', AccountRef: { value: x.cta ? x.cta.Id : puente.Id } };
      if (x.cta && (x.cta.type === 'Accounts Receivable' || x.cta.type === 'Accounts Payable')) {
        const rol = x.cta.type === 'Accounts Receivable' ? 'customer' : 'vendor';
        const ent = x.ent || d.entity;
        if (!ent) throw new QpError('cxc_cxp_sin_entidad', `línea en ${x.num} sin cliente/proveedor`);
        det.Entity = { Type: rol === 'customer' ? 'Customer' : 'Vendor', EntityRef: { value: await this.entidad(ent, rol, cur) } };
      }
      return { DetailType: 'JournalEntryLineDetail', Amount: __m(Math.abs(monto)), Description: __limpio(x.desc, 4000) || undefined, JournalEntryLineDetail: det };
    };
    const crear = async (rol, cur, R, lineas) => {
      if (!lineas.length) return;
      const p = { TxnDate: d.date, PrivateNote: __nota(d, rol), Line: lineas };
      if (d.number) p.DocNumber = __docnum(d.number);
      if (cur !== QP_HOME) { p.CurrencyRef = { value: cur }; p.ExchangeRate = R; }
      const r = await this.qbo.create('JournalEntry', p, __reqId('doc', d.guid, rol));
      ids.push(r.Id);
    };
    for (const [cur, xs] of porMon) {
      // líneas con dólares; las que tienen soles sin dólares van por ajuste aparte
      const conF = xs.filter((x) => x.f), soloH = xs.filter((x) => !x.f && x.h);
      if (conF.length) {
        const sf = conF.reduce((t, x) => t + x.f, 0), shh = conF.reduce((t, x) => t + x.h, 0);
        const pairs = conF.map((x) => ({ f: x.f, h: x.h }));
        if (sf || shh) pairs.push({ f: -sf, h: -shh, puente: true });
        const pl = qpPlan(pairs.map((p) => ({ f: p.f, h: p.h })), d.mrate && d.mrate !== 1 ? 1 / d.mrate : null);
        if (!pl) throw new QpError('tasa_imposible', `asiento ${cur}: ${JSON.stringify(pairs).slice(0, 300)}`);
        const L = [];
        for (let i = 0; i < pairs.length; i++) {
          const x = pairs[i].puente ? { num: QP_PUENTE_NUM, cta: null, desc: 'Puente TC Magaya' } : conF[i];
          for (const pf of pl.partes[i]) if (pf) L.push(await lineaJE(x, pf, cur));
        }
        // si la puente quedó en cero (todo en dólares) no hace falta contrapartida en soles
        await crear(`${cur}${n++}`, cur, pl.R, L);
        if (sf || shh) pen.push({ num: QP_PUENTE_NUM, cta: puente, h: shh, f: shh, desc: 'Puente TC Magaya' });
      }
      for (const x of soloH) {
        // ajuste solo en soles sobre una cuenta en dólares: +0.01 USD a tasa h/0.01 y -0.01 USD a tasa ~0
        const R1 = Math.abs(x.h); // h en centavos / 1 centavo
        const s = Math.sign(x.h);
        await crear(`${cur}${n++}a`, cur, R1, [await lineaJE(x, s, cur), await lineaJE({ num: QP_PUENTE_NUM, desc: 'Puente TC Magaya' }, -s, cur)]);
        await crear(`${cur}${n++}b`, cur, 0.0000001, [await lineaJE(x, -s, cur), await lineaJE({ num: QP_PUENTE_NUM, desc: 'Puente TC Magaya' }, s, cur)]);
        pen.push({ num: QP_PUENTE_NUM, cta: puente, h: x.h, f: x.h, desc: 'Puente TC Magaya (ajuste solo soles)' });
      }
    }
    // asiento en soles (cuentas PEN + contrapartida de la puente); se juntan líneas de la puente
    const L = [];
    let puenteNeto = 0;
    for (const x of pen) {
      if (x.num === QP_PUENTE_NUM) { puenteNeto += x.h; continue; }
      if (x.h) L.push(await lineaJE(x, x.h, QP_HOME));
    }
    if (puenteNeto) L.push(await lineaJE({ num: QP_PUENTE_NUM, cta: puente, desc: 'Puente TC Magaya' }, puenteNeto, QP_HOME));
    await crear('', QP_HOME, null, L);
    if (!ids.length) throw new QpError('sin_lineas', 'documento sin montos');
    await this.guardar(d, 'JournalEntry', ids[ids.length - 1], { ids, asiento: true });
    return 'creado';
  }
}

export function qpOrdenar(rows) {
  const pri = (r) => { const m = /<(\w+) GUID/.exec(r.xml.slice(0, 200)); return QP_ORDEN[m ? m[1] : ''] || 9; };
  return rows.map((r) => ({ r, p: pri(r), f: (/<CreatedOn>([^<]{10})/.exec(r.xml) || [])[1] || r.range_day }))
    .sort((a, b) => (a.f < b.f ? -1 : a.f > b.f ? 1 : a.p - b.p)).map((x) => x.r);
}
