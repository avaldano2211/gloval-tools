
// ===== QBO-EC-AR (22-dic-2026) =====
// Cuentas por cobrar de QuickBooks Online ECUADOR para la pantalla Finanzas → QuickBooks de Gloval One.
// Pedido de Andrés 22-dic-2026: Cindy Carreño (Administración Ecuador) ve el AR de QBO Ecuador desde Gloval One.
// Solo lectura, en vivo contra QBO (token qbo-ec-*), caché 5 min. Acceso: QBO_EC_AR_EMAILS (o la lista de abajo).
const __QEAR_EMAILS = (process.env.QBO_EC_AR_EMAILS || 'avaldano@glovalgroup.com,gad.goldstein@glovalgroup.com,cindy@glovalecuador.com')
  .split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
let __qearCache = null;
// UnappliedAmt no se puede filtrar en QBO: se leen todos los cobros (páginas de 1000 en paralelo, 6 a la vez) y se filtra aquí.
async function __qearPagos(qbo) {
  const c = await qbo.http('GET', 'query', { query: 'select count(*) from Payment' });
  const total = Number(c?.QueryResponse?.totalCount) || 0;
  const pos = []; for (let p = 1; p <= total; p += 1000) pos.push(p);
  const out = [];
  for (let i = 0; i < pos.length; i += 6) {
    const lotes = await Promise.all(pos.slice(i, i + 6).map((p) => qbo.http('GET', 'query', { query: `select * from Payment STARTPOSITION ${p} MAXRESULTS 1000` })));
    for (const j of lotes) for (const r of (j?.QueryResponse?.Payment || [])) if (Number(r.UnappliedAmt) > 0.004) out.push(r);
  }
  return out;
}
async function __qearDatos(forzar) {
  if (!forzar && __qearCache && Date.now() - __qearCache.t < 5 * 6e4) return __qearCache.d;
  const qbo = new __QeQbo(await __qeConectar());
  const n = (v) => (v === undefined || v === null || v === '' ? 0 : Number(v));
  const [inv, cm, pm] = await Promise.all([
    qbo.query("select Id, DocNumber, TxnDate, DueDate, TotalAmt, Balance, CustomerRef, CurrencyRef, PrivateNote from Invoice where Balance > '0'"),
    qbo.query("select Id, DocNumber, TxnDate, TotalAmt, Balance, CustomerRef, CurrencyRef from CreditMemo where Balance > '0'"),
    __qearPagos(qbo),
  ]);
  const cli = (r) => ({ cliente_id: r.CustomerRef?.value ?? null, cliente: r.CustomerRef?.name ?? '(sin cliente)', moneda: r.CurrencyRef?.value ?? 'USD' });
  const d = {
    realm: '9341458596113935', empresa: 'Gloval Ecuador (QuickBooks)', generado: new Date().toISOString(),
    docs: [
      ...inv.map((r) => ({ tipo: 'Factura', id: r.Id, numero: r.DocNumber ?? '', fecha: r.TxnDate ?? null, vence: r.DueDate ?? r.TxnDate ?? null, total: n(r.TotalAmt), saldo: n(r.Balance), nota: r.PrivateNote ?? '', ...cli(r) })),
      ...cm.map((r) => ({ tipo: 'Nota de crédito', id: r.Id, numero: r.DocNumber ?? '', fecha: r.TxnDate ?? null, vence: r.TxnDate ?? null, total: -n(r.TotalAmt), saldo: -n(r.Balance), nota: '', ...cli(r) })),
      ...pm.map((r) => ({ tipo: 'Cobro sin aplicar', id: r.Id, numero: r.PaymentRefNum ?? '', fecha: r.TxnDate ?? null, vence: r.TxnDate ?? null, total: -n(r.TotalAmt), saldo: -n(r.UnappliedAmt), nota: '', ...cli(r) })),
    ],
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
