import fs from 'fs';
import { qeParse } from './qe_core.mjs';
import { QeCargador, qeOrdenar, QE_PUENTE_NUM } from './qe_loader.mjs';
const rows = fs.readFileSync(process.argv[2], 'utf8').trim().split('\n').map((l) => JSON.parse(l));
// catálogo de cuentas sintético desde el XML
const cuentas = new Map(); const tmap = { AccountReceivable: 'Accounts Receivable', AccountPayable: 'Accounts Payable', BankAccount: 'Bank', Income: 'Income', CostOfGoodsSold: 'Cost of Goods Sold', Expense: 'Expense' };
for (const r of rows) for (const m of r.xml.matchAll(/<Type>(\w+)<\/Type><Name>[^<]*<\/Name><Number>(\d+)<\/Number><Currency Code="(\w+)"/g)) if (!cuentas.has(m[2])) cuentas.set(m[2], { Id: 'A' + m[2], type: tmap[m[1]] || 'Other Current Liability', cur: m[3], Name: m[2] });
for (const r of rows) for (const m of r.xml.matchAll(/<Type>(\w+)<\/Type><Name>([^<]*)<\/Name><Currency Code="(\w+)"/g)) { const k = 'N:' + m[2].trim().toLowerCase(); if (!cuentas.has(k)) cuentas.set(k, { Id: 'A' + k, type: tmap[m[1]] || 'Other Current Asset', cur: m[3], Name: m[2] }); }
cuentas.set('N:exchange gains and losses', { Id: 'AN:exchange gains and losses', type: 'Expense', cur: 'USD', Name: 'Exchange Gains and Losses' });
cuentas.set('1010201001', { Id: 'A1010201001', type: 'Accounts Receivable', cur: 'USD', Name: '1010201001' }); cuentas.set('X1213', { Id: 'A1213', type: 'Accounts Receivable', cur: 'USD', Name: 'X1213' }); cuentas.set('N:qbo ganancias o perdidas de cambio', { Id: 'AFXQ', type: 'Other Expense', cur: 'USD', Name: 'FXQ' });
cuentas.set(QE_PUENTE_NUM, { Id: 'APUENTE', type: 'Other Current Asset', cur: 'USD', Name: 'PUENTE' });
const store = new Map(); let id = 0; const creados = [];
const qbo = { update: async (t,p)=>({SyncToken:'2',Name:p.Name||'x'}), query: async (q) => { const m = String(q).match(/from Payment where Id = '(\d+)'/); if (m) { const o = creados.find((c) => c.Id === m[1]); return o ? [{ Line: o.p.Line }] : []; } return []; }, create: async (t, p) => { const o = { Id: String(++id), t, p }; if (t === 'Invoice' || t === 'CreditMemo') { const R = p.ExchangeRate || 1; const T = p.Line.reduce((a, l) => a + Math.round(l.Amount * 100), 0); o.HomeTotalAmt = Math.round(T * R + 1e-9) / 100; } if (['Invoice','CreditMemo','Payment'].includes(t)) o.ARAccountRef = { value: (p.CurrencyRef?.value || 'USD') === 'USD' ? 'A1010201001' : 'A1213' }; creados.push(o); return o; } };
const estado = { get: async (k) => store.get(k), put: async (k, v) => store.set(k, v) };
const L = new QeCargador({ qbo, estado, dry: true });
L.cuentas = cuentas; L.nombres = new Set(); L.sistemaIds = new Set();
const orden = qeOrdenar(rows);
for (let pasada = 0; pasada < 3; pasada++) for (const r of orden) await L.procesar(r);
console.log(JSON.stringify({ ...L.res, errs: undefined }, null, 0));
const ec = {}; for (const e of L.res.errs) ec[e.code] = (ec[e.code] || 0) + 1; console.log(ec);
for (const e of L.res.errs.slice(0, 12)) console.log(e.rt, e.num, e.code, e.msg.slice(0, 160));
// ---- simulación de lo que QBO registraría en soles, por cuenta; vs Magaya
const byId = new Map(creados.map((c) => [c.Id, c]));
const acctOfItem = new Map(); for (const [k, v] of store) if (k.startsWith('item|')) acctOfItem.set(v.id, k.split('|')[2]);
const qGL = new Map(); const add = (a, h) => qGL.set(a, (qGL.get(a) || 0) + h);
const rnd = (x) => Math.round(x + 1e-9);
const docR = new Map(); // id -> {R}
for (const c of creados) {
  const p = c.p; const R = p.ExchangeRate || 1; const cents = (x) => Math.round(x * 100);
  const H = (amt) => rnd(Math.abs(cents(amt)) * R) * Math.sign(amt);
  if (c.t === 'Invoice' || c.t === 'CreditMemo') { const s = c.t === 'Invoice' ? 1 : -1; let tot = 0; for (const l of p.Line) { const h = H(l.Amount); tot += h; add(acctOfItem.get(l.SalesItemLineDetail.ItemRef.value), -s * h); } const def = (p.CurrencyRef?.value || 'USD') === 'USD' ? '1010201001' : 'X1213'; const HT = Math.round(c.HomeTotalAmt * 100); add(def, s * HT); add('N:qbo ganancias o perdidas de cambio', s * (tot - HT)); docR.set(c.Id, R); }
  if (c.t === 'Bill' || c.t === 'VendorCredit') { const s = c.t === 'Bill' ? 1 : -1; let tot = 0; for (const l of p.Line) { const h = H(l.Amount); tot += h; add(l.AccountBasedExpenseLineDetail.AccountRef.value.slice(1), s * h); } add(p.APAccountRef?.value?.slice(1) || 'AP?', -s * tot); docR.set(c.Id, R); }
  if (c.t === 'JournalEntry') for (const l of p.Line) { const d = l.JournalEntryLineDetail; add(d.AccountRef.value.slice(1), (d.PostingType === 'Debit' ? 1 : -1) * H(l.Amount)); }
  if (c.t === 'Payment') { const tot = H(p.TotalAmt); add(p.DepositToAccountRef.value.slice(1), tot); let rel = 0; for (const l of p.Line) { const lt = l.LinkedTxn[0]; const r2 = docR.get(lt.TxnId) || 1; rel += (lt.TxnType === 'CreditMemo' ? -1 : 1) * rnd(cents(l.Amount) * r2); } const unap = rnd((cents(p.TotalAmt) - p.Line.reduce((t, l) => t + (l.LinkedTxn[0].TxnType === 'CreditMemo' ? -1 : 1) * cents(l.Amount), 0)) * R); add((p.CurrencyRef?.value || 'USD') === 'USD' ? '1010201001' : 'X1213', -(rel + unap)); add('FX_QBO', -(tot - rel - unap)); }
  if (c.t === 'BillPayment') { const tot = H(p.TotalAmt); add(p.CheckPayment.BankAccountRef.value.slice(1), -tot); let rel = 0; for (const l of p.Line) { const lt = l.LinkedTxn[0]; const r2 = docR.get(lt.TxnId) || 1; rel += (lt.TxnType === 'VendorCredit' ? -1 : 1) * rnd(cents(l.Amount) * r2); } add(p.APAccountRef.value.slice(1), rel); add('FX_QBO', tot - rel); }
  if (c.t === 'Purchase') { let tot = 0; for (const l of p.Line) { const h = H(l.Amount); tot += h; add(l.AccountBasedExpenseLineDetail.AccountRef.value.slice(1), h); } add(p.AccountRef.value.slice(1), -tot); }
}
// Magaya GL de los documentos que sí se cargaron
const mGL = new Map(); const madd = (a, h) => mGL.set(a, (mGL.get(a) || 0) + h);
for (const r of rows) {
  const d = qeParse(r); if (!store.has(`doc|${d.guid}|`)) continue;
  if (['Invoice', 'CreditMemo', 'Bill', 'BillCredit'].includes(d.rt)) {
    const s = d.rt === 'Invoice' ? -1 : d.rt === 'CreditMemo' ? 1 : d.rt === 'Bill' ? 1 : -1; // signo de las líneas (debe +)
    for (const l of d.lines) { madd(L.ck(l.acct), s * l.h); if (l.taxes) { for (const x of l.taxes) madd(L.ck(x.acct), s * x.h); } else if (l.taxH) madd(L.ck(l.taxAcct), s * l.taxH); }
    madd(L.ck(d.hdr), -s * d.th);
  } else { let t = 0; for (const x of L.asientoDe(d)) { madd(x.num, x.h); t += x.h; } if (t && d.cur !== 'USD') madd('N:exchange gains and losses', -t); }
}
let dif = 0; const keys = new Set([...qGL.keys(), ...mGL.keys()]);
for (const k of keys) { if (k === 'PUENTE' || k === 'FX_QBO') { console.log(k, qGL.get(k) || 0); continue; } const a = qGL.get(k) || 0, b = mGL.get(k) || 0; if (a !== b) { dif++; console.log('DIF', k, a, b, a - b); } }
console.log('cuentas', keys.size, 'con diferencia', dif, 'docs QBO', creados.length);
