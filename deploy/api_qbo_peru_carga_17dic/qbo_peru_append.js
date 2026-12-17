
// ===== QBO-PERU núcleo (parser Magaya Perú + cargador) =====
// ============================================================================================
// QBO PERÚ — núcleo (sin Azure): Magaya Perú (XML) -> payloads QuickBooks Online Perú.
// Hilo "Migrar contabilidad de Perú de Magaya a QuickBooks" (17-dic-2026).
// Moneda base PEN. Documentos en USD: montos en USD y tasa (PEN por USD) elegida para que
// QuickBooks redondee cada línea EXACTAMENTE al monto en soles de Magaya.
// Cuentas por NÚMERO Magaya (= AcctNum de QBO Perú). IGV en líneas aparte a su cuenta.
// Asientos con cuentas en dólares: un asiento USD por línea en dólares contra la cuenta puente
// (QP_PUENTE) + un asiento PEN con el resto; la puente queda en cero.
// ============================================================================================
import { XMLParser as __qpXMLParser } from 'fast-xml-parser';

const __qpParser = new __qpXMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@', parseTagValue: false, parseAttributeValue: false,
  trimValues: true, isArray: (name) => ['Charge', 'AccountItemLine', 'CheckLine', 'DepositLine', 'PaymentLine',
    'JournalEntryLine', 'PaymentItem', 'DepositItem'].includes(name),
});

// ---- dinero en centavos (enteros) para no perder precisión
function __qpC(s) { // "123.456" -> centavos redondeados mitad arriba (lejos de cero)
  if (s === undefined || s === null || s === '') return null;
  if (typeof s === 'object') s = s['#text'];
  if (s === undefined || s === null || s === '') return null;
  const t = String(s).trim();
  const neg = t.startsWith('-');
  const [ent, dec = ''] = (neg ? t.slice(1) : t).split('.');
  const d = (dec + '000').slice(0, 3);
  let c = BigInt(ent || '0') * 100n + BigInt(d.slice(0, 2));
  if (Number(d[2]) >= 5) c += 1n;
  return Number(neg ? -c : c);
}
function __qpTxt(v) { if (v === undefined || v === null) return null; if (typeof v === 'object') v = v['#text']; return v === undefined ? null : String(v); }
function __qpDec(s) { const t = __qpTxt(s); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? n : null; }
const __qpMoney = (c) => Number((c / 100).toFixed(2));

function __qpAcct(a) {
  if (!a || typeof a !== 'object') return null;
  return { num: __qpTxt(a.Number), name: __qpTxt(a.Name), type: __qpTxt(a.Type), cur: a.Currency ? a.Currency['@Code'] || null : null };
}
function __qpEnt(e) {
  if (!e || typeof e !== 'object') return null;
  const g = e['@GUID'] || null, n = __qpTxt(e.Name);
  if (!g && !n) return null;
  return { guid: g || ('NAME:' + String(n).trim().toUpperCase()), name: (n || g).trim(), type: __qpTxt(e.Type) || '' };
}
function __qpDate(s) { const m = /^(\d{4}-\d{2}-\d{2})/.exec(__qpTxt(s) || ''); return m ? m[1] : null; }

// ---- parseo de un documento Magaya Perú
function qpParse(row) {
  const obj = __qpParser.parse(row.xml);
  const rt = Object.keys(obj).find((k) => !k.startsWith('?'));
  const r = obj[rt];
  const cur = (r.Currency && r.Currency['@Code']) || (r.TotalAmount && r.TotalAmount['@Currency']) || 'PEN';
  const doc = {
    guid: r['@GUID'], tx: row.tx_type, rt, number: __qpTxt(r.Number) || '', subtype: __qpTxt(r.Type),
    date: __qpDate(r.CreatedOn) || row.range_day, due: __qpDate(r.DueDate), memo: __qpTxt(r.Notes) || '',
    status: __qpTxt(r.Status) || '', cur, mrate: __qpDec(r.ExchangeRate) || 1,
    th: __qpC(r.TotalAmount), tf: __qpC(r.TotalAmountInCurrency),
    entity: __qpEnt(r.Entity), hdr: __qpAcct(r.Account || r.GLAccount), bank: __qpAcct(r.BankAccount),
    credH: __qpC(r.CreditAmount), credF: __qpC(r.CreditAmountInCurrency),
    lines: [], apps: [], depositGuid: __qpTxt(r.DepositGUID),
  };
  if (doc.tf === null) doc.tf = doc.th;
  if (rt === 'JournalEntry') {
    if (doc.th === null) doc.th = __qpC(r.TotalDebitAmount);
    for (const jl of (r.JournalEntryLines && r.JournalEntryLines.JournalEntryLine) || []) {
      const a = __qpAcct(jl.Account);
      const h = (__qpC(jl.DebitAmount) || 0) - (__qpC(jl.CreditAmount) || 0);
      doc.lines.push({ kind: 'je', acct: a, h, rate: __qpDec(jl.ExchangeRate) || 1, desc: __qpTxt(jl.Description) || '', entity: __qpEnt(jl.Entity) });
    }
  }
  for (const ch of (r.Charges && r.Charges.Charge) || []) {
    const cd = ch.ChargeDefinition || {};
    const td = ch.TaxDefinition || null;
    doc.lines.push({
      kind: 'charge', acct: __qpAcct(cd.AccountDefinition), h: __qpC(ch.Amount), f: __qpC(ch.AmountInCurrency),
      taxH: __qpC(ch.TaxAmount), taxF: __qpC(ch.TaxAmountInCurrency),
      taxAcct: td ? __qpAcct(td.LiabilityAccount || td.AssetAccount) : null, taxCode: td ? __qpTxt(td.Code) : null,
      code: __qpTxt(cd.Code) || '', itemDesc: __qpTxt(cd.Description) || '', desc: __qpTxt(ch.Description) || '',
      lcur: ch.Currency ? ch.Currency['@Code'] : null, isCredit: __qpTxt(ch.IsCredit) === 'true', entity: __qpEnt(ch.Entity),
    });
  }
  const lineas = (tag, sub, amt) => {
    for (const el of (r[tag] && r[tag][sub]) || []) {
      const td = el.TaxDefinition || null;
      doc.lines.push({ kind: tag, acct: __qpAcct(el.Account), h: __qpC(el[amt]), f: __qpC(el[amt + 'InCurrency']),
        taxH: __qpC(el.TaxAmount), taxF: __qpC(el.TaxAmountInCurrency), taxAcct: td ? __qpAcct(td.LiabilityAccount || td.AssetAccount) : null,
        desc: __qpTxt(el.Description) || '', code: '', itemDesc: '', entity: __qpEnt(el.Entity) });
    }
  };
  lineas('AccountItemLines', 'AccountItemLine', 'Amount');
  lineas('CheckLines', 'CheckLine', 'AmountPaid');
  lineas('DepositLines', 'DepositLine', 'DepositAmount');
  lineas('PaymentLines', 'PaymentLine', 'PaymentAmount');
  for (const pi of (r.PaymentItems && r.PaymentItems.PaymentItem) || []) {
    doc.apps.push({ guid: __qpTxt(pi.ItemPaidGUID), type: __qpTxt(pi.Type), number: __qpTxt(pi.Number) || '',
      h: __qpC(pi.AmountPaid), f: __qpC(pi.AmountPaidInCurrency), date: __qpDate(pi.CreatedOn) });
  }
  for (const di of (r.DepositItems && r.DepositItems.DepositItem) || []) {
    doc.apps.push({ guid: __qpTxt(di.PaymentGUID), type: 'Payment', number: __qpTxt(di.Number) || '',
      h: __qpC(di.PaymentAmount), f: __qpC(di.PaymentAmountInCurrency), date: __qpDate(di.CreatedOn) });
  }
  for (const l of doc.lines) if (l.f === null || l.f === undefined) l.f = doc.cur === 'PEN' ? l.h : null;
  for (const a of doc.apps) if (a.f === null || a.f === undefined) a.f = doc.cur === 'PEN' ? a.h : null;
  doc.void = /void/i.test(doc.status);
  return doc;
}

// ---- tasa: PEN por unidad extranjera tal que round(f*R) == h para cada par (centavos)
// Intervalo de R por par: [(h-0.5)/f, (h+0.5)/f) en centavos. Devuelve R con <=10 decimales o null.
function qpRate(pairs, hint) {
  let lo = -Infinity, hi = Infinity;
  const ps = pairs.filter((p) => p.f !== 0 || p.h !== 0);
  for (const { f, h } of ps) {
    if (f === 0) return null; // monto en soles sin dólares: imposible en un documento en dólares
    const a = (Math.abs(h) - 0.5) / Math.abs(f), b = (Math.abs(h) + 0.5) / Math.abs(f);
    if (Math.sign(f) !== Math.sign(h) && h !== 0) return null;
    lo = Math.max(lo, a); hi = Math.min(hi, b);
  }
  if (!(lo < hi)) return null;
  const ok = (R) => ps.every(({ f, h }) => __qpRound(Math.abs(f) * R) === Math.abs(h));
  if (hint && ok(hint)) {
    for (let d = 4; d <= 10; d++) { const R = Number(hint.toFixed(d)); if (ok(R)) return R; }
  }
  for (let d = 2; d <= 10; d++) {
    const p = 10 ** d;
    const c = Math.ceil(((lo + hi) / 2) * p) / p;
    for (const R of [c, Math.floor(((lo + hi) / 2) * p) / p, Math.ceil(lo * p) / p]) if (R > 0 && ok(R)) return R;
  }
  return null;
}
// redondeo de QBO: mitad lejos de cero sobre centavos (f*R viene en "centavos * R")
function __qpRound(x) { return Math.round(x + 1e-9); }

