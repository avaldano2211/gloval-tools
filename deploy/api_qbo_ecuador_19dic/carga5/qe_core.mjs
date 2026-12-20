// ============================================================================================
// QBO ECUADOR — núcleo (copia del de Perú, moneda base USD) (sin Azure): Magaya Perú (XML) -> payloads QuickBooks Online Perú.
// Hilo "Migrar contabilidad de Perú de Magaya a QuickBooks" (17-dic-2026).
// Moneda base PEN. Documentos en USD: montos en USD y tasa (PEN por USD) elegida para que
// QuickBooks redondee cada línea EXACTAMENTE al monto en soles de Magaya.
// Cuentas por NÚMERO Magaya (= AcctNum de QBO Perú). IGV en líneas aparte a su cuenta.
// Asientos con cuentas en dólares: un asiento USD por línea en dólares contra la cuenta puente
// (QE_PUENTE) + un asiento PEN con el resto; la puente queda en cero.
// ============================================================================================
import { XMLParser as __qeXMLParser } from 'fast-xml-parser';

const __qeParser = new __qeXMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@', parseTagValue: false, parseAttributeValue: false,
  trimValues: true, isArray: (name) => ['Charge', 'AccountItemLine', 'CheckLine', 'DepositLine', 'PaymentLine',
    'JournalEntryLine', 'PaymentItem', 'DepositItem'].includes(name),
});

