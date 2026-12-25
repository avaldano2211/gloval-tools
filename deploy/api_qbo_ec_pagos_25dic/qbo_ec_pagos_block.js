// ===== QBO-EC-PAGOS (25-dic-2026) =====
// Aplicación de pagos de clientes en QuickBooks Online ECUADOR desde Gloval One (Finanzas → QuickBooks).
// Pedido de Andrés 25-dic-2026: Cindy Carreño (Administración Ecuador) recibe los pagos: pantalla para registrarlos y
// aplicarlos a las facturas. Escribe en QBO un Payment con sus líneas enlazadas (facturas y créditos).
// Lo abierto de cada cliente sale del reporte AgedReceivableDetail de QBO (lo mismo que muestra "Recibir pago"):
// facturas con saldo y créditos sin aplicar (asientos TRANSF-/CRUCE- que dejó el cargador de Magaya, notas de crédito).
// Seguridad:
//  - Solo QBO_EC_PAGOS_EMAILS (Andrés y Cindy por defecto).
//  - Escribe salvo QBO_EC_PAGOS_ESCRIBIR = '0' (pagos2, 25-dic). Con '0', todo es simulación.
//  - Un pago con dinero (monto > 0) solo con fecha >= QBO_EC_PAGOS_DESDE (2027-01-01): hasta el 31-dic los cobros entran
//    desde Magaya y registrarlos aquí los duplicaría. Cruzar créditos con facturas (monto 0) no mueve dinero.
//  - Antes de escribir vuelve a leer lo abierto del cliente y rechaza montos mayores al saldo de cada documento.
//  - Bitácora en el blob qbo-ecuador/pagos/log/<fecha>.jsonl (quién, qué, respuesta de QBO).
// POST /api/qbo-ec-pagos { accion: 'config' | 'clientes' | 'cliente' | 'registrar' | 'recientes', ... }
const __QEP_EMAILS = (process.env.QBO_EC_PAGOS_EMAILS || 'avaldano@glovalgroup.com,cindy@glovalecuador.com')
  .split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
// 25-dic 22:11Z Andrés eligió encender la escritura ya (cruzar créditos; cobros con dinero siguen desde QBO_EC_PAGOS_DESDE).
// Para apagarla sin publicar: app setting QBO_EC_PAGOS_ESCRIBIR = '0'.
const __qepEscribe = () => String(process.env.QBO_EC_PAGOS_ESCRIBIR ?? '1') !== '0';
const __qepDesde = () => String(process.env.QBO_EC_PAGOS_DESDE || '2027-01-01');
const __qepR2 = (x) => Math.round(Number(x || 0) * 100) / 100;
const __qepHoy = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10); // Guayaquil UTC-5
const __qepEsc = (s) => String(s ?? '').replace(/'/g, "\\'");
let __qepCfgCache = null;

// Tipos del reporte (QBO EC está en español; se aceptan también los nombres en inglés).
function __qepTipo(t) {
  const s = String(t || '').toLowerCase();
  if (/^(factura|invoice)/.test(s)) return 'Invoice';
  if (/(asiento|journal)/.test(s)) return 'JournalEntry';
  if (/(nota de cr|credit memo)/.test(s)) return 'CreditMemo';
  if (/^(pago|payment)/.test(s)) return 'Payment';
  return null;
}

// Lo abierto de un cliente según el reporte A/R Aging Detail de QBO.
async function __qepAbiertos(qbo, clienteId) {
  const rep = await qbo.reporte('AgedReceivableDetail', { report_date: __qepHoy(), customer: String(clienteId) });
  const cols = (rep?.Columns?.Column || []).map((c, i) => ({ i, key: (c.MetaData || []).find((m) => m.Name === 'ColKey')?.Value || '', t: c.ColTitle || '' }));
  const col = (k) => cols.find((c) => c.key === k)?.i ?? -1;
  const iF = col('tx_date'), iT = col('txn_type'), iN = col('doc_num'), iV = col('due_date');
  const iA = col('subt_home_amount') >= 0 ? col('subt_home_amount') : col('subt_amount');
  const iS = col('subt_home_open_bal') >= 0 ? col('subt_home_open_bal') : col('subt_open_bal');
  if (iT < 0 || iS < 0) throw new Error('qbo-ec-pagos: el reporte AgedReceivableDetail no trae tipo/saldo');
  const docs = [];
  const rec = (rows) => {
    for (const r of rows || []) {
      if (r.Rows?.Row) rec(r.Rows.Row);
      const cd = r.ColData; if (!cd || r.type === 'Section') continue;
      const tipo = __qepTipo(cd[iT]?.value); const id = cd[iT]?.id;
      if (!tipo || !id) continue;
      const saldo = __qepR2(cd[iS]?.value);
      if (Math.abs(saldo) < 0.005) continue;
      docs.push({ tipo, id: String(id), numero: cd[iN]?.value || '', fecha: cd[iF]?.value || null, vence: (iV >= 0 && cd[iV]?.value) || null,
        total: __qepR2(cd[iA]?.value), saldo });
    }
  };
  rec(rep?.Rows?.Row);
  docs.sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || Number(a.id) - Number(b.id));
  return docs;
}

