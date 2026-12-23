// ===== QBO-EC-CLIENTES ayudantes (23-dic-2026) =====
// Datos completos del cliente/proveedor de Magaya (RUC, dirección de facturación, teléfono, correo) para QBO Ecuador.
// Lo usa el cargador (entidad0, al crear) y la acción /api/qbo-ecuador-clientes (completar los ya creados).
function __qecDec(s) {
  if (s === undefined || s === null) return '';
  if (typeof s === 'object') s = s['#text'];
  if (s === undefined || s === null) return '';
  return String(s).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/[\t\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}
const __qecArr = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
// e = objeto de fast-xml-parser de una entidad Magaya (Client, Vendor, ... o <Entity> dentro de un documento)
function __qeEntDet(e) {
  if (!e || typeof e !== 'object') return null;
  const dir = (e.BillingAddress && typeof e.BillingAddress === 'object') ? e.BillingAddress : (e.Address && typeof e.Address === 'object' ? e.Address : null);
  const cf = {};
  for (const c of __qecArr(e.CustomFields && e.CustomFields.CustomField)) {
    const n = c && c.CustomFieldDefinition ? __qecDec(c.CustomFieldDefinition.InternalName) : '';
    if (n) cf[n] = __qecDec(c.Value);
  }
  const det = {
    ruc: __qecDec(e.EntityID),
    calles: dir ? __qecArr(dir.Street).map(__qecDec).filter(Boolean) : [],
    ciudad: dir ? __qecDec(dir.City) : '', provincia: dir ? __qecDec(dir.State) : '', postal: dir ? __qecDec(dir.ZipCode) : '',
    pais: dir ? __qecDec(dir.Country) : '',
    telefono: __qecDec(e.Phone) || (dir ? __qecDec(dir.ContactPhone) : ''),
    movil: __qecDec(e.MobilePhone),
    correo: cf.emails_fact_electronica || __qecDec(e.Email) || (dir ? __qecDec(dir.ContactEmail) : ''),
    tipoId: cf.tipo_identificacion || '',
  };
  return (det.ruc || det.calles.length || det.telefono || det.correo) ? det : null;
}
const __qecCorte = (s, n) => String(s || '').slice(0, n);
function __qecCorreos(s) {
  const ok = String(s || '').replace(/[<>\[\]()"']/g, ' ').split(/[;,\s]+/).map((x) => x.trim()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
  let out = '';
  for (const x of ok) { const t = out ? `${out}, ${x}` : x; if (t.length > 100) break; out = t; }
  return out;
}
// Campos QBO a partir del detalle Magaya. El RUC va como primera línea de la dirección (igual que en las facturas de Magaya)
// y además en PrimaryTaxIdentifier (si QBO Ecuador lo acepta). El teléfono también va como línea de la dirección.
function __qecCampos(det, nombre, rol) {
  if (!det) return null;
  const lineas = [];
  const rucNum = String(det.ruc || '').replace(/\s/g, '');
  const yaTieneRuc = rucNum && det.calles.some((c) => c.replace(/\s/g, '').includes(rucNum));
  // RUC (13 dígitos) o cédula (10) de Ecuador; cualquier otro identificador se muestra como "ID"
  const etiqueta = /^\d{13}$/.test(rucNum) ? 'RUC' : (/^\d{10}$/.test(rucNum) ? 'CI' : 'ID');
  if (rucNum && !yaTieneRuc) lineas.push(`${etiqueta}: ${rucNum}`);
  for (const c of det.calles) lineas.push(c);
  const tel = det.telefono || det.movil;
  if (tel && !lineas.some((l) => l.includes(tel))) lineas.push(`Tel: ${tel}`);
  const p = {};
  if (nombre) p.CompanyName = __qecCorte(nombre, 100);
  if (lineas.length || det.ciudad || det.pais) {
    const a = {};
    // QBO admite Line1..Line5; si sobran líneas, la última junta el resto
    const ls = lineas.length > 5 ? [...lineas.slice(0, 4), lineas.slice(4).join(' - ')] : lineas;
    ls.forEach((l, i) => { a['Line' + (i + 1)] = __qecCorte(l, 500); });
    if (det.ciudad) a.City = __qecCorte(det.ciudad, 255);
    if (det.provincia) a.CountrySubDivisionCode = __qecCorte(det.provincia, 255);
    if (det.postal) a.PostalCode = __qecCorte(det.postal, 30);
    if (det.pais) a.Country = __qecCorte(det.pais, 255);
    p.BillAddr = a;
  }
  if (tel) p.PrimaryPhone = { FreeFormNumber: __qecCorte(tel, 30) };
  if (det.movil && det.movil !== tel) p.Mobile = { FreeFormNumber: __qecCorte(det.movil, 30) };
  const em = __qecCorreos(det.correo);
  if (em) p.PrimaryEmailAddr = { Address: em };
  if (rucNum && etiqueta !== 'ID' && rol === 'customer') p.PrimaryTaxIdentifier = rucNum;
  return p;
}
// Crea/actualiza en QBO con los datos completos; si QBO rechaza algún campo (RUC, correo), reintenta sin ese campo.
async function __qecGuardar(fn, base, extra) {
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
// ===== fin QBO-EC-CLIENTES ayudantes =====