// ---- clasificación: qué documentos QBO produce cada documento Magaya
function qpClasificar(d) {
  const rt = d.rt;
  if (rt === 'Invoice') return d.th < 0 ? 'CreditMemo' : 'Invoice';
  if (rt === 'CreditMemo') return d.th < 0 ? 'Invoice' : 'CreditMemo';
  if (rt === 'Bill') return d.th < 0 ? 'VendorCredit' : 'Bill';
  if (rt === 'BillCredit' || rt === 'CreditBill' || rt === 'VendorCredit') return d.th < 0 ? 'Bill' : 'VendorCredit';
  if (rt === 'Payment') return 'Payment';
  if (rt === 'RefundPayment') return 'Refund';
  if (rt === 'Check') return 'Check';
  if (rt === 'Deposit') return 'Deposit';
  if (rt === 'JournalEntry') return 'JournalEntry';
  return null;
}

const QP_ORDEN = { Invoice: 1, CreditMemo: 1, Bill: 2, BillCredit: 2, JournalEntry: 3, Payment: 4, RefundPayment: 4, Check: 5, Deposit: 6 };

// ---- partir un monto en dólares en 2..6 partes (mismo signo, no cero) para que la suma de sus
// redondeos a soles con la tasa R dé EXACTAMENTE h. Devuelve [f] si no hace falta, o null.
function qpPartir(f, h, R) {
  const s = Math.sign(f) || 1, F = Math.abs(f), H = Math.abs(h);
  const r = (x) => __qpRound(x * R);
  if (r(F) === H) return [f];
  if (F < 2) return null;
  for (let k = 2; k <= 6; k++) {
    // partes casi iguales con ajuste fino de la primera: barrido acotado
    const base = Math.floor(F / k);
    if (base < 1) break;
    for (let a = 1; a <= Math.min(F - (k - 1), 5000); a++) {
      const resto = F - a; const q = Math.floor(resto / (k - 1)), extra = resto - q * (k - 1);
      if (q < 1) break;
      const partes = [a];
      for (let i = 0; i < k - 1; i++) partes.push(q + (i < extra ? 1 : 0));
      if (partes.reduce((t, p) => t + r(p), 0) === H) return partes.map((p) => p * s);
    }
  }
  return null;
}

// Plan de un documento en moneda extranjera: elige R y parte las líneas que no redondean.
// pairs: [{f,h}] -> {R, partes:[[f..]..]} o null
function qpPlan(pairs, hint) {
  const R0 = qpRate(pairs, hint);
  if (R0) return { R: R0, partes: pairs.map((p) => [p.f]) };
  // candidato: la tasa que respeta la línea más grande; si no, la pista
  const orden = [...pairs].filter((p) => p.f).sort((a, b) => Math.abs(b.f) - Math.abs(a.f));
  const cands = [];
  if (orden[0]) { const R = qpRate([orden[0]], hint); if (R) cands.push(R); }
  if (hint) cands.push(Number(hint.toFixed(7)));
  for (const R of cands) {
    const partes = [];
    let ok = true;
    for (const p of pairs) {
      if (!p.f && !p.h) { partes.push([]); continue; }
      if (!p.f) { ok = false; break; }
      const x = qpPartir(p.f, p.h, R);
      if (!x) { ok = false; break; }
      partes.push(x);
    }
    if (ok) return { R, partes };
  }
  return null;
}

// ============================================================================================
// QBO PERÚ — cargador (lógica). Recibe filas crudas de Magaya Perú, crea en QBO lo que falta.
// Dependencias inyectadas: qbo {query(sql), create(tipo, payload, reqId), get(tipo,id)} y
// estado {get(k), put(k, valor)} (mapa persistente GUID Magaya -> Id QBO).
// ============================================================================================
import { createHash as __qpHash } from 'crypto';

const QP_HOME = 'PEN';
const QP_PUENTE_NUM = '9999901'; // cuenta puente (PEN) para asientos con cuentas en dólares
const QP_MARCA = 'MAGAYA-PE:';
// cuentas Magaya SIN número -> Id en QBO Perú (plan cargado 16-dic; algunas renombradas o inactivadas)
const QP_SIN_NUMERO = {"cuentas por cobrar -": ["82", "Cuentas por cobrar -"], "cuentas por pagar -": ["83", "Cuentas por pagar -"], "cuenta de banco -": ["84", "Cuenta de Banco -"], "undeposited funds": ["85", "Undeposited Funds"], "opening balance equity": ["86", "Opening Balance Equity"], "agent liquidation income": ["87", "Agent Liquidation Income"], "agent liquidation cost": ["88", "Agent Liquidation Cost"], "sales commission": ["89", "Sales Commission"], "sales tax payable": ["90", "Sales Tax Payable"], "sales tax preparation income": ["91", "Sales Tax Preparation Income"], "exchange gains and losses": ["265", "Exchange Gains and Losses"], "sales tax credit": ["92", "Sales Tax Credit"], "insurance income": ["93", "Insurance Income"], "insurance cost": ["94", "Insurance Cost"], "opening balance expense": ["95", "Opening Balance Expense"], "opening balance income": ["96", "Opening Balance Income"], "inventory cost": ["97", "Inventory Cost"], "inventory income": ["98", "Inventory Income"], "inventory asset": ["99", "Inventory Asset"], "customers discounts": ["100", "Customers Discounts"], "vendors discounts": ["101", "Vendors Discounts"], "retained earnings": ["78", "Retained Earnings"], "cost of goods sold": ["102", "Cost of Goods Sold"], "documentation": ["103", "Documentation"], "freight income": ["104", "Freight Income"], "air freight income": ["266", "Air Freight Income"], "ocean freight income": ["267", "Ocean Freight Income"], "ground freight income": ["268", "Ground Freight Income"], "freight cost": ["105", "Freight Cost"], "air freight cost": ["269", "Air Freight Cost"], "ocean freight cost": ["270", "Ocean Freight Cost"], "ground freight cost": ["271", "Ground Freight Cost"], "resale income": ["106", "Resale Income"], "sales income": ["107", "Sales Income"], "automobile expense": ["108", "Automobile Expense"], "bank service charges": ["109", "Bank Service Charges"], "equipment rental expense": ["110", "Equipment Rental Expense"], "filing cost": ["111", "Filing Cost"], "licenses and permits": ["112", "Licenses and Permits"], "postage and delivery": ["113", "Postage and Delivery"], "printing and reproduction": ["114", "Printing and Reproduction"], "professional fees expenses": ["115", "Professional Fees Expenses"], "rent expense": ["116", "Rent Expense"], "supplies expense": ["117", "Supplies Expense"], "telephone expense": ["118", "Telephone Expense"], "utilities expense": ["119", "Utilities Expense"], "technology expense": ["120", "Technology Expense"], "other incomes": ["121", "Other Incomes"], "other expenses": ["122", "Other Expenses"], "advertising expense": ["123", "Advertising Expense"], "capital stock": ["124", "Capital Stock"], "cash": ["125", "Cash"], "employee federal income tax payable": ["126", "Employee Federal Income Tax Payable"], "equipment": ["127", "Equipment"], "federal income tax payable": ["128", "Federal Income Tax Payable"], "federal unemployment tax payable": ["129", "Federal Unemployment Tax Payable"], "income tax expense": ["25", "Income Tax Expense"], "income tax payable": ["29", "Income Tax Payable"], "medicare tax payable": ["130", "Medicare Tax Payable"], "notes payable": ["131", "Notes Payable"], "notes receivable": ["132", "Notes Receivable"], "payroll tax expense": ["133", "Payroll Tax Expense"], "pension expense": ["134", "Pension Expense"], "petty cash": ["135", "Petty Cash"], "rent revenue": ["136", "Rent Revenue"], "salaries expense": ["137", "Salaries Expense"], "salaries payable": ["138", "Salaries Payable"], "sales discount": ["139", "Sales Discount"], "state unemployment tax payable": ["140", "State Unemployment Tax Payable"], "vacation pay expense": ["141", "Vacation Pay Expense"], "vacation pay payable": ["142", "Vacation Pay Payable"], "services": ["2", "Services"], "cost of services": ["143", "Cost of Services"], "courier income": ["144", "Courier Income"], "courier expense": ["145", "Courier Expense"], "cuentas por pagar - eur": ["557", "Cuentas por pagar - EUR"], "ajuste de inventario desechado": ["206", "Ajuste de inventario desechado"], "ajuste de inventario": ["207", "Ajuste de inventario"], "air freight": ["221", "AIR FREIGHT"], "pasivo diferido": ["263", "PASIVO DIFERIDO"]};
const QP_NO_DEPOSITADOS = 'N:undeposited funds';
const QP_DIFCAMBIO = 'N:exchange gains and losses'; // cuenta de sistema de Magaya (sin número)
// QBO no respeta ARAccountRef en facturas, notas de crédito y cobros: los manda a su CxC por defecto de la moneda.
// Para que cada cuenta quede igual a Magaya, se reclasifica con un asiento (misma moneda, mismo cliente).
const QP_CXC_DEFECTO = { USD: '582', PEN: '224' }; // Id QBO de la CxC de sistema de cada moneda
const QP_FX_QBO = 'N:qbo ganancias o perdidas de cambio'; // cuenta de sistema de QBO (multimoneda)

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

