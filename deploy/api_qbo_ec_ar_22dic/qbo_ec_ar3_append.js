
// ===== QBO-EC-AR (22-dic-2026) =====
// Cuentas por cobrar de QuickBooks Online ECUADOR para la pantalla Finanzas → QuickBooks de Gloval One.
// Pedido de Andrés 22-dic-2026: Cindy Carreño (Administración Ecuador) ve el AR de QBO Ecuador desde Gloval One.
// Solo lectura, en vivo contra QBO (token qbo-ec-*), caché 5 min. Acceso: QBO_EC_AR_EMAILS (o la lista de abajo).
// ar3 (22-dic noche): el cargador Magaya→QBO registró muchos cobros como asientos (JournalEntry) sobre la CxC con el
// cliente, SIN aplicarlos a las facturas: el saldo de cada factura en QBO no sirve (≈ US$26,5 M "abiertos").
// El saldo correcto por cliente es el del reporte AgedReceivables de QBO (= total CxC del balance). Ese saldo se
// reparte FIFO sobre sus facturas abiertas, de la más nueva a la más vieja (los cobros cancelan lo más antiguo).
const __QEAR_EMAILS = (process.env.QBO_EC_AR_EMAILS || 'avaldano@glovalgroup.com,gad.goldstein@glovalgroup.com,cindy@glovalecuador.com')
  .split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
let __qearCache = null;
function __qearHoyEc() { return new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10); }
function __qearSaldos(rep) {
  const cols = rep?.Columns?.Column || [];
  const iTot = cols.length - 1;
  const out = new Map(); let gran = 0;
  const rec = (rows) => {
    for (const r of rows || []) {
      if (r.Rows?.Row) rec(r.Rows.Row);
      if (r.type === 'Section' && r.group === 'GrandTotal') gran = Number(r.Summary?.ColData?.[iTot]?.value) || 0;
      const cd = r.ColData; if (!cd || !cd[0]?.id) continue;
      const v = Number(cd[iTot]?.value) || 0;
      const k = String(cd[0].id); const p = out.get(k) || { nombre: cd[0].value || '', saldo: 0 };
      p.saldo += v; out.set(k, p);
    }
  };
  rec(rep?.Rows?.Row);
  return { out, gran };
}
async function __qearDatos(forzar) {
  if (!forzar && __qearCache && Date.now() - __qearCache.t < 5 * 6e4) return __qearCache.d;
  const qbo = new __QeQbo(await __qeConectar());
  const n = (v) => (v === undefined || v === null || v === '' ? 0 : Number(v));
  const fecha = __qearHoyEc();
  const [rep, inv] = await Promise.all([
    qbo.reporte('AgedReceivables', { report_date: fecha }),
    qbo.query("select Id, DocNumber, TxnDate, DueDate, TotalAmt, Balance, CustomerRef, CurrencyRef from Invoice where Balance > '0'"),
  ]);
  const { out: saldos, gran } = __qearSaldos(rep);
  const porCli = new Map();
  for (const r of inv) { const k = String(r.CustomerRef?.value ?? ''); if (!porCli.has(k)) porCli.set(k, []); porCli.get(k).push(r); }
  const docs = []; let suma = 0;
  const r2 = (x) => Math.round(x * 100) / 100;
  for (const [id, c] of saldos) {
    let resto = r2(c.saldo); suma += resto;
    if (Math.abs(resto) < 0.005) continue;
    const base = { cliente_id: id, cliente: c.nombre, moneda: 'USD', nota: '' };
    if (resto < 0) { docs.push({ tipo: 'Saldo a favor', id: `sf-${id}`, numero: '', fecha: null, vence: null, total: resto, saldo: resto, ...base }); continue; }
    const fs = (porCli.get(id) || []).sort((a, b) => String(b.TxnDate).localeCompare(String(a.TxnDate)) || Number(b.Id) - Number(a.Id));
    for (const r of fs) {
      if (resto < 0.005) break;
      const s = r2(Math.min(resto, n(r.Balance))); resto = r2(resto - s);
      docs.push({ tipo: 'Factura', id: r.Id, numero: r.DocNumber ?? '', fecha: r.TxnDate ?? null, vence: r.DueDate ?? r.TxnDate ?? null, total: n(r.TotalAmt), saldo: s, ...base, moneda: r.CurrencyRef?.value ?? 'USD' });
    }
    if (resto >= 0.005) docs.push({ tipo: 'Saldo sin factura abierta', id: `sx-${id}`, numero: '', fecha: null, vence: null, total: resto, saldo: resto, ...base });
  }
  const d = {
    realm: '9341458596113935', empresa: 'Gloval Ecuador (QuickBooks)', generado: new Date().toISOString(),
    fecha_corte: fecha, total_qbo: gran, total_docs: r2(suma), metodo: 'AgedReceivables QBO + FIFO por cliente',
    docs,
  };
  __qearCache = { t: Date.now(), d };
  return d;
}
__appQE.http('qbo-ec-ar', {
  route: 'api/qbo-ec-ar', methods: ['POST', 'OPTIONS'], authLevel: 'anonymous',
  handler: async (req, context) => {
    const headers = { ...cors(req.headers.get('origin')), 'Cache-Control': 'no-store' };
    if (req.method === 'OPTIONS') return { status: 204, headers };
    try {
      const u = await userFromToken(req.headers.get('authorization') ?? undefined);
      const email = String(u?.email || '').toLowerCase();
      if (!email) return { status: 401, headers, jsonBody: { error: 'Sesión inválida' } };
      if (!__QEAR_EMAILS.includes(email)) return { status: 403, headers, jsonBody: { error: 'Sin acceso a QuickBooks Ecuador' } };
      const body = await req.json().catch(() => ({}));
      return { status: 200, headers, jsonBody: await __qearDatos(!!body?.actualizar) };
    } catch (e) {
      context.error('[qbo-ec-ar]', e instanceof Error ? e.message : String(e));
      return { status: 500, headers, jsonBody: { error: String(e?.message || e).slice(0, 500) } };
    }
  },
});
// ===== fin QBO-EC-AR =====
