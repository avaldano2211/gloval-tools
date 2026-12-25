
// ===== QBO-MULTI-EMPRESAS (25-dic-2026) =====
// Pedido de Andrés 25-dic-2026: Finanzas → QuickBooks debe mostrar las CUATRO empresas (USA, Ecuador, Perú, Panamá)
// igual que USA. Copia de LECTURA de QBO Ecuador/Perú/Panamá a las mismas tablas dbo.qbo_* (ya llevan realm_id):
// catálogos, documentos (CDC), libro mayor, P&L, Balance, antigüedad CxC/CxP. Misma lógica que qbo-sync de USA.
// TOKEN: no hay dueño nuevo. Usa __qeConectar/__qpConectar/__qaConectar, que son los mismos que usan los cargadores
// Magaya→QBO de cada país (mismo bloqueo por prefijo), así que el refresco del token sigue siendo uno solo.
// Timer qbo-multi--cada-10-min (:02,:12..): cada vuelta copia UNA empresa (la más atrasada, si pasaron 25+ min).
// Pausar: TIMERS_PAUSADOS incluye "qbo-multi--cada-10-min" o QBO_MULTI_OFF=1. Desde: QBO_MULTI_DESDE (def. 2025-01-01, igual que USA).
// No guarda raw_json (ahorra espacio en la base). Copia completa solo si la base está por debajo del 88% de su máximo.
// HTTP POST api/qbo-multi {empresa:'ec'|'pe'|'pa', accion:'estado'|'actualizar', completo?}: usuario QBO_CONSULTA o system key.
import { app as __appQM } from '@azure/functions';
const __QM_EMPRESAS = {
  ec: { realm: '9341458596113935', nombre: 'Gloval Ecuador', conectar: (f) => __qeConectar(f) },
  pe: { realm: '9341458596192961', nombre: 'Gloval Perú', conectar: (f) => __qpConectar(f) },
  pa: { realm: '9341458976507464', nombre: 'Gloval Panamá', conectar: (f) => __qaConectar(f) },
};
const __qmPausado = () => process.env.QBO_MULTI_OFF === '1' ||
  String(process.env.TIMERS_PAUSADOS || '').split(',').map((s) => s.trim()).includes('qbo-multi--cada-10-min');

async function __qmGet(emp, conn, path, params = {}) {
  const qs = new URLSearchParams({ ...params, minorversion: '75' }).toString();
  let refrescado = false;
  for (let i = 0; i < 7; i++) {
    const res = await fetch(`${conn.base}/v3/company/${conn.realm}/${path}?${qs}`, { headers: { Authorization: `Bearer ${conn.token}`, Accept: 'application/json' } });
    if (res.ok) return await res.json();
    if (res.status === 401 && !refrescado) { refrescado = true; const c = await emp.conectar(true); conn.token = c.token; continue; }
    if (res.status === 429 || res.status >= 500) {
      const ra = Number(res.headers.get('retry-after')) * 1000;
      await new Promise((r) => setTimeout(r, ra > 0 ? Math.min(ra, 60000) : Math.min(30000, 1000 * 2 ** i))); continue;
    }
    throw new Error(`QuickBooks ${emp.nombre} ${path}: HTTP ${res.status} ${(await res.text()).slice(0, 400)}`);
  }
  throw new Error(`QuickBooks ${emp.nombre} ${path}: sin respuesta tras varios intentos`);
}
async function __qmQueryAll(emp, conn, entity, where = '') {
  const out = [];
  for (let start = 1; ; start += 1000) {
    const r = await __qmGet(emp, conn, 'query', { query: `SELECT * FROM ${entity}${where ? ' WHERE ' + where : ''} STARTPOSITION ${start} MAXRESULTS 1000` });
    const page = r?.QueryResponse?.[entity] ?? [];
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}
async function __qmEspacio(ctx) {
  const pool = await ctx.pool();
  const r = await pool.request().query(`SELECT CAST(SUM(CAST(FILEPROPERTY(name,'SpaceUsed') AS BIGINT))*8/1024 AS BIGINT) AS usado_mb,
    CAST(CAST(DATABASEPROPERTYEX(DB_NAME(),'MaxSizeInBytes') AS BIGINT)/1048576 AS BIGINT) AS max_mb FROM sys.database_files WHERE type_desc = 'ROWS'`);
  const x = r.recordset[0] || {};
  const usado = Number(x.usado_mb) || 0, max = Number(x.max_mb) || 0;
  return { usado_mb: usado, max_mb: max, pct: max ? Math.round((usado / max) * 1000) / 10 : null };
}
// Números que SQL no convierte: JSON escribe 1e-7 o 1e+21 en notación científica ("Error converting nvarchar to decimal",
// visto en QBO Perú). Se redondean a 8 decimales; lo menor a 0.000001 queda 0 y lo enorme queda null.
function __qmNum(v) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || Math.abs(v) >= 1e11) return null;
    if (Math.abs(v) < 1e-6) return 0;
    return Math.round(v * 1e8) / 1e8;
  }
  if (Array.isArray(v)) return v.map(__qmNum);
  if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = __qmNum(x); return o; }
  return v;
}
const __qmSinRaw = (d) => __qmNum({ ...d, raw_json: null });