class QpError extends Error { constructor(code, msg) { super(code + ': ' + msg); this.code = code; } }
class QpEspera extends QpError {} // depende de algo aún no cargado

class QpCargador {
  constructor({ qbo, estado, log = () => {}, dry = false }) {
    this.qbo = { query: (q) => qbo.query(q), update: (t, p) => qbo.update(t, p), get llamadas() { return qbo.llamadas; },
      create: async (t, p, rid) => { await this.reactivarPendientes(); return qbo.create(t, p, rid); } };
    this.estado = estado; this.log = log; this.dry = dry;
    this.reactivar = new Set();
    this.cuentas = null; // AcctNum -> {Id, AccountType, cur, Name}
    this.nombres = null; // nombres de entidades ya usados (minúsculas)
    this.res = { creados: 0, ya: 0, errores: 0, esperas: 0, porTipo: {}, errs: [] };
  }

  // ---------------------------------------------------------------- catálogos
  async cargarCatalogos() {
    const cs = await this.qbo.query("select * from Account where Active in (true,false)");
    this.cuentas = new Map();
    for (const a of cs) {
      const key = a.AcctNum || null;
      for (const [nm, [id]] of Object.entries(QP_SIN_NUMERO)) if (id === a.Id) this.cuentas.set('N:' + nm, { Id: a.Id, type: a.AccountType, sub: a.AccountSubType, cur: a.CurrencyRef?.value || QP_HOME, Name: a.Name, Active: a.Active, SyncToken: a.SyncToken, nombreMagaya: QP_SIN_NUMERO[nm][1] });
      if (!a.AcctNum && /^ganancias o p[ée]rdidas de cambio/i.test(a.Name || '')) this.cuentas.set(QP_FX_QBO, { Id: a.Id, type: a.AccountType, cur: a.CurrencyRef?.value || QP_HOME, Name: a.Name, Active: a.Active, SyncToken: a.SyncToken });
      if (!key) continue;
      const prev = this.cuentas.get(key);
      if (prev && prev.Active !== false && a.Active === false) continue;
      this.cuentas.set(key, { Id: a.Id, type: a.AccountType, sub: a.AccountSubType, cur: a.CurrencyRef?.value || QP_HOME, Name: a.Name, Active: a.Active, SyncToken: a.SyncToken });
    }
    this.nombres = new Set();
    for (const t of ['Customer', 'Vendor', 'Employee']) {
      for (const e of await this.qbo.query(`select Id, DisplayName from ${t} where Active in (true,false)`)) this.nombres.add(String(e.DisplayName).toLowerCase());
    }
  }
  // clave de cuenta: número Magaya; si la cuenta Magaya no tiene número (de sistema), su nombre
  ck(acct) { if (!acct) return null; if (acct.num) return String(acct.num); return acct.name ? 'N:' + String(acct.name).trim().toLowerCase() : null; }
  cuenta(num) {
    const a = num && this.cuentas.get(String(num));
    if (!a) throw new QpError('cuenta_no_existe', `cuenta Magaya ${num} no está en QBO Perú (columna Número)`);
    if (a.Active === false) this.reactivar.add(String(num));
    return a;
  }
  // Cuentas que Magaya usa pero que están inactivas en QBO: se reactivan (con su nombre de Magaya) antes de crear.
  async reactivarPendientes() {
    for (const k of [...this.reactivar]) {
      const a = this.cuentas.get(k);
      if (!a || a.Active !== false) { this.reactivar.delete(k); continue; }
      const p = { Id: a.Id, SyncToken: a.SyncToken, sparse: true, Active: true };
      if (a.nombreMagaya) p.Name = a.nombreMagaya; else if (/ \(eliminado\)$/i.test(a.Name)) p.Name = a.Name.replace(/ \(eliminado\)$/i, '');
      const r = await this.qbo.update('Account', p);
      a.Active = true; a.SyncToken = r.SyncToken; a.Name = r.Name;
      this.res.reactivadas = [...(this.res.reactivadas || []), `${a.Id} ${r.Name}`];
      this.reactivar.delete(k);
    }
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
    let r;
    try { r = await this.qbo.create('Item', p, __reqId(k)); }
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
  // QBO descarga la CxC/CxP de cada documento al TC de ese documento: debe dar lo mismo que Magaya.
  alivioExacto(d, hit, f, a) {
    if (d.cur === QP_HOME) return Math.abs(a.h) === f;
    if (!hit.R) return false;
    return Math.round(f * hit.R + 1e-9) === Math.abs(a.h);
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
    if (d.void) { this.res.anulados = (this.res.anulados || 0) + 1; return 'anulado'; }
    try {
      const r = await this.construirYCrear(d);
      this.res.creados++;
      return r;
    } catch (e) {
      if (e instanceof QpEspera) { this.res.esperas++; (this.esperaMsg ||= {})[row.guid] = `${d.rt} ${d.number} ${d.date}: ${String(e.message || e).slice(0, 200)}`; return 'espera'; }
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
      if (!this.ck(l.acct)) throw new QpError('linea_sin_cuenta', l.desc || l.code);
      out.push({ num: this.ck(l.acct), h: s * l.h, f: s * (l.f ?? l.h), desc: l.desc || l.itemDesc || l.code, code: l.code, itemDesc: l.itemDesc });
      if (l.taxH) {
        if (!this.ck(l.taxAcct)) throw new QpError('igv_sin_cuenta', `IGV sin cuenta en ${l.code}`);
        out.push({ num: this.ck(l.taxAcct), h: s * l.taxH, f: s * (l.taxF ?? l.taxH), desc: `IGV ${l.desc || l.itemDesc || l.code}`.trim(), code: 'IGV', itemDesc: 'IGV' });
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
    if (!Line.length) { await this.guardar(d, 'Vacio', null, { R: null }); return 'vacio'; } // documento en 0: no mueve saldos
    const p = this.cab(d, R, '');
    p.CustomerRef = { value: await this.entidad(d.entity, 'customer', d.cur) };
    p.Line = Line;
    if (d.due && tipo === 'Invoice') p.DueDate = d.due;
    if (this.ck(d.hdr) && this.esAR(this.ck(d.hdr))) p.ARAccountRef = { value: this.cuenta(this.ck(d.hdr)).Id };
    const r = await this.qbo.create(tipo, p, __reqId('doc', d.guid));
    await this.guardar(d, tipo, r.Id, { R, f: flip ? -d.tf : d.tf, h: flip ? -d.th : d.th, ht: r.HomeTotalAmt != null ? Math.round(Number(r.HomeTotalAmt) * 100) : null });
    await this.reclasificarCxc(d);
    return 'creado';
  }

  // Asiento que lleva la CxC de la CxC por defecto de QBO a la cuenta de Magaya (y anula la diferencia de redondeo
  // que QBO manda a su cuenta de cambio). Se marca rc en el estado del documento.
  async reclasificarCxc(d) {
    const k = `doc|${d.guid}|`;
    const st = await this.estado.get(k);
    if (!st || st.rc || !['Invoice', 'CreditMemo', 'Payment'].includes(st.t)) return null;
    const mag = this.ck(d.hdr);
    const defId = QP_CXC_DEFECTO[d.cur];
    let def = null; for (const [kk, a] of this.cuentas) if (a.Id === defId && /^\d/.test(kk)) { def = kk; break; }
    if (!mag || !def || !this.esAR(mag) || this.cuenta(mag).Id === defId || this.curCuenta(mag) !== this.curCuenta(def)) { await this.estado.put(k, { ...st, rc: 'no' }); return null; }
    let P;
    if (st.t === 'Payment') {
      // el cobro descargó la CxC por defecto por d.th (alivio exacto): se devuelve a la por defecto y se descarga la de Magaya
      P = [{ num: def, h: d.th, f: d.tf, ent: d.entity, desc: 'Reclasificación CxC (cobro)' }, { num: mag, h: -d.th, f: -d.tf, ent: d.entity, desc: 'Reclasificación CxC (cobro)' }];
    } else {
      let ht = st.ht;
      if (ht == null) {
        const q = await this.qbo.query(`select Id, HomeTotalAmt, TotalAmt from ${st.t} where Id = '${st.id}'`);
        ht = q.length ? Math.round(Number(q[0].HomeTotalAmt ?? q[0].TotalAmt) * 100) : null;
        if (ht == null) throw new QpError('rc_sin_doc', `${st.t} ${st.id} no se encontró en QBO`);
      }
      const sg = st.t === 'Invoice' ? 1 : -1; // factura QBO: CxC al debe; nota de crédito QBO: al haber (Magaya mueve igual)
      const th = Math.abs(st.h ?? d.th), tf = Math.abs(st.f ?? d.tf), hq = Math.abs(ht);
      P = [{ num: mag, h: sg * th, f: sg * tf, ent: d.entity, desc: 'Reclasificación CxC' }, { num: def, h: -sg * hq, f: -sg * tf, ent: d.entity, desc: 'Reclasificación CxC' }];
      if (hq !== th) P.push({ num: QP_FX_QBO, h: sg * (hq - th), f: sg * (hq - th), ent: null, desc: 'Redondeo TC de QBO' });
    }
    const ids = await this.comoAsiento(d, P, 'RC');
    await this.estado.put(k, { ...st, rc: ids });
    return ids;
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
    if (!Line.length) { await this.guardar(d, 'Vacio', null, { R: null }); return 'vacio'; }
    const p = this.cab(d, R, '');
    p.VendorRef = { value: await this.entidad(d.entity, 'vendor', d.cur) };
    p.Line = Line;
    if (d.due && tipo === 'Bill') p.DueDate = d.due;
    if (this.ck(d.hdr) && this.esAP(this.ck(d.hdr))) p.APAccountRef = { value: this.cuenta(this.ck(d.hdr)).Id };
    const r = await this.qbo.create(tipo, p, __reqId('doc', d.guid));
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
      if (f) Line.push({ Amount: __m(f), LinkedTxn: [{ TxnId: hit.id, TxnType: hit.t }] });
    }
    if (net !== d.tf || rel !== d.th) return null; // sin diferencia de cambio ni crédito suelto: si no, va como asiento
    const R = d.cur === QP_HOME ? null : qpRate([{ f: d.tf, h: d.th }], 1 / d.mrate);
    if (d.cur !== QP_HOME && !R) return null;
    const p = this.cab(d, R, '', 'PaymentRefNum');
    p.CustomerRef = { value: await this.entidad(d.entity, 'customer', d.cur) };
    p.TotalAmt = __m(d.tf);
    p.Line = Line;
    p.ARAccountRef = { value: this.cuenta(this.ck(d.hdr)).Id };
    if (this.ck(d.bank)) p.DepositToAccountRef = { value: this.cuenta(this.ck(d.bank)).Id };
    const r = await this.qbo.create('Payment', p, __reqId('doc', d.guid));
    await this.guardar(d, 'Payment', r.Id, { R });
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
        if (f) Line.push({ Amount: __m(f), LinkedTxn: [{ TxnId: hit.id, TxnType: hit.t }] });
      }
      if (net !== d.tf || rel !== d.th) return null;
      const R = d.cur === QP_HOME ? null : qpRate([{ f: d.tf, h: d.th }], 1 / d.mrate);
      if (d.cur !== QP_HOME && !R) return null;
      const banco = this.cuenta(this.ck(d.bank));
      if (banco.type !== 'Bank') return null;
      const p = this.cab(d, R, '');
      p.VendorRef = { value: await this.entidad(d.entity, 'vendor', d.cur) };
      p.PayType = 'Check';
      p.CheckPayment = { BankAccountRef: { value: banco.Id }, PrintStatus: 'NotSet' };
      p.TotalAmt = __m(d.tf);
      p.Line = Line;
      p.APAccountRef = { value: this.cuenta(this.ck(d.hdr)).Id };
      const r = await this.qbo.create('BillPayment', p, __reqId('doc', d.guid));
      await this.guardar(d, 'BillPayment', r.Id, { R });
      return 'creado';
    }
    if (!d.apps.length && conLineas && d.th > 0 && d.lines.every((l) => l.h > 0 && !l.taxH)
        && d.lines.every((l) => !this.esAR(this.ck(l.acct)) && !this.esAP(this.ck(l.acct)))) {
      const banco = this.cuenta(this.ck(d.bank));
      if (banco.type !== 'Bank') return null;
      const ls = d.lines.map((l) => ({ num: this.ck(l.acct), h: l.h, f: l.f ?? l.h, desc: l.desc }));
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
        const kk = this.ck(l.acct); if (!kk) throw new QpError('linea_sin_cuenta', l.desc);
        const ac = this.curCuenta(kk);
        let f = l.h;
        if (ac !== QP_HOME) f = Math.round(l.h * (l.rate || 1)); // Magaya: soles x (USD por sol)
        add(kk, l.h, f, l.entity || ((this.esAR(kk) || this.esAP(kk)) ? d.entity : null), l.desc);
      }
      return P;
    }
    const banco = this.ck(d.bank);
    const gl = this.ck(d.hdr);
    const fdoc = (h, f) => (curDoc === QP_HOME ? h : f);
    if (d.rt === 'Payment' || d.rt === 'RefundPayment') {
      // Cobro: banco (debe) = total; CxC (haber) = aplicaciones; líneas al haber de su cuenta.
      const s = d.rt === 'RefundPayment' && gl && this.esAP(gl) ? 1 : (d.rt === 'RefundPayment' ? -1 : 1);
      const bco = banco || QP_NO_DEPOSITADOS; // sin banco: Magaya lo deja en fondos no depositados
      add(bco, s * d.th, s * fdoc(d.th, d.tf), null, banco ? 'Banco' : 'Fondos no depositados');
      for (const a of d.apps) add(gl, -s * a.h, -s * fdoc(a.h, a.f), d.entity, `Aplica ${a.type} ${a.number}`);
      for (const l of d.lines) add(this.ck(l.acct), -s * l.h, -s * fdoc(l.h, fx(l)), l.entity || ((this.esAR(this.ck(l.acct)) || this.esAP(this.ck(l.acct))) ? d.entity : null), l.desc);
      if (d.credH) add(gl, -s * d.credH, -s * fdoc(d.credH, d.credF), d.entity, 'Crédito no aplicado');
    } else if (d.rt === 'Check') {
      if (!banco) throw new QpError('cheque_sin_banco', 'cheque sin cuenta de banco');
      add(banco, -d.th, -fdoc(d.th, d.tf), null, 'Banco');
      for (const a of d.apps) add(gl, a.h, fdoc(a.h, a.f), d.entity, `Paga ${a.type} ${a.number}`);
      for (const l of d.lines) {
        add(this.ck(l.acct), l.h, fdoc(l.h, fx(l)), l.entity || ((this.esAR(this.ck(l.acct)) || this.esAP(this.ck(l.acct))) ? d.entity : null), l.desc);
        if (l.taxH) add(this.ck(l.taxAcct), l.taxH, fdoc(l.taxH, l.taxF), null, 'IGV');
      }
    } else if (d.rt === 'Deposit') {
      if (!banco && !d.hdr) throw new QpError('deposito_sin_banco', 'depósito sin banco');
      const b = banco || gl;
      add(b, d.th, fdoc(d.th, d.tf), null, 'Banco');
      // cobros depositados: salen de fondos no depositados (cuenta en soles) por sus soles
      for (const a of d.apps) add(QP_NO_DEPOSITADOS, -a.h, -a.h, null, `Deposita cobro ${a.number}`);
      for (const l of d.lines) add(this.ck(l.acct), -l.h, -fdoc(l.h, fx(l)), l.entity, l.desc);
    } else throw new QpError('tipo_no_soportado', d.rt);
    return P;
  }

  // Publica un libro mayor como 1 asiento PEN + 1 asiento por moneda extranjera (+ ajustes solo-soles).
  async comoAsiento(d, P0 = null, pre = '') {
    const P = P0 || this.asientoDe(d);
    let sh = P.reduce((t, x) => t + x.h, 0);
    if (!P0 && sh !== 0 && d.cur !== QP_HOME && (d.rt === 'Payment' || d.rt === 'Check' || d.rt === 'RefundPayment' || d.rt === 'Deposit')) {
      // Magaya descarga CxC/CxP al TC de la factura y el banco al TC del pago: la diferencia la
      // lleva Magaya a su cuenta de sistema "Exchange Gains and Losses" (diferencia de cambio realizada).
      const fd = P.filter((x) => this.curCuenta(x.num) !== QP_HOME).reduce((t, x) => t + (x.f || 0), 0);
      P.push({ num: QP_DIFCAMBIO, h: -sh, f: -sh, ent: null, desc: 'Diferencia de cambio realizada (Magaya)' });
      if (fd) this.log(`aviso ${d.rt} ${d.number}: dólares no cuadran (${fd})`);
      sh = 0;
    }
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
      // Un documento Magaya puede ser varios asientos QBO: cada parte queda guardada al crearse (si la corrida se corta,
      // al reintentar no se duplica). Número: el 1º lleva el de Magaya; los demás, número-2, número-3...
      rol = pre + rol;
      const kp = `parte|${d.guid}|${rol}`;
      const ya = await this.estado.get(kp);
      if (ya) { ids.push(ya.id); return; }
      const p = { TxnDate: d.date, PrivateNote: __nota(d, rol), Line: lineas };
      const num = d.number ? (pre ? __docnum(`${d.number}-${pre}${ids.length + 1}`) : ids.length ? __docnum(`${d.number}-${ids.length + 1}`) : __docnum(d.number)) : null;
      if (num) {
        // Números repetidos en Magaya (p. ej. cheques de distintos bancos con el mismo número): se prueba el número,
        // luego número-<rol> y al final número-<guid>. Si una parte creada antes y no guardada lleva nuestra marca
        // (MAGAYA-PE:<guid>#<rol>), se reutiliza.
        const cands = [num, __docnum(`${d.number}-${rol || 'S'}`), __docnum(`${String(d.number).slice(0, 12)}-${d.guid.replace(/-/g, '').slice(0, 8)}`)];
        p.DocNumber = cands[cands.length - 1];
        for (const c of cands) {
          const ex = await this.qbo.query(`select Id, PrivateNote from JournalEntry where DocNumber = '${c.replace(/'/g, "\\'")}'`);
          const hit = ex.find((x) => String(x.PrivateNote || '').startsWith(QP_MARCA + d.guid + (rol ? '#' + rol : '') + ' '));
          if (hit) { await this.estado.put(kp, { id: hit.Id }); ids.push(hit.Id); return; }
          if (!ex.length) { p.DocNumber = c; break; }
        }
      }
      if (cur !== QP_HOME) { p.CurrencyRef = { value: cur }; p.ExchangeRate = R; }
      const r = await this.qbo.create('JournalEntry', p, __reqId('doc', d.guid, rol, p.DocNumber || ''));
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
        const pl = qpPlan(pairs.map((p) => ({ f: p.f, h: p.h })), hint);
        if (pl) {
          const L = [];
          for (let i = 0; i < pairs.length; i++) {
            const x = pairs[i].puente ? { num: QP_PUENTE_NUM, cta: null, desc: 'Puente TC Magaya' } : conF[i];
            for (const pf of pl.partes[i]) if (pf) L.push(await lineaJE(x, pf, cur));
          }
          await crear(`${cur}${n++}`, cur, pl.R, L);
        } else {
          // varias tasas en un mismo documento: un asiento por línea (cada uno con su puente)
          for (const x of conF) {
            const p1 = qpPlan([{ f: x.f, h: x.h }, { f: -x.f, h: -x.h }], x.h / x.f);
            if (!p1) throw new QpError('tasa_imposible', `línea ${x.num} f=${x.f} h=${x.h}`);
            const L = [];
            for (const pf of p1.partes[0]) if (pf) L.push(await lineaJE(x, pf, cur));
            for (const pf of p1.partes[1]) if (pf) L.push(await lineaJE({ num: QP_PUENTE_NUM, cta: null, desc: 'Puente TC Magaya' }, pf, cur));
            await crear(`${cur}${n++}`, cur, p1.R, L);
          }
        }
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
    if (P0) return ids;
    await this.guardar(d, 'JournalEntry', ids[ids.length - 1], { ids, asiento: true });
    return 'creado';
  }
}

