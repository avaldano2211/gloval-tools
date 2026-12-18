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
export function qpParse(row) {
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
    if (!__qpC(pi.AmountPaid) && !__qpC(pi.AmountPaidInCurrency)) continue; // aplicación en 0 (p. ej. a una factura en 0): no mueve nada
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
export function qpRate(pairs, hint) {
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
export function qpClasificar(d) {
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

export const QP_ORDEN = { Invoice: 1, CreditMemo: 1, Bill: 2, BillCredit: 2, JournalEntry: 3, Payment: 4, RefundPayment: 4, Check: 5, Deposit: 6 };

// ---- partir un monto en dólares en 2..6 partes (mismo signo, no cero) para que la suma de sus
// redondeos a soles con la tasa R dé EXACTAMENTE h. Devuelve [f] si no hace falta, o null.
export function qpPartir(f, h, R) {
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
export function qpPlan(pairs, hint) {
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
