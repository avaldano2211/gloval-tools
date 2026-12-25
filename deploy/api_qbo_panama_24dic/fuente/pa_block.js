// ===== QBO-PA-CLIENTES ayudantes (23-dic-2026) =====
// Datos completos del cliente/proveedor de Magaya (RUC, dirección de facturación, teléfono, correo) para QBO Panamá.
// Lo usa el cargador (entidad0, al crear) y la acción /api/qbo-panama-clientes (completar los ya creados).
function __qacDec(s) {
  if (s === undefined || s === null) return '';
  if (typeof s === 'object') s = s['#text'];
  if (s === undefined || s === null) return '';
  return String(s).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/[\t\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}
const __qacArr = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
// e = objeto de fast-xml-parser de una entidad Magaya (Client, Vendor, ... o <Entity> dentro de un documento)
function __qaEntDet(e) {
  if (!e || typeof e !== 'object') return null;
  const dir = (e.BillingAddress && typeof e.BillingAddress === 'object') ? e.BillingAddress : (e.Address && typeof e.Address === 'object' ? e.Address : null);
  const cf = {};
  for (const c of __qacArr(e.CustomFields && e.CustomFields.CustomField)) {
    const n = c && c.CustomFieldDefinition ? __qacDec(c.CustomFieldDefinition.InternalName) : '';
    if (n) cf[n] = __qacDec(c.Value);
  }
  const det = {
    ruc: __qacDec(e.EntityID),
    calles: dir ? __qacArr(dir.Street).map(__qacDec).filter(Boolean) : [],
    ciudad: dir ? __qacDec(dir.City) : '', provincia: dir ? __qacDec(dir.State) : '', postal: dir ? __qacDec(dir.ZipCode) : '',
    pais: dir ? __qacDec(dir.Country) : '',
    telefono: __qacDec(e.Phone) || (dir ? __qacDec(dir.ContactPhone) : ''),
    movil: __qacDec(e.MobilePhone),
    correo: cf.emails_fact_electronica || __qacDec(e.Email) || (dir ? __qacDec(dir.ContactEmail) : ''),
    tipoId: cf.tipo_identificacion || '',
  };
  return (det.ruc || det.calles.length || det.telefono || det.correo) ? det : null;
}
const __qacCorte = (s, n) => String(s || '').slice(0, n);
function __qacCorreos(s) {
  const ok = String(s || '').replace(/[<>\[\]()"']/g, ' ').split(/[;,\s]+/).map((x) => x.trim()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
  let out = '';
  for (const x of ok) { const t = out ? `${out}, ${x}` : x; if (t.length > 100) break; out = t; }
  return out;
}
// Campos QBO a partir del detalle Magaya. El RUC va como primera línea de la dirección (igual que en las facturas de Magaya)
// y además en PrimaryTaxIdentifier (si QBO Panamá lo acepta). El teléfono también va como línea de la dirección.
function __qacCampos(det, nombre, rol) {
  if (!det) return null;
  const lineas = [];
  const rucNum = String(det.ruc || '').replace(/\s/g, '');
  const yaTieneRuc = rucNum && det.calles.some((c) => c.replace(/\s/g, '').includes(rucNum));
  // RUC (13 dígitos) o cédula (10) de Ecuador; cualquier otro identificador se muestra como "ID"
  const etiqueta = rucNum ? 'RUC' : 'ID'; // Panamá: el identificador de Magaya es el RUC
  if (rucNum && !yaTieneRuc) lineas.push(`${etiqueta}: ${rucNum}`);
  for (const c of det.calles) lineas.push(c);
  const tel = det.telefono || det.movil;
  if (tel && !lineas.some((l) => l.includes(tel))) lineas.push(`Tel: ${tel}`);
  const p = {};
  if (nombre) p.CompanyName = __qacCorte(nombre, 100);
  if (lineas.length || det.ciudad || det.pais) {
    const a = {};
    // QBO admite Line1..Line5; si sobran líneas, la última junta el resto
    const ls = lineas.length > 5 ? [...lineas.slice(0, 4), lineas.slice(4).join(' - ')] : lineas;
    ls.forEach((l, i) => { a['Line' + (i + 1)] = __qacCorte(l, 500); });
    if (det.ciudad) a.City = __qacCorte(det.ciudad, 255);
    if (det.provincia) a.CountrySubDivisionCode = __qacCorte(det.provincia, 255);
    if (det.postal) a.PostalCode = __qacCorte(det.postal, 30);
    if (det.pais) a.Country = __qacCorte(det.pais, 255);
    p.BillAddr = a;
  }
  if (tel) p.PrimaryPhone = { FreeFormNumber: __qacCorte(tel, 30) };
  if (det.movil && det.movil !== tel) p.Mobile = { FreeFormNumber: __qacCorte(det.movil, 30) };
  const em = __qacCorreos(det.correo);
  if (em) p.PrimaryEmailAddr = { Address: em };
  if (rucNum && etiqueta !== 'ID' && rol === 'customer') p.PrimaryTaxIdentifier = rucNum;
  return p;
}
// Crea/actualiza en QBO con los datos completos; si QBO rechaza algún campo (RUC, correo), reintenta sin ese campo.
async function __qacGuardar(fn, base, extra) {
  const intentos = [extra, { ...extra, PrimaryTaxIdentifier: undefined }, { ...extra, PrimaryTaxIdentifier: undefined, PrimaryEmailAddr: undefined }];
  if (!base.Id) intentos.push({}); // al crear: si todo falla, se crea solo con el nombre (como antes)
  let ultimo = null;
  for (const x of intentos) {
    const p = { ...base };
    for (const [k, v] of Object.entries(x || {})) if (v !== undefined) p[k] = v;
    try { return { r: await fn(p, intentos.indexOf(x)), sin: Object.keys(extra || {}).filter((k) => !(k in p)) }; }
    catch (e) { ultimo = e; if (!/qbo_400/.test(String(e.message || e))) throw e; }
  }
  throw ultimo;
}
// ===== fin QBO-PA-CLIENTES ayudantes =====

// ===== QBO-PANAMA núcleo (parser Magaya Panamá + cargador) =====
// ============================================================================================
// QBO ECUADOR — núcleo (copia del de Perú, moneda base USD) (sin Azure): Magaya Perú (XML) -> payloads QuickBooks Online Perú.
// Hilo "Migrar contabilidad de Perú de Magaya a QuickBooks" (17-dic-2026).
// Moneda base PEN. Documentos en USD: montos en USD y tasa (PEN por USD) elegida para que
// QuickBooks redondee cada línea EXACTAMENTE al monto en soles de Magaya.
// Cuentas por NÚMERO Magaya (= AcctNum de QBO Perú). IGV en líneas aparte a su cuenta.
// Asientos con cuentas en dólares: un asiento USD por línea en dólares contra la cuenta puente
// (QA_PUENTE) + un asiento PEN con el resto; la puente queda en cero.
// ============================================================================================
import { XMLParser as __qaXMLParser } from 'fast-xml-parser';

const __qaParser = new __qaXMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@', parseTagValue: false, parseAttributeValue: false,
  trimValues: true, isArray: (name) => ['Charge', 'AccountItemLine', 'CheckLine', 'DepositLine', 'PaymentLine',
    'JournalEntryLine', 'PaymentItem', 'DepositItem'].includes(name),
});

// ---- dinero en centavos (enteros) para no perder precisión
function __qaC(s) { // "123.456" -> centavos redondeados mitad arriba (lejos de cero)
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
function __qaTxt(v) { if (v === undefined || v === null) return null; if (typeof v === 'object') v = v['#text']; return v === undefined ? null : String(v); }
function __qaDec(s) { const t = __qaTxt(s); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? n : null; }
const __qaMoney = (c) => Number((c / 100).toFixed(2));

function __qaAcct(a) {
  if (!a || typeof a !== 'object') return null;
  return { num: __qaTxt(a.Number), name: __qaTxt(a.Name), type: __qaTxt(a.Type), cur: a.Currency ? a.Currency['@Code'] || null : null };
}
function __qaEnt(e) {
  if (!e || typeof e !== 'object') return null;
  const g = e['@GUID'] || null, n = __qaTxt(e.Name);
  if (!g && !n) return null;
  return { guid: g || ('NAME:' + String(n).trim().toUpperCase()), name: (n || g).trim(), type: __qaTxt(e.Type) || '', det: __qaEntDet(e) };
}
function __qaDate(s) { const m = /^(\d{4}-\d{2}-\d{2})/.exec(__qaTxt(s) || ''); return m ? m[1] : null; }


// ---- EC: impuestos y retenciones por componente (grupo "TaxGroup": IVA a su pasivo, retenciones a su activo/pasivo).
// Magaya da por cargo solo TaxAmount (suma de impuestos) y RetentionAmount (suma de retenciones); se reparten entre los
// componentes según tasa x base (retención "Cascade" = sobre el impuesto) con resto mayor, para que sumen exacto.
function __qaComps(td) {
  const out = [];
  const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []);
  const visit = (t) => {
    if (!t || typeof t !== 'object') return;
    const lay = __qaTxt(t.Layout) || 'Simple';
    const hijos = arr(t.TaxDefinitions && t.TaxDefinitions.TaxDefinition);
    if (lay === 'TaxGroup') { for (const h of hijos) visit(h); return; }
    out.push({ tipo: __qaTxt(t.Type) || 'Tax', rate: __qaDec(t.Rate) || 0, cascade: lay === 'Cascade', base: hijos.map((h) => __qaDec(h.Rate) || 0),
      acct: __qaAcct(t.LiabilityAccount || t.AssetAccount), code: __qaTxt(t.Code) || '' });
  };
  visit(td);
  return out;
}
function __qaReparte(total, pesos) {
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
function __qaImpuestos(td, amt, amtF, tax, taxF, ret, retF) {
  tax = tax || 0; ret = ret || 0;
  if (!tax && !ret) return null;
  const cs = __qaComps(td);
  const imp = cs.filter((c) => c.tipo !== 'Retention'), rets = cs.filter((c) => c.tipo === 'Retention');
  const out = [];
  const a = Math.abs(amt || 0);
  if (tax) {
    if (!imp.length) return [{ acct: null, h: tax, f: taxF, code: 'IMP' }];
    const w = imp.map((c) => c.rate * a);
    const hs = __qaReparte(tax, w), fs = taxF == null ? hs : __qaReparte(taxF, w);
    imp.forEach((c, i) => out.push({ acct: c.acct, h: hs[i], f: fs[i], code: c.code || 'IVA' }));
  }
  if (ret) {
    if (!rets.length) return [...out, { acct: null, h: -ret, f: retF == null ? null : -retF, code: 'RET' }];
    const w = rets.map((c) => c.rate * (c.cascade ? (c.base.reduce((t, r) => t + r, 0) || 0) * a / 100 : a));
    const hs = __qaReparte(ret, w), fs = retF == null ? hs : __qaReparte(retF, w);
    rets.forEach((c, i) => out.push({ acct: c.acct, h: -hs[i], f: -fs[i], code: c.code || 'RET' }));
  }
  return out;
}

// ---- parseo de un documento Magaya Perú
function qaParse(row) {
  const obj = __qaParser.parse(row.xml);
  const rt = Object.keys(obj).find((k) => !k.startsWith('?'));
  const r = obj[rt];
  const cur = (r.Currency && r.Currency['@Code']) || (r.TotalAmount && r.TotalAmount['@Currency']) || 'USD';
  const doc = {
    guid: r['@GUID'], tx: row.tx_type, rt, number: __qaTxt(r.Number) || '', subtype: __qaTxt(r.Type),
    date: __qaDate(r.CreatedOn) || row.range_day, due: __qaDate(r.DueDate), memo: __qaTxt(r.Notes) || '',
    status: __qaTxt(r.Status) || '', cur, mrate: __qaDec(r.ExchangeRate) || 1,
    th: __qaC(r.TotalAmount), tf: __qaC(r.TotalAmountInCurrency),
    entity: __qaEnt(r.Entity), hdr: __qaAcct(r.Account || r.GLAccount), bank: __qaAcct(r.BankAccount),
    credH: __qaC(r.CreditAmount), credF: __qaC(r.CreditAmountInCurrency),
    lines: [], apps: [], depositGuid: __qaTxt(r.DepositGUID),
  };
  if (doc.tf === null) doc.tf = doc.th;
  if (rt === 'JournalEntry') {
    if (doc.th === null) doc.th = __qaC(r.TotalDebitAmount);
    for (const jl of (r.JournalEntryLines && r.JournalEntryLines.JournalEntryLine) || []) {
      const a = __qaAcct(jl.Account);
      const h = (__qaC(jl.DebitAmount) || 0) - (__qaC(jl.CreditAmount) || 0);
      doc.lines.push({ kind: 'je', acct: a, h, rate: __qaDec(jl.ExchangeRate) || 1, desc: __qaTxt(jl.Description) || '', entity: __qaEnt(jl.Entity) });
    }
  }
  for (const ch of (r.Charges && r.Charges.Charge) || []) {
    const cd = ch.ChargeDefinition || {};
    const td = ch.TaxDefinition || null;
    doc.lines.push({
      kind: 'charge', acct: __qaAcct(cd.AccountDefinition), h: __qaC(ch.Amount), f: __qaC(ch.AmountInCurrency),
      taxH: __qaC(ch.TaxAmount), taxF: __qaC(ch.TaxAmountInCurrency),
      taxAcct: td ? __qaAcct(td.LiabilityAccount || td.AssetAccount) : null, taxCode: td ? __qaTxt(td.Code) : null,
      code: __qaTxt(cd.Code) || '', itemDesc: __qaTxt(cd.Description) || '', desc: __qaTxt(ch.Description) || '',
      taxes: __qaImpuestos(td, __qaC(ch.Amount), __qaC(ch.AmountInCurrency), __qaC(ch.TaxAmount), __qaC(ch.TaxAmountInCurrency), __qaC(ch.RetentionAmount), __qaC(ch.RetentionAmountInCurrency)),
      lcur: ch.Currency ? ch.Currency['@Code'] : null, isCredit: __qaTxt(ch.IsCredit) === 'true', entity: __qaEnt(ch.Entity),
    });
  }
  const lineas = (tag, sub, amt) => {
    for (const el of (r[tag] && r[tag][sub]) || []) {
      const td = el.TaxDefinition || null;
      doc.lines.push({ kind: tag, acct: __qaAcct(el.Account), h: __qaC(el[amt]), f: __qaC(el[amt + 'InCurrency']),
        taxH: __qaC(el.TaxAmount), taxF: __qaC(el.TaxAmountInCurrency), taxAcct: td ? __qaAcct(td.LiabilityAccount || td.AssetAccount) : null,
        taxes: __qaImpuestos(td, __qaC(el[amt]), __qaC(el[amt + 'InCurrency']), __qaC(el.TaxAmount), __qaC(el.TaxAmountInCurrency), __qaC(el.RetentionAmount), __qaC(el.RetentionAmountInCurrency)),
        desc: __qaTxt(el.Description) || '', code: '', itemDesc: '', entity: __qaEnt(el.Entity) });
    }
  };
  lineas('AccountItemLines', 'AccountItemLine', 'Amount');
  lineas('CheckLines', 'CheckLine', 'AmountPaid');
  lineas('DepositLines', 'DepositLine', 'DepositAmount');
  lineas('PaymentLines', 'PaymentLine', 'PaymentAmount');
  for (const pi of (r.PaymentItems && r.PaymentItems.PaymentItem) || []) {
    if (!__qaC(pi.AmountPaid) && !__qaC(pi.AmountPaidInCurrency)) continue; // aplicación en 0 (p. ej. a una factura en 0): no mueve nada
    doc.apps.push({ guid: __qaTxt(pi.ItemPaidGUID), type: __qaTxt(pi.Type), number: __qaTxt(pi.Number) || '',
      h: __qaC(pi.AmountPaid), f: __qaC(pi.AmountPaidInCurrency), date: __qaDate(pi.CreatedOn) });
  }
  for (const di of (r.DepositItems && r.DepositItems.DepositItem) || []) {
    doc.apps.push({ guid: __qaTxt(di.PaymentGUID), type: 'Payment', number: __qaTxt(di.Number) || '',
      h: __qaC(di.PaymentAmount), f: __qaC(di.PaymentAmountInCurrency), date: __qaDate(di.CreatedOn) });
  }
  for (const l of doc.lines) if (l.f === null || l.f === undefined) l.f = doc.cur === 'USD' ? l.h : null;
  for (const l of doc.lines) for (const x of l.taxes || []) if (x.f === null || x.f === undefined) x.f = doc.cur === 'USD' ? x.h : null;
  for (const a of doc.apps) if (a.f === null || a.f === undefined) a.f = doc.cur === 'USD' ? a.h : null;
  doc.void = /void/i.test(doc.status);
  return doc;
}

// ---- tasa: PEN por unidad extranjera tal que round(f*R) == h para cada par (centavos)
// Intervalo de R por par: [(h-0.5)/f, (h+0.5)/f) en centavos. Devuelve R con <=10 decimales o null.
function qaRate(pairs, hint) {
  let lo = -Infinity, hi = Infinity;
  const ps = pairs.filter((p) => p.f !== 0 || p.h !== 0);
  for (const { f, h } of ps) {
    if (f === 0) return null; // monto en soles sin dólares: imposible en un documento en dólares
    const a = (Math.abs(h) - 0.5) / Math.abs(f), b = (Math.abs(h) + 0.5) / Math.abs(f);
    if (Math.sign(f) !== Math.sign(h) && h !== 0) return null;
    lo = Math.max(lo, a); hi = Math.min(hi, b);
  }
  if (!(lo < hi)) return null;
  const ok = (R) => ps.every(({ f, h }) => __qaRound(Math.abs(f) * R) === Math.abs(h));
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
function __qaRound(x) { return Math.round(x + 1e-9); }

// ---- clasificación: qué documentos QBO produce cada documento Magaya
function qaClasificar(d) {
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

const QA_ORDEN = { Invoice: 1, CreditMemo: 1, Bill: 2, BillCredit: 2, JournalEntry: 3, Payment: 4, RefundPayment: 4, Check: 5, Deposit: 6 };

// ---- partir un monto en dólares en 2..6 partes (mismo signo, no cero) para que la suma de sus
// redondeos a soles con la tasa R dé EXACTAMENTE h. Devuelve [f] si no hace falta, o null.
function qaPartir(f, h, R) {
  const s = Math.sign(f) || 1, F = Math.abs(f), H = Math.abs(h);
  const r = (x) => __qaRound(x * R);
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
function qaPlan(pairs, hint) {
  const R0 = qaRate(pairs, hint);
  if (R0) return { R: R0, partes: pairs.map((p) => [p.f]) };
  // candidato: la tasa que respeta la línea más grande; si no, la pista
  const orden = [...pairs].filter((p) => p.f).sort((a, b) => Math.abs(b.f) - Math.abs(a.f));
  const cands = [];
  if (orden[0]) { const R = qaRate([orden[0]], hint); if (R) cands.push(R); }
  if (hint) cands.push(Number(hint.toFixed(7)));
  for (const R of cands) {
    const partes = [];
    let ok = true;
    for (const p of pairs) {
      if (!p.f && !p.h) { partes.push([]); continue; }
      if (!p.f) { ok = false; break; }
      const x = qaPartir(p.f, p.h, R);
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
import { createHash as __qaHash } from 'crypto';

const QA_HOME = 'USD';
const QA_PUENTE_NUM = '9999901'; // cuenta puente (PEN) para asientos con cuentas en dólares
const QA_MARCA = 'MAGAYA-PA:';
// cuentas Magaya SIN número -> Id en QBO Perú (plan cargado 16-dic; algunas renombradas o inactivadas)
const QA_SIN_NUMERO = {"ganancias retenidas": ["70", "GANANCIAS RETENIDAS"]};
const QA_NO_DEPOSITADOS = 'N:fondos no depositados';
const QA_DIFCAMBIO = 'N:perdidas y ganacias por cambio'; // cuenta de sistema de Magaya (sin número)
// QBO no respeta ARAccountRef en facturas, notas de crédito y cobros: los manda a su CxC por defecto de la moneda.
// Para que cada cuenta quede igual a Magaya, se reclasifica con un asiento (misma moneda, mismo cliente).
const QA_CXC_SISTEMA_NUM = { USD: '1002' };
const QA_CXC_DEFECTO = { USD: '74' };
// QBO EC: cuenta de sistema A/R (Id 82) = Magaya 1010201001; si perdió el número en QBO se le devuelve al reactivarla
const QA_NUM_POR_ID = { '74': ['1002', 'CUENTAS POR COBRAR'] };
// PA: cuentas Magaya sin número que no están en QBO Panamá se crean al primer uso (nombre en MAYÚSCULAS)
const QA_AUTOCREAR = {"N:cuentas por cobrar": ["CUENTAS POR COBRAR", "Accounts Receivable", "AccountsReceivable", "USD"], "N:cuentas por pagar": ["CUENTAS POR PAGAR", "Accounts Payable", "AccountsPayable", "USD"], "N:cuenta de banco": ["CUENTA DE BANCO", "Bank", "Checking", "USD"], "N:fondos no depositados": ["FONDOS NO DEPOSITADOS", "Other Current Asset", "OtherCurrentAssets", "USD"], "N:balance inicial de capital": ["BALANCE INICIAL DE CAPITAL", "Equity", "OwnersEquity", "USD"], "N:ingresos compartidos con el agente": ["INGRESOS COMPARTIDOS CON EL AGENTE", "Income", "ServiceFeeIncome", "USD"], "N:ganancia compartida con agente (costo)": ["GANANCIA COMPARTIDA CON AGENTE (COSTO)", "Cost of Goods Sold", "OtherCostsOfServiceCos", "USD"], "N:comisión de ventas": ["COMISIÓN DE VENTAS", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:pagos de impuestos": ["PAGOS DE IMPUESTOS", "Other Current Liability", "OtherCurrentLiabilities", "USD"], "N:sales tax preparation income": ["SALES TAX PREPARATION INCOME", "Income", "ServiceFeeIncome", "USD"], "N:perdidas y ganacias por cambio": ["PERDIDAS Y GANACIAS POR CAMBIO", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:crédito sobre el iva": ["CRÉDITO SOBRE EL IVA", "Other Current Asset", "OtherCurrentAssets", "USD"], "N:ingresos de seguros": ["INGRESOS DE SEGUROS", "Income", "ServiceFeeIncome", "USD"], "N:gastos de seguro": ["GASTOS DE SEGURO", "Cost of Goods Sold", "OtherCostsOfServiceCos", "USD"], "N:balance inicial de gasto": ["BALANCE INICIAL DE GASTO", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:balance inicial de ingreso": ["BALANCE INICIAL DE INGRESO", "Income", "ServiceFeeIncome", "USD"], "N:costos de inventario": ["COSTOS DE INVENTARIO", "Cost of Goods Sold", "OtherCostsOfServiceCos", "USD"], "N:ingresos de inventario": ["INGRESOS DE INVENTARIO", "Income", "ServiceFeeIncome", "USD"], "N:activos de inventario": ["ACTIVOS DE INVENTARIO", "Other Current Asset", "OtherCurrentAssets", "USD"], "N:descuentos a clientes": ["DESCUENTOS A CLIENTES", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:descuentos de proveedores": ["DESCUENTOS DE PROVEEDORES", "Income", "ServiceFeeIncome", "USD"], "N:costo de mercadería vendida": ["COSTO DE MERCADERÍA VENDIDA", "Cost of Goods Sold", "OtherCostsOfServiceCos", "USD"], "N:ingresos de flete": ["INGRESOS DE FLETE", "Income", "ServiceFeeIncome", "USD"], "N:gastos de flete": ["GASTOS DE FLETE", "Cost of Goods Sold", "OtherCostsOfServiceCos", "USD"], "N:ingresos de reventa": ["INGRESOS DE REVENTA", "Income", "ServiceFeeIncome", "USD"], "N:ingresos por ventas": ["INGRESOS POR VENTAS", "Income", "ServiceFeeIncome", "USD"], "N:gastos de automóviles": ["GASTOS DE AUTOMÓVILES", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:renta de equipamiento": ["RENTA DE EQUIPAMIENTO", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:gastos de archivos": ["GASTOS DE ARCHIVOS", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:licencias y permisos": ["LICENCIAS Y PERMISOS", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:sellos y entregas": ["SELLOS Y ENTREGAS", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:impresión y reproducción": ["IMPRESIÓN Y REPRODUCCIÓN", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:gastos profesionales": ["GASTOS PROFESIONALES", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:renta": ["RENTA", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:suministros": ["SUMINISTROS", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:teléfono": ["TELÉFONO", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:utilidades": ["UTILIDADES", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:gastos en tecnología": ["GASTOS EN TECNOLOGÍA", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:otros gastos": ["OTROS GASTOS", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:gastos de publicidad": ["GASTOS DE PUBLICIDAD", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:capital stock": ["CAPITAL STOCK", "Equity", "OwnersEquity", "USD"], "N:efectivo": ["EFECTIVO", "Other Current Asset", "OtherCurrentAssets", "USD"], "N:impuestos sobre el salario de empleados": ["IMPUESTOS SOBRE EL SALARIO DE EMPLEADOS", "Other Current Liability", "OtherCurrentLiabilities", "USD"], "N:equipamiento": ["EQUIPAMIENTO", "Fixed Asset", "OtherFixedAssets", "USD"], "N:impuesto sobre el ingreso": ["IMPUESTO SOBRE EL INGRESO", "Other Current Liability", "OtherCurrentLiabilities", "USD"], "N:impuesto por desempleo": ["IMPUESTO POR DESEMPLEO", "Other Current Liability", "OtherCurrentLiabilities", "USD"], "N:gastos por impuesto": ["GASTOS POR IMPUESTO", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:pagos de seguro médico": ["PAGOS DE SEGURO MÉDICO", "Other Current Liability", "OtherCurrentLiabilities", "USD"], "N:pagos de notas": ["PAGOS DE NOTAS", "Other Current Liability", "OtherCurrentLiabilities", "USD"], "N:cobros de notas": ["COBROS DE NOTAS", "Other Current Asset", "OtherCurrentAssets", "USD"], "N:gastos del impuesto sobre el salario": ["GASTOS DEL IMPUESTO SOBRE EL SALARIO", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:gastos de la pensión": ["GASTOS DE LA PENSIÓN", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:ingreso de la renta": ["INGRESO DE LA RENTA", "Income", "ServiceFeeIncome", "USD"], "N:pagos de salarios": ["PAGOS DE SALARIOS", "Other Current Liability", "OtherCurrentLiabilities", "USD"], "N:pagos de impuestos de desempleo": ["PAGOS DE IMPUESTOS DE DESEMPLEO", "Other Current Liability", "OtherCurrentLiabilities", "USD"], "N:pagos por salario de vacaciones": ["PAGOS POR SALARIO DE VACACIONES", "Other Current Liability", "OtherCurrentLiabilities", "USD"], "N:servicios": ["SERVICIOS", "Income", "ServiceFeeIncome", "USD"], "N:costo de servicios": ["COSTO DE SERVICIOS", "Cost of Goods Sold", "OtherCostsOfServiceCos", "USD"], "N:costos de mensajero": ["COSTOS DE MENSAJERO", "Cost of Goods Sold", "OtherCostsOfServiceCos", "USD"], "N:ajuste de inventario desechado": ["AJUSTE DE INVENTARIO DESECHADO", "Expense", "OtherMiscellaneousServiceCost", "USD"], "N:ajuste de inventario": ["AJUSTE DE INVENTARIO", "Equity", "OwnersEquity", "USD"]};
const QA_FX_QBO = 'N:qbo ganancias o perdidas de cambio'; // cuenta de sistema de QBO (multimoneda)

const __qa_m = (c) => Number((c / 100).toFixed(2));
const __qa_limpio = (s, n) => String(s || '').replace(/[:\t\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
function __qa_docnum(n) {
  n = String(n || '').trim();
  if (n.length <= 21) return n;
  return n.slice(0, 13) + '~' + __qaHash('sha1').update(n).digest('hex').slice(0, 7);
}
function __qa_nota(d, rol, extra = []) {
  return [QA_MARCA + d.guid + (rol ? '#' + rol : ''), `${d.rt} NUM:${d.number}`, d.memo, ...extra].filter(Boolean).join(' | ').slice(0, 4000);
}
function __qa_reqId(...p) { return __qaHash('sha1').update('qbo-pa|' + p.join('|')).digest('hex').slice(0, 36); }
// carga22: versión del documento (rehecho tras edición en Magaya) y huella de lo contable del documento
function __qa_v(d) { return d.guid + (d.ver ? '#v' + d.ver : ''); }
function qaHuella(d) {
  const L = (d.lines || []).map((l) => [l.acct?.num || l.acct?.name || null, l.h, l.f, l.taxH ?? null, l.taxF ?? null, l.taxAcct?.num || null, l.entity?.guid || null, l.taxes ? l.taxes.map((x) => [x.acct?.num || x.acct?.name || null, x.h, x.f]) : null]);
  const A = (d.apps || []).map((x) => [x.guid, x.h, x.f]);
  const o = { n: d.number || null, dt: d.date, c: d.cur, th: d.th, tf: d.tf, hd: d.hdr?.num || d.hdr?.name || null, b: d.bank?.num || d.bank?.name || null, e: d.entity?.guid || null, L, A, v: !!d.void, ch: d.credH ?? null, cf: d.credF ?? null, st: d.subtype || null };
  return __qaHash('sha1').update(JSON.stringify(o)).digest('hex').slice(0, 20);
}

class QaError extends Error { constructor(code, msg) { super(code + ': ' + msg); this.code = code; } }
class QaEspera extends QaError {} // depende de algo aún no cargado

class QaCargador {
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
      const key = a.AcctNum || (QA_NUM_POR_ID[String(a.Id)] ? QA_NUM_POR_ID[String(a.Id)][0] : null);
      for (const [nm, [id]] of Object.entries(QA_SIN_NUMERO)) if (id === a.Id) this.cuentas.set('N:' + nm, { Id: a.Id, type: a.AccountType, sub: a.AccountSubType, cur: a.CurrencyRef?.value || QA_HOME, Name: a.Name, Active: a.Active, SyncToken: a.SyncToken, nombreMagaya: QA_SIN_NUMERO[nm][1] });
      if (!a.AcctNum && /^ganancias o p[ée]rdidas de cambio/i.test(a.Name || '')) this.cuentas.set(QA_FX_QBO, { Id: a.Id, type: a.AccountType, cur: a.CurrencyRef?.value || QA_HOME, Name: a.Name, Active: a.Active, SyncToken: a.SyncToken });
      // carga21: cuenta QBO sin número = cuenta de sistema Magaya del mismo nombre (ej. "Cuentas por cobrar - USD")
      if (!key && a.Name && !Object.values(QA_SIN_NUMERO).some(([id]) => id === a.Id) && !this.cuentas.has('N:' + String(a.Name).trim().toLowerCase())) this.cuentas.set('N:' + String(a.Name).trim().toLowerCase(), { Id: a.Id, type: a.AccountType, sub: a.AccountSubType, cur: a.CurrencyRef?.value || QA_HOME, Name: a.Name, Active: a.Active, SyncToken: a.SyncToken, nombreMagaya: a.Name });
      if (!key) continue;
      const prev = this.cuentas.get(key);
      if (prev && prev.Active !== false && a.Active === false) continue;
      this.cuentas.set(key, { Id: a.Id, type: a.AccountType, sub: a.AccountSubType, cur: a.CurrencyRef?.value || QA_HOME, Name: a.Name, Active: a.Active, SyncToken: a.SyncToken, ...(!a.AcctNum && QA_NUM_POR_ID[String(a.Id)] ? { numMagaya: QA_NUM_POR_ID[String(a.Id)][0], nombreMagaya: QA_NUM_POR_ID[String(a.Id)][1] } : {}) });
    }
    this.nombres = new Set();
    this.porGuid = new Map(); // QBO-PA-CLIENTES: "<guid>|<moneda>" -> Id del cliente QBO con la marca MAGAYA-PA:<guid>
    for (const t of ['Customer', 'Vendor', 'Employee']) {
      for (const e of await this.qbo.query(t === 'Customer' ? 'select * from Customer where Active in (true,false)' : `select Id, DisplayName from ${t} where Active in (true,false)`)) {
        this.nombres.add(String(e.DisplayName).toLowerCase());
        const m = t === 'Customer' && e.Active !== false && /MAGAYA-PA:(\S+)/.exec(e.Notes || '');
        if (m && !this.porGuid.has(`${m[1]}|${e.CurrencyRef?.value || QA_HOME}`)) this.porGuid.set(`${m[1]}|${e.CurrencyRef?.value || QA_HOME}`, String(e.Id));
      }
    }
  }
  // clave de cuenta: número Magaya; si la cuenta Magaya no tiene número (de sistema), su nombre
  ck(acct) { if (!acct) return null; if (acct.num) return String(acct.num); return acct.name ? 'N:' + String(acct.name).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&').trim().toLowerCase() : null; }
  cuenta(num) {
    const a = num && this.cuentas.get(String(num));
    if (!a && QA_AUTOCREAR[String(num)]) { (this.crearCuentas ||= new Set()).add(String(num)); throw new QaError('cuenta_por_crear', `cuenta Magaya ${num} se crea en QBO al final de esta corrida; el documento entra en la próxima`); }
    if (!a) throw new QaError('cuenta_no_existe', `cuenta Magaya ${num} no está en QBO Panamá (columna Número)`);
    if (a.noReactiva) throw new QaError('cuenta_inactiva', `cuenta ${num} (Id ${a.Id}) inactiva en QBO y no se pudo reactivar: ${a.noReactiva}`);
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
          const nm = Object.values(QA_SIN_NUMERO).find(([id]) => id === String(pa.Id));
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
  curCuenta(num) { return this.cuentas.get(String(num))?.cur || QA_HOME; }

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
    if (!ent) throw new QaError('sin_entidad', 'documento sin cliente/proveedor');
    const k = `ent|${ent.guid}|${rol}|${cur}`;
    const hit = await this.estado.get(k);
    if (hit) return hit.id;
    // QBO-PA-CLIENTES: cliente ya creado en QBO (migración de clientes) con la marca del GUID y la misma moneda
    if (rol === 'customer' && this.porGuid) { const ya = this.porGuid.get(`${ent.guid}|${cur}`); if (ya) { await this.estado.put(k, { t: 'Customer', id: ya }); return ya; } }
    let base = __qa_limpio(ent.name, 80) || ent.guid.slice(0, 8);
    const cands = [base, `${base} (${rol === 'vendor' ? 'V' : 'C'})`, `${base} (${cur})`, `${base} (${rol === 'vendor' ? 'V' : 'C'} ${cur})`,
      `${base} [${ent.guid.replace('NAME:', '').slice(0, 8)}]`, `${base} [${ent.guid.replace('NAME:', '').slice(0, 8)} ${rol[0]} ${cur}]`];
    const nombre = cands.find((c) => !this.nombres.has(c.toLowerCase()));
    const p = { DisplayName: nombre, CompanyName: __qa_limpio(ent.name, 100) };
    if (rol === 'customer') p.Notes = `${QA_MARCA}${ent.guid} tipo=${ent.type}`.slice(0, 2000);
    else p.PrintOnCheckName = __qa_limpio(ent.name, 100);
    if (cur !== QA_HOME) p.CurrencyRef = { value: cur };
    const tipo = rol === 'customer' ? 'Customer' : 'Vendor';
    // QBO-PA-CLIENTES: se crea con RUC, dirección, teléfono y correo de Magaya (si QBO rechaza un campo, sin ese campo)
    const { r } = await __qacGuardar((pp, i) => this.qbo.create(tipo, pp, i ? __qa_reqId(k, 'qec' + i) : __qa_reqId(k)), p, __qacCampos(ent.det, ent.name, rol) || {});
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
    const nombre = __qa_limpio(`${code || 'CARGO'} ${num}`, 100);
    const p = { Name: nombre, Type: 'Service', Description: __qa_limpio(desc || code, 4000), IncomeAccountRef: { value: a.Id }, Taxable: false };
    let r;
    try { r = await this.qbo.create('Item', p, __qa_reqId(k)); }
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
    if (!hit) throw new QaEspera('enlace_pendiente', `aplica ${app.type} ${app.number} (${app.guid}) que aún no está en QBO`);
    if (!permitidos.includes(hit.t)) throw new QaError('enlace_tipo', `aplica ${hit.t} ${app.number}; permitido ${permitidos}`);
    return hit;
  }

  // ---------------------------------------------------------------- utilidades de moneda
  // Encabezado: moneda y tasa. pairs = [{f,h}] de las líneas que QBO convertirá con la tasa.
  plan(d, pairs) {
    if (d.cur === QA_HOME) return { R: null, partes: pairs.map((p) => [p.h]) };
    const p = qaPlan(pairs, d.mrate ? 1 / d.mrate : null);
    if (!p) throw new QaError('tasa_imposible', `no hay tasa que reproduzca los soles de Magaya (${JSON.stringify(pairs).slice(0, 300)})`);
    return p;
  }
  // QBO descarga la CxC/CxP de cada documento al TC de ese documento: debe dar lo mismo que Magaya.
  alivioExacto(d, hit, f, a) {
    if (d.cur === QA_HOME) return Math.abs(a.h) === f;
    if (!hit.R) return false;
    return Math.round(f * hit.R + 1e-9) === Math.abs(a.h);
  }
  cab(d, R, rol, numField = 'DocNumber') {
    const h = { TxnDate: d.date, PrivateNote: __qa_nota(d, rol) };
    if (numField && d.number) h[numField] = __qa_docnum(d.number);
    if (d.cur !== QA_HOME) { h.CurrencyRef = { value: d.cur }; h.ExchangeRate = R; }
    return h;
  }

  // ---------------------------------------------------------------- un documento
  async procesar(row) {
    let d;
    try { d = qaParse(row); } catch (e) { return this.err(row.guid, row.tx_type, 'xml_invalido', String(e.message || e)); }
    const k = `doc|${d.guid}|`;
    const v0 = await this.estado.get(k);
    if (v0) {
      // carga22: con revisarEdiciones, un documento ya cargado que cambió en Magaya se rehace en QBO
      if (!this.revisarEdiciones) { this.res.ya++; return 'ya'; }
      const hx = qaHuella(d);
      if (!v0.hx) { await this.estado.put(k, { ...v0, hx }); this.res.ya++; return 'ya'; }
      if (v0.hx === hx) { this.res.ya++; return 'ya'; }
      try { const r = await this.rehacer(d, v0, k); this.res.rehechos = (this.res.rehechos || 0) + 1; (this.res.rehechosDet ||= []).push(`${d.rt} ${d.number} ${d.date}`); return r; }
      catch (e) { return this.err(d.guid, d.rt, e.code || 'error', 'rehacer: ' + String(e.message || e), d); }
    }
    if (d.void) { this.res.anulados = (this.res.anulados || 0) + 1; await this.estado.put(`anulado|${d.guid}|`, { t: d.rt }); return 'anulado'; }
    try {
      const r = await this.construirYCrear(d);
      this.res.creados++;
      const v2 = await this.estado.get(k); if (v2) await this.estado.put(k, { ...v2, hx: qaHuella(d), ...(d.ver ? { ver: d.ver } : {}) });
      return r;
    } catch (e) {
      if (e instanceof QaEspera) { this.res.esperas++; (this.esperaMsg ||= {})[row.guid] = `${d.rt} ${d.number} ${d.date}: ${String(e.message || e).slice(0, 200)}`; return 'espera'; }
      return this.err(d.guid, d.rt, e.code || 'error', String(e.message || e), d);
    }
  }
  // carga22: crea el objeto principal del documento, o lo actualiza en su lugar si se está rehaciendo (mantiene enlaces de cobros)
  async crearDoc(tipo, p, d) {
    if (d.upd && d.upd.t === tipo && d.upd.id) {
      const q = await this.qbo.query(`select Id, SyncToken from ${tipo} where Id = '${d.upd.id}'`);
      if (q[0]) { d.upd.usado = true; return this.qbo.create(tipo, { ...p, Id: q[0].Id, SyncToken: q[0].SyncToken, sparse: false }, null); }
    }
    try { return await this.qbo.create(tipo, p, __qa_reqId('doc', __qa_v(d))); }
    catch (e) {
      if (!p.DocNumber || !/6140|n\u00famero de documento duplicado|Duplicate Document Number/i.test(String(e.message))) throw e;
      const p2 = { ...p, DocNumber: String(p.DocNumber).slice(0, 16) + '-' + String(d.guid).slice(0, 4) };
      return this.qbo.create(tipo, p2, __qa_reqId('doc', __qa_v(d), 'dup'));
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
    const v2 = await this.estado.get(k); if (v2) await this.estado.put(k, { ...v2, hx: qaHuella(d), ver: d.ver });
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
    const c = qaClasificar(d);
    if (['Invoice', 'CreditMemo'].includes(c)) return this.venta(d, c);
    if (['Bill', 'VendorCredit'].includes(c)) return this.compra(d, c);
    if (c === 'Payment') return (await this.pagoSimple(d)) || this.comoAsiento(d);
    if (c === 'Check') return (await this.chequeSimple(d)) || this.comoAsiento(d);
    if (c === 'Deposit' || c === 'Refund' || c === 'JournalEntry') return this.comoAsiento(d);
    throw new QaError('tipo_no_soportado', d.rt);
  }

  // Líneas "naturales" de una factura/bill: cargos + IGV. Signo: positivo suma al total.
  lineasDoc(d, flip) {
    const out = [];
    const s = flip ? -1 : 1;
    for (const l of d.lines) {
      if (!this.ck(l.acct)) throw new QaError('linea_sin_cuenta', l.desc || l.code);
      out.push({ num: this.ck(l.acct), h: s * l.h, f: s * (l.f ?? l.h), desc: l.desc || l.itemDesc || l.code, code: l.code, itemDesc: l.itemDesc });
      if (l.taxes) {
        for (const x of l.taxes) {
          if (!this.ck(x.acct)) throw new QaError('igv_sin_cuenta', `impuesto/retención ${x.code} sin cuenta en ${l.code}`);
          out.push({ num: this.ck(x.acct), h: s * x.h, f: s * (x.f ?? x.h), desc: `${x.code} ${l.desc || l.itemDesc || l.code}`.trim().slice(0, 300), code: 'IMP', itemDesc: 'Impuesto' });
        }
      } else if (l.taxH) {
        if (!this.ck(l.taxAcct)) throw new QaError('igv_sin_cuenta', `IGV sin cuenta en ${l.code}`);
        out.push({ num: this.ck(l.taxAcct), h: s * l.taxH, f: s * (l.taxF ?? l.taxH), desc: `IGV ${l.desc || l.itemDesc || l.code}`.trim(), code: 'IGV', itemDesc: 'IGV' });
      }
    }
    {
      const dh = s * d.th - out.reduce((t, x) => t + x.h, 0);
      const df = d.cur !== QA_HOME ? s * d.tf - out.reduce((t, x) => t + x.f, 0) : dh;
      if ((dh || df) && Math.abs(dh) <= 2 && Math.abs(df) <= 2 && out.length) {
        const imps = out.filter((x) => x.code === 'IMP' || x.code === 'IGV');
        const pool = imps.length ? imps : out;
        const y = pool.reduce((a, b) => (Math.abs(b.h) > Math.abs(a.h) ? b : a));
        y.h += dh; y.f += df;
      }
    }
    const sh = out.reduce((t, x) => t + x.h, 0), sf = out.reduce((t, x) => t + x.f, 0);
    if (sh !== s * d.th) throw new QaError('no_cuadra', `líneas ${sh} != total ${s * d.th} (soles, centavos)`);
    if (d.cur !== QA_HOME && sf !== s * d.tf) throw new QaError('no_cuadra_usd', `líneas ${sf} != total ${s * d.tf} (dólares, centavos)`);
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
    const QA_TAXCODE = process.env.QBO_PA_TAXCODE || '10';
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i];
      const itemId = await this.item(l.code, l.num, l.itemDesc || l.desc);
      for (const p of partes[i]) {
        if (!p) continue;
        Line.push({ DetailType: 'SalesItemLineDetail', Amount: __qa_m(p), Description: __qa_limpio(l.desc, 4000) || undefined,
          SalesItemLineDetail: { ItemRef: { value: itemId }, Qty: 1, UnitPrice: __qa_m(p) } });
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
      if (tot) P.push({ num: QA_FX_QBO, h: sg * tot, f: 0, ent: null, desc: 'Ajuste soles Magaya' });
      aj = await this.comoAsiento(d, P, 'AJ');
    }
    await this.guardar(d, tipo, r.Id, { R, f: flip ? -d.tf : d.tf, h: flip ? -d.th : d.th, ht: r.HomeTotalAmt != null ? Math.round(Number(r.HomeTotalAmt) * 100) : null, ar: r.ARAccountRef?.value || null, ...(aj ? { aj } : {}) });
    await this.reclasificarCxc(d);
    return 'creado';
  }

  // Asiento que lleva la CxC de la CxC por defecto de QBO a la cuenta de Magaya (y anula la diferencia de redondeo
  // que QBO manda a su cuenta de cambio). Se marca rc en el estado del documento.
  cxcSistema(cur) {
    const num = QA_CXC_SISTEMA_NUM[cur];
    const a = num && this.cuentas.get(num);
    if (!a) throw new QaError('rc_sin_cxc', `no está la CxC de sistema ${num} (${cur})`);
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
      if (!q0) throw new QaError('rc_sin_doc', `${st.t} ${st.id} no se encontró en QBO`);
    }
    let def = null; for (const [kk, a] of this.cuentas) if (a.Id === defId && /^\d/.test(kk)) { def = kk; break; }
    if (mag && def && this.esAR(mag) && this.cuenta(mag).Id === defId && st.t !== 'Payment') {
      // misma CxC: solo se corrige el redondeo de soles de QBO (QBO calcula los soles con su tasa redondeada)
      const ht = st.ht ?? (q0 ? Math.round(Number(q0.HomeTotalAmt ?? q0.TotalAmt) * 100) : null);
      const sg = st.t === 'Invoice' ? 1 : -1, th = Math.abs(st.h ?? d.th), hq = Math.abs(ht ?? th);
      if (ht != null && hq !== th && Math.abs(hq - th) <= 100) {
        const ids = await this.comoAsiento(d, [{ num: mag, h: sg * (th - hq), f: 0, ent: d.entity, desc: 'Redondeo TC de QBO' }, { num: QA_FX_QBO, h: -sg * (th - hq), f: 0, ent: null, desc: 'Redondeo TC de QBO' }], 'RC');
        await this.estado.put(k, { ...st, ar: defId, rc: ids, rv: 3 });
        return ids;
      }
    }
    if (!mag || !def || !this.esAR(mag) || this.cuenta(mag).Id === defId || this.curCuenta(mag) !== this.curCuenta(def)) { await this.estado.put(k, { ...st, ar: defId, rc: 'no', rv: st.t === 'Payment' ? 5 : 3 }); return null; }
    let P;
    if (st.t === 'Payment') {
      // QBO descarga cada factura/NC aplicada en la CxC donde ESA factura quedó: la de sistema (1211/1213) si se creó
      // después del intercambio de cuentas, o la vieja de sistema (582/224 = hoy 121200002/121300001) si es anterior.
      // Se reparte el cobro por cuenta real y se lleva a la de Magaya lo que no esté ya en ella.
      const q = (await this.qbo.query(`select * from Payment where Id = '${st.id}'`))[0];
      if (!q) throw new QaError('rc_sin_doc', `Payment ${st.id} no se encontró en QBO`);
      if (!this.sistemaIds) throw new QaError('rc_sin_mayor', 'falta el mayor de la CxC de sistema');
      let fS = 0;
      for (const l of q.Line || []) for (const lt of l.LinkedTxn || []) {
        if (!['Invoice', 'CreditMemo'].includes(lt.TxnType)) continue;
        if (this.sistemaIds.has(String(lt.TxnId))) fS += (lt.TxnType === 'CreditMemo' ? -1 : 1) * Math.round(Number(l.Amount) * 100);
      }
      // carga15: si el mayor de la CxC de sistema da lo que QBO descargó de verdad (factura a su propia tasa), se usa eso
      const hG = this.pagoHome && this.pagoHome.has(String(st.id)) ? -this.pagoHome.get(String(st.id)) : null;
      const hS = hG != null && fS ? hG : fS === d.tf ? d.th : Math.round(d.th * fS / d.tf);
      const viejoId = QA_CXC_DEFECTO[d.cur];
      let viejo = null; for (const [kk, a] of this.cuentas) if (a.Id === viejoId && /^\d/.test(kk)) { viejo = kk; break; }
      P = [];
      const magId = this.cuenta(mag).Id;
      for (const [num, id, h, f] of [[def, defId, hS, fS], ...(viejoId === defId ? [] : [[viejo, viejoId, d.th - hS, d.tf - fS]])]) {
        if ((!h && !f) || id === magId) continue;
        if (!num) throw new QaError('rc_sin_cxc', `cuenta ${id} sin número`);
        P.push({ num, h, f, ent: d.entity, desc: 'Reclasificación CxC (cobro)' }, { num: mag, h: -h, f: -f, ent: d.entity, desc: 'Reclasificación CxC (cobro)' });
      }
      if (!P.length) { await this.estado.put(k, { ...st, ar: defId, rc: 'no', rv: 5 }); return null; }
    } else {
      // carga13: factura/NC que QBO dejó fuera de la CxC de sistema (anterior al intercambio): ya está en la cuenta de Magaya
      if (this.sistemaIds && !this.sistemaIds.has(String(st.id))) { await this.estado.put(k, { ...st, ar: null, rc: 'no', rv: 3 }); return null; }
      let ht = st.ht;
      if (ht == null) ht = Math.round(Number(q0.HomeTotalAmt ?? q0.TotalAmt) * 100);
      const sg = st.t === 'Invoice' ? 1 : -1; // factura QBO: CxC al debe; nota de crédito QBO: al haber (Magaya mueve igual)
      const th = Math.abs(st.h ?? d.th), tf = Math.abs(st.f ?? d.tf), hq = Math.abs(ht);
      P = [{ num: mag, h: sg * th, f: sg * tf, ent: d.entity, desc: 'Reclasificación CxC' }, { num: def, h: -sg * hq, f: -sg * tf, ent: d.entity, desc: 'Reclasificación CxC' }];
      if (hq !== th) P.push({ num: QA_FX_QBO, h: sg * (hq - th), f: sg * (hq - th), ent: null, desc: 'Redondeo TC de QBO' });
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
    const R = qaRate([big], hint) || Number((Math.abs(big.h) / Math.abs(big.f)).toFixed(7));
    const partes = [], deltas = [];
    for (const p of pairs) {
      if (!p.f) { partes.push([]); deltas.push(p.h); continue; }
      const x = qaPartir(p.f, p.h, R) || [p.f];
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
        Line.push({ DetailType: 'AccountBasedExpenseLineDetail', Amount: __qa_m(p), Description: __qa_limpio(l.desc, 4000) || undefined,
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
      if (f) Line.push({ Amount: __qa_m(f), LinkedTxn: [{ TxnId: hit.id, TxnType: hit.t }] });
    }
    if (net !== d.tf || rel !== d.th) return null; // sin diferencia de cambio ni crédito suelto: si no, va como asiento
    const R = d.cur === QA_HOME ? null : qaRate([{ f: d.tf, h: d.th }], 1 / d.mrate);
    if (d.cur !== QA_HOME && !R) return null;
    const p = this.cab(d, R, '', 'PaymentRefNum');
    p.CustomerRef = { value: await this.entidad(d.entity, 'customer', d.cur) };
    p.TotalAmt = __qa_m(d.tf);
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
        if (f) Line.push({ Amount: __qa_m(f), LinkedTxn: [{ TxnId: hit.id, TxnType: hit.t }] });
      }
      if (net !== d.tf || rel !== d.th) return null;
      const R = d.cur === QA_HOME ? null : qaRate([{ f: d.tf, h: d.th }], 1 / d.mrate);
      if (d.cur !== QA_HOME && !R) return null;
      const banco = this.cuenta(this.ck(d.bank));
      if (banco.type !== 'Bank') return null;
      const p = this.cab(d, R, '');
      p.VendorRef = { value: await this.entidad(d.entity, 'vendor', d.cur) };
      p.PayType = 'Check';
      p.CheckPayment = { BankAccountRef: { value: banco.Id }, PrintStatus: 'NotSet' };
      p.TotalAmt = __qa_m(d.tf);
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
      const pl = d.cur === QA_HOME ? { R: null, partes: ls.map((l) => [l.h]) } : qaPlan(ls.map((l) => ({ f: l.f, h: l.h })), 1 / d.mrate);
      if (!pl) return null;
      const Line = [];
      ls.forEach((l, i) => { for (const p of pl.partes[i]) if (p) Line.push({ DetailType: 'AccountBasedExpenseLineDetail', Amount: __qa_m(p), Description: __qa_limpio(l.desc, 4000) || undefined,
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
        const kk = this.ck(l.acct); if (!kk) throw new QaError('linea_sin_cuenta', l.desc);
        const ac = this.curCuenta(kk);
        let f = l.h;
        if (ac !== QA_HOME) f = Math.round(l.h * (l.rate || 1)); // Magaya: soles x (USD por sol)
        add(kk, l.h, f, l.entity || ((this.esAR(kk) || this.esAP(kk)) ? d.entity : null), l.desc);
      }
      return P;
    }
    const banco = this.ck(d.bank);
    const gl = this.ck(d.hdr);
    const fdoc = (h, f) => (curDoc === QA_HOME ? h : f);
    if (d.rt === 'Payment' || d.rt === 'RefundPayment') {
      // Cobro: banco (debe) = total; CxC (haber) = aplicaciones; líneas al haber de su cuenta.
      const s = d.rt === 'RefundPayment' && gl && this.esAP(gl) ? 1 : (d.rt === 'RefundPayment' ? -1 : 1);
      const bco = banco || QA_NO_DEPOSITADOS; // sin banco: Magaya lo deja en fondos no depositados
      add(bco, s * d.th, s * fdoc(d.th, d.tf), null, banco ? 'Banco' : 'Fondos no depositados');
      for (const a of d.apps) add(gl, -s * a.h, -s * fdoc(a.h, a.f), d.entity, `Aplica ${a.type} ${a.number}`);
      for (const l of d.lines) add(this.ck(l.acct), -s * l.h, -s * fdoc(l.h, fx(l)), l.entity || ((this.esAR(this.ck(l.acct)) || this.esAP(this.ck(l.acct))) ? d.entity : null), l.desc);
      if (d.credH) add(gl, -s * d.credH, -s * fdoc(d.credH, d.credF), d.entity, 'Crédito no aplicado');
    } else if (d.rt === 'Check') {
      if (!banco) throw new QaError('cheque_sin_banco', 'cheque sin cuenta de banco');
      add(banco, -d.th, -fdoc(d.th, d.tf), null, 'Banco');
      for (const a of d.apps) add(gl, a.h, fdoc(a.h, a.f), d.entity, `Paga ${a.type} ${a.number}`);
      for (const l of d.lines) {
        add(this.ck(l.acct), l.h, fdoc(l.h, fx(l)), l.entity || ((this.esAR(this.ck(l.acct)) || this.esAP(this.ck(l.acct))) ? d.entity : null), l.desc);
        if (l.taxH) add(this.ck(l.taxAcct), l.taxH, fdoc(l.taxH, l.taxF), null, 'IGV');
      }
    } else if (d.rt === 'Deposit') {
      if (!banco && !d.hdr) throw new QaError('deposito_sin_banco', 'depósito sin banco');
      const b = banco || gl;
      add(b, d.th, fdoc(d.th, d.tf), null, 'Banco');
      // cobros depositados: salen de fondos no depositados (cuenta en soles) por sus soles
      for (const a of d.apps) add(QA_NO_DEPOSITADOS, -a.h, -a.h, null, `Deposita cobro ${a.number}`);
      for (const l of d.lines) add(this.ck(l.acct), -l.h, -fdoc(l.h, fx(l)), l.entity, l.desc);
    } else throw new QaError('tipo_no_soportado', d.rt);
    return P;
  }

  // Publica un libro mayor como 1 asiento PEN + 1 asiento por moneda extranjera (+ ajustes solo-soles).
  async comoAsiento(d, P0 = null, pre = '') {
    const P = P0 || this.asientoDe(d);
    let sh = P.reduce((t, x) => t + x.h, 0);
    if (!P0 && sh !== 0 && d.cur !== QA_HOME && (d.rt === 'Payment' || d.rt === 'Check' || d.rt === 'RefundPayment' || d.rt === 'Deposit')) {
      // Magaya descarga CxC/CxP al TC de la factura y el banco al TC del pago: la diferencia la
      // lleva Magaya a su cuenta de sistema "Exchange Gains and Losses" (diferencia de cambio realizada).
      const fd = P.filter((x) => this.curCuenta(x.num) !== QA_HOME).reduce((t, x) => t + (x.f || 0), 0);
      P.push({ num: QA_DIFCAMBIO, h: -sh, f: -sh, ent: null, desc: 'Diferencia de cambio realizada (Magaya)' });
      if (fd) this.log(`aviso ${d.rt} ${d.number}: dólares no cuadran (${fd})`);
      sh = 0;
    }
    // carga21: Magaya guarda algunos documentos descuadrados por 1-2 centavos (ej. cheque 750 2024-03-30):
    // el centavo va a la cuenta puente (no toca ingresos, gastos, CxC ni CxP).
    if (sh !== 0 && Math.abs(sh) <= 2) { P.push({ num: QA_PUENTE_NUM, h: -sh, f: -sh, ent: null, desc: 'Centavo descuadrado en Magaya' }); sh = 0; }
    if (sh !== 0) throw new QaError('asiento_descuadrado', `debe-haber = ${sh} centavos`);
    for (const x of P) {
      if (!x.num) throw new QaError('linea_sin_cuenta', x.desc);
      x.cta = this.cuenta(x.num); x.cur = x.cta.cur;
      if (x.cur !== QA_HOME && x.cur !== d.cur && d.cur !== QA_HOME) throw new QaError('moneda_cruzada', `cuenta ${x.num} en ${x.cur} y documento en ${d.cur}`);
      if (x.cur === QA_HOME) x.f = x.h;
    }
    const puente = this.cuenta(QA_PUENTE_NUM);
    const pen = P.filter((x) => x.cur === QA_HOME).map((x) => ({ ...x }));
    const porMon = new Map();
    for (const x of P.filter((x) => x.cur !== QA_HOME)) { if (!porMon.has(x.cur)) porMon.set(x.cur, []); porMon.get(x.cur).push(x); }
    const ids = [];
    let n = 0;
    const lineaJE = async (x, monto, cur) => {
      const det = { PostingType: monto > 0 ? 'Debit' : 'Credit', AccountRef: { value: x.cta ? x.cta.Id : puente.Id } };
      if (x.cta && (x.cta.type === 'Accounts Receivable' || x.cta.type === 'Accounts Payable')) {
        const rol = x.cta.type === 'Accounts Receivable' ? 'customer' : 'vendor';
        const ent = x.ent || d.entity;
        if (!ent) throw new QaError('cxc_cxp_sin_entidad', `línea en ${x.num} sin cliente/proveedor`);
        det.Entity = { Type: rol === 'customer' ? 'Customer' : 'Vendor', EntityRef: { value: await this.entidad(ent, rol, cur) } };
      }
      return { DetailType: 'JournalEntryLineDetail', Amount: __qa_m(Math.abs(monto)), Description: __qa_limpio(x.desc, 4000) || undefined, JournalEntryLineDetail: det };
    };
    const crear = async (rol, cur, R, lineas) => {
      if (!lineas.length) return;
      // Un documento Magaya puede ser varios asientos QBO: cada parte queda guardada al crearse (si la corrida se corta,
      // al reintentar no se duplica). Número: el 1º lleva el de Magaya; los demás, número-2, número-3...
      rol = pre + rol;
      const kp = `parte|${d.guid}|${rol}`;
      const ya = await this.estado.get(kp);
      if (ya) { ids.push(ya.id); return; }
      const p = { TxnDate: d.date, PrivateNote: __qa_nota(d, rol), Line: lineas };
      const num = d.number ? (pre ? __qa_docnum(`${d.number}-${pre}${ids.length + 1}`) : ids.length ? __qa_docnum(`${d.number}-${ids.length + 1}`) : __qa_docnum(d.number)) : null;
      if (num) {
        // Números repetidos en Magaya (p. ej. cheques de distintos bancos con el mismo número): se prueba el número,
        // luego número-<rol> y al final número-<guid>. Si una parte creada antes y no guardada lleva nuestra marca
        // (MAGAYA-PE:<guid>#<rol>), se reutiliza.
        const cands = [num, __qa_docnum(`${d.number}-${rol || 'S'}`), __qa_docnum(`${String(d.number).slice(0, 12)}-${d.guid.replace(/-/g, '').slice(0, 8)}`), __qa_docnum(`${String(d.number).slice(0, 6)}-${d.guid.replace(/-/g, '').slice(0, 8)}-${rol || 'S'}`), __qa_docnum(`${d.guid.replace(/-/g, '').slice(0, 14)}-${rol || 'S'}`)];
        p.DocNumber = cands[cands.length - 1];
        for (const c of cands) {
          const ex = (await this.qbo.query(`select Id, PrivateNote from JournalEntry where DocNumber = '${c.replace(/'/g, "\\'")}'`))
            .filter((x) => !(this.borrados && this.borrados.has(String(x.Id)))); // carga11: QBO sigue devolviendo un rato los asientos recién borrados
          const hit = ex.find((x) => String(x.PrivateNote || '').startsWith(QA_MARCA + d.guid + (rol ? '#' + rol : '') + ' '));
          if (hit) { await this.estado.put(kp, { id: hit.Id }); ids.push(hit.Id); return; }
          if (!ex.length) { p.DocNumber = c; break; }
        }
      }
      if (cur !== QA_HOME) { p.CurrencyRef = { value: cur }; p.ExchangeRate = R; }
      const r = await this.qbo.create('JournalEntry', p, pre ? __qa_reqId('doc', __qa_v(d), rol, p.DocNumber || '', this.corrida) : __qa_reqId('doc', __qa_v(d), rol, p.DocNumber || ''));
      // carga12: los RC llevan la corrida en el requestid; con el mismo requestid QBO devuelve el asiento ya creado aunque se haya borrado
      if (this.borrados.has(String(r.Id))) throw new QaError('rc_id_borrado', `QBO devolvió el asiento borrado ${r.Id}`);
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
        const pl = qaPlan(pairs.map((p) => ({ f: p.f, h: p.h })), hint);
        if (pl) {
          const L = [];
          for (let i = 0; i < pairs.length; i++) {
            const x = pairs[i].puente ? { num: QA_PUENTE_NUM, cta: null, desc: 'Puente TC Magaya' } : conF[i];
            for (const pf of pl.partes[i]) if (pf) L.push(await lineaJE(x, pf, cur));
          }
          await crear(`${cur}${n++}`, cur, pl.R, L);
        } else {
          // varias tasas en un mismo documento: un asiento por línea (cada uno con su puente)
          for (const x of conF) {
            let p1 = x.h ? qaPlan([{ f: x.f, h: x.h }, { f: -x.f, h: -x.h }], x.h / x.f) : null;
            let delta = 0;
            if (!p1) {
              // carga17: dólares sin soles (h=0) van a tasa ~0; si no hay tasa exacta, tasa aproximada + ajuste solo en soles
              const R = x.h ? Number((Math.abs(x.h) / Math.abs(x.f)).toFixed(7)) : 0.0000001;
              p1 = { R, partes: [[x.f], [-x.f]] };
              delta = x.h - Math.sign(x.f) * Math.round(Math.abs(x.f) * R + 1e-9);
            }
            const L = [];
            for (const pf of p1.partes[0]) if (pf) L.push(await lineaJE(x, pf, cur));
            for (const pf of p1.partes[1]) if (pf) L.push(await lineaJE({ num: QA_PUENTE_NUM, cta: null, desc: 'Puente TC Magaya' }, pf, cur));
            await crear(`${cur}${n++}`, cur, p1.R, L);
            if (delta) {
              const sg = Math.sign(delta);
              await crear(`${cur}${n++}a`, cur, Math.abs(delta), [await lineaJE(x, sg, cur), await lineaJE({ num: QA_PUENTE_NUM, desc: 'Puente TC Magaya' }, -sg, cur)]);
              await crear(`${cur}${n++}b`, cur, 0.0000001, [await lineaJE(x, -sg, cur), await lineaJE({ num: QA_PUENTE_NUM, desc: 'Puente TC Magaya' }, sg, cur)]);
            }
          }
        }
        if (sf || shh) pen.push({ num: QA_PUENTE_NUM, cta: puente, h: shh, f: shh, desc: 'Puente TC Magaya' });
      }
      for (const x of soloH) {
        // ajuste solo en soles sobre una cuenta en dólares: +0.01 USD a tasa h/0.01 y -0.01 USD a tasa ~0
        const R1 = Math.abs(x.h); // h en centavos / 1 centavo
        const s = Math.sign(x.h);
        await crear(`${cur}${n++}a`, cur, R1, [await lineaJE(x, s, cur), await lineaJE({ num: QA_PUENTE_NUM, desc: 'Puente TC Magaya' }, -s, cur)]);
        await crear(`${cur}${n++}b`, cur, 0.0000001, [await lineaJE(x, -s, cur), await lineaJE({ num: QA_PUENTE_NUM, desc: 'Puente TC Magaya' }, s, cur)]);
        pen.push({ num: QA_PUENTE_NUM, cta: puente, h: x.h, f: x.h, desc: 'Puente TC Magaya (ajuste solo soles)' });
      }
    }
    // asiento en soles (cuentas PEN + contrapartida de la puente); se juntan líneas de la puente
    const L = [];
    let puenteNeto = 0;
    for (const x of pen) {
      if (x.num === QA_PUENTE_NUM) { puenteNeto += x.h; continue; }
      if (x.h) L.push(await lineaJE(x, x.h, QA_HOME));
    }
    if (puenteNeto) L.push(await lineaJE({ num: QA_PUENTE_NUM, cta: puente, desc: 'Puente TC Magaya' }, puenteNeto, QA_HOME));
    await crear('', QA_HOME, null, L);
    if (!ids.length) {
      // carga19: cobro/cheque/asiento con todo en 0: no mueve saldos (igual que una factura en 0)
      if (!P0) { await this.guardar(d, 'Vacio', null, { R: null }); return 'vacio'; }
      throw new QaError('sin_lineas', 'documento sin montos');
    }
    if (P0) return ids;
    await this.guardar(d, 'JournalEntry', ids[ids.length - 1], { ids, asiento: true });
    return 'creado';
  }
}

function qaOrdenar(rows) {
  const pri = (r) => { const m = /<(\w+) GUID/.exec(r.xml.slice(0, 200)); return QA_ORDEN[m ? m[1] : ''] || 9; };
  return rows.map((r) => ({ r, p: pri(r), f: (/<CreatedOn>([^<]{10})/.exec(r.xml) || [])[1] || r.range_day }))
    .sort((a, b) => (a.f < b.f ? -1 : a.f > b.f ? 1 : a.p - b.p)).map((x) => x.r);
}

// ===== QBO-PANAMA (19-dic-2026, copia del cargador de Perú): carga la contabilidad de Magaya Perú en QuickBooks Perú (espejo al centavo) =====
// Se AGREGA al final de dist/index.js del zip VIVO (no reemplaza nada). Autocontenido (hilo "Migrar contabilidad de
// Perú de Magaya a QuickBooks"). Lee dbo.qb_hist_magaya_raw (company='PE', lo llena n8n aEiLXCrSKHE3BBk1), crea en
// QBO Perú (realm en Key Vault qbo-pe-realm-id) cada documento con los mismos soles por cuenta que Magaya.
// Token: qbo-pe-access-token / qbo-pe-refresh-token (los guardó qbo-connect-finish); credenciales de la app = las de USA.
// Estado (GUID Magaya -> Id QBO): contenedor blob "qbo-peru", estado/*.log (una línea JSON por clave, solo se agrega).
// Timer qbo-peru--cada-10-min: solo trabaja si config.activo = true. Pausar: activo=false (POST accion config) o
// agregar "qbo-peru--cada-10-min" a TIMERS_PAUSADOS. HTTP /api/qbo-peru con x-gloval-system-key.
import { app as __appQA } from '@azure/functions';
import { BlobServiceClient as __BSCQA, StorageSharedKeyCredential as __SKCQA } from '@azure/storage-blob';
import __mssqlQA from 'mssql';

const __QAC = { container: process.env.QBO_PA_CONTAINER || 'qbo-panama', pref: 'qbo-pa-', timer: 'qbo-panama--cada-10-min' };

// ---------------------------------------------------------------- SQL (pool principal del API: identidad administrada)
async function __qaPool() { init_db(); return getPool(); }

// ---------------------------------------------------------------- blob
let __qaSvc = null, __qaListo = false;
function __qaCont() {
  if (!__qaSvc) {
    const acc = process.env.AZURE_STORAGE_ACCOUNT, key = process.env.AZURE_STORAGE_KEY;
    if (!acc || !key) throw new Error('qbo-panama: faltan AZURE_STORAGE_ACCOUNT / AZURE_STORAGE_KEY');
    __qaSvc = new __BSCQA(`https://${acc}.blob.core.windows.net`, new __SKCQA(acc, key));
  }
  return __qaSvc.getContainerClient(__QAC.container);
}
async function __qaAsegurar() { if (__qaListo) return; await __qaCont().createIfNotExists(); __qaListo = true; }
async function __qaLeerJson(path, def) {
  const b = __qaCont().getBlockBlobClient(path);
  if (!(await b.exists())) return def;
  return JSON.parse((await b.downloadToBuffer()).toString('utf8'));
}
async function __qaEscribirJson(path, obj) {
  const s = JSON.stringify(obj);
  await __qaCont().getBlockBlobClient(path).upload(s, Buffer.byteLength(s), { blobHTTPHeaders: { blobContentType: 'application/json' } });
}
const QA_PARALELO = 3; // carga14: llamadas QBO simultáneas (límite QBO ~500/min por empresa)
const __QA_CONFIG_DEF = { activo: false, cursor: '2012-01-01', hasta: '2026-12-31', ventanaDias: 7, minutos: 8, pendientes: [], horasNY: null };

// Estado persistente: Map en memoria + append blob por corrida (se lee todo al empezar cada corrida).
class __QaEstado {
  constructor() { this.map = new Map(); this.buf = []; this.seg = null; this.bloques = 0; }
  async cargar() {
    this.map = new Map();
    const c = __qaCont();
    for await (const it of c.listBlobsFlat({ prefix: 'estado/' })) {
      const txt = (await c.getBlobClient(it.name).downloadToBuffer()).toString('utf8');
      for (const ln of txt.split('\n')) { if (!ln) continue; try { const [k, v] = JSON.parse(ln); this.map.set(k, v); } catch {} }
    }
  }
  async nuevoSegmento() {
    this.seg = __qaCont().getAppendBlobClient(`estado/seg-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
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
async function __qaConectar(forzar = false) {
  init_client();
  const env = (process.env.QBO_ENV ?? 'sandbox').toLowerCase();
  const vault = String(process.env.QBO_KEYVAULT_URL || '').replace(/\/+$/, '');
  if (!vault) throw new Error('qbo-panama: falta QBO_KEYVAULT_URL');
  const pApp = `${process.env.QBO_KV_PREFIX ?? `qbo-${env}`}-`;
  const p = __QAC.pref;
  const realm = (await kvGet(vault, `${p}realm-id`))?.value;
  if (!realm) throw new Error(`qbo-panama: falta ${p}realm-id (conectar QBO Panamá en Finanzas → QuickBooks)`);
  if (realm !== '9341458976507464') throw new Error(`qbo-panama: ${p}realm-id = ${realm}, no es QBO Panamá`);
  const base = env === 'sandbox' ? 'https://sandbox-quickbooks.api.intuit.com' : 'https://quickbooks.api.intuit.com';
  const vigente = async () => {
    const at = await kvGet(vault, `${p}access-token`);
    const exp = Date.parse(at?.tags?.expires_at ?? '');
    return at && Number.isFinite(exp) && exp - Date.now() > 5 * 6e4 ? at.value : null;
  };
  if (!forzar) { const t = await vigente(); if (t) return { realm, base, token: t }; }
  const pool = await __qaPool();
  const tx = new __mssqlQA.Transaction(pool);
  await tx.begin();
  try {
    const lock = await new __mssqlQA.Request(tx).input('r', __mssqlQA.NVarChar(255), `qbo-token-${env}-${p}`)
      .query("DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource = @r, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 60000; SELECT @rc AS rc;");
    if ((lock.recordset[0]?.rc ?? -1) < 0) throw new Error('qbo-panama: no se pudo tomar el bloqueo del token');
    if (!forzar) { const t = await vigente(); if (t) { await tx.commit(); return { realm, base, token: t }; } }
    const [cid, csec, rt] = await Promise.all([kvGet(vault, `${pApp}client-id`), kvGet(vault, `${pApp}client-secret`), kvGet(vault, `${p}refresh-token`)]);
    if (!cid?.value || !csec?.value || !rt?.value) throw new Error(`qbo-panama: faltan claves (${pApp}client-id/secret o ${p}refresh-token)`);
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${cid.value}:${csec.value}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: rt.value }),
    });
    if (!res.ok) throw new Error(`qbo-panama: refresh del token falló (HTTP ${res.status}). Si es invalid_grant hay que volver a conectar QBO Panamá.`);
    const tok = await res.json();
    if (tok.refresh_token && tok.refresh_token !== rt.value) await kvSet(vault, `${p}refresh-token`, tok.refresh_token, { rotated_at: new Date().toISOString(), rotated_by: 'gloval-one-api-qbo-panama' });
    await kvSet(vault, `${p}access-token`, tok.access_token, { expires_at: new Date(Date.now() + (tok.expires_in ?? 3600) * 1e3).toISOString(), by: 'gloval-one-api-qbo-panama' });
    await tx.commit();
    return { realm, base, token: tok.access_token };
  } catch (e) { try { await tx.rollback(); } catch {} throw e; }
}

// ---------------------------------------------------------------- cliente QBO
class __QaQbo {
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
      if (res.status === 401 && !refrescado) { refrescado = true; this.c = await __qaConectar(true); continue; }
      if (res.status === 429 || res.status >= 500) {
        const ra = Number(res.headers.get('retry-after')) * 1000;
        await new Promise((r) => setTimeout(r, ra > 0 ? Math.min(ra, 60000) : Math.min(30000, 1000 * 2 ** i))); continue;
      }
      const txt = (await res.text()).slice(0, 700);
      throw new QaError('qbo_' + res.status, `${path}: ${txt}`);
    }
    throw new QaError('qbo_sin_respuesta', path);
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
    if (!j[tipo]) throw new QaError('qbo_respuesta', JSON.stringify(j).slice(0, 300));
    return j[tipo];
  }
  async update(tipo, payload) { return this.create(tipo, payload, null); }
  async reporte(nombre, params) { return this.http('GET', `reports/${nombre}`, params); }
}

// ---------------------------------------------------------------- mayor de Magaya por documento (para el cuadre)
function __qaMayor(d, L) {
  const out = [];
  if (['Invoice', 'CreditMemo', 'Bill', 'BillCredit'].includes(d.rt)) {
    const s = d.rt === 'Invoice' ? -1 : d.rt === 'CreditMemo' ? 1 : d.rt === 'Bill' ? 1 : -1;
    for (const l of d.lines) { out.push([L.ck(l.acct), s * l.h, l.entity || d.entity]); if (l.taxes) { for (const x of l.taxes) out.push([L.ck(x.acct), s * x.h, d.entity]); } else if (l.taxH) out.push([L.ck(l.taxAcct), s * l.taxH, d.entity]); }
    out.push([L.ck(d.hdr), -s * d.th, d.entity]);
    return out;
  }
  let t = 0;
  for (const x of L.asientoDe(d)) { out.push([x.num, x.h, x.ent || d.entity]); t += x.h; }
  if (t && d.cur !== 'USD') out.push([QA_DIFCAMBIO, -t]);
  return out;
}

async function __qaFilas(where, params) {
  const pool = await __qaPool();
  const rq = pool.request();
  for (const [k, [t, v]] of Object.entries(params)) rq.input(k, t, v);
  const r = await rq.query(`SELECT guid, tx_type, root_tag, number, CONVERT(varchar(10), range_day, 23) AS range_day, xml
    FROM dbo.qb_hist_magaya_raw WHERE company = 'PA' AND ${where}`);
  return r.recordset;
}
const __qaDia = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// ---------------------------------------------------------------- una corrida
let __qaCorriendo = false;
async function __qaCorrer({ desde, hasta, limiteMs, avanzarCursor = false, log = console.log, hastaMax = null }) {
  if (__qaCorriendo) return { ok: false, error: 'ya hay una corrida en esta instancia' };
  __qaCorriendo = true;
  const pool = await __qaPool();
  const tx = new __mssqlQA.Transaction(pool);
  await tx.begin();
  try {
    const lock = await new __mssqlQA.Request(tx).input('r', __mssqlQA.NVarChar(255), 'qbo-panama-cargador')
      .query("DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource = @r, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 0; SELECT @rc AS rc;");
    if ((lock.recordset[0]?.rc ?? -1) < 0) { await tx.rollback(); return { ok: false, error: 'otra instancia está cargando' }; }
    await __qaAsegurar();
    const cfg = { ...__QA_CONFIG_DEF, ...(await __qaLeerJson('config.json', {})) };
    const estado = new __QaEstado();
    await estado.cargar();
    const qbo = new __QaQbo(await __qaConectar());
    const L = new QaCargador({ qbo, estado, log });
    await L.cargarCatalogos();
    if (!L.cuentas.has(QA_PUENTE_NUM)) {
      const a = await qbo.create('Account', { Name: 'PUENTE TC MAGAYA (no usar)', AcctNum: QA_PUENTE_NUM, AccountType: 'Other Current Asset', AccountSubType: 'OtherCurrentAssets',
        Description: 'Cuenta técnica carga Magaya Panamá. Saldo siempre 0.' }, null);
      L.cuentas.set(QA_PUENTE_NUM, { Id: a.Id, type: a.AccountType, cur: 'USD', Name: a.Name, Active: true, SyncToken: a.SyncToken });
    }
    const t0 = Date.now();
    const resumen = { inicio: new Date().toISOString(), ventanas: [], pendientesAntes: (cfg.pendientes || []).length };
    // 0) reclasificación de CxC (carga9). QBO contabiliza facturas, NC y cobros en la CxC de sistema de la moneda
    //    (número 1211 USD / 1213 PEN) aunque devuelva otra en ARAccountRef. Se leen del MAYOR de esas cuentas los
    //    documentos que siguen ahí sin reclasificar (rv < 3): se borran sus asientos RC anteriores (hechos con la
    //    premisa equivocada) y se rehace el RC desde la cuenta real hacia la cuenta de Magaya.
    {
      resumen.rcFaltan = 0; resumen.rcHechos = 0; resumen.rcErr = []; resumen.rcBorrados = 0; resumen.rcSinEstado = 0;
      const porId = new Map();
      for (const [k, v] of estado.map) if (k.startsWith('doc|') && v && v.id && ['Invoice', 'CreditMemo', 'Payment'].includes(v.t)) porId.set(`${v.t}|${v.id}`, k);
      // carga11: comprobar que existan en QBO los asientos RC guardados en el estado. carga10 rehízo cobros
      // reutilizando asientos recién borrados (la consulta de QBO todavía los devolvía): esos documentos se
      // vuelven a marcar sin RC para que este paso los rehaga.
      if (!cfg.rcVerificado12) {
        const porJe = new Map();
        for (const [k, v] of estado.map) if (k.startsWith('doc|') && v && Array.isArray(v.rc)) for (const id of v.rc) porJe.set(String(id), k);
        const todos = [...porJe.keys()], existen = new Set();
        for (let i = 0; i < todos.length; i += 150) {
          const lote = todos.slice(i, i + 150);
          for (const r of await qbo.query(`select Id from JournalEntry where Id in (${lote.map((x) => `'${x}'`).join(',')})`)) existen.add(String(r.Id));
        }
        const docs = new Set();
        for (const id of todos) if (!existen.has(id)) { docs.add(porJe.get(id)); L.borrados.add(id); }
        for (const k of docs) {
          const st = estado.map.get(k); const g = k.split('|')[1];
          for (const [kk, vv] of estado.map) if (kk.startsWith(`parte|${g}|RC`) && vv) await estado.put(kk, null);
          await estado.put(k, { ...st, rc: null, rv: null });
        }
        await estado.flush();
        resumen.rcVerif = { asientos: todos.length, faltaban: todos.length - existen.size, docs: docs.size };
        await __qaEscribirJson('config.json', { ...cfg, ...(await __qaLeerJson('config.json', {})), rcVerificado12: true });
        cfg.rcVerificado12 = true;
      }
      const malos = new Set(), forzar = new Set();
      L.sistemaIds = new Set();
      const pagosGL = new Set();
      L.pagoHome = new Map(); const jeHome = new Map();
      for (const cur of ['USD']) {
        const rep = await qbo.reporte('GeneralLedger', { account: L.cxcSistema(cur), start_date: '2020-01-01', end_date: '2027-12-31', columns: 'txn_type,doc_num,subt_nat_home_amount', accounting_method: 'Accrual' });
        // carga13: el mayor de 1213 incluye su SUBCUENTA 121300001 (Id 224): esas filas no están en la CxC de sistema.
        const numSis = QA_CXC_SISTEMA_NUM[cur];
        const rec = (rows, sec) => {
          for (const r of rows || []) {
            const sec2 = r.Header && r.Header.ColData && r.Header.ColData[0] ? String(r.Header.ColData[0].value || '') : sec;
            if (r.Rows) rec(r.Rows.Row, sec2);
            const c = r.ColData && r.ColData[0];
            if (!c || !c.id) continue;
            const v0 = String(c.value || '');
            // carga15: importe en soles de cada fila de la CxC de sistema (cobros y asientos) para ver si el RC del cobro la deja en 0
            if (String(sec || '').startsWith(numSis + ' ')) {
              const hc = Math.round(Number(String((r.ColData[2] && r.ColData[2].value) || '0').replace(/,/g, '')) * 100) || 0;
              if (/^(pago|payment)$/i.test(v0.trim())) L.pagoHome.set(String(c.id), (L.pagoHome.get(String(c.id)) || 0) + hc);
              else if (/asiento|journal/i.test(v0)) jeHome.set(String(c.id), (jeHome.get(String(c.id)) || 0) + hc);
            }
            const t = /factura|invoice/i.test(v0) ? 'Invoice' : /cr[ée]dito|credit/i.test(v0) ? 'CreditMemo' : /^(pago|payment)$/i.test(v0.trim()) ? 'Payment' : null;
            if (!t) continue;
            const k = porId.get(`${t}|${c.id}`);
            if (!String(sec || '').startsWith(numSis + ' ')) {
              // en una subcuenta (cuenta de Magaya): no lleva RC; si tiene uno hecho por error, se rehace
              const v = k && estado.map.get(k);
              if (v && Array.isArray(v.rc)) { malos.add(k); forzar.add(k); }
              continue;
            }
            if (t !== 'Payment') L.sistemaIds.add(String(c.id));
            if (!k) { resumen.rcSinEstado++; continue; }
            const v = estado.map.get(k);
            if (t === 'Payment') { pagosGL.add(k); if (!(v && v.rv >= 4)) malos.add(k); else if (v.rc === 'no' && v.rv !== 5) { malos.add(k); forzar.add(k); } }
            else if (!(v && v.rv >= 3)) malos.add(k);
          }
        };
        rec(rep?.Rows?.Row, '');
      }
      // carga15: QBO descarga la factura pagada completa por su saldo en soles (a la tasa de la FACTURA), no por la del cobro:
      // si cobro + sus RC no dan 0 en la CxC de sistema, se rehace el RC con el importe real del mayor.
      let pagosDesc = 0;
      for (const k of pagosGL) {
        const v = estado.map.get(k);
        if (!v || !(v.rv >= 4) || !Array.isArray(v.rc)) continue;
        const net = (L.pagoHome.get(String(v.id)) || 0) + v.rc.reduce((t, id) => t + (jeHome.get(String(id)) || 0), 0);
        if (net) { malos.add(k); forzar.add(k); pagosDesc++; }
      }
      resumen.rcPagosDescuadre = pagosDesc;
      // cobros reclasificados con la regla de carga9 (todo el cobro desde 1211/1213): se rehacen con el reparto por factura
      for (const [k, v] of estado.map) if (k.startsWith('doc|') && v && v.t === 'Payment' && v.rv === 3) malos.add(k);
      const faltan = [...malos].map((k) => k.split('|')[1]);
      resumen.rcFaltan = faltan.length; resumen.rcForzados = forzar.size;
      const borrarJE = async (id) => {
        const q = await qbo.query(`select Id, SyncToken from JournalEntry where Id = '${id}'`);
        L.borrados.add(String(id));
        if (!q[0]) return;
        await qbo.http('POST', 'journalentry', { operation: 'delete' }, { Id: q[0].Id, SyncToken: q[0].SyncToken });
        resumen.rcBorrados++;
      };
      for (let i = 0; i < faltan.length && Date.now() - t0 < limiteMs / 2; i += 50) {
        const lote = faltan.slice(i, i + 50);
        const ps = {}; lote.forEach((g, j) => { ps['g' + j] = [__mssqlQA.NVarChar(80), g]; });
        for (const r of await __qaFilas(`guid IN (${lote.map((_, j) => '@g' + j).join(',')})`, ps)) {
          try {
            const k = `doc|${r.guid}|`;
            const st = estado.map.get(k);
            if (!st || (!forzar.has(k) && st.rv >= (st.t === 'Payment' ? 4 : 3))) continue;
            const viejos = new Set(Array.isArray(st.rc) ? st.rc.map(String) : []);
            const partes = [];
            for (const [kk, vv] of estado.map) if (kk.startsWith(`parte|${r.guid}|RC`)) { partes.push(kk); if (vv && vv.id) viejos.add(String(vv.id)); }
            for (const id of viejos) await borrarJE(id);
            for (const kk of partes) await estado.put(kk, null);
            await estado.put(k, { ...st, rc: null, rv: null });
            const d = qaParse(r);
            const nuevos = await L.reclasificarCxc(d);
            resumen.rcHechos++;
            if ((resumen.rcMuestra ||= []).length < 8) resumen.rcMuestra.push({ guid: r.guid, t: st.t, borrados: [...viejos], nuevos, st: estado.map.get(k) });
          } catch (e) { if (resumen.rcErr.length < 20) resumen.rcErr.push({ guid: r.guid, e: String(e.message || e).slice(0, 300) }); }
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
        const ps = {}; lote.forEach((g, j) => { ps['g' + j] = [__mssqlQA.NVarChar(80), g]; });
        filas.push(...(await __qaFilas(`guid IN (${lote.map((_, j) => '@g' + j).join(',')})`, ps)));
      }
      for (const r of qaOrdenar(filas)) await L.procesar(r);
    }
    // 1b) carga16: barrido de documentos de fechas ya pasadas que nunca quedaron en QBO (errores de versiones
    // anteriores, o cobros/cheques que aplican un documento de fecha posterior). Tope: 1/4 del tiempo.
    if (!desde && cfg.cursor) {
      const pool = await __qaPool();
      const todos = (await pool.request().input('c', __mssqlQA.VarChar(10), cfg.cursor)
        .query("SELECT guid, MIN(range_day) AS d FROM dbo.qb_hist_magaya_raw WHERE company = 'PA' AND range_day < @c GROUP BY guid ORDER BY MIN(range_day), guid")).recordset;
      const enPend = new Set(cfg.pendientes || []);
      const falt = todos.map((r) => r.guid).filter((g) => !estado.map.get(`doc|${g}|`) && !estado.map.get(`anulado|${g}|`) && !enPend.has(g));
      resumen.barrido = { faltan: falt.length, hechos: 0, errores: 0 };
      const e0 = L.res.errores;
      const tope = cfg.cursor > (cfg.hasta || '') ? limiteMs : limiteMs / 2; // carga6: sin ventanas pendientes, todo el tiempo al barrido
      const nPar = Math.min(8, Math.max(1, Number(cfg.paralelo) || QA_PARALELO));
      const raizB = (r) => (/<(\w+) GUID/.exec(r.xml.slice(0, 200)) || [])[1] || '';
      for (let i = 0; i < falt.length && Date.now() - t0 < tope; i += 200) {
        const lote = falt.slice(i, i + 200);
        const ps = {}; lote.forEach((g, j) => { ps['g' + j] = [__mssqlQA.NVarChar(80), g]; });
        const filas = await __qaFilas(`guid IN (${lote.map((_, j) => '@g' + j).join(',')})`, ps);
        const anotaB = (x) => { if (x !== 'ya' && x !== 'espera' && x !== 'error') resumen.barrido.hechos++; };
        for (let pasada = 0; pasada < 2; pasada++) {
          const orden = qaOrdenar(filas).filter((r) => !estado.map.get(`doc|${r.guid}|`));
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
      }
      resumen.barrido.errores = L.res.errores - e0;
    }
    // 1c) carga22: documentos ya cargados que cambiaron (o se anularon) en Magaya: la sync horaria vuelve a bajar los
    // últimos días y aquí se compara la huella contable; si cambió se rehace en QBO. config.rehacer = GUIDs forzados.
    {
      resumen.ediciones = { revisados: 0, rehechos: 0, errores: 0, forzados: 0 };
      const e0 = L.res.errores, r0 = L.res.rehechos || 0;
      const forz = [...new Set(cfg.rehacer || [])].slice(0, 200);
      if (forz.length) {
        await __qaEscribirJson('config.json', { ...(await __qaLeerJson('config.json', {})), rehacer: [] });
        const ps = {}; forz.forEach((g, j) => { ps['g' + j] = [__mssqlQA.NVarChar(80), String(g)]; });
        for (const r of qaOrdenar(await __qaFilas(`guid IN (${forz.map((_, j) => '@g' + j).join(',')})`, ps))) {
          const k = `doc|${r.guid}|`; const v = estado.map.get(k); if (!v) continue;
          let d; try { d = qaParse(r); } catch { continue; }
          try { await L.rehacer(d, v, k); L.res.rehechos = (L.res.rehechos || 0) + 1; (L.res.rehechosDet ||= []).push(`${d.rt} ${d.number} ${d.date}`); resumen.ediciones.forzados++; }
          catch (e) { L.err(d.guid, d.rt, e.code || 'error', 'rehacer: ' + String(e.message || e), d); }
        }
      }
      if (!desde && cfg.hasta) {
        const filas = await __qaFilas('range_day >= @d', { d: [__mssqlQA.VarChar(10), __qaDia(cfg.hasta, -(Number(cfg.edicionesDias) || 8))] });
        L.revisarEdiciones = true;
        for (const r of qaOrdenar(filas)) {
          if (Date.now() - t0 >= limiteMs * 0.75) break;
          if (!estado.map.get(`doc|${r.guid}|`)) continue;
          resumen.ediciones.revisados++;
          await L.procesar(r);
        }
        L.revisarEdiciones = false;
      }
      resumen.ediciones.rehechos = (L.res.rehechos || 0) - r0; resumen.ediciones.errores = L.res.errores - e0;
      if (L.res.rehechosDet) resumen.ediciones.det = L.res.rehechosDet.slice(0, 30);
      await estado.flush();
    }
    // 1d) carga24: centavos de TC de la cuenta FX de QBO a la CxP (config.centavosFx = {desde, hasta}; se limpia al terminar)
    if (cfg.centavosFx && cfg.centavosFx.desde && cfg.centavosFx.hasta) {
      try {
        resumen.centavosFx = await __qaCentavosFx(L, estado, cfg.centavosFx.desde, cfg.centavosFx.hasta, true, t0 + limiteMs * 0.85);
        if (!resumen.centavosFx.cortado) await __qaEscribirJson('config.json', { ...(await __qaLeerJson('config.json', {})), centavosFx: null });
      } catch (e) { resumen.centavosFx = { error: String(e.message || e).slice(0, 300) }; }
    }
    // 2) ventanas nuevas
    let d0 = desde || cfg.cursor;
    const fin = hasta || (hastaMax && hastaMax < cfg.hasta ? hastaMax : cfg.hasta);
    const esperas = new Set();
    while (d0 <= fin && Date.now() - t0 < limiteMs) {
      const d1 = __qaDia(d0, (cfg.ventanaDias || 7) - 1) > fin ? fin : __qaDia(d0, (cfg.ventanaDias || 7) - 1);
      const filas = await __qaFilas('range_day >= @d AND range_day <= @h', { d: [__mssqlQA.VarChar(10), d0], h: [__mssqlQA.VarChar(10), d1] });
      const orden = qaOrdenar(filas);
      const antes = { ...L.res, errs: undefined, porTipo: undefined };
      for (let pasada = 0; pasada < 3; pasada++) {
        let nuevos = 0;
        // carga14: facturas y bills seguidos (no dependen entre sí) van de a QA_PARALELO; el resto en orden
        const raiz = (r) => (/<(\w+) GUID/.exec(r.xml.slice(0, 200)) || [])[1] || '';
        const anota = (r, x) => { if (x === 'espera') esperas.add(r.guid); else { esperas.delete(r.guid); if (x !== 'ya') nuevos++; } };
        for (let i = 0; i < orden.length;) {
          if (Date.now() - t0 > limiteMs + 120000) break;
          const r = orden[i];
          if (!['Invoice', 'Bill'].includes(raiz(r))) { anota(r, await L.procesar(r)); i++; continue; }
          let j = i; while (j < orden.length && ['Invoice', 'Bill'].includes(raiz(orden[j])) && j - i < 40) j++;
          const grupo = orden.slice(i, j); let pos = 0;
          await Promise.all(Array.from({ length: Math.min(8, Math.max(1, Number(cfg.paralelo) || QA_PARALELO)) }, async () => { while (pos < grupo.length) { const g = grupo[pos++]; anota(g, await L.procesar(g)); } }));
          i = j;
        }
        await estado.flush();
        if (!nuevos) break;
      }
      L.res.esperas = 0;
      resumen.ventanas.push({ desde: d0, hasta: d1, docs: filas.length, creados: L.res.creados - antes.creados, errores: L.res.errores - antes.errores });
      d0 = __qaDia(d1, 1);
      if (avanzarCursor) cfg.cursor = d0;
    }
    await estado.flush();
    // pendientes: los que siguen esperando (de antes y de ahora)
    const sigue = [];
    for (const g of new Set([...pend, ...esperas])) if (!(await estado.get(`doc|${g}|`))) sigue.push(g);
    if (avanzarCursor || pend.length || esperas.size) {
      const cfg2 = { ...cfg, ...(await __qaLeerJson('config.json', {})), pendientes: sigue };
      if (avanzarCursor) cfg2.cursor = cfg.cursor;
      await __qaEscribirJson('config.json', cfg2);
    }
    for (const k of [...(L.crearCuentas || [])]) {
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
    resumen.fin = new Date().toISOString();
    resumen.res = { ...L.res, errs: undefined };
    resumen.pendientes = sigue.length;
    resumen.pendientesDet = sigue.slice(0, 60).map((g) => ({ g, m: (L.esperaMsg || {})[g] || null }));
    resumen.llamadasQbo = qbo.llamadas; resumen.qboStats = qbo.stats; resumen.qboMs = qbo.ms; resumen.msTotal = Date.now() - t0;
    resumen.errs = L.res.errs.slice(0, 200);
    await __qaEscribirJson(`corridas/${resumen.inicio.replace(/[:.]/g, '-')}.json`, resumen);
    await __qaEscribirJson('ultima.json', resumen);
    await tx.commit();
    return { ok: true, ...resumen };
  } catch (e) {
    try { await tx.rollback(); } catch {}
    throw e;
  } finally { __qaCorriendo = false; }
}

// carga22: una cuenta, documento por documento: mayor de QBO (GeneralLedger, por GUID de Magaya) vs mayor de Magaya.
// carga24: QBO manda a su cuenta FX de sistema centavos de redondeo de TC (bills/cheques USD). En Magaya esos centavos
// están en la CxP. Por documento: el neto de la cuenta FX se lleva a la CxP del documento (asiento "CX", solo soles).
// aplicar=false solo muestra. L = cargador con catálogos y estado (en el timer).
async function __qaCentavosFx(L, estado, desde, hasta, aplicar, hastaMs) {
  const fx = L.cuentas.get('N:qbo ganancias o perdidas de cambio'); if (!fx) return { error: 'sin cuenta FX' };
  const neg = ['Income', 'Other Income', 'Accounts Payable', 'Credit Card', 'Other Current Liability', 'Long Term Liability', 'Equity'].includes(fx.type) ? -1 : 1;
  const idGuid = new Map();
  for (const [k, v] of estado.map) {
    if (!k.startsWith('doc|') || !v) continue; const g = k.split('|')[1];
    for (const x of [v.id, v.aj, v.rc, v.ids, v.cx]) { if (Array.isArray(x)) x.forEach((i) => i && idGuid.set(String(i), g)); else if (x && /^\d+$/.test(String(x))) idGuid.set(String(x), g); }
  }
  for (const [k, v] of estado.map) if (k.startsWith('parte|') && v && v.id) idGuid.set(String(v.id), k.split('|')[1]);
  const rep = await L.qbo.http('GET', 'reports/GeneralLedger', { account: fx.Id, start_date: desde, end_date: hasta, columns: 'tx_date,txn_type,memo,subt_nat_home_amount', accounting_method: 'Accrual' });
  const q = {}; let sinGuid = 0;
  const rec = (rows) => { for (const r of rows || []) { if (r.Rows) rec(r.Rows.Row); const cd = r.ColData; if (!cd || !cd[1]?.id) continue; const amt = Math.round(Number(cd[3]?.value || 0) * 100) * neg; const m = String(cd[2]?.value || '').match(/MAGAYA-PA:([0-9a-f-]{36})/); const g = m ? m[1] : idGuid.get(String(cd[1].id)); if (!g) { sinGuid += amt; continue; } q[g] = (q[g] || 0) + amt; } };
  rec(rep.Rows && rep.Rows.Row);
  const gs = Object.keys(q).filter((g) => q[g]);
  const out = { docs: gs.length, totalCent: gs.reduce((t, g) => t + q[g], 0), sinGuidCent: sinGuid, hechos: 0, sinCxp: [], errores: [], muestra: [] };
  for (let i = 0; i < gs.length; i += 150) {
    if (hastaMs && Date.now() > hastaMs) { out.cortado = true; break; }
    const lote = gs.slice(i, i + 150); const ps = {}; lote.forEach((g, j) => { ps['g' + j] = [__mssqlQA.NVarChar(80), g]; });
    for (const r of await __qaFilas(`guid IN (${lote.map((_, j) => '@g' + j).join(',')})`, ps)) {
      if (hastaMs && Date.now() > hastaMs) { out.cortado = true; break; }
      let d; try { d = qaParse(r); } catch { continue; }
      const x = q[d.guid]; if (!x) continue; q[d.guid] = 0;
      let cxp = L.ck(d.hdr) && L.esAP(L.ck(d.hdr)) ? L.ck(d.hdr) : null;
      if (!cxp) { const t = {}; try { for (const [k, h] of __qaMayor(d, L)) if (k && L.esAP(k)) t[k] = (t[k] || 0) + Math.abs(h); } catch {} cxp = Object.keys(t).sort((a, b) => t[b] - t[a])[0] || null; }
      const det = `${d.rt} ${d.number || ''} ${d.date} ${x}`;
      if (!cxp) { if (out.sinCxp.length < 40) out.sinCxp.push(det); continue; }
      if (out.muestra.length < 15) out.muestra.push(det + ' -> ' + cxp);
      if (!aplicar) continue;
      try {
        d.ver = (estado.map.get(`doc|${d.guid}|`)?.ver || 0);
        const k = `doc|${d.guid}|`; const v = estado.map.get(k); if (!v) throw new Error('sin estado');
        const n = (Array.isArray(v.cx) ? v.cx.length : 0) + 1;
        const ids = await L.comoAsiento(d, [{ num: 'N:qbo ganancias o perdidas de cambio', h: -x, f: 0, ent: null, desc: 'Centavos TC QBO a CxP (Magaya)' }, { num: cxp, h: x, f: 0, ent: d.entity, desc: 'Centavos TC QBO a CxP (Magaya)' }], 'CX' + n);
        await estado.put(k, { ...estado.map.get(k), cx: [...(Array.isArray(v.cx) ? v.cx : []), ...(Array.isArray(ids) ? ids : [ids])] });
        out.hechos++;
      } catch (e) { if (out.errores.length < 30) out.errores.push(det + ': ' + String(e.message || e).slice(0, 200)); }
    }
  }
  if (aplicar) await estado.flush();
  return out;
}
async function __qaCompararCuenta(num, desde, hasta) {
  await __qaAsegurar();
  const qbo = new __QaQbo(await __qaConectar());
  const estado = new __QaEstado(); await estado.cargar();
  const C = new QaCargador({ qbo, estado }); await C.cargarCatalogos();
  const a = C.cuentas.get(num); if (!a) return { error: 'cuenta no está en QBO: ' + num };
  const idGuid = new Map();
  for (const [k, v] of estado.map) {
    if (!k.startsWith('doc|') || !v) continue; const g = k.split('|')[1];
    for (const x of [v.id, v.aj, v.rc, v.ids]) { if (Array.isArray(x)) x.forEach((i) => i && idGuid.set(String(i), g)); else if (x && /^\d+$/.test(String(x))) idGuid.set(String(x), g); }
  }
  const rep = await qbo.reporte('GeneralLedger', { account: a.Id, start_date: desde, end_date: hasta, columns: 'tx_date,txn_type,memo,subt_nat_home_amount', accounting_method: 'Accrual' });
  const q = {}; const sin = [];
  const rec = (rows) => { for (const r of rows || []) { if (r.Rows) rec(r.Rows.Row); const cd = r.ColData; if (!cd || !cd[1]?.id) continue; const amt = Math.round(Number(cd[3]?.value || 0) * 100); const m = String(cd[2]?.value || '').match(/MAGAYA-PA:([0-9a-f-]{36})/); const g = m ? m[1] : idGuid.get(String(cd[1].id)); if (!g) { sin.push([cd[0]?.value, cd[1].value, cd[1].id, amt]); continue; } q[g] = (q[g] || 0) + amt; } };
  rec(rep.Rows && rep.Rows.Row);
  const Lm = new QaCargador({ qbo: { query: async () => [], create: async () => ({}) }, estado });
  Lm.cuentas = new Map(); Lm.curCuenta = () => 'USD'; Lm.esAR = () => false; Lm.esAP = () => false;
  const filas = await __qaFilas('range_day >= @d AND range_day <= @h', { d: [__mssqlQA.VarChar(10), __qaDia(desde, -7)], h: [__mssqlQA.VarChar(10), hasta] });
  const m = {}; const info = {};
  for (const r of filas) {
    let d; try { d = qaParse(r); } catch { continue; }
    if (d.void || d.date < desde || d.date > hasta) continue;
    try { for (const [k, h] of __qaMayor(d, Lm)) if (k === num) { m[d.guid] = (m[d.guid] || 0) + h; info[d.guid] = `${d.rt} ${d.number || ''} ${d.date}`; } } catch {}
  }
  const dif = [];
  for (const g of new Set([...Object.keys(q), ...Object.keys(m)])) { const x = q[g] || 0, y = m[g] || 0; if (x !== y) dif.push({ guid: g, doc: info[g] || null, qbo: x, magaya: y, dif: x - y }); }
  dif.sort((x, y) => Math.abs(y.dif) - Math.abs(x.dif));
  return { num, desde, hasta, qbo: Object.values(q).reduce((t, v) => t + v, 0) + sin.reduce((t, x) => t + x[3], 0), magaya: Object.values(m).reduce((t, v) => t + v, 0), sinGuid: sin.slice(0, 30), dif: dif.slice(0, 100) };
}

// Cuadre: movimiento en soles por cuenta según Magaya (documentos no anulados) y qué quedó cargado en QBO.
async function __qaCuadre(desde, hasta) {
  await __qaAsegurar();
  const estado = new __QaEstado(); await estado.cargar();
  const L = new QaCargador({ qbo: { query: async () => [], create: async () => ({}) }, estado });
  L.cuentas = new Map(); L.curCuenta = () => 'USD'; L.esAR = () => false; L.esAP = () => false;
  // range_day = inicio de la ventana de extracción (7 días): se lee una semana antes y se filtra por la FECHA del documento
  const filas = await __qaFilas('range_day >= @d AND range_day <= @h', { d: [__mssqlQA.VarChar(10), __qaDia(desde, -7)], h: [__mssqlQA.VarChar(10), hasta] });
  const mag = {}, cargado = {}; let docs = 0, anulados = 0, sinCargar = [], errores = [];
  for (const r of filas) {
    let d; try { d = qaParse(r); } catch (e) { errores.push({ guid: r.guid, e: String(e.message || e) }); continue; }
    if (d.date < desde || d.date > hasta) continue;
    if (d.void) { anulados++; continue; }
    docs++;
    const hit = await estado.get(`doc|${d.guid}|`);
    if (!hit) sinCargar.push({ guid: d.guid, rt: d.rt, num: d.number, dia: r.range_day });
    try { for (const [k, h] of __qaMayor(d, L)) { mag[k] = (mag[k] || 0) + h; if (hit) cargado[k] = (cargado[k] || 0) + h; } }
    catch (e) { errores.push({ guid: d.guid, rt: d.rt, num: d.number, e: String(e.message || e) }); }
  }
  return { desde, hasta, docs, anulados, sinCargar: sinCargar.length, sinCargarMuestra: sinCargar.slice(0, 15), errores: errores.slice(0, 40), magayaCentavos: mag, cargadoCentavos: cargado };
}

// Comparación contra QuickBooks: Balance de comprobación de QBO (Id -> número Magaya) vs mayor de Magaya en soles.
// Cuentas de balance: acumulado hasta "hasta"; de resultados: desde el 1-ene del año de "hasta" (igual que el reporte de QBO).
async function __qaComparar(hasta) {
  await __qaAsegurar();
  const desdePL = hasta.slice(0, 4) + '-01-01';
  const qbo = new __QaQbo(await __qaConectar());
  const estado = new __QaEstado(); await estado.cargar();
  const C = new QaCargador({ qbo, estado }); await C.cargarCatalogos();
  const idKey = new Map(); const tipo = new Map();
  for (const [k, a] of C.cuentas) { if (String(a.Id) === '633' && k.startsWith('N:')) idKey.set(a.Id, k); else if (String(a.Id) !== '633' && (!idKey.has(a.Id) || !String(idKey.get(a.Id)).match(/^\d/))) idKey.set(a.Id, k); tipo.set(k, a.type); }
  const PL = new Set(['Income', 'Other Income', 'Expense', 'Other Expense', 'Cost of Goods Sold']);
  const rep = await qbo.reporte('TrialBalance', { start_date: desdePL, end_date: hasta, accounting_method: 'Accrual' });
  const q = {}; const sinMapa = [];
  const num = (v) => Math.round(Number(String(v || '0').replace(/,/g, '')) * 100) || 0;
  const recorrer = (rows) => { for (const r of rows || []) {
    if (r.Rows) recorrer(r.Rows.Row);
    if (r.ColData && r.ColData[0] && r.ColData[0].id) { const c = r.ColData; const k = idKey.get(String(c[0].id)) || ('QBO:' + c[0].id + ' ' + c[0].value); q[k] = (q[k] || 0) + num(c[1].value) - num(c[2].value); if (!idKey.has(String(c[0].id))) sinMapa.push(c[0].value); }
  } };
  recorrer(rep?.Rows?.Row);
  const Lm = new QaCargador({ qbo: { query: async () => [], create: async () => ({}) }, estado });
  Lm.cuentas = new Map(); Lm.curCuenta = () => 'USD'; Lm.esAR = () => false; Lm.esAP = () => false;
  const filas = await __qaFilas('range_day <= @h', { h: [__mssqlQA.VarChar(10), hasta] });
  const mag = {}, car = {}; let docs = 0, sinCargar = 0; const errores = [];
  for (const r of filas) {
    let d; try { d = qaParse(r); } catch (e) { errores.push({ guid: r.guid, e: String(e.message || e) }); continue; }
    if (d.void || d.date > hasta) continue;
    docs++;
    const hit = await estado.get(`doc|${d.guid}|`); if (!hit) sinCargar++;
    try { for (const [k, h] of __qaMayor(d, Lm)) { if (PL.has(tipo.get(k)) && d.date < desdePL) continue; mag[k] = (mag[k] || 0) + h; if (hit) car[k] = (car[k] || 0) + h; } }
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

// carga20: cuadre por MES (cierre de cada mes: resultados del año hasta ese mes y balance acumulado) y por ENTIDAD
// (saldo CxC/CxP de cada cliente/proveedor al cierre), QBO vs mayor de Magaya en soles. Tarda más de 4 min: lo corre
// el timer cuando config.comparar = {hasta} y deja el resultado en el blob comparar/<hasta>.json.
async function __qaCompararMes(hasta) {
  await __qaAsegurar();
  const t0 = Date.now();
  const qbo = new __QaQbo(await __qaConectar());
  const estado = new __QaEstado(); await estado.cargar();
  const C = new QaCargador({ qbo, estado }); await C.cargarCatalogos();
  const idKey = new Map(); const tipo = new Map(); const curK = new Map();
  for (const [k, a] of C.cuentas) { if (String(a.Id) === '633' && k.startsWith('N:')) idKey.set(a.Id, k); else if (String(a.Id) !== '633' && (!idKey.has(a.Id) || !String(idKey.get(a.Id)).match(/^\d/))) idKey.set(a.Id, k); tipo.set(k, a.type); curK.set(k, a.cur); }
  const PL = new Set(['Income', 'Other Income', 'Expense', 'Other Expense', 'Cost of Goods Sold']);
  const Lm = new QaCargador({ qbo: { query: async () => [], create: async () => ({}) }, estado });
  Lm.cuentas = new Map(); Lm.curCuenta = () => 'USD'; Lm.esAR = () => false; Lm.esAP = () => false;
  // movimientos de Magaya por mes y cuenta (centavos), y saldos por entidad al cierre
  const porMes = new Map(); const ent = {}; const entNom = {}; let docs = 0, sinCargar = 0, primero = hasta; const errores = [];
  for (let yy = 2012; yy <= Number(hasta.slice(0, 4)); yy++) { const hY = `${yy}-12-31` < hasta ? `${yy}-12-31` : hasta;
  const filas = await __qaFilas('range_day >= @d AND range_day <= @h', { d: [__mssqlQA.VarChar(10), `${yy}-01-01`], h: [__mssqlQA.VarChar(10), hY] });
  for (const r of filas) {
    let d; try { d = qaParse(r); } catch (e) { errores.push({ guid: r.guid, e: String(e.message || e) }); continue; }
    if (d.void || d.date > hasta) continue;
    docs++; if (d.date < primero) primero = d.date;
    if (!(await estado.get(`doc|${d.guid}|`))) sinCargar++;
    const ym = d.date.slice(0, 7);
    if (!porMes.has(ym)) porMes.set(ym, {});
    const M = porMes.get(ym);
    try {
      for (const [k, h, e] of __qaMayor(d, Lm)) {
        M[k] = (M[k] || 0) + h;
        const tp = tipo.get(k);
        if ((tp === 'Accounts Receivable' || tp === 'Accounts Payable') && e && e.guid) {
          const ek = `${e.guid}|${tp === 'Accounts Receivable' ? 'customer' : 'vendor'}|${curK.get(k) || 'USD'}`;
          ent[ek] = (ent[ek] || 0) + h; entNom[ek] = e.name;
        }
      }
    } catch (e) { errores.push({ guid: d.guid, rt: d.rt, num: d.number, e: String(e.message || e) }); }
  } }
  const num = (v) => Math.round(Number(String(v || '0').replace(/,/g, '')) * 100) || 0;
  const sum = (o, f) => Object.entries(o).filter(([k]) => f(tipo.get(k))).reduce((t, [, v]) => t + v, 0);
  const res = (o) => { const x = { ingresos: -sum(o, (t) => t === 'Income' || t === 'Other Income'), costo: sum(o, (t) => t === 'Cost of Goods Sold'), gastos: sum(o, (t) => t === 'Expense' || t === 'Other Expense'), cxc: sum(o, (t) => t === 'Accounts Receivable'), cxp: -sum(o, (t) => t === 'Accounts Payable') }; x.utilidadBruta = x.ingresos - x.costo; x.utilidadNeta = x.utilidadBruta - x.gastos; return x; };
  const meses = []; for (let m = primero.slice(0, 7); m <= hasta.slice(0, 7); ) { meses.push(m); const [y, mm] = m.split('-').map(Number); m = mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, '0')}`; }
  const acum = {}; let anio = null; const plAnio = {}; const salida = [];
  let qFin = null, mFin = null;
  for (const m of meses) {
    const y = m.slice(0, 4);
    if (y !== anio) { anio = y; for (const k of Object.keys(plAnio)) delete plAnio[k]; }
    for (const [k, h] of Object.entries(porMes.get(m) || {})) { if (PL.has(tipo.get(k))) plAnio[k] = (plAnio[k] || 0) + h; else acum[k] = (acum[k] || 0) + h; }
    const [yy, mmn] = m.split('-').map(Number);
    let fin = new Date(Date.UTC(yy, mmn, 0)).toISOString().slice(0, 10); if (fin > hasta) fin = hasta;
    const rep = await qbo.reporte('TrialBalance', { start_date: `${y}-01-01`, end_date: fin, accounting_method: 'Accrual' });
    const q = {}; const rec = (rows) => { for (const r of rows || []) { if (r.Rows) rec(r.Rows.Row); if (r.ColData && r.ColData[0] && r.ColData[0].id) { const c = r.ColData; const k = idKey.get(String(c[0].id)) || ('QBO:' + c[0].id + ' ' + c[0].value); q[k] = (q[k] || 0) + num(c[1].value) - num(c[2].value); } } };
    rec(rep?.Rows?.Row);
    const mg = { ...acum, ...plAnio };
    const ks = new Set([...Object.keys(q), ...Object.keys(mg)]);
    const dif = [];
    for (const k of ks) { const tp = tipo.get(k) || null; if (tp === 'Equity') continue; const a = q[k] || 0, b = mg[k] || 0; if (a !== b) dif.push({ k, tipo: tp, qbo: a, magaya: b, dif: a - b }); }
    dif.sort((x, z) => Math.abs(z.dif) - Math.abs(x.dif));
    const rq = res(q), rm = res(mg);
    const iguales = Object.keys(rq).every((x) => rq[x] === rm[x]);
    salida.push({ mes: m, fin, iguales, qbo: rq, magaya: rm, cuentasConDiferencia: dif.length, dif: dif.slice(0, 12) });
    qFin = q; mFin = mg;
  }
  // por entidad al cierre: CustomerBalance / VendorBalance de QBO (soles) vs Magaya
  const qEnt = {};
  for (const [nombre, rol] of [['CustomerBalance', 'customer'], ['VendorBalance', 'vendor']]) {
    const rep = await qbo.reporte(nombre, { report_date: hasta, accounting_method: 'Accrual' });
    const rec = (rows) => { for (const r of rows || []) { if (r.Rows) rec(r.Rows.Row); if (r.ColData && r.ColData[0] && r.ColData[0].id) qEnt[`${rol}|${r.ColData[0].id}`] = { n: r.ColData[0].value, v: num(r.ColData[r.ColData.length - 1].value) }; } };
    rec(rep?.Rows?.Row);
  }
  const usados = new Set(); const entDif = []; let entIguales = 0;
  const porQbo = new Map();
  for (const [ek, h] of Object.entries(ent)) {
    const [g, rol, cur] = ek.split('|');
    const hit = await estado.get(`ent|${g}|${rol}|${cur}`);
    const qk = hit ? `${rol}|${hit.id}` : null;
    const mv = rol === 'customer' ? h : -h;
    if (qk) { porQbo.set(qk, (porQbo.get(qk) || 0) + mv); if (!porQbo.has(qk + '#n')) porQbo.set(qk + '#n', entNom[ek]); }
    else if (mv) entDif.push({ entidad: entNom[ek], rol, cur, qbo: null, magaya: mv, dif: -mv });
  }
  for (const [qk, mv] of porQbo) {
    if (qk.endsWith('#n')) continue;
    usados.add(qk);
    const qv = (qEnt[qk] || {}).v || 0;
    if (qv === mv) entIguales++; else entDif.push({ entidad: porQbo.get(qk + '#n'), qboId: qk, qbo: qv, magaya: mv, dif: qv - mv });
  }
  for (const [qk, x] of Object.entries(qEnt)) if (!usados.has(qk) && x.v) entDif.push({ entidad: x.n, qboId: qk, qbo: x.v, magaya: 0, dif: x.v, soloQbo: true });
  entDif.sort((x, z) => Math.abs(z.dif) - Math.abs(x.dif));
  const mesesMal = salida.filter((x) => !x.iguales).map((x) => x.mes);
  return { hasta, generado: new Date().toISOString(), segundos: Math.round((Date.now() - t0) / 1000), docs, sinCargar, errores: errores.slice(0, 20),
    resumen: { meses: salida.length, mesesIguales: salida.length - mesesMal.length, mesesConDiferencia: mesesMal, entidadesIguales: entIguales, entidadesConDiferencia: entDif.length },
    meses: salida, entidades: entDif.slice(0, 150) };
}

// ---------------------------------------------------------------- importar desde la copia de Magaya EC (blob magaya-archivo)
// Lee EC/<TIPO>/<año>/<desde>_<hasta>/pNNNN.xml.gz (copia completa desde 2012 del hilo "Copiar todo Magaya") y sube cada
// documento a dbo.qb_hist_magaya_raw (company EC, range_day = CreatedOn del documento) con qb_hist_magaya_raw_upsert.
// Avance en qbo-panama/importar.json: carpetas (ventanas) ya importadas. Orden: por fecha de inicio de ventana.
// frontera = primer día que todavía puede faltar (el cargador no pasa de ahí).
import { gunzipSync as __qaGunzip } from 'zlib';
const __QA_TIPOS = ['IN', 'BI', 'PM', 'CK', 'DP', 'JE'];
function __qaArchivo() {
  const acc = process.env.AZURE_STORAGE_ACCOUNT, key = process.env.AZURE_STORAGE_KEY;
  return new __BSCQA(process.env.MAGAYA_ARCHIVO_BLOB_URL || `https://${acc}.blob.core.windows.net`, new __SKCQA(acc, key))
    .getContainerClient(process.env.MAGAYA_ARCHIVO_CONTAINER || 'magaya-archivo');
}
// Se quita del XML lo que el cargador no usa (direcciones, campos propios, adjuntos, datos de entidades, límites de
// impuestos): queda ~16% del tamaño. Comprobado: el documento interpretado (montos, cuentas, entidades) es idéntico.
const __QA_QUITAR_B = /<(CustomFields|Address|BillingAddress|ShippingAddress|RelatedEntities|Attachments|PaymentTermsRef|CreatedBy|IssuedBy|Division|ParentAccount|HomeCurrency|DivisionInfo|TaxAuthority)\b[^>]*>[\s\S]*?<\/\1>/g;
const __QA_QUITAR_S = /<(MinimumAmount|MaximumAmount|MinimumAppliedToInvoiceTotal|MinimumAppliedToTaxableTotal|DecimalPlaces|IsHomeCurrency|IsPrepaid|ShowInDocuments|IsFromSegment|IsThirdPartyCharge|Enforce3rdPartyBilling|PriceInCurrency|Price|Quantity|Email|Phone|EntityID|Balance|TransactionDueDays)\b[^>]*>[^<]*<\/\1>/g;
function __qaAchicar(x) {
  let y = x.replace(__QA_QUITAR_B, '').replace(__QA_QUITAR_B, '').replace(__QA_QUITAR_S, '');
  return y.replace(/<Currency Code="(\w+)"><Name>[^<]*<\/Name><ExchangeRate>[^<]*<\/ExchangeRate><\/Currency>/g, '<Currency Code="$1"/>');
}
function __qaDocsXml(xml, tipo) {
  const rows = [];
  const re = /<(\/?)([A-Za-z_][\w.:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  let depth = 0, st = -1, tag = '', attrs = '', m;
  while ((m = re.exec(xml)) !== null) {
    if (m[2].startsWith('?') || m[2].startsWith('!')) continue;
    const close = m[1] === '/', selfc = m[4] === '/';
    if (!close) {
      if (depth === 1) { st = m.index; tag = m[2]; attrs = m[3]; }
      if (!selfc) depth++;
      else if (depth === 1) st = -1;
    } else {
      depth--;
      if (depth === 1 && st >= 0) {
        const doc = __qaAchicar(xml.substring(st, re.lastIndex));
        const guid = (attrs.match(/GUID="([^"]+)"/) || [])[1];
        st = -1;
        if (!guid) continue;
        let dia = null;
        try { const o = __qaParser.parse(doc); const r = o[Object.keys(o).find((k) => !k.startsWith('?'))]; dia = __qaDate(r && r.CreatedOn); } catch {}
        if (!dia) continue;
        const number = (doc.match(/<Number>([^<]*)<\/Number>/) || [])[1] || null;
        rows.push({ company: 'PA', tx_type: tipo, guid, root_tag: tag, number, range_day: dia, xml: doc });
      }
    }
  }
  return rows;
}
async function __qaImportar(hastaMs, { soloVer = false } = {}) {
  await __qaAsegurar();
  // protección: la base de producción no puede llenarse (con 85% de su tamaño máximo no se importa más)
  const tam = (await (await __qaPool()).request().query("SELECT CAST(DATABASEPROPERTYEX(DB_NAME(), 'MaxSizeInBytes') AS bigint) AS maxb, (SELECT SUM(CAST(size AS bigint)) * 8192 FROM sys.database_files WHERE type = 0) AS asignado, (SELECT SUM(CAST(FILEPROPERTY(name, 'SpaceUsed') AS bigint)) * 8192 FROM sys.database_files WHERE type = 0) AS usado")).recordset[0];
  if (tam && tam.maxb && tam.usado / tam.maxb > 0.85) return { error: 'base de datos sobre 85% de su tamaño máximo: importación detenida', tam, frontera: '2012-01-01', terminado: false };
  const cont = __qaArchivo();
  const est = await __qaLeerJson('importar_pa.json', { hechas: {} });
  // carpetas de ventana por tipo (se listan una vez y se guardan; la copia de 2012-2026 ya está completa)
  if (!est.carpetas || !est.carpetas.length || soloVer || !est.listado || Date.now() - Date.parse(est.listado) > 50 * 60000) {
    est.listado = new Date().toISOString();
    const carpetas = [];
    for (const tipo of __QA_TIPOS) {
      const vistas = new Map();
      for await (const it of cont.listBlobsFlat({ prefix: `PA/${tipo}/` })) {
        const mm = it.name.match(/^PA\/(\w+)\/(\d{4})\/(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})\/(p\d+\.xml\.gz)$/);
        if (!mm) continue;
        const k = `PA/${tipo}/${mm[2]}/${mm[3]}_${mm[4]}/`;
        if (!vistas.has(k)) vistas.set(k, { k, tipo, s: mm[3], e: mm[4], p: [] });
        vistas.get(k).p.push(mm[5]);
      }
      carpetas.push(...vistas.values());
    }
    carpetas.sort((a, b) => (a.s < b.s ? -1 : a.s > b.s ? 1 : a.tipo < b.tipo ? -1 : 1));
    est.carpetas = carpetas.map((c) => ({ ...c, p: c.p.sort() }));
    if (!soloVer) await __qaEscribirJson('importar_pa.json', est);
  }
  const res = { tam, carpetas: est.carpetas.length, paginas: est.carpetas.reduce((t, c) => t + c.p.length, 0), hechasAntes: Object.keys(est.hechas).length, hechas: 0, docs: 0, errores: [] };
  if (soloVer) { res.porTipo = {}; for (const c of est.carpetas) { const x = (res.porTipo[c.tipo] ||= { carpetas: 0, paginas: 0, desde: c.s, hasta: c.e }); x.carpetas++; x.paginas += c.p.length; x.hasta = c.e; } return res; }
  const subir = async (rows) => {
    for (let i = 0; i < rows.length; i += 100) {
      const lote = rows.slice(i, i + 100);
      for (let intento = 0; ; intento++) {
        try { await genericRpc(null, 'qb_hist_magaya_raw_upsert', { p_rows: lote }); break; } catch (e) { if (intento >= 2) throw e; await new Promise((r) => setTimeout(r, 3000)); }
      }
    }
  };
  for (const c of est.carpetas) {
    if (Date.now() > hastaMs) break;
    if (est.hechas[c.k]) continue;
    try {
      const pend = [...c.p];
      const hechasP = new Set(est.parcial && est.parcial.k === c.k ? est.parcial.p : []);
      for (let i = 0; i < pend.length; i += 4) {
        if (Date.now() > hastaMs) break;
        const lote = pend.slice(i, i + 4).filter((p) => !hechasP.has(p));
        await Promise.all(lote.map(async (p) => {
          const buf = await cont.getBlobClient(c.k + p).downloadToBuffer();
          const rows = __qaDocsXml(__qaGunzip(buf).toString('utf8'), c.tipo);
          await subir(rows);
          res.docs += rows.length; hechasP.add(p);
        }));
      }
      if (hechasP.size >= c.p.length) { est.hechas[c.k] = new Date().toISOString(); est.parcial = null; res.hechas++; }
      else est.parcial = { k: c.k, p: [...hechasP] };
      await __qaEscribirJson('importar_pa.json', est);
    } catch (e) { res.errores.push(`${c.k}: ${String(e.message || e).slice(0, 200)}`); await __qaEscribirJson('importar_pa.json', est); break; }
  }
  // frontera: por tipo, fin de la última ventana seguida ya importada (+1 día); si el tipo terminó, no limita
  let frontera = null;
  for (const tipo of __QA_TIPOS) {
    const cs = est.carpetas.filter((c) => c.tipo === tipo);
    if (!cs.length) continue;
    const prim = cs.find((c) => !est.hechas[c.k]);
    if (!prim) continue;
    if (!frontera || prim.s < frontera) frontera = prim.s;
  }
  res.frontera = frontera; res.terminado = !frontera;
  res.hechasTotal = Object.keys(est.hechas).length;
  return res;
}

const __qaPausados = (process.env.TIMERS_PAUSADOS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
if (process.env.FN_TIMERS_OFF !== '1' && !__qaPausados.includes(__QAC.timer)) {
  __appQA.timer(__QAC.timer, {
    schedule: '0 5-55/10 * * * *',
    handler: async () => {
      try {
        await __qaAsegurar();
        const cfg = { ...__QA_CONFIG_DEF, ...(await __qaLeerJson('config.json', {})) };
        if (cfg.comparar && cfg.comparar.hasta && !cfg.comparar.hecho) {
          if (cfg.comparar.enCurso && Date.now() - Date.parse(cfg.comparar.enCurso) < 40 * 60000) return; // otra instancia la está corriendo
          await __qaEscribirJson('config.json', { ...cfg, comparar: { ...cfg.comparar, enCurso: new Date().toISOString() } });
          let out;
          try { out = await __qaCompararMes(cfg.comparar.hasta); } catch (e) { out = { hasta: cfg.comparar.hasta, error: String(e.message || e).slice(0, 800) }; }
          await __qaEscribirJson(`comparar/${cfg.comparar.hasta}.json`, out);
          const c2 = { ...__QA_CONFIG_DEF, ...(await __qaLeerJson('config.json', {})) };
          c2.comparar = { ...cfg.comparar, hecho: new Date().toISOString() };
          await __qaEscribirJson('config.json', c2);
          console.log('[qbo-panama] comparar', cfg.comparar.hasta, out.error || JSON.stringify(out.resumen));
          return;
        }
        if (!cfg.activo) return;
        // importación desde la copia de Magaya (blob) antes de cargar: hasta 4 min por corrida; el cargador no pasa de la frontera
        let frontera = null;
        const importarYa = !cfg.importadoPa || Date.now() - Date.parse(cfg.importadoPa) > 55 * 60000; // PA: re-importa cada hora lo nuevo de la copia
        if (cfg.hastaHoy) { const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10); if (cfg.hasta < hoy) cfg.hasta = hoy; }
        if (importarYa) { const ri = await __qaImportar(Date.now() + 4 * 60000); console.log('[qbo-panama] importar', JSON.stringify(ri)); frontera = ri.frontera; if (ri.terminado) { const c3 = { ...__QA_CONFIG_DEF, ...(await __qaLeerJson('config.json', {})), importadoPa: new Date().toISOString() }; await __qaEscribirJson('config.json', c3); cfg.importadoPa = c3.importadoPa; } }
        const hastaMax = frontera ? __qaDia(frontera, -1) : null;
        if (hastaMax && cfg.hasta > hastaMax) cfg.hasta = hastaMax;
        if (!cfg.importadoPa) cfg.minutos = Math.max(3, (cfg.minutos || 8) - 4);
        if (cfg.cursor > cfg.hasta && !(cfg.pendientes || []).length && !(cfg.centavosFx && cfg.centavosFx.desde) && !(cfg.rehacer || []).length) return; // carga25: también corre por centavosFx y rehacer forzados
        const r = await __qaCorrer({ limiteMs: (cfg.minutos || 8) * 60000, avanzarCursor: true, hastaMax });
        console.log('[qbo-panama]', JSON.stringify({ ...r, errs: undefined, ventanas: (r.ventanas || []).length }));
      } catch (e) { console.log('[qbo-panama] error', String(e.message || e)); }
    },
  });
}

__appQA.http('qbo-panama', {
  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'api/qbo-panama',
  handler: async (req) => {
    const k = process.env.FN_SYSTEM_KEY;
    if (!k || req.headers.get('x-gloval-system-key') !== k) return { status: 401, jsonBody: { error: 'No autorizado' } };
    try {
      await __qaAsegurar();
      const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
      const fecha = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
      if (body.accion === 'config') {
        const cfg = { ...__QA_CONFIG_DEF, ...(await __qaLeerJson('config.json', {})) };
        for (const c of ['hastaHoy', 'activo', 'cursor', 'hasta', 'ventanaDias', 'minutos', 'pendientes', 'rehacer', 'edicionesDias', 'centavosFx', 'paralelo']) if (c in body) cfg[c] = body[c];
        await __qaEscribirJson('config.json', cfg);
        return { jsonBody: { ok: true, config: { ...cfg, pendientes: (cfg.pendientes || []).length } } };
      }
      if (body.accion === 'correr') {
        // Corrida a pedido (prueba): una ventana de fechas, máx. ~3 min. No mueve el cursor del timer.
        if (!fecha(body.desde) || !fecha(body.hasta)) return { status: 400, jsonBody: { error: 'desde, hasta (YYYY-MM-DD)' } };
        const r = await __qaCorrer({ desde: body.desde, hasta: body.hasta, limiteMs: Math.min(Number(body.segundos) || 150, 180) * 1000 });
        return { jsonBody: r };
      }
      if (body.accion === 'consulta') {
        // Solo lectura en QBO Perú (select ... de la API de QBO)
        const q = String(body.q || '');
        if (!/^select /i.test(q)) return { status: 400, jsonBody: { error: 'solo select' } };
        const qbo = new __QaQbo(await __qaConectar());
        const rows = await qbo.query(q);
        return { jsonBody: { n: rows.length, rows: rows.slice(0, Number(body.max) || 200) } };
      }
      if (body.accion === 'reporte') {
        const qbo = new __QaQbo(await __qaConectar());
        return { jsonBody: await qbo.reporte(String(body.nombre || 'TrialBalance').replace(/[^A-Za-z]/g, ''), body.params || {}) };
      }
      if (body.accion === 'cuadre') {
        if (!fecha(body.desde) || !fecha(body.hasta)) return { status: 400, jsonBody: { error: 'desde, hasta' } };
        return { jsonBody: await __qaCuadre(body.desde, body.hasta) };
      }
      if (body.accion === 'doc') {
        // Solo lectura: fila(s) crudas de Magaya PE por GUID + documento interpretado
        const gs = (body.guids || [body.guid]).filter(Boolean).slice(0, 20);
        const ps = {}; gs.forEach((g, j) => { ps['g' + j] = [__mssqlQA.NVarChar(80), String(g)]; });
        const filas = gs.length ? await __qaFilas(`guid IN (${gs.map((_, j) => '@g' + j).join(',')})`, ps) : [];
        const max = Math.min(Number(body.maxXml) || 6000, 60000);
        return { jsonBody: filas.map((r) => { let d = null; try { d = qaParse(r); } catch (e) { d = { error: String(e.message || e) }; } return { guid: r.guid, tx_type: r.tx_type, number: r.number, range_day: r.range_day, d, xml: String(r.xml || '').slice(0, max) }; }) };
      }
      if (body.accion === 'cuenta') {
        // Actualización parcial de una cuenta QBO Perú (número, nombre, padre, descripción). Guarda la versión anterior en el blob.
        const qbo = new __QaQbo(await __qaConectar());
        const q = await qbo.query(`select * from Account where Id = '${String(body.id).replace(/\D/g, '')}'`);
        if (!q.length) return { status: 404, jsonBody: { error: 'no existe' } };
        await __qaEscribirJson(`reversa/cuenta-${q[0].Id}-${Date.now()}.json`, q[0]);
        const p = { Id: q[0].Id, SyncToken: q[0].SyncToken, sparse: true, Name: body.Name ?? q[0].Name };
        for (const c of ['AcctNum', 'Description']) if (c in body) p[c] = body[c];
        if ('ParentId' in body) { if (body.ParentId) { p.SubAccount = true; p.ParentRef = { value: String(body.ParentId) }; } else p.SubAccount = false; }
        return { jsonBody: { antes: { Id: q[0].Id, AcctNum: q[0].AcctNum, Name: q[0].Name, ParentRef: q[0].ParentRef || null }, despues: await qbo.update('Account', p) } };
      }
      if (body.accion === 'mover_je') {
        // Mueve las líneas de asientos (JournalEntry) de la cuenta "de" a la cuenta "a" (Id QBO), un lote por llamada.
        const qbo = new __QaQbo(await __qaConectar());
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
        return { jsonBody: await __qaComparar(body.hasta) };
      }
      if (body.accion === 'centavos_fx_ver') {
        if (!fecha(body.desde) || !fecha(body.hasta)) return { status: 400, jsonBody: { error: 'desde, hasta' } };
        await __qaAsegurar();
        const qbo = new __QaQbo(await __qaConectar()); const estado = new __QaEstado(); await estado.cargar();
        const C = new QaCargador({ qbo, estado }); await C.cargarCatalogos();
        return { jsonBody: await __qaCentavosFx(C, estado, body.desde, body.hasta, false, Date.now() + 200000) };
      }
      if (body.accion === 'comparar_cuenta') {
        if (!fecha(body.desde) || !fecha(body.hasta) || !body.num) return { status: 400, jsonBody: { error: 'num, desde, hasta' } };
        return { jsonBody: await __qaCompararCuenta(String(body.num), body.desde, body.hasta) };
      }
      if (body.accion === 'comparar_pedir') {
        if (!fecha(body.hasta)) return { status: 400, jsonBody: { error: 'hasta (YYYY-MM-DD)' } };
        const cfg = { ...__QA_CONFIG_DEF, ...(await __qaLeerJson('config.json', {})) };
        cfg.comparar = { hasta: body.hasta, pedido: new Date().toISOString() };
        await __qaEscribirJson('config.json', cfg);
        return { jsonBody: { ok: true, comparar: cfg.comparar } };
      }
      if (body.accion === 'comparar_leer') {
        if (!fecha(body.hasta)) return { status: 400, jsonBody: { error: 'hasta (YYYY-MM-DD)' } };
        const r = await __qaLeerJson(`comparar/${body.hasta}.json`, null);
        if (!r) return { jsonBody: { listo: false } };
        if (body.parte === 'meses') return { jsonBody: { hasta: r.hasta, meses: (r.meses || []).map((x) => ({ mes: x.mes, iguales: x.iguales, qbo: x.qbo, magaya: x.magaya, cuentasConDiferencia: x.cuentasConDiferencia })) } };
        if (body.parte === 'mes') return { jsonBody: (r.meses || []).find((x) => x.mes === body.mes) || null };
        if (body.parte === 'entidades') return { jsonBody: { hasta: r.hasta, entidades: r.entidades } };
        return { jsonBody: { listo: true, ...r, meses: undefined, entidades: undefined } };
      }
      if (body.accion === 'importar') {
        return { jsonBody: await __qaImportar(Date.now() + Math.min(Number(body.segundos) || 120, 200) * 1000, { soloVer: !!body.soloVer }) };
      }
      if (body.accion === 'conteo') {
        const pool = await __qaPool();
        const r = await pool.request().query("SELECT tx_type, YEAR(range_day) AS anio, COUNT(*) AS n FROM dbo.qb_hist_magaya_raw WHERE company = 'PA' GROUP BY tx_type, YEAR(range_day) ORDER BY 2, 1");
        return { jsonBody: { filas: r.recordset, importar: await __qaLeerJson('importar_pa.json', null) } };
      }
      if (body.accion === 'estado_clave') {
        const estado = new __QaEstado(); await estado.cargar();
        const ks = (body.claves || []).slice(0, 500);
        return { jsonBody: { total: estado.map.size, valores: Object.fromEntries(ks.map((x) => [x, estado.map.get(x) ?? null])) } };
      }
      const cfg = { ...__QA_CONFIG_DEF, ...(await __qaLeerJson('config.json', {})) };
      return { jsonBody: { config: { ...cfg, pendientes: (cfg.pendientes || []).length }, ultima: await __qaLeerJson('ultima.json', null) } };
    } catch (e) {
      return { status: 500, jsonBody: { error: String(e.message || e).slice(0, 800) } };
    }
  },
});
// ===== fin QBO-PANAMA =====