function qpOrdenar(rows) {
  const pri = (r) => { const m = /<(\w+) GUID/.exec(r.xml.slice(0, 200)); return QP_ORDEN[m ? m[1] : ''] || 9; };
  return rows.map((r) => ({ r, p: pri(r), f: (/<CreatedOn>([^<]{10})/.exec(r.xml) || [])[1] || r.range_day }))
    .sort((a, b) => (a.f < b.f ? -1 : a.f > b.f ? 1 : a.p - b.p)).map((x) => x.r);
}

// ===== QBO-PERU (17-dic-2026): carga la contabilidad de Magaya Perú en QuickBooks Perú (espejo al centavo) =====
// Se AGREGA al final de dist/index.js del zip VIVO (no reemplaza nada). Autocontenido (hilo "Migrar contabilidad de
// Perú de Magaya a QuickBooks"). Lee dbo.qb_hist_magaya_raw (company='PE', lo llena n8n aEiLXCrSKHE3BBk1), crea en
// QBO Perú (realm en Key Vault qbo-pe-realm-id) cada documento con los mismos soles por cuenta que Magaya.
// Token: qbo-pe-access-token / qbo-pe-refresh-token (los guardó qbo-connect-finish); credenciales de la app = las de USA.
// Estado (GUID Magaya -> Id QBO): contenedor blob "qbo-peru", estado/*.log (una línea JSON por clave, solo se agrega).
// Timer qbo-peru--cada-10-min: solo trabaja si config.activo = true. Pausar: activo=false (POST accion config) o
// agregar "qbo-peru--cada-10-min" a TIMERS_PAUSADOS. HTTP /api/qbo-peru con x-gloval-system-key.
import { app as __appQP } from '@azure/functions';
import { BlobServiceClient as __BSCQP, StorageSharedKeyCredential as __SKCQP } from '@azure/storage-blob';
import __mssqlQP from 'mssql';