// ---- dinero en centavos (enteros) para no perder precisión
function __qeC(s) { // "123.456" -> centavos redondeados mitad arriba (lejos de cero)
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
function __qeTxt(v) { if (v === undefined || v === null) return null; if (typeof v === 'object') v = v['#text']; return v === undefined ? null : String(v); }
function __qeDec(s) { const t = __qeTxt(s); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? n : null; }
const __qeMoney = (c) => Number((c / 100).toFixed(2));

function __qeAcct(a) {
  if (!a || typeof a !== 'object') return null;
  return { num: __qeTxt(a.Number), name: __qeTxt(a.Name), type: __qeTxt(a.Type), cur: a.Currency ? a.Currency['@Code'] || null : null };
}
function __qeEnt(e) {
  if (!e || typeof e !== 'object') return null;
  const g = e['@GUID'] || null, n = __qeTxt(e.Name);
  if (!g && !n) return null;
  return { guid: g || ('NAME:' + String(n).trim().toUpperCase()), name: (n || g).trim(), type: __qeTxt(e.Type) || '' };
}
function __qeDate(s) { const m = /^(\d{4}-\d{2}-\d{2})/.exec(__qeTxt(s) || ''); return m ? m[1] : null; }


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

// ---- parseo de un documento Magaya Perú
export function qeParse(row) {
  const obj = __qeParser.parse(row.xml);
  const rt = Object.keys(obj).find((k) => !k.startsWith('?'));
  const r = obj[rt];
  const cur = (r.Currency && r.Currency['@Code']) || (r.TotalAmount && r.TotalAmount['@Currency']) || 'USD';
  const doc = {
    guid: r['@GUID'], tx: row.tx_type, rt, number: __qeTxt(r.Number) || '', subtype: __qeTxt(r.Type),
    date: __qeDate(r.CreatedOn) || row.range_day, due: __qeDate(r.DueDate), memo: __qeTxt(r.Notes) || '',
    status: __qeTxt(r.Status) || '', cur, mrate: __qeDec(r.ExchangeRate) || 1,
    th: __qeC(r.TotalAmount), tf: __qeC(r.TotalAmountInCurrency),
    entity: __qeEnt(r.Entity), hdr: __qeAcct(r.Account || r.GLAccount), bank: __qeAcct(r.BankAccount),
    credH: __qeC(r.CreditAmount), credF: __qeC(r.CreditAmountInCurrency),
    lines: [], apps: [], depositGuid: __qeTxt(r.DepositGUID),
  };
  if (doc.tf === null) doc.tf = doc.th;
  if (rt === 'JournalEntry') {
    if (doc.th === null) doc.th = __qeC(r.TotalDebitAmount);
    for (const jl of (r.JournalEntryLines && r.JournalEntryLines.JournalEntryLine) || []) {
      const a = __qeAcct(jl.Account);
      const h = (__qeC(jl.DebitAmount) || 0) - (__qeC(jl.CreditAmount) || 0);
      doc.lines.push({ kind: 'je', acct: a, h, rate: __qeDec(jl.ExchangeRate) || 1, desc: __qeTxt(jl.Description) || '', entity: __qeEnt(jl.Entity) });
    }
  }
  for (const ch of (r.Charges && r.Charges.Charge) || []) {
    const cd = ch.ChargeDefinition || {};
    const td = ch.TaxDefinition || null;
    doc.lines.push({
      kind: 'charge', acct: __qeAcct(cd.AccountDefinition), h: __qeC(ch.Amount), f: __qeC(ch.AmountInCurrency),
      taxH: __qeC(ch.TaxAmount), taxF: __qeC(ch.TaxAmountInCurrency),
      taxAcct: td ? __qeAcct(td.LiabilityAccount || td.AssetAccount) : null, taxCode: td ? __qeTxt(td.Code) : null,
      code: __qeTxt(cd.Code) || '', itemDesc: __qeTxt(cd.Description) || '', desc: __qeTxt(ch.Description) || '',
      taxes: __qeImpuestos(td, __qeC(ch.Amount), __qeC(ch.AmountInCurrency), __qeC(ch.TaxAmount), __qeC(ch.TaxAmountInCurrency), __qeC(ch.RetentionAmount), __qeC(ch.RetentionAmountInCurrency)),
      lcur: ch.Currency ? ch.Currency['@Code'] : null, isCredit: __qeTxt(ch.IsCredit) === 'true', entity: __qeEnt(ch.Entity),
    });
  }
  const lineas = (tag, sub, amt) => {
    for (const el of (r[tag] && r[tag][sub]) || []) {
      const td = el.TaxDefinition || null;
      doc.lines.push({ kind: tag, acct: __qeAcct(el.Account), h: __qeC(el[amt]), f: __qeC(el[amt + 'InCurrency']),
        taxH: __qeC(el.TaxAmount), taxF: __qeC(el.TaxAmountInCurrency), taxAcct: td ? __qeAcct(td.LiabilityAccount || td.AssetAccount) : null,
        taxes: __qeImpuestos(td, __qeC(el[amt]), __qeC(el[amt + 'InCurrency']), __qeC(el.TaxAmount), __qeC(el.TaxAmountInCurrency), __qeC(el.RetentionAmount), __qeC(el.RetentionAmountInCurrency)),
        desc: __qeTxt(el.Description) || '', code: '', itemDesc: '', entity: __qeEnt(el.Entity) });
    }
  };
  lineas('AccountItemLines', 'AccountItemLine', 'Amount');
  lineas('CheckLines', 'CheckLine', 'AmountPaid');
  lineas('DepositLines', 'DepositLine', 'DepositAmount');
  lineas('PaymentLines', 'PaymentLine', 'PaymentAmount');
  for (const pi of (r.PaymentItems && r.PaymentItems.PaymentItem) || []) {
    if (!__qeC(pi.AmountPaid) && !__qeC(pi.AmountPaidInCurrency)) continue; // aplicación en 0 (p. ej. a una factura en 0): no mueve nada
    doc.apps.push({ guid: __qeTxt(pi.ItemPaidGUID), type: __qeTxt(pi.Type), number: __qeTxt(pi.Number) || '',
      h: __qeC(pi.AmountPaid), f: __qeC(pi.AmountPaidInCurrency), date: __qeDate(pi.CreatedOn) });
  }
  for (const di of (r.DepositItems && r.DepositItems.DepositItem) || []) {
    doc.apps.push({ guid: __qeTxt(di.PaymentGUID), type: 'Payment', number: __qeTxt(di.Number) || '',
      h: __qeC(di.PaymentAmount), f: __qeC(di.PaymentAmountInCurrency), date: __qeDate(di.CreatedOn) });
  }
  for (const l of doc.lines) if (l.f === null || l.f === undefined) l.f = doc.cur === 'USD' ? l.h : null;
  for (const l of doc.lines) for (const x of l.taxes || []) if (x.f === null || x.f === undefined) x.f = doc.cur === 'USD' ? x.h : null;
  for (const a of doc.apps) if (a.f === null || a.f === undefined) a.f = doc.cur === 'USD' ? a.h : null;
  doc.void = /void/i.test(doc.status);
  return doc;
}

// ---- tasa: PEN por unidad extranjera tal que round(f*R) == h para cada par (centavos)
// Intervalo de R por par: [(h-0.5)/f, (h+0.5)/f) en centavos. Devuelve R con <=10 decimales o null.
export function qeRate(pairs, hint) {
  let lo = -Infinity, hi = Infinity;
  const ps = pairs.filter((p) => p.f !== 0 || p.h !== 0);
  for (const { f, h } of ps) {
    if (f === 0) return null; // monto en soles sin dólares: imposible en un documento en dólares
    const a = (Math.abs(h) - 0.5) / Math.abs(f), b = (Math.abs(h) + 0.5) / Math.abs(f);
    if (Math.sign(f) !== Math.sign(h) && h !== 0) return null;
    lo = Math.max(lo, a); hi = Math.min(hi, b);
  }
  if (!(lo < hi)) return null;
  const ok = (R) => ps.every(({ f, h }) => __qeRound(Math.abs(f) * R) === Math.abs(h));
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
function __qeRound(x) { return Math.round(x + 1e-9); }

// ---- clasificación: qué documentos QBO produce cada documento Magaya
export function qeClasificar(d) {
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

export const QE_ORDEN = { Invoice: 1, CreditMemo: 1, Bill: 2, BillCredit: 2, JournalEntry: 3, Payment: 4, RefundPayment: 4, Check: 5, Deposit: 6 };

// ---- partir un monto en dólares en 2..6 partes (mismo signo, no cero) para que la suma de sus
// redondeos a soles con la tasa R dé EXACTAMENTE h. Devuelve [f] si no hace falta, o null.
export function qePartir(f, h, R) {
  const s = Math.sign(f) || 1, F = Math.abs(f), H = Math.abs(h);
  const r = (x) => __qeRound(x * R);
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
export function qePlan(pairs, hint) {
  const R0 = qeRate(pairs, hint);
  if (R0) return { R: R0, partes: pairs.map((p) => [p.f]) };
  // candidato: la tasa que respeta la línea más grande; si no, la pista
  const orden = [...pairs].filter((p) => p.f).sort((a, b) => Math.abs(b.f) - Math.abs(a.f));
  const cands = [];
  if (orden[0]) { const R = qeRate([orden[0]], hint); if (R) cands.push(R); }
  if (hint) cands.push(Number(hint.toFixed(7)));
  for (const R of cands) {
    const partes = [];
    let ok = true;
    for (const p of pairs) {
      if (!p.f && !p.h) { partes.push([]); continue; }
      if (!p.f) { ok = false; break; }
      const x = qePartir(p.f, p.h, R);
      if (!x) { ok = false; break; }
      partes.push(x);
    }
    if (ok) return { R, partes };
  }
  return null;
}
