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
      const k = `${tipo}|${id}`;
      // Un asiento con varias líneas de C/C sale como varias filas del reporte: se suman en un solo documento.
      const ya = porClave.get(k);
      if (ya) { ya.saldo = __qepR2(ya.saldo + saldo); ya.total = __qepR2(ya.total + __qepR2(cd[iA]?.value)); continue; }
      const d = { tipo, id: String(id), numero: cd[iN]?.value || '', fecha: cd[iF]?.value || null, vence: (iV >= 0 && cd[iV]?.value) || null,
        total: __qepR2(cd[iA]?.value), saldo };
      porClave.set(k, d); docs0.push(d);
    }
  };
  const porClave = new Map(); const docs0 = [];
  rec(rep?.Rows?.Row);
  for (const d of docs0) if (Math.abs(d.saldo) >= 0.005) docs.push(d);
  docs.sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || Number(a.id) - Number(b.id));
  return docs;
}

async function __qepConfig(qbo) {
  if (__qepCfgCache && Date.now() - __qepCfgCache.t < 30 * 6e4) return __qepCfgCache.d;
  const [bancos, fondos, metodos] = await Promise.all([
    qbo.query("select * from Account where Active = true and AccountType = 'Bank'"),
    qbo.query("select * from Account where Active = true and AccountSubType = 'UndepositedFunds'"),
    qbo.query('select * from PaymentMethod where Active = true'),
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
  const cli = (await qbo.query(`select * from Customer where Id = '${clienteId}'`))[0];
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


// ---- Cruce masivo (Andrés 25-dic 22:12Z: "aplica las facturas viejas para que no sea confuso") ----
// Por cliente: cruza sus créditos sin aplicar (asientos/notas de crédito) con sus facturas abiertas, ambos con fecha <= hasta,
// de lo más antiguo a lo más nuevo, con Payments de US$ 0 (no mueve dinero). Verifica que el saldo del cliente no cambie.
// Estado/cursor en blob qbo-ecuador/pagos/cruce/estado.json; cada pago creado en pagos/cruce/log.jsonl (para revertir).
// POST con x-gloval-system-key: { accion:'cruzar_lote', hasta, segundos?, soloVer?, clientes?:[ids], reiniciar? }
//                               { accion:'cruzar_revertir', ids:[paymentIds] }  { accion:'cruzar_estado' }
async function __qepJsonLeer(ruta) { try { const b = __qeCont().getBlockBlobClient(ruta); if (!(await b.exists())) return null; return JSON.parse((await b.downloadToBuffer()).toString('utf8')); } catch { return null; } }
async function __qepJsonPoner(ruta, v) { const s = JSON.stringify(v); await __qeCont().getBlockBlobClient(ruta).upload(s, Buffer.byteLength(s), { blobHTTPHeaders: { blobContentType: 'application/json' } }); }
async function __qepAppend(ruta, filas) {
  if (!filas.length) return;
  const b = __qeCont().getAppendBlobClient(ruta); await b.createIfNotExists();
  const s = filas.map((x) => JSON.stringify(x)).join('\n') + '\n'; await b.appendBlock(s, Buffer.byteLength(s));
}
// Reparto FIFO créditos -> facturas. Devuelve trozos balanceados (≤ 120 líneas) [{fecha, lineas:[{tipo,id,monto}]}].
function __qepPlanCruce(docs, hasta) {
  const fac = docs.filter((d) => d.tipo === 'Invoice' && d.saldo > 0 && String(d.fecha) <= hasta).map((d) => ({ ...d, r: d.saldo }));
  const cre = docs.filter((d) => (d.tipo === 'JournalEntry' || d.tipo === 'CreditMemo') && d.saldo < 0 && String(d.fecha) <= hasta).map((d) => ({ ...d, r: -d.saldo }));
  const asig = []; let i = 0, j = 0;
  while (i < fac.length && j < cre.length) {
    const m = __qepR2(Math.min(fac[i].r, cre[j].r));
    if (m > 0) asig.push({ f: fac[i], c: cre[j], m });
    fac[i].r = __qepR2(fac[i].r - m); cre[j].r = __qepR2(cre[j].r - m);
    if (fac[i].r < 0.005) i++; if (cre[j].r < 0.005) j++;
  }
  const trozos = []; let cur = null;
  const cerrar = () => { if (cur) { trozos.push({ fecha: cur.fecha, lineas: [...cur.m.values()] }); cur = null; } };
  for (const a of asig) {
    if (!cur) cur = { m: new Map(), fecha: '' };
    for (const [d, t] of [[a.f, 'Invoice'], [a.c, a.c.tipo]]) {
      const k = `${t}|${d.id}`; const x = cur.m.get(k) || { tipo: t, id: d.id, monto: 0 }; x.monto = __qepR2(x.monto + a.m); cur.m.set(k, x);
      if (String(d.fecha) > cur.fecha) cur.fecha = String(d.fecha);
    }
    if (cur.m.size >= 120) cerrar();
  }
  cerrar();
  return { trozos, total: __qepR2(asig.reduce((t, a) => t + a.m, 0)) };
}
async function __qepCruzarCliente(qbo, c, hasta, soloVer) {
  const docs = await __qepAbiertos(qbo, c.id);
  const { trozos, total } = __qepPlanCruce(docs, hasta);
  if (!trozos.length) return { id: c.id, total: 0, pagos: [] };
  if (soloVer) return { id: c.id, nombre: c.nombre, total, trozos: trozos.length, lineas: trozos.reduce((t, x) => t + x.lineas.length, 0) };
  const antes = __qepR2((await qbo.query(`select Id, Balance from Customer where Id = '${c.id}'`))[0]?.Balance);
  const pagos = [];
  for (const [n, t] of trozos.entries()) {
    const p = { TxnDate: t.fecha, CustomerRef: { value: c.id }, TotalAmt: 0, CurrencyRef: { value: 'USD' },
      PrivateNote: `Gloval One · cruce automático de créditos con facturas (25-dic-2026, hasta ${hasta}) · reversa: borrar este pago`,
      Line: t.lineas.map((l) => ({ Amount: l.monto, LinkedTxn: [{ TxnId: l.id, TxnType: l.tipo }] })) };
    const r = await qbo.create('Payment', p, `cruce-${c.id}-${hasta}-${n}-${t.lineas.length}`);
    pagos.push(String(r.Id));
    await __qepAppend('pagos/cruce/log.jsonl', [{ t: new Date().toISOString(), cliente: c.id, nombre: c.nombre, pago: String(r.Id), fecha: t.fecha, lineas: t.lineas }]);
  }
  const despues = __qepR2((await qbo.query(`select Id, Balance from Customer where Id = '${c.id}'`))[0]?.Balance);
  return { id: c.id, nombre: c.nombre, total, pagos, antes, despues, igual: Math.abs(antes - despues) < 0.005 };
}
async function __qepCruzarLote(b) {
  const hasta = String(b.hasta || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(hasta)) throw new Error('hasta (YYYY-MM-DD) es obligatorio');
  const t0 = Date.now(); const lim = Math.min(Number(b.segundos) || 200, 250) * 1000;
  const qbo = new __QeQbo(await __qeConectar());
  const soloVer = !!b.soloVer || !__qepEscribe();
  const ruta = `pagos/cruce/estado_${hasta}${soloVer ? '_prueba' : ''}.json`;
  let st = b.reiniciar ? null : await __qepJsonLeer(ruta);
  if (!st) st = { hasta, ultimoId: 0, clientes: 0, conCruce: 0, cruzado: 0, pagos: 0, errores: [], descuadres: [], fin: false };
  let lista;
  if (Array.isArray(b.clientes) && b.clientes.length) {
    lista = (await qbo.query(`select * from Customer where Id in (${b.clientes.map((x) => `'${String(x).replace(/\D/g, '')}'`).join(',')})`));
  } else {
    if (st.fin) return { ...st, soloVer };
    lista = await qbo.query(`select * from Customer where Active in (true, false)`);
    lista = lista.filter((c) => Number(c.Id) > st.ultimoId).sort((a, b2) => Number(a.Id) - Number(b2.Id));
  }
  const det = [];
  for (const c0 of lista) {
    if (Date.now() - t0 > lim) break;
    const c = { id: String(c0.Id), nombre: c0.DisplayName };
    if (st.descuadres.length) break; // si algo cambió el saldo de un cliente, se para todo
    if ((c0.CurrencyRef?.value || 'USD') === 'USD') {
      try {
        const r = await __qepCruzarCliente(qbo, c, hasta, soloVer);
        if (r.total > 0) { st.conCruce++; st.cruzado = __qepR2(st.cruzado + r.total); st.pagos += (r.pagos || []).length; det.push(r); }
        if (r.igual === false) st.descuadres.push({ id: c.id, nombre: c.nombre, antes: r.antes, despues: r.despues, pagos: r.pagos });
      } catch (e) { st.errores.push({ id: c.id, nombre: c.nombre, error: String(e?.message || e).slice(0, 300) }); if (st.errores.length > 200) st.errores.shift(); }
    }
    st.clientes++;
    if (!(Array.isArray(b.clientes) && b.clientes.length)) st.ultimoId = Number(c.id);
  }
  if (!(Array.isArray(b.clientes) && b.clientes.length)) {
    if (!lista.length || Number(lista[lista.length - 1].Id) <= st.ultimoId) st.fin = !st.descuadres.length;
    await __qepJsonPoner(ruta, st);
  }
  return { ...st, soloVer, detalle: det.slice(0, 50), llamadas: qbo.llamadas, ms: Date.now() - t0 };
}
async function __qepCruzarRevertir(b) {
  const qbo = new __QeQbo(await __qeConectar());
  const out = [];
  for (const id of (b.ids || []).map((x) => String(x).replace(/\D/g, '')).filter(Boolean)) {
    const q = await qbo.query(`select * from Payment where Id = '${id}'`);
    if (!q[0]) { out.push({ id, ok: false, error: 'no existe' }); continue; }
    if (!String(q[0].PrivateNote || '').startsWith('Gloval One · cruce')) { out.push({ id, ok: false, error: 'no es un cruce de Gloval One' }); continue; }
    await qbo.http('POST', 'payment', { operation: 'delete' }, { Id: q[0].Id, SyncToken: q[0].SyncToken });
    out.push({ id, ok: true });
  }
  return { revertidos: out };
}

__appQE.http('qbo-ec-pagos', {
  route: 'api/qbo-ec-pagos', methods: ['POST', 'OPTIONS'], authLevel: 'anonymous',
  handler: async (req, context) => {
    const headers = { ...cors(req.headers.get('origin')), 'Cache-Control': 'no-store' };
    if (req.method === 'OPTIONS') return { status: 204, headers };
    let email = '';
    try {
      const k = process.env.FN_SYSTEM_KEY;
      if (k && req.headers.get('x-gloval-system-key') === k) {
        const b = await req.json().catch(() => ({}));
        if (b?.accion === 'cruzar_lote') return { status: 200, headers, jsonBody: await __qepCruzarLote(b) };
        if (b?.accion === 'cruzar_revertir') return { status: 200, headers, jsonBody: await __qepCruzarRevertir(b) };
        if (b?.accion === 'cruzar_estado') return { status: 200, headers, jsonBody: (await __qepJsonLeer(`pagos/cruce/estado_${String(b.hasta || '')}.json`)) || {} };
        if (!['config', 'clientes', 'cliente'].includes(String(b?.accion))) return { status: 400, headers, jsonBody: { error: 'Acción de sistema desconocida' } };
        req.__qepBody = b; email = 'sistema'; // pruebas de lectura con la llave del sistema
      }
      if (email !== 'sistema') {
        const u = await userFromToken(req.headers.get('authorization') ?? undefined);
        email = String(u?.email || '').toLowerCase();
        if (!email) return { status: 401, headers, jsonBody: { error: 'Sesión inválida' } };
        if (!__QEP_EMAILS.includes(email)) return { status: 403, headers, jsonBody: { error: 'Sin acceso a pagos de QuickBooks Ecuador' } };
      }
      const b = req.__qepBody || (await req.json().catch(() => ({})));
      const qbo = new __QeQbo(await __qeConectar());
      const accion = String(b?.accion || '');
      if (accion === 'config') {
        return { status: 200, headers, jsonBody: { ...(await __qepConfig(qbo)), escribe: __qepEscribe(), desde: __qepDesde(), hoy: __qepHoy() } };
      }
      if (accion === 'clientes') {
        const q = String(b.q || '').trim();
        if (q.length < 2) return { status: 200, headers, jsonBody: { clientes: [] } };
        const rows = await qbo.http('GET', 'query', { query: `select * from Customer where Active = true and DisplayName like '%${__qepEsc(q)}%' MAXRESULTS 40` });
        const cs = (rows.QueryResponse?.Customer || []).map((c) => ({ id: String(c.Id), nombre: c.DisplayName, saldo: __qepR2(c.Balance), moneda: c.CurrencyRef?.value || 'USD' }));
        return { status: 200, headers, jsonBody: { clientes: cs } };
      }
      if (accion === 'cliente') {
        const id = String(b.id || '');
        if (!/^\d+$/.test(id)) return { status: 400, headers, jsonBody: { error: 'Cliente inválido' } };
        const [c, docs] = await Promise.all([qbo.query(`select * from Customer where Id = '${id}'`), __qepAbiertos(qbo, id)]);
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
        const rows = await qbo.query(`select * from Payment where MetaData.CreateTime >= '${desde}' ORDERBY MetaData.CreateTime DESC`);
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