const __QPC = { container: process.env.QBO_PERU_CONTAINER || 'qbo-peru', pref: 'qbo-pe-', timer: 'qbo-peru--cada-10-min' };

// ---------------------------------------------------------------- SQL (pool principal del API: identidad administrada)
async function __qpPool() { init_db(); return getPool(); }

// ---------------------------------------------------------------- blob
let __qpSvc = null, __qpListo = false;
function __qpCont() {
  if (!__qpSvc) {
    const acc = process.env.AZURE_STORAGE_ACCOUNT, key = process.env.AZURE_STORAGE_KEY;
    if (!acc || !key) throw new Error('qbo-peru: faltan AZURE_STORAGE_ACCOUNT / AZURE_STORAGE_KEY');
    __qpSvc = new __BSCQP(`https://${acc}.blob.core.windows.net`, new __SKCQP(acc, key));
  }
  return __qpSvc.getContainerClient(__QPC.container);
}
async function __qpAsegurar() { if (__qpListo) return; await __qpCont().createIfNotExists(); __qpListo = true; }
async function __qpLeerJson(path, def) {
  const b = __qpCont().getBlockBlobClient(path);
  if (!(await b.exists())) return def;
  return JSON.parse((await b.downloadToBuffer()).toString('utf8'));
}
async function __qpEscribirJson(path, obj) {
  const s = JSON.stringify(obj);
  await __qpCont().getBlockBlobClient(path).upload(s, Buffer.byteLength(s), { blobHTTPHeaders: { blobContentType: 'application/json' } });
}
const __QP_CONFIG_DEF = { activo: false, cursor: '2023-04-01', hasta: '2026-12-31', ventanaDias: 7, minutos: 8, pendientes: [], horasNY: null };