async function __qepConfig(qbo) {
  if (__qepCfgCache && Date.now() - __qepCfgCache.t < 30 * 6e4) return __qepCfgCache.d;
  const [bancos, fondos, metodos] = await Promise.all([
    qbo.query("select Id, Name, AcctNum, CurrencyRef from Account where Active = true and AccountType = 'Bank'"),
    qbo.query("select Id, Name, AcctNum, CurrencyRef from Account where Active = true and AccountSubType = 'UndepositedFunds'"),
    qbo.query('select Id, Name from PaymentMethod where Active = true'),
  ]);
  const cta = (a) => ({ id: String(a.Id), nombre: a.Name, numero: a.AcctNum || '', moneda: a.CurrencyRef?.value || 'USD' });
  const d = { bancos: [...fondos.map(cta), ...bancos.map(cta).sort((a, b) => a.nombre.localeCompare(b.nombre))],
    metodos: metodos.map((m) => ({ id: String(m.Id), nombre: m.Name })) };
  __qepCfgCache = { t: Date.now(), d };
  return d;
}

async function __qepLog(fila) {
  try {
    const b = __qeCont().getAppendBlobClient(`pagos/log/${new Date().toISOString().slice(0, 10)}.jsonl`);
    await b.createIfNotExists();
    const s = JSON.stringify(fila) + '\n';
    await b.appendBlock(s, Buffer.byteLength(s));
  } catch { /* la bitácora no debe tumbar el pago */ }
}