async function __qmSync(key, opts = {}) {
  init_client(); init_parse();
  const emp = __QM_EMPRESAS[key];
  if (!emp) throw new Error(`empresa desconocida: ${key}`);
  const ctx = makeContext(null, true);
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(process.env.QBO_MULTI_DESDE ?? '') ? process.env.QBO_MULTI_DESDE : '2025-01-01';
  const hoy = new Date().toISOString().slice(0, 10);
  const inicio = new Date();
  const pool = await ctx.pool();
  const lockTx = new ctx.sql.Transaction(pool);
  await lockTx.begin();
  const lk = await new ctx.sql.Request(lockTx).input('r', ctx.sql.NVarChar(255), `qbo-multi-${key}`)
    .query("DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource = @r, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 0; SELECT @rc AS rc;");
  if ((lk.recordset[0]?.rc ?? -1) < 0) { await lockTx.rollback(); return { ok: true, ocupado: true, empresa: key }; }
  const realm = emp.realm;
  try {
    const conn = await emp.conectar(false);
    if (conn.realm !== realm) throw new Error(`${emp.nombre}: el token es de otra empresa (${conn.realm})`);
    const st = await estado(ctx, realm, 'docs');
    const viejo = !st?.last_cdc_at || Date.now() - st.last_cdc_at.getTime() > 29 * 864e5;
    const completo = !!opts.completo || viejo;
    if (completo) {
      const e = await __qmEspacio(ctx);
      if (e.pct != null && e.pct >= 88) throw new Error(`Base al ${e.pct}% (${e.usado_mb}/${e.max_mb} MB): no se hace la copia completa de ${emp.nombre}`);
    }
    // catálogos
    const todos = 'Active IN (true, false)';
    const [acc, cus, ven, emps, itm] = await Promise.all(['Account', 'Customer', 'Vendor', 'Employee', 'Item'].map((t) => __qmQueryAll(emp, conn, t, todos)));
    let nCat = 0;
    for (const t of enTandas(acc.map(accountRow), 500)) nCat += await proc(ctx, 'qbo_upsert_accounts', { realm, json: JSON.stringify(t) });
    const parties = [...cus.map((p) => partyRow('Customer', p)), ...ven.map((p) => partyRow('Vendor', p)), ...emps.map((p) => partyRow('Employee', p))];
    for (const t of enTandas(parties, 500)) nCat += await proc(ctx, 'qbo_upsert_parties', { realm, json: JSON.stringify(t) });
    for (const t of enTandas(itm.map(itemRow), 500)) nCat += await proc(ctx, 'qbo_upsert_items', { realm, json: JSON.stringify(t) });
    await proc(ctx, 'qbo_set_sync_state', { realm, entity: 'refs', env: 'production', ok: true, rows: nCat });
    // documentos
    const meses = new Set();
    let nDocs = 0;
    const anotar = (rows) => { for (const d of rows) if (d.txn_date && d.txn_date >= desde) meses.add(d.txn_date.slice(0, 7)); };
    const enPeriodo = (d) => d.deleted || (d.txn_date !== null && d.txn_date >= desde);
    const fallidos = [];
    // Si una tanda falla, se reintenta documento por documento y se saltan (y anotan) los que SQL rechaza.
    const guardar = async (rows) => {
      for (const t of enTandas(rows, 200)) {
        try { nDocs += await proc(ctx, 'qbo_upsert_docs', { realm, json: JSON.stringify(t) }); }
        catch (e) {
          for (const d of t) {
            try { nDocs += await proc(ctx, 'qbo_upsert_docs', { realm, json: JSON.stringify([d]) }); }
            catch (e2) { fallidos.push(`${d.txn_type} ${d.id}: ${String(e2?.message || e2).slice(0, 120)}`); }
          }
        }
      }
    };
    if (completo) {
      for (const t of DOC_TYPES) {
        const rows = (await __qmQueryAll(emp, conn, t, `TxnDate >= '${desde}'`)).map((d) => __qmSinRaw(docRow(t, d))).filter(enPeriodo);
        anotar(rows); await guardar(rows);
      }
    } else {
      const changedSince = new Date(st.last_cdc_at.getTime() - 5 * 6e4).toISOString();
      const r = await __qmGet(emp, conn, 'cdc', { entities: DOC_TYPES.join(','), changedSince });
      const porTipo = new Map();
      for (const { type, entity } of cdcEntities(r)) { if (!porTipo.has(type)) porTipo.set(type, []); porTipo.get(type).push(entity); }
      for (const [t, ents] of porTipo) {
        let lista = ents;
        if (ents.length >= 1000) {
          const upd = await __qmQueryAll(emp, conn, t, `MetaData.LastUpdatedTime >= '${changedSince}'`);
          lista = [...upd, ...ents.filter((e) => e.status === 'Deleted')];
        }
        const rows = lista.map((d) => __qmSinRaw(docRow(t, d))).map((d) => (enPeriodo(d) ? d : { ...d, deleted: true, lines: [], links: [] }));
        anotar(rows); await guardar(rows);
      }
    }
    if (fallidos.length) console.log('[qbo-multi] docs rechazados', key, fallidos.length, JSON.stringify(fallidos.slice(0, 20)));
    await proc(ctx, 'qbo_set_sync_state', { realm, entity: 'docs', env: 'production', ok: true, cdc_at: inicio, rows: nDocs,
      error: fallidos.length ? `${fallidos.length} documentos rechazados: ${fallidos.slice(0, 5).join(' | ')}`.slice(0, 2000) : null });
    // libro mayor
    const todosMeses = mesesEntre(desde, hoy);
    const glMeses = completo ? todosMeses : todosMeses.filter((m) => meses.has(m) || m === hoy.slice(0, 7));
    let nGl = 0;
    for (const m of glMeses) {
      const rep = await __qmGet(emp, conn, 'reports/GeneralLedger', { start_date: `${m}-01`, end_date: finDeMes(m), accounting_method: 'Accrual' });
      nGl += await proc(ctx, 'qbo_replace_gl_period', { realm, period: m, json: JSON.stringify(glRows(rep)) });
    }
    await proc(ctx, 'qbo_set_sync_state', { realm, entity: 'gl', env: 'production', ok: true, rows: nGl });
    // reportes
    const k = `${desde.slice(0, 7)}..${hoy.slice(0, 7)}:Month`;
    for (const report of ['ProfitAndLoss', 'BalanceSheet']) {
      const rep = await __qmGet(emp, conn, `reports/${report}`, { start_date: desde, end_date: hoy, summarize_column_by: 'Month', accounting_method: 'Accrual' });
      await proc(ctx, 'qbo_save_report', { realm, report, period_key: k, start: desde, end: hoy, json: JSON.stringify(rep) });
      await proc(ctx, 'qbo_save_report', { realm, report, period_key: 'ultimo', start: desde, end: hoy, json: JSON.stringify(rep) });
    }
    for (const report of ['AgedReceivables', 'AgedPayables']) {
      const rep = await __qmGet(emp, conn, `reports/${report}`, { report_date: hoy });
      await proc(ctx, 'qbo_save_report', { realm, report, period_key: `al:${hoy}`, start: hoy, end: hoy, json: JSON.stringify(rep) });
      await proc(ctx, 'qbo_save_report', { realm, report, period_key: 'ultimo', start: hoy, end: hoy, json: JSON.stringify(rep) });
    }
    await proc(ctx, 'qbo_set_sync_state', { realm, entity: 'reports', env: 'production', ok: true, rows: 4 });
    const res = { ok: true, empresa: key, realm, completo, catalogos: nCat, documentos: nDocs, rechazados: fallidos.length, ejemplos_rechazados: fallidos.slice(0, 10), meses_libro_mayor: glMeses.length, segundos: Math.round((Date.now() - inicio.getTime()) / 1e3) };
    console.log('[qbo-multi]', JSON.stringify(res));
    return res;
  } catch (e) {
    const msg = String(e?.message || e).slice(0, 2000);
    console.log('[qbo-multi] error', key, msg);
    try { await proc(ctx, 'qbo_set_sync_state', { realm, entity: 'docs', env: 'production', ok: false, error: msg }); } catch {}
    throw e;
  } finally { try { await lockTx.commit(); } catch {} }
}
async function __qmEstado() {
  const ctx = makeContext(null, true);
  const pool = await ctx.pool();
  const r = await pool.request().query(`SELECT realm_id, entity, last_run_at, last_ok_at, last_cdc_at, last_error, rows_upserted FROM dbo.qbo_sync_state
    WHERE realm_id IN ('${Object.values(__QM_EMPRESAS).map((e) => e.realm).join("','")}')`);
  const n = await pool.request().query(`SELECT realm_id, COUNT(*) AS docs FROM dbo.qbo_docs WHERE deleted = 0 GROUP BY realm_id`);
  return { estado: r.recordset, docs: n.recordset, espacio: await __qmEspacio(ctx), pausado: __qmPausado() };
}
if (!__qmPausado()) {
  __appQM.timer('qbo-multi--cada-10-min', {
    schedule: '0 2-52/10 * * * *',
    handler: async () => {
      try {
        const ctx = makeContext(null, true);
        const pool = await ctx.pool();
        const r = await pool.request().query(`SELECT realm_id, MAX(last_run_at) AS ult FROM dbo.qbo_sync_state WHERE entity IN ('docs','reports') GROUP BY realm_id`);
        const ult = new Map(r.recordset.map((x) => [x.realm_id, x.ult ? new Date(x.ult).getTime() : 0]));
        const cand = Object.entries(__QM_EMPRESAS).map(([k, e]) => [k, ult.get(e.realm) ?? 0])
          .filter(([, t]) => Date.now() - t > 25 * 6e4).sort((a, b) => a[1] - b[1]);
        if (!cand.length) return;
        await __qmSync(cand[0][0]);
      } catch (e) { console.log('[qbo-multi] timer', String(e?.message || e)); }
    },
  });
}
__appQM.http('qbo-multi', {
  route: 'api/qbo-multi', methods: ['POST', 'OPTIONS'], authLevel: 'anonymous',
  handler: async (req, context) => {
    const headers = { ...cors(req.headers.get('origin')), 'Cache-Control': 'no-store' };
    if (req.method === 'OPTIONS') return { status: 204, headers };
    try {
      const k = process.env.FN_SYSTEM_KEY;
      const sistema = !!k && req.headers.get('x-gloval-system-key') === k;
      if (!sistema) {
        const u = await userFromToken(req.headers.get('authorization') ?? undefined);
        const email = String(u?.email || '').toLowerCase();
        if (!email) return { status: 401, headers, jsonBody: { error: 'Sesión inválida' } };
        init_qboAccess();
        if (!canAccessQbo(email)) return { status: 403, headers, jsonBody: { error: 'Sin acceso a QuickBooks' } };
      }
      const body = await req.json().catch(() => ({}));
      if (body?.accion === 'estado') return { status: 200, headers, jsonBody: await __qmEstado() };
      if (body?.accion === 'actualizar') {
        if (!__QM_EMPRESAS[body.empresa]) return { status: 400, headers, jsonBody: { error: 'empresa: ec, pe o pa' } };
        return { status: 200, headers, jsonBody: await __qmSync(body.empresa, { completo: sistema && body.completo === true }) };
      }
      return { status: 400, headers, jsonBody: { error: "accion: 'estado' o 'actualizar'" } };
    } catch (e) {
      context.error('[qbo-multi]', e instanceof Error ? e.message : String(e));
      return { status: 500, headers, jsonBody: { error: String(e?.message || e).slice(0, 500) } };
    }
  },
});
// ===== fin QBO-MULTI-EMPRESAS =====