// Estado persistente: Map en memoria + append blob por corrida (se lee todo al empezar cada corrida).
class __QpEstado {
  constructor() { this.map = new Map(); this.buf = []; this.seg = null; this.bloques = 0; }
  async cargar() {
    this.map = new Map();
    const c = __qpCont();
    for await (const it of c.listBlobsFlat({ prefix: 'estado/' })) {
      const txt = (await c.getBlobClient(it.name).downloadToBuffer()).toString('utf8');
      for (const ln of txt.split('\n')) { if (!ln) continue; try { const [k, v] = JSON.parse(ln); this.map.set(k, v); } catch {} }
    }
  }
  async nuevoSegmento() {
    this.seg = __qpCont().getAppendBlobClient(`estado/seg-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
    await this.seg.createIfNotExists(); this.bloques = 0;
  }
  async get(k) { return this.map.get(k); }
  async put(k, v) {
    this.map.set(k, v);
    this.buf.push(JSON.stringify([k, v]) + '\n');
    if (this.buf.length >= 10) await this.flush();
  }
  async flush() {
    if (!this.buf.length) return;
    if (!this.seg || this.bloques > 45000) await this.nuevoSegmento();
    const s = this.buf.join(''); this.buf = [];
    await this.seg.appendBlock(s, Buffer.byteLength(s)); this.bloques++;
  }
}

// ---------------------------------------------------------------- token QBO Perú
async function __qpConectar(forzar = false) {
  init_client();
  const env = (process.env.QBO_ENV ?? 'sandbox').toLowerCase();
  const vault = String(process.env.QBO_KEYVAULT_URL || '').replace(/\/+$/, '');
  if (!vault) throw new Error('qbo-peru: falta QBO_KEYVAULT_URL');
  const pApp = `${process.env.QBO_KV_PREFIX ?? `qbo-${env}`}-`;
  const p = __QPC.pref;
  const realm = (await kvGet(vault, `${p}realm-id`))?.value;
  if (!realm) throw new Error(`qbo-peru: falta ${p}realm-id (conectar QBO Perú en Finanzas → QuickBooks)`);
  if (realm !== '9341458596192961') throw new Error(`qbo-peru: ${p}realm-id = ${realm}, no es QBO Perú`);
  const base = env === 'sandbox' ? 'https://sandbox-quickbooks.api.intuit.com' : 'https://quickbooks.api.intuit.com';
  const vigente = async () => {
    const at = await kvGet(vault, `${p}access-token`);
    const exp = Date.parse(at?.tags?.expires_at ?? '');
    return at && Number.isFinite(exp) && exp - Date.now() > 5 * 6e4 ? at.value : null;
  };
  if (!forzar) { const t = await vigente(); if (t) return { realm, base, token: t }; }
  const pool = await __qpPool();
  const tx = new __mssqlQP.Transaction(pool);
  await tx.begin();
  try {
    const lock = await new __mssqlQP.Request(tx).input('r', __mssqlQP.NVarChar(255), `qbo-token-${env}-${p}`)
      .query("DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource = @r, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 60000; SELECT @rc AS rc;");
    if ((lock.recordset[0]?.rc ?? -1) < 0) throw new Error('qbo-peru: no se pudo tomar el bloqueo del token');
    if (!forzar) { const t = await vigente(); if (t) { await tx.commit(); return { realm, base, token: t }; } }
    const [cid, csec, rt] = await Promise.all([kvGet(vault, `${pApp}client-id`), kvGet(vault, `${pApp}client-secret`), kvGet(vault, `${p}refresh-token`)]);
    if (!cid?.value || !csec?.value || !rt?.value) throw new Error(`qbo-peru: faltan claves (${pApp}client-id/secret o ${p}refresh-token)`);
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${cid.value}:${csec.value}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: rt.value }),
    });
    if (!res.ok) throw new Error(`qbo-peru: refresh del token falló (HTTP ${res.status}). Si es invalid_grant hay que volver a conectar QBO Perú.`);
    const tok = await res.json();
    if (tok.refresh_token && tok.refresh_token !== rt.value) await kvSet(vault, `${p}refresh-token`, tok.refresh_token, { rotated_at: new Date().toISOString(), rotated_by: 'gloval-one-api-qbo-peru' });
    await kvSet(vault, `${p}access-token`, tok.access_token, { expires_at: new Date(Date.now() + (tok.expires_in ?? 3600) * 1e3).toISOString(), by: 'gloval-one-api-qbo-peru' });
    await tx.commit();
    return { realm, base, token: tok.access_token };
  } catch (e) { try { await tx.rollback(); } catch {} throw e; }
}

// ---------------------------------------------------------------- cliente QBO
class __QpQbo {
  constructor(conn) { this.c = conn; this.llamadas = 0; this.stats = {}; this.ms = 0; }
  async http(method, path, params = {}, body) {
    const qs = new URLSearchParams({ ...params, minorversion: '75' }).toString();
    let refrescado = false;
    for (let i = 0; i < 7; i++) {
      this.llamadas++;
      const t0 = Date.now();
      const res = await fetch(`${this.c.base}/v3/company/${this.c.realm}/${path}?${qs}`, {
        method, headers: { Authorization: `Bearer ${this.c.token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      this.ms += Date.now() - t0;
      const sk = `${method} ${path.split('/')[0]} ${res.status}`; this.stats[sk] = (this.stats[sk] || 0) + 1;
      if (res.ok) return res.json();
      if (res.status === 401 && !refrescado) { refrescado = true; this.c = await __qpConectar(true); continue; }
      if (res.status === 429 || res.status >= 500) {
        const ra = Number(res.headers.get('retry-after')) * 1000;
        await new Promise((r) => setTimeout(r, ra > 0 ? Math.min(ra, 60000) : Math.min(30000, 1000 * 2 ** i))); continue;
      }
      const txt = (await res.text()).slice(0, 700);
      throw new QpError('qbo_' + res.status, `${path}: ${txt}`);
    }
    throw new QpError('qbo_sin_respuesta', path);
  }
  async query(q) {
    const out = [];
    for (let pos = 1; ; pos += 1000) {
      const j = await this.http('GET', 'query', { query: `${q} STARTPOSITION ${pos} MAXRESULTS 1000` });
      const qr = j.QueryResponse || {};
      const k = Object.keys(qr).find((x) => Array.isArray(qr[x]));
      const rows = k ? qr[k] : [];
      out.push(...rows);
      if (rows.length < 1000) return out;
    }
  }
  async create(tipo, payload, rid) {
    const j = await this.http('POST', tipo.toLowerCase(), rid ? { requestid: rid } : {}, payload);
    if (!j[tipo]) throw new QpError('qbo_respuesta', JSON.stringify(j).slice(0, 300));
    return j[tipo];
  }
  async update(tipo, payload) { return this.create(tipo, payload, null); }
  async reporte(nombre, params) { return this.http('GET', `reports/${nombre}`, params); }
}

// ---------------------------------------------------------------- mayor de Magaya por documento (para el cuadre)
function __qpMayor(d, L) {
  const out = [];
  if (['Invoice', 'CreditMemo', 'Bill', 'BillCredit'].includes(d.rt)) {
    const s = d.rt === 'Invoice' ? -1 : d.rt === 'CreditMemo' ? 1 : d.rt === 'Bill' ? 1 : -1;
    for (const l of d.lines) { out.push([L.ck(l.acct), s * l.h]); if (l.taxH) out.push([L.ck(l.taxAcct), s * l.taxH]); }
    out.push([L.ck(d.hdr), -s * d.th]);
    return out;
  }
  let t = 0;
  for (const x of L.asientoDe(d)) { out.push([x.num, x.h]); t += x.h; }
  if (t && d.cur !== 'PEN') out.push(['N:exchange gains and losses', -t]);
  return out;
}

async function __qpFilas(where, params) {
  const pool = await __qpPool();
  const rq = pool.request();
  for (const [k, [t, v]] of Object.entries(params)) rq.input(k, t, v);
  const r = await rq.query(`SELECT guid, tx_type, root_tag, number, CONVERT(varchar(10), range_day, 23) AS range_day, xml
    FROM dbo.qb_hist_magaya_raw WHERE company = 'PE' AND ${where}`);
  return r.recordset;
}
const __qpDia = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// ---------------------------------------------------------------- una corrida
let __qpCorriendo = false;
async function __qpCorrer({ desde, hasta, limiteMs, avanzarCursor = false, log = console.log }) {
  if (__qpCorriendo) return { ok: false, error: 'ya hay una corrida en esta instancia' };
  __qpCorriendo = true;
  const pool = await __qpPool();
  const tx = new __mssqlQP.Transaction(pool);
  await tx.begin();
  try {
    const lock = await new __mssqlQP.Request(tx).input('r', __mssqlQP.NVarChar(255), 'qbo-peru-cargador')
      .query("DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource = @r, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 0; SELECT @rc AS rc;");
    if ((lock.recordset[0]?.rc ?? -1) < 0) { await tx.rollback(); return { ok: false, error: 'otra instancia está cargando' }; }
    await __qpAsegurar();
    const cfg = { ...__QP_CONFIG_DEF, ...(await __qpLeerJson('config.json', {})) };
    const estado = new __QpEstado();
    await estado.cargar();
    const qbo = new __QpQbo(await __qpConectar());
    const L = new QpCargador({ qbo, estado, log });
    await L.cargarCatalogos();
    if (!L.cuentas.has(QP_PUENTE_NUM)) {
      const a = await qbo.create('Account', { Name: 'PUENTE TC MAGAYA (no usar)', AcctNum: QP_PUENTE_NUM, AccountType: 'Other Current Asset', AccountSubType: 'OtherCurrentAssets',
        Description: 'Cuenta técnica de la carga Magaya Perú: lleva el tipo de cambio exacto de Magaya. Saldo siempre 0.' }, null);
      L.cuentas.set(QP_PUENTE_NUM, { Id: a.Id, type: a.AccountType, cur: 'PEN', Name: a.Name, Active: true, SyncToken: a.SyncToken });
    }
    const t0 = Date.now();
    const resumen = { inicio: new Date().toISOString(), ventanas: [], pendientesAntes: (cfg.pendientes || []).length };
    // 0) reclasificación de CxC de documentos ya creados sin ella (facturas, notas de crédito y cobros nativos)
    {
      const faltan = [];
      for (const [k, v] of estado.map) if (k.startsWith('doc|') && v && !v.rc && ['Invoice', 'CreditMemo', 'Payment'].includes(v.t)) faltan.push(k.split('|')[1]);
      resumen.rcFaltan = faltan.length; resumen.rcHechos = 0; resumen.rcErr = [];
      for (let i = 0; i < faltan.length && Date.now() - t0 < limiteMs / 2; i += 100) {
        const lote = faltan.slice(i, i + 100);
        const ps = {}; lote.forEach((g, j) => { ps['g' + j] = [__mssqlQP.NVarChar(80), g]; });
        for (const r of await __qpFilas(`guid IN (${lote.map((_, j) => '@g' + j).join(',')})`, ps)) {
          try { const d = qpParse(r); if (await L.reclasificarCxc(d)) resumen.rcHechos++; }
          catch (e) { if (resumen.rcErr.length < 20) resumen.rcErr.push({ guid: r.guid, e: String(e.message || e).slice(0, 300) }); }
        }
        await estado.flush();
      }
    }
    // 1) pendientes de corridas anteriores (dependían de algo no cargado)
    const pend = cfg.pendientes || [];
    if (pend.length) {
      const guids = [...new Set(pend)].slice(0, 2000);
      const filas = [];
      for (let i = 0; i < guids.length; i += 200) {
        const lote = guids.slice(i, i + 200);
        const ps = {}; lote.forEach((g, j) => { ps['g' + j] = [__mssqlQP.NVarChar(80), g]; });
        filas.push(...(await __qpFilas(`guid IN (${lote.map((_, j) => '@g' + j).join(',')})`, ps)));
      }
      for (const r of qpOrdenar(filas)) await L.procesar(r);
    }
    // 2) ventanas nuevas
    let d0 = desde || cfg.cursor;
    const fin = hasta || cfg.hasta;
    const esperas = new Set();
    while (d0 <= fin && Date.now() - t0 < limiteMs) {
      const d1 = __qpDia(d0, (cfg.ventanaDias || 7) - 1) > fin ? fin : __qpDia(d0, (cfg.ventanaDias || 7) - 1);
      const filas = await __qpFilas('range_day >= @d AND range_day <= @h', { d: [__mssqlQP.VarChar(10), d0], h: [__mssqlQP.VarChar(10), d1] });
      const orden = qpOrdenar(filas);
      const antes = { ...L.res, errs: undefined, porTipo: undefined };
      for (let pasada = 0; pasada < 3; pasada++) {
        let nuevos = 0;
        for (const r of orden) {
          if (Date.now() - t0 > limiteMs + 120000) break;
          const x = await L.procesar(r);
          if (x === 'espera') esperas.add(r.guid); else { esperas.delete(r.guid); if (x !== 'ya') nuevos++; }
        }
        await estado.flush();
        if (!nuevos) break;
      }
      L.res.esperas = 0;
      resumen.ventanas.push({ desde: d0, hasta: d1, docs: filas.length, creados: L.res.creados - antes.creados, errores: L.res.errores - antes.errores });
      d0 = __qpDia(d1, 1);
      if (avanzarCursor) cfg.cursor = d0;
    }
    await estado.flush();
    // pendientes: los que siguen esperando (de antes y de ahora)
    const sigue = [];
    for (const g of new Set([...pend, ...esperas])) if (!(await estado.get(`doc|${g}|`))) sigue.push(g);
    if (avanzarCursor || pend.length || esperas.size) {
      const cfg2 = { ...cfg, ...(await __qpLeerJson('config.json', {})), pendientes: sigue };
      if (avanzarCursor) cfg2.cursor = cfg.cursor;
      await __qpEscribirJson('config.json', cfg2);
    }
    resumen.fin = new Date().toISOString();
    resumen.res = { ...L.res, errs: undefined };
    resumen.pendientes = sigue.length;
    resumen.pendientesDet = sigue.slice(0, 60).map((g) => ({ g, m: (L.esperaMsg || {})[g] || null }));
    resumen.llamadasQbo = qbo.llamadas; resumen.qboStats = qbo.stats; resumen.qboMs = qbo.ms; resumen.msTotal = Date.now() - t0;
    resumen.errs = L.res.errs.slice(0, 200);
    await __qpEscribirJson(`corridas/${resumen.inicio.replace(/[:.]/g, '-')}.json`, resumen);
    await __qpEscribirJson('ultima.json', resumen);
    await tx.commit();
    return { ok: true, ...resumen };
  } catch (e) {
    try { await tx.rollback(); } catch {}
    throw e;
  } finally { __qpCorriendo = false; }
}

// Cuadre: movimiento en soles por cuenta según Magaya (documentos no anulados) y qué quedó cargado en QBO.
async function __qpCuadre(desde, hasta) {
  await __qpAsegurar();
  const estado = new __QpEstado(); await estado.cargar();
  const L = new QpCargador({ qbo: { query: async () => [], create: async () => ({}) }, estado });
  L.cuentas = new Map(); L.curCuenta = () => 'PEN'; L.esAR = () => false; L.esAP = () => false;
  // range_day = inicio de la ventana de extracción (7 días): se lee una semana antes y se filtra por la FECHA del documento
  const filas = await __qpFilas('range_day >= @d AND range_day <= @h', { d: [__mssqlQP.VarChar(10), __qpDia(desde, -7)], h: [__mssqlQP.VarChar(10), hasta] });
  const mag = {}, cargado = {}; let docs = 0, anulados = 0, sinCargar = [], errores = [];
  for (const r of filas) {
    let d; try { d = qpParse(r); } catch (e) { errores.push({ guid: r.guid, e: String(e.message || e) }); continue; }
    if (d.date < desde || d.date > hasta) continue;
    if (d.void) { anulados++; continue; }
    docs++;
    const hit = await estado.get(`doc|${d.guid}|`);
    if (!hit) sinCargar.push({ guid: d.guid, rt: d.rt, num: d.number, dia: r.range_day });
    try { for (const [k, h] of __qpMayor(d, L)) { mag[k] = (mag[k] || 0) + h; if (hit) cargado[k] = (cargado[k] || 0) + h; } }
    catch (e) { errores.push({ guid: d.guid, rt: d.rt, num: d.number, e: String(e.message || e) }); }
  }
  return { desde, hasta, docs, anulados, sinCargar: sinCargar.length, sinCargarMuestra: sinCargar.slice(0, 15), errores: errores.slice(0, 40), magayaCentavos: mag, cargadoCentavos: cargado };
}

// Comparación contra QuickBooks: Balance de comprobación de QBO (Id -> número Magaya) vs mayor de Magaya en soles.
// Cuentas de balance: acumulado hasta "hasta"; de resultados: desde el 1-ene del año de "hasta" (igual que el reporte de QBO).
async function __qpComparar(hasta) {
  await __qpAsegurar();
  const desdePL = hasta.slice(0, 4) + '-01-01';
  const qbo = new __QpQbo(await __qpConectar());
  const estado = new __QpEstado(); await estado.cargar();
  const C = new QpCargador({ qbo, estado }); await C.cargarCatalogos();
  const idKey = new Map(); const tipo = new Map();
  for (const [k, a] of C.cuentas) { if (!idKey.has(a.Id) || !String(idKey.get(a.Id)).match(/^\d/)) idKey.set(a.Id, k); tipo.set(k, a.type); }
  const PL = new Set(['Income', 'Other Income', 'Expense', 'Other Expense', 'Cost of Goods Sold']);
  const rep = await qbo.reporte('TrialBalance', { start_date: desdePL, end_date: hasta, accounting_method: 'Accrual' });
  const q = {}; const sinMapa = [];
  const num = (v) => Math.round(Number(String(v || '0').replace(/,/g, '')) * 100) || 0;
  const recorrer = (rows) => { for (const r of rows || []) {
    if (r.Rows) recorrer(r.Rows.Row);
    if (r.type === 'Data' && r.ColData) { const c = r.ColData; const k = idKey.get(String(c[0].id)) || ('QBO:' + c[0].id + ' ' + c[0].value); q[k] = (q[k] || 0) + num(c[1].value) - num(c[2].value); if (!idKey.has(String(c[0].id))) sinMapa.push(c[0].value); }
  } };
  recorrer(rep?.Rows?.Row);
  const Lm = new QpCargador({ qbo: { query: async () => [], create: async () => ({}) }, estado });
  Lm.cuentas = new Map(); Lm.curCuenta = () => 'PEN'; Lm.esAR = () => false; Lm.esAP = () => false;
  const filas = await __qpFilas('range_day <= @h', { h: [__mssqlQP.VarChar(10), hasta] });
  const mag = {}, car = {}; let docs = 0, sinCargar = 0; const errores = [];
  for (const r of filas) {
    let d; try { d = qpParse(r); } catch (e) { errores.push({ guid: r.guid, e: String(e.message || e) }); continue; }
    if (d.void || d.date > hasta) continue;
    docs++;
    const hit = await estado.get(`doc|${d.guid}|`); if (!hit) sinCargar++;
    try { for (const [k, h] of __qpMayor(d, Lm)) { if (PL.has(tipo.get(k)) && d.date < desdePL) continue; mag[k] = (mag[k] || 0) + h; if (hit) car[k] = (car[k] || 0) + h; } }
    catch (e) { errores.push({ guid: d.guid, rt: d.rt, num: d.number, e: String(e.message || e) }); }
  }
  const ks = new Set([...Object.keys(q), ...Object.keys(mag)]);
  const dif = [];
  for (const k of ks) { const a = q[k] || 0, b = car[k] || 0, m = mag[k] || 0; if (a !== b || b !== m) dif.push({ k, tipo: tipo.get(k) || null, qbo: a, cargado: b, magaya: m, qboMenosCargado: a - b }); }
  dif.sort((x, y) => Math.abs(y.qboMenosCargado) - Math.abs(x.qboMenosCargado));
  const sum = (o, f) => Object.entries(o).filter(([k]) => f(tipo.get(k))).reduce((t, [, v]) => t + v, 0);
  const res = (o) => ({ ingresos: sum(o, (t) => t === 'Income' || t === 'Other Income'), costo: sum(o, (t) => t === 'Cost of Goods Sold'), gastos: sum(o, (t) => t === 'Expense' || t === 'Other Expense'), cxc: sum(o, (t) => t === 'Accounts Receivable'), cxp: sum(o, (t) => t === 'Accounts Payable') });
  return { hasta, desdePL, docs, sinCargar, cuentasIguales: ks.size - dif.length, cuentasConDiferencia: dif.length, totales: { qbo: res(q), cargado: res(car), magaya: res(mag) }, sinMapa: sinMapa.slice(0, 20), errores: errores.slice(0, 20), dif: dif.slice(0, 80) };
}

const __qpPausados = (process.env.TIMERS_PAUSADOS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
if (process.env.FN_TIMERS_OFF !== '1' && !__qpPausados.includes(__QPC.timer)) {
  __appQP.timer(__QPC.timer, {
    schedule: '0 3-53/10 * * * *',
    handler: async () => {
      try {
        await __qpAsegurar();
        const cfg = { ...__QP_CONFIG_DEF, ...(await __qpLeerJson('config.json', {})) };
        if (!cfg.activo) return;
        if (cfg.cursor > cfg.hasta && !(cfg.pendientes || []).length) return;
        const r = await __qpCorrer({ limiteMs: (cfg.minutos || 8) * 60000, avanzarCursor: true });
        console.log('[qbo-peru]', JSON.stringify({ ...r, errs: undefined, ventanas: (r.ventanas || []).length }));
      } catch (e) { console.log('[qbo-peru] error', String(e.message || e)); }
    },
  });
}

__appQP.http('qbo-peru', {
  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'qbo-peru',
  handler: async (req) => {
    const k = process.env.FN_SYSTEM_KEY;
    if (!k || req.headers.get('x-gloval-system-key') !== k) return { status: 401, jsonBody: { error: 'No autorizado' } };
    try {
      await __qpAsegurar();
      const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
      const fecha = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
      if (body.accion === 'config') {
        const cfg = { ...__QP_CONFIG_DEF, ...(await __qpLeerJson('config.json', {})) };
        for (const c of ['activo', 'cursor', 'hasta', 'ventanaDias', 'minutos', 'pendientes']) if (c in body) cfg[c] = body[c];
        await __qpEscribirJson('config.json', cfg);
        return { jsonBody: { ok: true, config: { ...cfg, pendientes: (cfg.pendientes || []).length } } };
      }
      if (body.accion === 'correr') {
        // Corrida a pedido (prueba): una ventana de fechas, máx. ~3 min. No mueve el cursor del timer.
        if (!fecha(body.desde) || !fecha(body.hasta)) return { status: 400, jsonBody: { error: 'desde, hasta (YYYY-MM-DD)' } };
        const r = await __qpCorrer({ desde: body.desde, hasta: body.hasta, limiteMs: Math.min(Number(body.segundos) || 150, 180) * 1000 });
        return { jsonBody: r };
      }
      if (body.accion === 'consulta') {
        // Solo lectura en QBO Perú (select ... de la API de QBO)
        const q = String(body.q || '');
        if (!/^select /i.test(q)) return { status: 400, jsonBody: { error: 'solo select' } };
        const qbo = new __QpQbo(await __qpConectar());
        const rows = await qbo.query(q);
        return { jsonBody: { n: rows.length, rows: rows.slice(0, Number(body.max) || 200) } };
      }
      if (body.accion === 'reporte') {
        const qbo = new __QpQbo(await __qpConectar());
        return { jsonBody: await qbo.reporte(String(body.nombre || 'TrialBalance').replace(/[^A-Za-z]/g, ''), body.params || {}) };
      }
      if (body.accion === 'cuadre') {
        if (!fecha(body.desde) || !fecha(body.hasta)) return { status: 400, jsonBody: { error: 'desde, hasta' } };
        return { jsonBody: await __qpCuadre(body.desde, body.hasta) };
      }
      if (body.accion === 'doc') {
        // Solo lectura: fila(s) crudas de Magaya PE por GUID + documento interpretado
        const gs = (body.guids || [body.guid]).filter(Boolean).slice(0, 20);
        const ps = {}; gs.forEach((g, j) => { ps['g' + j] = [__mssqlQP.NVarChar(80), String(g)]; });
        const filas = gs.length ? await __qpFilas(`guid IN (${gs.map((_, j) => '@g' + j).join(',')})`, ps) : [];
        const max = Math.min(Number(body.maxXml) || 6000, 60000);
        return { jsonBody: filas.map((r) => { let d = null; try { d = qpParse(r); } catch (e) { d = { error: String(e.message || e) }; } return { guid: r.guid, tx_type: r.tx_type, number: r.number, range_day: r.range_day, d, xml: String(r.xml || '').slice(0, max) }; }) };
      }
      if (body.accion === 'cuenta') {
        // Actualización parcial de una cuenta QBO Perú (número, nombre, padre, descripción). Guarda la versión anterior en el blob.
        const qbo = new __QpQbo(await __qpConectar());
        const q = await qbo.query(`select * from Account where Id = '${String(body.id).replace(/\D/g, '')}'`);
        if (!q.length) return { status: 404, jsonBody: { error: 'no existe' } };
        await __qpEscribirJson(`reversa/cuenta-${q[0].Id}-${Date.now()}.json`, q[0]);
        const p = { Id: q[0].Id, SyncToken: q[0].SyncToken, sparse: true, Name: body.Name ?? q[0].Name };
        for (const c of ['AcctNum', 'Description']) if (c in body) p[c] = body[c];
        if ('ParentId' in body) { if (body.ParentId) { p.SubAccount = true; p.ParentRef = { value: String(body.ParentId) }; } else p.SubAccount = false; }
        return { jsonBody: { antes: { Id: q[0].Id, AcctNum: q[0].AcctNum, Name: q[0].Name, ParentRef: q[0].ParentRef || null }, despues: await qbo.update('Account', p) } };
      }
      if (body.accion === 'mover_je') {
        // Mueve las líneas de asientos (JournalEntry) de la cuenta "de" a la cuenta "a" (Id QBO), un lote por llamada.
        const qbo = new __QpQbo(await __qpConectar());
        const de = String(body.de), a = String(body.a), max = Math.min(Number(body.max) || 150, 400);
        const rep = await qbo.reporte('GeneralLedger', { account: de, start_date: body.desde || '2020-01-01', end_date: body.hasta || '2027-12-31', columns: 'txn_type,doc_num', accounting_method: 'Accrual' });
        const ids = new Set();
        const rec = (rows) => { for (const r of rows || []) { if (r.Rows) rec(r.Rows.Row); if (r.type === 'Data' && r.ColData) { const c = r.ColData[0]; if (c.id && /Journal|diario/i.test(c.value || '')) ids.add(c.id); } } };
        rec(rep?.Rows?.Row);
        const hechos = [], errs = [];
        for (const id of [...ids].slice(0, max)) {
          try {
            const je = (await qbo.query(`select * from JournalEntry where Id = '${id}'`))[0];
            if (!je) continue;
            let n = 0;
            for (const l of je.Line || []) if (l.JournalEntryLineDetail?.AccountRef?.value === de) { l.JournalEntryLineDetail.AccountRef = { value: a }; n++; }
            if (!n) continue;
            await qbo.update('JournalEntry', je);
            hechos.push(id);
          } catch (e) { errs.push({ id, e: String(e.message || e).slice(0, 300) }); }
        }
        return { jsonBody: { encontrados: ids.size, movidos: hechos.length, errs: errs.slice(0, 20) } };
      }
      if (body.accion === 'comparar') {
        if (!fecha(body.hasta)) return { status: 400, jsonBody: { error: 'hasta (YYYY-MM-DD)' } };
        return { jsonBody: await __qpComparar(body.hasta) };
      }
      if (body.accion === 'estado_clave') {
        const estado = new __QpEstado(); await estado.cargar();
        const ks = (body.claves || []).slice(0, 500);
        return { jsonBody: { total: estado.map.size, valores: Object.fromEntries(ks.map((x) => [x, estado.map.get(x) ?? null])) } };
      }
      const cfg = { ...__QP_CONFIG_DEF, ...(await __qpLeerJson('config.json', {})) };
      return { jsonBody: { config: { ...cfg, pendientes: (cfg.pendientes || []).length }, ultima: await __qpLeerJson('ultima.json', null) } };
    } catch (e) {
      return { status: 500, jsonBody: { error: String(e.message || e).slice(0, 800) } };
    }
  },
});
// ===== fin QBO-PERU =====