// Arma (y valida contra QBO) el Payment. aplicar: [{ tipo: 'Invoice'|'JournalEntry'|'CreditMemo', id, monto }]
async function __qepArmar(qbo, b, email) {
  const clienteId = String(b.cliente_id || '').trim();
  if (!/^\d+$/.test(clienteId)) throw new Error('Cliente inválido');
  const fecha = String(b.fecha || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new Error('Fecha inválida');
  const monto = __qepR2(b.monto);
  if (!(monto >= 0)) throw new Error('Monto inválido');
  const cli = (await qbo.query(`select Id, DisplayName, CurrencyRef, Active from Customer where Id = '${clienteId}'`))[0];
  if (!cli) throw new Error('El cliente no existe en QuickBooks Ecuador');
  if ((cli.CurrencyRef?.value || 'USD') !== 'USD') throw new Error(`El cliente factura en ${cli.CurrencyRef?.value}: esta pantalla solo registra pagos en USD`);
  const abiertos = await __qepAbiertos(qbo, clienteId);
  const porId = new Map(abiertos.map((d) => [`${d.tipo}|${d.id}`, d]));
  const Line = []; let facturas = 0, creditos = 0;
  const vistos = new Set();
  for (const a of Array.isArray(b.aplicar) ? b.aplicar : []) {
    const m = __qepR2(a.monto); if (!(m > 0)) continue;
    const k = `${a.tipo}|${a.id}`;
    if (vistos.has(k)) throw new Error(`Documento repetido: ${a.tipo} ${a.id}`); vistos.add(k);
    const d = porId.get(k);
    if (!d) throw new Error(`El documento ${a.tipo} ${a.id} ya no está abierto para este cliente (actualice la pantalla)`);
    if (d.tipo === 'Invoice') {
      if (d.saldo <= 0 || m > __qepR2(d.saldo)) throw new Error(`Factura ${d.numero}: ${m} supera su saldo ${d.saldo}`);
      facturas = __qepR2(facturas + m);
    } else if (d.tipo === 'JournalEntry' || d.tipo === 'CreditMemo') {
      if (d.saldo >= 0 || m > __qepR2(-d.saldo)) throw new Error(`Crédito ${d.numero}: ${m} supera lo disponible ${-d.saldo}`);
      creditos = __qepR2(creditos + m);
    } else throw new Error(`No se puede aplicar un documento tipo ${d.tipo}`);
    Line.push({ Amount: m, LinkedTxn: [{ TxnId: d.id, TxnType: d.tipo }] });
  }
  if (!Line.length && !(monto > 0)) throw new Error('No hay nada que registrar: ponga un monto o aplique documentos');
  // QBO: lo aplicado a facturas = monto recibido + créditos usados. Lo que sobra del monto queda como crédito sin aplicar.
  const sinAplicar = __qepR2(monto + creditos - facturas);
  if (sinAplicar < 0) throw new Error(`Lo aplicado a facturas (${facturas}) supera el monto (${monto}) más los créditos (${creditos})`);
  if (monto > 0) {
    if (fecha < __qepDesde()) throw new Error(`Los cobros con dinero se registran aquí desde el ${__qepDesde()}: hasta el 31-dic entran desde Magaya`);
    if (!/^\d+$/.test(String(b.banco_id || ''))) throw new Error('Elija la cuenta de banco donde se depositó');
  }
  const ref = String(b.referencia || '').trim().slice(0, 21);
  const memo = `Gloval One · ${email} · ${String(b.memo || '').trim()}`.slice(0, 4000);
  const p = { TxnDate: fecha, CustomerRef: { value: clienteId }, TotalAmt: monto, Line, PrivateNote: memo, CurrencyRef: { value: 'USD' } };
  if (ref) p.PaymentRefNum = ref;
  if (monto > 0) p.DepositToAccountRef = { value: String(b.banco_id) };
  if (/^\d+$/.test(String(b.metodo_id || ''))) p.PaymentMethodRef = { value: String(b.metodo_id) };
  return { payload: p, cliente: cli.DisplayName, resumen: { monto, facturas, creditos, sin_aplicar: sinAplicar, lineas: Line.length } };
}

__appQE.http('qbo-ec-pagos', {
  route: 'api/qbo-ec-pagos', methods: ['POST', 'OPTIONS'], authLevel: 'anonymous',
  handler: async (req, context) => {
    const headers = { ...cors(req.headers.get('origin')), 'Cache-Control': 'no-store' };
    if (req.method === 'OPTIONS') return { status: 204, headers };
    let email = '';
    try {
      const u = await userFromToken(req.headers.get('authorization') ?? undefined);
      email = String(u?.email || '').toLowerCase();
      if (!email) return { status: 401, headers, jsonBody: { error: 'Sesión inválida' } };
      if (!__QEP_EMAILS.includes(email)) return { status: 403, headers, jsonBody: { error: 'Sin acceso a pagos de QuickBooks Ecuador' } };
      const b = await req.json().catch(() => ({}));
      const qbo = new __QeQbo(await __qeConectar());
      const accion = String(b?.accion || '');
      if (accion === 'config') {
        return { status: 200, headers, jsonBody: { ...(await __qepConfig(qbo)), escribe: __qepEscribe(), desde: __qepDesde(), hoy: __qepHoy() } };
      }
      if (accion === 'clientes') {
        const q = String(b.q || '').trim();
        if (q.length < 2) return { status: 200, headers, jsonBody: { clientes: [] } };
        const rows = await qbo.http('GET', 'query', { query: `select Id, DisplayName, Balance, CurrencyRef from Customer where Active = true and DisplayName like '%${__qepEsc(q)}%' MAXRESULTS 40` });
        const cs = (rows.QueryResponse?.Customer || []).map((c) => ({ id: String(c.Id), nombre: c.DisplayName, saldo: __qepR2(c.Balance), moneda: c.CurrencyRef?.value || 'USD' }));
        return { status: 200, headers, jsonBody: { clientes: cs } };
      }
      if (accion === 'cliente') {
        const id = String(b.id || '');
        if (!/^\d+$/.test(id)) return { status: 400, headers, jsonBody: { error: 'Cliente inválido' } };
        const [c, docs] = await Promise.all([qbo.query(`select Id, DisplayName, Balance, CurrencyRef from Customer where Id = '${id}'`), __qepAbiertos(qbo, id)]);
        if (!c[0]) return { status: 404, headers, jsonBody: { error: 'Cliente no encontrado' } };
        return { status: 200, headers, jsonBody: { cliente: { id, nombre: c[0].DisplayName, saldo: __qepR2(c[0].Balance), moneda: c[0].CurrencyRef?.value || 'USD' }, docs } };
      }
      if (accion === 'registrar') {
        const { payload, cliente, resumen } = await __qepArmar(qbo, b, email);
        const simular = !!b.soloVer || !__qepEscribe();
        if (simular) return { status: 200, headers, jsonBody: { simulado: true, escribe: __qepEscribe(), cliente, resumen, payload } };
        const rid = String(b.request_id || '').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 50) || undefined;
        let r;
        try { r = await qbo.create('Payment', payload, rid); }
        catch (e) { await __qepLog({ t: new Date().toISOString(), email, ok: false, payload, error: String(e?.message || e).slice(0, 800) }); throw e; }
        await __qepLog({ t: new Date().toISOString(), email, ok: true, id: r.Id, payload });
        return { status: 200, headers, jsonBody: { simulado: false, cliente, resumen, pago: { id: String(r.Id), fecha: r.TxnDate, total: __qepR2(r.TotalAmt), sin_aplicar: __qepR2(r.UnappliedAmt) } } };
      }
      if (accion === 'recientes') {
        const desde = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10);
        const rows = await qbo.query(`select Id, TxnDate, TotalAmt, UnappliedAmt, CustomerRef, PaymentRefNum, PrivateNote, MetaData from Payment where MetaData.CreateTime >= '${desde}' ORDERBY MetaData.CreateTime DESC`);
        const ps = rows.filter((p) => String(p.PrivateNote || '').startsWith('Gloval One · ')).slice(0, 200).map((p) => ({
          id: String(p.Id), fecha: p.TxnDate, total: __qepR2(p.TotalAmt), sin_aplicar: __qepR2(p.UnappliedAmt), cliente: p.CustomerRef?.name || '',
          referencia: p.PaymentRefNum || '', usuario: String(p.PrivateNote).split(' · ')[1] || '', creado: p.MetaData?.CreateTime || null }));
        return { status: 200, headers, jsonBody: { pagos: ps } };
      }
      return { status: 400, headers, jsonBody: { error: 'Acción desconocida' } };
    } catch (e) {
      context.error('[qbo-ec-pagos]', email, e instanceof Error ? e.message : String(e));
      return { status: 400, headers, jsonBody: { error: String(e?.message || e).slice(0, 600) } };
    }
  },
});
// ===== fin QBO-EC-PAGOS =====
