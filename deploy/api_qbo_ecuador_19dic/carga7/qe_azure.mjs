// ===== QBO-ECUADOR (19-dic-2026, copia del cargador de Perú): carga la contabilidad de Magaya Perú en QuickBooks Perú (espejo al centavo) =====
// Se AGREGA al final de dist/index.js del zip VIVO (no reemplaza nada). Autocontenido (hilo "Migrar contabilidad de
// Perú de Magaya a QuickBooks"). Lee dbo.qb_hist_magaya_raw (company='PE', lo llena n8n aEiLXCrSKHE3BBk1), crea en
// QBO Perú (realm en Key Vault qbo-pe-realm-id) cada documento con los mismos soles por cuenta que Magaya.
// Token: qbo-pe-access-token / qbo-pe-refresh-token (los guardó qbo-connect-finish); credenciales de la app = las de USA.
// Estado (GUID Magaya -> Id QBO): contenedor blob "qbo-peru", estado/*.log (una línea JSON por clave, solo se agrega).
// Timer qbo-peru--cada-10-min: solo trabaja si config.activo = true. Pausar: activo=false (POST accion config) o
// agregar "qbo-peru--cada-10-min" a TIMERS_PAUSADOS. HTTP /api/qbo-peru con x-gloval-system-key.
import { app as __appQE } from '@azure/functions';
import { BlobServiceClient as __BSCQE, StorageSharedKeyCredential as __SKCQE } from '@azure/storage-blob';
import __mssqlQE from 'mssql';

const __QEC = { container: process.env.QBO_EC_CONTAINER || 'qbo-ecuador', pref: 'qbo-ec-', timer: 'qbo-ecuador--cada-10-min' };

// ---------------------------------------------------------------- SQL (pool principal del API: identidad administrada)
async function __qePool() { init_db(); return getPool(); }

// ---------------------------------------------------------------- blob
let __qeSvc = null, __qeListo = false;
function __qeCont() {
  if (!__qeSvc) {
    const acc = process.env.AZURE_STORAGE_ACCOUNT, key = process.env.AZURE_STORAGE_KEY;
    if (!acc || !key) throw new Error('qbo-ecuador: faltan AZURE_STORAGE_ACCOUNT / AZURE_STORAGE_KEY');
    __qeSvc = new __BSCQE(`https://${acc}.blob.core.windows.net`, new __SKCQE(acc, key));
  }
  return __qeSvc.getContainerClient(__QEC.container);
}
async function __qeAsegurar() { if (__qeListo) return; await __qeCont().createIfNotExists(); __qeListo = true; }
async function __qeLeerJson(path, def) {
  const b = __qeCont().getBlockBlobClient(path);
  if (!(await b.exists())) return def;
  return JSON.parse((await b.downloadToBuffer()).toString('utf8'));
}
async function __qeEscribirJson(path, obj) {
  const s = JSON.stringify(obj);
  await __qeCont().getBlockBlobClient(path).upload(s, Buffer.byteLength(s), { blobHTTPHeaders: { blobContentType: 'application/json' } });
}
const QE_PARALELO = 3; // carga14: llamadas QBO simultáneas (límite QBO ~500/min por empresa)
const __QE_CONFIG_DEF = { activo: false, cursor: '2012-01-01', hasta: '2026-12-31', ventanaDias: 7, minutos: 8, pendientes: [], horasNY: null };

// Estado persistente: Map en memoria + append blob por corrida (se lee todo al empezar cada corrida).
class __QeEstado {
  constructor() { this.map = new Map(); this.buf = []; this.seg = null; this.bloques = 0; }
  async cargar() {
    this.map = new Map();
    const c = __qeCont();
    for await (const it of c.listBlobsFlat({ prefix: 'estado/' })) {
      const txt = (await c.getBlobClient(it.name).downloadToBuffer()).toString('utf8');
      for (const ln of txt.split('\n')) { if (!ln) continue; try { const [k, v] = JSON.parse(ln); this.map.set(k, v); } catch {} }
    }
  }
  async nuevoSegmento() {
    this.seg = __qeCont().getAppendBlobClient(`estado/seg-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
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
async function __qeConectar(forzar = false) {
  init_client();
  const env = (process.env.QBO_ENV ?? 'sandbox').toLowerCase();
  const vault = String(process.env.QBO_KEYVAULT_URL || '').replace(/\/+$/, '');
  if (!vault) throw new Error('qbo-ecuador: falta QBO_KEYVAULT_URL');
  const pApp = `${process.env.QBO_KV_PREFIX ?? `qbo-${env}`}-`;
  const p = __QEC.pref;
  const realm = (await kvGet(vault, `${p}realm-id`))?.value;
  if (!realm) throw new Error(`qbo-ecuador: falta ${p}realm-id (conectar QBO Ecuador en Finanzas → QuickBooks)`);
  if (realm !== '9341458596113935') throw new Error(`qbo-ecuador: ${p}realm-id = ${realm}, no es QBO Ecuador`);
  const base = env === 'sandbox' ? 'https://sandbox-quickbooks.api.intuit.com' : 'https://quickbooks.api.intuit.com';
  const vigente = async () => {
    const at = await kvGet(vault, `${p}access-token`);
    const exp = Date.parse(at?.tags?.expires_at ?? '');
    return at && Number.isFinite(exp) && exp - Date.now() > 5 * 6e4 ? at.value : null;
  };
  if (!forzar) { const t = await vigente(); if (t) return { realm, base, token: t }; }
  const pool = await __qePool();
  const tx = new __mssqlQE.Transaction(pool);
  await tx.begin();
  try {
    const lock = await new __mssqlQE.Request(tx).input('r', __mssqlQE.NVarChar(255), `qbo-token-${env}-${p}`)
      .query("DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource = @r, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 60000; SELECT @rc AS rc;");
    if ((lock.recordset[0]?.rc ?? -1) < 0) throw new Error('qbo-ecuador: no se pudo tomar el bloqueo del token');
    if (!forzar) { const t = await vigente(); if (t) { await tx.commit(); return { realm, base, token: t }; } }
    const [cid, csec, rt] = await Promise.all([kvGet(vault, `${pApp}client-id`), kvGet(vault, `${pApp}client-secret`), kvGet(vault, `${p}refresh-token`)]);
    if (!cid?.value || !csec?.value || !rt?.value) throw new Error(`qbo-ecuador: faltan claves (${pApp}client-id/secret o ${p}refresh-token)`);
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${cid.value}:${csec.value}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: rt.value }),
    });
    if (!res.ok) throw new Error(`qbo-ecuador: refresh del token falló (HTTP ${res.status}). Si es invalid_grant hay que volver a conectar QBO Ecuador.`);
    const tok = await res.json();
    if (tok.refresh_token && tok.refresh_token !== rt.value) await kvSet(vault, `${p}refresh-token`, tok.refresh_token, { rotated_at: new Date().toISOString(), rotated_by: 'gloval-one-api-qbo-ecuador' });
    await kvSet(vault, `${p}access-token`, tok.access_token, { expires_at: new Date(Date.now() + (tok.expires_in ?? 3600) * 1e3).toISOString(), by: 'gloval-one-api-qbo-ecuador' });
    await tx.commit();
    return { realm, base, token: tok.access_token };
  } catch (e) { try { await tx.rollback(); } catch {} throw e; }
}

// ---------------------------------------------------------------- cliente QBO
class __QeQbo {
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
      if (res.status === 401 && !refrescado) { refrescado = true; this.c = await __qeConectar(true); continue; }
      if (res.status === 429 || res.status >= 500) {
        const ra = Number(res.headers.get('retry-after')) * 1000;
        await new Promise((r) => setTimeout(r, ra > 0 ? Math.min(ra, 60000) : Math.min(30000, 1000 * 2 ** i))); continue;
      }
      const txt = (await res.text()).slice(0, 700);
      throw new QeError('qbo_' + res.status, `${path}: ${txt}`);
    }
    throw new QeError('qbo_sin_respuesta', path);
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
    if (!j[tipo]) throw new QeError('qbo_respuesta', JSON.stringify(j).slice(0, 300));
    return j[tipo];
  }
  async update(tipo, payload) { return this.create(tipo, payload, null); }
  async reporte(nombre, params) { return this.http('GET', `reports/${nombre}`, params); }
}

// ---------------------------------------------------------------- mayor de Magaya por documento (para el cuadre)
function __qeMayor(d, L) {
  const out = [];
  if (['Invoice', 'CreditMemo', 'Bill', 'BillCredit'].includes(d.rt)) {
    const s = d.rt === 'Invoice' ? -1 : d.rt === 'CreditMemo' ? 1 : d.rt === 'Bill' ? 1 : -1;
    for (const l of d.lines) { out.push([L.ck(l.acct), s * l.h, l.entity || d.entity]); if (l.taxes) { for (const x of l.taxes) out.push([L.ck(x.acct), s * x.h, d.entity]); } else if (l.taxH) out.push([L.ck(l.taxAcct), s * l.taxH, d.entity]); }
    out.push([L.ck(d.hdr), -s * d.th, d.entity]);
    return out;
  }
  let t = 0;
  for (const x of L.asientoDe(d)) { out.push([x.num, x.h, x.ent || d.entity]); t += x.h; }
  if (t && d.cur !== 'USD') out.push([QE_DIFCAMBIO, -t]);
  return out;
}

async function __qeFilas(where, params) {
  const pool = await __qePool();
  const rq = pool.request();
  for (const [k, [t, v]] of Object.entries(params)) rq.input(k, t, v);
  const r = await rq.query(`SELECT guid, tx_type, root_tag, number, CONVERT(varchar(10), range_day, 23) AS range_day, xml
    FROM dbo.qb_hist_magaya_raw WHERE company = 'EC' AND ${where}`);
  return r.recordset;
}
const __qeDia = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// ---------------------------------------------------------------- una corrida
let __qeCorriendo = false;
async function __qeCorrer({ desde, hasta, limiteMs, avanzarCursor = false, log = console.log, hastaMax = null }) {
  if (__qeCorriendo) return { ok: false, error: 'ya hay una corrida en esta instancia' };
  __qeCorriendo = true;
  const pool = await __qePool();
  const tx = new __mssqlQE.Transaction(pool);
  await tx.begin();
  try {
    const lock = await new __mssqlQE.Request(tx).input('r', __mssqlQE.NVarChar(255), 'qbo-ecuador-cargador')
      .query("DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource = @r, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 0; SELECT @rc AS rc;");
    if ((lock.recordset[0]?.rc ?? -1) < 0) { await tx.rollback(); return { ok: false, error: 'otra instancia está cargando' }; }
    await __qeAsegurar();
    const cfg = { ...__QE_CONFIG_DEF, ...(await __qeLeerJson('config.json', {})) };
    const estado = new __QeEstado();
    await estado.cargar();
    const qbo = new __QeQbo(await __qeConectar());
    const L = new QeCargador({ qbo, estado, log });
    await L.cargarCatalogos();
    if (!L.cuentas.has(QE_PUENTE_NUM)) {
      const a = await qbo.create('Account', { Name: 'PUENTE TC MAGAYA (no usar)', AcctNum: QE_PUENTE_NUM, AccountType: 'Other Current Asset', AccountSubType: 'OtherCurrentAssets',
        Description: 'Cuenta técnica carga Magaya Ecuador. Saldo siempre 0.' }, null);
      L.cuentas.set(QE_PUENTE_NUM, { Id: a.Id, type: a.AccountType, cur: 'USD', Name: a.Name, Active: true, SyncToken: a.SyncToken });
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
        await __qeEscribirJson('config.json', { ...cfg, ...(await __qeLeerJson('config.json', {})), rcVerificado12: true });
        cfg.rcVerificado12 = true;
      }
      const malos = new Set(), forzar = new Set();
      L.sistemaIds = new Set();
      const pagosGL = new Set();
      L.pagoHome = new Map(); const jeHome = new Map();
      for (const cur of ['USD']) {
        const rep = await qbo.reporte('GeneralLedger', { account: L.cxcSistema(cur), start_date: '2020-01-01', end_date: '2027-12-31', columns: 'txn_type,doc_num,subt_nat_home_amount', accounting_method: 'Accrual' });
        // carga13: el mayor de 1213 incluye su SUBCUENTA 121300001 (Id 224): esas filas no están en la CxC de sistema.
        const numSis = QE_CXC_SISTEMA_NUM[cur];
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
            if (t === 'Payment') { pagosGL.add(k); if (!(v && v.rv >= 4)) malos.add(k); }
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
        const ps = {}; lote.forEach((g, j) => { ps['g' + j] = [__mssqlQE.NVarChar(80), g]; });
        for (const r of await __qeFilas(`guid IN (${lote.map((_, j) => '@g' + j).join(',')})`, ps)) {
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
            const d = qeParse(r);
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
        const ps = {}; lote.forEach((g, j) => { ps['g' + j] = [__mssqlQE.NVarChar(80), g]; });
        filas.push(...(await __qeFilas(`guid IN (${lote.map((_, j) => '@g' + j).join(',')})`, ps)));
      }
      for (const r of qeOrdenar(filas)) await L.procesar(r);
    }
    // 1b) carga16: barrido de documentos de fechas ya pasadas que nunca quedaron en QBO (errores de versiones
    // anteriores, o cobros/cheques que aplican un documento de fecha posterior). Tope: 1/4 del tiempo.
    if (!desde && cfg.cursor) {
      const pool = await __qePool();
      const todos = (await pool.request().input('c', __mssqlQE.VarChar(10), cfg.cursor)
        .query("SELECT guid, MIN(range_day) AS d FROM dbo.qb_hist_magaya_raw WHERE company = 'EC' AND range_day < @c GROUP BY guid ORDER BY MIN(range_day), guid")).recordset;
      const enPend = new Set(cfg.pendientes || []);
      const falt = todos.map((r) => r.guid).filter((g) => !estado.map.get(`doc|${g}|`) && !estado.map.get(`anulado|${g}|`) && !enPend.has(g));
      resumen.barrido = { faltan: falt.length, hechos: 0, errores: 0 };
      const e0 = L.res.errores;
      const tope = cfg.cursor > (cfg.hasta || '') ? limiteMs : limiteMs / 2; // carga6: sin ventanas pendientes, todo el tiempo al barrido
      const nPar = Math.min(8, Math.max(1, Number(cfg.paralelo) || QE_PARALELO));
      const raizB = (r) => (/<(\w+) GUID/.exec(r.xml.slice(0, 200)) || [])[1] || '';
      for (let i = 0; i < falt.length && Date.now() - t0 < tope; i += 200) {
        const lote = falt.slice(i, i + 200);
        const ps = {}; lote.forEach((g, j) => { ps['g' + j] = [__mssqlQE.NVarChar(80), g]; });
        const filas = await __qeFilas(`guid IN (${lote.map((_, j) => '@g' + j).join(',')})`, ps);
        const anotaB = (x) => { if (x !== 'ya' && x !== 'espera' && x !== 'error') resumen.barrido.hechos++; };
        for (let pasada = 0; pasada < 2; pasada++) {
          const orden = qeOrdenar(filas).filter((r) => !estado.map.get(`doc|${r.guid}|`));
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
        await __qeEscribirJson('config.json', { ...(await __qeLeerJson('config.json', {})), rehacer: [] });
        const ps = {}; forz.forEach((g, j) => { ps['g' + j] = [__mssqlQE.NVarChar(80), String(g)]; });
        for (const r of qeOrdenar(await __qeFilas(`guid IN (${forz.map((_, j) => '@g' + j).join(',')})`, ps))) {
          const k = `doc|${r.guid}|`; const v = estado.map.get(k); if (!v) continue;
          let d; try { d = qeParse(r); } catch { continue; }
          try { await L.rehacer(d, v, k); L.res.rehechos = (L.res.rehechos || 0) + 1; (L.res.rehechosDet ||= []).push(`${d.rt} ${d.number} ${d.date}`); resumen.ediciones.forzados++; }
          catch (e) { L.err(d.guid, d.rt, e.code || 'error', 'rehacer: ' + String(e.message || e), d); }
        }
      }
      if (!desde && cfg.hasta) {
        const filas = await __qeFilas('range_day >= @d', { d: [__mssqlQE.VarChar(10), __qeDia(cfg.hasta, -(Number(cfg.edicionesDias) || 8))] });
        L.revisarEdiciones = true;
        for (const r of qeOrdenar(filas)) {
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
        resumen.centavosFx = await __qeCentavosFx(L, estado, cfg.centavosFx.desde, cfg.centavosFx.hasta, true, t0 + limiteMs * 0.85);
        if (!resumen.centavosFx.cortado) await __qeEscribirJson('config.json', { ...(await __qeLeerJson('config.json', {})), centavosFx: null });
      } catch (e) { resumen.centavosFx = { error: String(e.message || e).slice(0, 300) }; }
    }
    // 2) ventanas nuevas
    let d0 = desde || cfg.cursor;
    const fin = hasta || (hastaMax && hastaMax < cfg.hasta ? hastaMax : cfg.hasta);
    const esperas = new Set();
    while (d0 <= fin && Date.now() - t0 < limiteMs) {
      const d1 = __qeDia(d0, (cfg.ventanaDias || 7) - 1) > fin ? fin : __qeDia(d0, (cfg.ventanaDias || 7) - 1);
      const filas = await __qeFilas('range_day >= @d AND range_day <= @h', { d: [__mssqlQE.VarChar(10), d0], h: [__mssqlQE.VarChar(10), d1] });
      const orden = qeOrdenar(filas);
      const antes = { ...L.res, errs: undefined, porTipo: undefined };
      for (let pasada = 0; pasada < 3; pasada++) {
        let nuevos = 0;
        // carga14: facturas y bills seguidos (no dependen entre sí) van de a QE_PARALELO; el resto en orden
        const raiz = (r) => (/<(\w+) GUID/.exec(r.xml.slice(0, 200)) || [])[1] || '';
        const anota = (r, x) => { if (x === 'espera') esperas.add(r.guid); else { esperas.delete(r.guid); if (x !== 'ya') nuevos++; } };
        for (let i = 0; i < orden.length;) {
          if (Date.now() - t0 > limiteMs + 120000) break;
          const r = orden[i];
          if (!['Invoice', 'Bill'].includes(raiz(r))) { anota(r, await L.procesar(r)); i++; continue; }
          let j = i; while (j < orden.length && ['Invoice', 'Bill'].includes(raiz(orden[j])) && j - i < 40) j++;
          const grupo = orden.slice(i, j); let pos = 0;
          await Promise.all(Array.from({ length: Math.min(8, Math.max(1, Number(cfg.paralelo) || QE_PARALELO)) }, async () => { while (pos < grupo.length) { const g = grupo[pos++]; anota(g, await L.procesar(g)); } }));
          i = j;
        }
        await estado.flush();
        if (!nuevos) break;
      }
      L.res.esperas = 0;
      resumen.ventanas.push({ desde: d0, hasta: d1, docs: filas.length, creados: L.res.creados - antes.creados, errores: L.res.errores - antes.errores });
      d0 = __qeDia(d1, 1);
      if (avanzarCursor) cfg.cursor = d0;
    }
    await estado.flush();
    // pendientes: los que siguen esperando (de antes y de ahora)
    const sigue = [];
    for (const g of new Set([...pend, ...esperas])) if (!(await estado.get(`doc|${g}|`))) sigue.push(g);
    if (avanzarCursor || pend.length || esperas.size) {
      const cfg2 = { ...cfg, ...(await __qeLeerJson('config.json', {})), pendientes: sigue };
      if (avanzarCursor) cfg2.cursor = cfg.cursor;
      await __qeEscribirJson('config.json', cfg2);
    }
    resumen.fin = new Date().toISOString();
    resumen.res = { ...L.res, errs: undefined };
    resumen.pendientes = sigue.length;
    resumen.pendientesDet = sigue.slice(0, 60).map((g) => ({ g, m: (L.esperaMsg || {})[g] || null }));
    resumen.llamadasQbo = qbo.llamadas; resumen.qboStats = qbo.stats; resumen.qboMs = qbo.ms; resumen.msTotal = Date.now() - t0;
    resumen.errs = L.res.errs.slice(0, 200);
    await __qeEscribirJson(`corridas/${resumen.inicio.replace(/[:.]/g, '-')}.json`, resumen);
    await __qeEscribirJson('ultima.json', resumen);
    await tx.commit();
    return { ok: true, ...resumen };
  } catch (e) {
    try { await tx.rollback(); } catch {}
    throw e;
  } finally { __qeCorriendo = false; }
}

// carga22: una cuenta, documento por documento: mayor de QBO (GeneralLedger, por GUID de Magaya) vs mayor de Magaya.
// carga24: QBO manda a su cuenta FX de sistema centavos de redondeo de TC (bills/cheques USD). En Magaya esos centavos
// están en la CxP. Por documento: el neto de la cuenta FX se lleva a la CxP del documento (asiento "CX", solo soles).
// aplicar=false solo muestra. L = cargador con catálogos y estado (en el timer).
async function __qeCentavosFx(L, estado, desde, hasta, aplicar, hastaMs) {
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
  const rec = (rows) => { for (const r of rows || []) { if (r.Rows) rec(r.Rows.Row); const cd = r.ColData; if (!cd || !cd[1]?.id) continue; const amt = Math.round(Number(cd[3]?.value || 0) * 100) * neg; const m = String(cd[2]?.value || '').match(/MAGAYA-EC:([0-9a-f-]{36})/); const g = m ? m[1] : idGuid.get(String(cd[1].id)); if (!g) { sinGuid += amt; continue; } q[g] = (q[g] || 0) + amt; } };
  rec(rep.Rows && rep.Rows.Row);
  const gs = Object.keys(q).filter((g) => q[g]);
  const out = { docs: gs.length, totalCent: gs.reduce((t, g) => t + q[g], 0), sinGuidCent: sinGuid, hechos: 0, sinCxp: [], errores: [], muestra: [] };
  for (let i = 0; i < gs.length; i += 150) {
    if (hastaMs && Date.now() > hastaMs) { out.cortado = true; break; }
    const lote = gs.slice(i, i + 150); const ps = {}; lote.forEach((g, j) => { ps['g' + j] = [__mssqlQE.NVarChar(80), g]; });
    for (const r of await __qeFilas(`guid IN (${lote.map((_, j) => '@g' + j).join(',')})`, ps)) {
      if (hastaMs && Date.now() > hastaMs) { out.cortado = true; break; }
      let d; try { d = qeParse(r); } catch { continue; }
      const x = q[d.guid]; if (!x) continue; q[d.guid] = 0;
      let cxp = L.ck(d.hdr) && L.esAP(L.ck(d.hdr)) ? L.ck(d.hdr) : null;
      if (!cxp) { const t = {}; try { for (const [k, h] of __qeMayor(d, L)) if (k && L.esAP(k)) t[k] = (t[k] || 0) + Math.abs(h); } catch {} cxp = Object.keys(t).sort((a, b) => t[b] - t[a])[0] || null; }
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
async function __qeCompararCuenta(num, desde, hasta) {
  await __qeAsegurar();
  const qbo = new __QeQbo(await __qeConectar());
  const estado = new __QeEstado(); await estado.cargar();
  const C = new QeCargador({ qbo, estado }); await C.cargarCatalogos();
  const a = C.cuentas.get(num); if (!a) return { error: 'cuenta no está en QBO: ' + num };
  const idGuid = new Map();
  for (const [k, v] of estado.map) {
    if (!k.startsWith('doc|') || !v) continue; const g = k.split('|')[1];
    for (const x of [v.id, v.aj, v.rc, v.ids]) { if (Array.isArray(x)) x.forEach((i) => i && idGuid.set(String(i), g)); else if (x && /^\d+$/.test(String(x))) idGuid.set(String(x), g); }
  }
  const rep = await qbo.reporte('GeneralLedger', { account: a.Id, start_date: desde, end_date: hasta, columns: 'tx_date,txn_type,memo,subt_nat_home_amount', accounting_method: 'Accrual' });
  const q = {}; const sin = [];
  const rec = (rows) => { for (const r of rows || []) { if (r.Rows) rec(r.Rows.Row); const cd = r.ColData; if (!cd || !cd[1]?.id) continue; const amt = Math.round(Number(cd[3]?.value || 0) * 100); const m = String(cd[2]?.value || '').match(/MAGAYA-EC:([0-9a-f-]{36})/); const g = m ? m[1] : idGuid.get(String(cd[1].id)); if (!g) { sin.push([cd[0]?.value, cd[1].value, cd[1].id, amt]); continue; } q[g] = (q[g] || 0) + amt; } };
  rec(rep.Rows && rep.Rows.Row);
  const Lm = new QeCargador({ qbo: { query: async () => [], create: async () => ({}) }, estado });
  Lm.cuentas = new Map(); Lm.curCuenta = () => 'USD'; Lm.esAR = () => false; Lm.esAP = () => false;
  const filas = await __qeFilas('range_day >= @d AND range_day <= @h', { d: [__mssqlQE.VarChar(10), __qeDia(desde, -7)], h: [__mssqlQE.VarChar(10), hasta] });
  const m = {}; const info = {};
  for (const r of filas) {
    let d; try { d = qeParse(r); } catch { continue; }
    if (d.void || d.date < desde || d.date > hasta) continue;
    try { for (const [k, h] of __qeMayor(d, Lm)) if (k === num) { m[d.guid] = (m[d.guid] || 0) + h; info[d.guid] = `${d.rt} ${d.number || ''} ${d.date}`; } } catch {}
  }
  const dif = [];
  for (const g of new Set([...Object.keys(q), ...Object.keys(m)])) { const x = q[g] || 0, y = m[g] || 0; if (x !== y) dif.push({ guid: g, doc: info[g] || null, qbo: x, magaya: y, dif: x - y }); }
  dif.sort((x, y) => Math.abs(y.dif) - Math.abs(x.dif));
  return { num, desde, hasta, qbo: Object.values(q).reduce((t, v) => t + v, 0) + sin.reduce((t, x) => t + x[3], 0), magaya: Object.values(m).reduce((t, v) => t + v, 0), sinGuid: sin.slice(0, 30), dif: dif.slice(0, 100) };
}

// Cuadre: movimiento en soles por cuenta según Magaya (documentos no anulados) y qué quedó cargado en QBO.
async function __qeCuadre(desde, hasta) {
  await __qeAsegurar();
  const estado = new __QeEstado(); await estado.cargar();
  const L = new QeCargador({ qbo: { query: async () => [], create: async () => ({}) }, estado });
  L.cuentas = new Map(); L.curCuenta = () => 'USD'; L.esAR = () => false; L.esAP = () => false;
  // range_day = inicio de la ventana de extracción (7 días): se lee una semana antes y se filtra por la FECHA del documento
  const filas = await __qeFilas('range_day >= @d AND range_day <= @h', { d: [__mssqlQE.VarChar(10), __qeDia(desde, -7)], h: [__mssqlQE.VarChar(10), hasta] });
  const mag = {}, cargado = {}; let docs = 0, anulados = 0, sinCargar = [], errores = [];
  for (const r of filas) {
    let d; try { d = qeParse(r); } catch (e) { errores.push({ guid: r.guid, e: String(e.message || e) }); continue; }
    if (d.date < desde || d.date > hasta) continue;
    if (d.void) { anulados++; continue; }
    docs++;
    const hit = await estado.get(`doc|${d.guid}|`);
    if (!hit) sinCargar.push({ guid: d.guid, rt: d.rt, num: d.number, dia: r.range_day });
    try { for (const [k, h] of __qeMayor(d, L)) { mag[k] = (mag[k] || 0) + h; if (hit) cargado[k] = (cargado[k] || 0) + h; } }
    catch (e) { errores.push({ guid: d.guid, rt: d.rt, num: d.number, e: String(e.message || e) }); }
  }
  return { desde, hasta, docs, anulados, sinCargar: sinCargar.length, sinCargarMuestra: sinCargar.slice(0, 15), errores: errores.slice(0, 40), magayaCentavos: mag, cargadoCentavos: cargado };
}

// Comparación contra QuickBooks: Balance de comprobación de QBO (Id -> número Magaya) vs mayor de Magaya en soles.
// Cuentas de balance: acumulado hasta "hasta"; de resultados: desde el 1-ene del año de "hasta" (igual que el reporte de QBO).
async function __qeComparar(hasta) {
  await __qeAsegurar();
  const desdePL = hasta.slice(0, 4) + '-01-01';
  const qbo = new __QeQbo(await __qeConectar());
  const estado = new __QeEstado(); await estado.cargar();
  const C = new QeCargador({ qbo, estado }); await C.cargarCatalogos();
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
  const Lm = new QeCargador({ qbo: { query: async () => [], create: async () => ({}) }, estado });
  Lm.cuentas = new Map(); Lm.curCuenta = () => 'USD'; Lm.esAR = () => false; Lm.esAP = () => false;
  const filas = await __qeFilas('range_day <= @h', { h: [__mssqlQE.VarChar(10), hasta] });
  const mag = {}, car = {}; let docs = 0, sinCargar = 0; const errores = [];
  for (const r of filas) {
    let d; try { d = qeParse(r); } catch (e) { errores.push({ guid: r.guid, e: String(e.message || e) }); continue; }
    if (d.void || d.date > hasta) continue;
    docs++;
    const hit = await estado.get(`doc|${d.guid}|`); if (!hit) sinCargar++;
    try { for (const [k, h] of __qeMayor(d, Lm)) { if (PL.has(tipo.get(k)) && d.date < desdePL) continue; mag[k] = (mag[k] || 0) + h; if (hit) car[k] = (car[k] || 0) + h; } }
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
async function __qeCompararMes(hasta) {
  await __qeAsegurar();
  const t0 = Date.now();
  const qbo = new __QeQbo(await __qeConectar());
  const estado = new __QeEstado(); await estado.cargar();
  const C = new QeCargador({ qbo, estado }); await C.cargarCatalogos();
  const idKey = new Map(); const tipo = new Map(); const curK = new Map();
  for (const [k, a] of C.cuentas) { if (String(a.Id) === '633' && k.startsWith('N:')) idKey.set(a.Id, k); else if (String(a.Id) !== '633' && (!idKey.has(a.Id) || !String(idKey.get(a.Id)).match(/^\d/))) idKey.set(a.Id, k); tipo.set(k, a.type); curK.set(k, a.cur); }
  const PL = new Set(['Income', 'Other Income', 'Expense', 'Other Expense', 'Cost of Goods Sold']);
  const Lm = new QeCargador({ qbo: { query: async () => [], create: async () => ({}) }, estado });
  Lm.cuentas = new Map(); Lm.curCuenta = () => 'USD'; Lm.esAR = () => false; Lm.esAP = () => false;
  // movimientos de Magaya por mes y cuenta (centavos), y saldos por entidad al cierre
  const porMes = new Map(); const ent = {}; const entNom = {}; let docs = 0, sinCargar = 0, primero = hasta; const errores = [];
  for (let yy = 2012; yy <= Number(hasta.slice(0, 4)); yy++) { const hY = `${yy}-12-31` < hasta ? `${yy}-12-31` : hasta;
  const filas = await __qeFilas('range_day >= @d AND range_day <= @h', { d: [__mssqlQE.VarChar(10), `${yy}-01-01`], h: [__mssqlQE.VarChar(10), hY] });
  for (const r of filas) {
    let d; try { d = qeParse(r); } catch (e) { errores.push({ guid: r.guid, e: String(e.message || e) }); continue; }
    if (d.void || d.date > hasta) continue;
    docs++; if (d.date < primero) primero = d.date;
    if (!(await estado.get(`doc|${d.guid}|`))) sinCargar++;
    const ym = d.date.slice(0, 7);
    if (!porMes.has(ym)) porMes.set(ym, {});
    const M = porMes.get(ym);
    try {
      for (const [k, h, e] of __qeMayor(d, Lm)) {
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
// Avance en qbo-ecuador/importar.json: carpetas (ventanas) ya importadas. Orden: por fecha de inicio de ventana.
// frontera = primer día que todavía puede faltar (el cargador no pasa de ahí).
import { gunzipSync as __qeGunzip } from 'zlib';
const __QE_TIPOS = ['IN', 'BI', 'PM', 'CK', 'DP', 'JE'];
function __qeArchivo() {
  const acc = process.env.AZURE_STORAGE_ACCOUNT, key = process.env.AZURE_STORAGE_KEY;
  return new __BSCQE(process.env.MAGAYA_ARCHIVO_BLOB_URL || `https://${acc}.blob.core.windows.net`, new __SKCQE(acc, key))
    .getContainerClient(process.env.MAGAYA_ARCHIVO_CONTAINER || 'magaya-archivo');
}
// Se quita del XML lo que el cargador no usa (direcciones, campos propios, adjuntos, datos de entidades, límites de
// impuestos): queda ~16% del tamaño. Comprobado: el documento interpretado (montos, cuentas, entidades) es idéntico.
const __QE_QUITAR_B = /<(CustomFields|Address|BillingAddress|ShippingAddress|RelatedEntities|Attachments|PaymentTermsRef|CreatedBy|IssuedBy|Division|ParentAccount|HomeCurrency|DivisionInfo|TaxAuthority)\b[^>]*>[\s\S]*?<\/\1>/g;
const __QE_QUITAR_S = /<(MinimumAmount|MaximumAmount|MinimumAppliedToInvoiceTotal|MinimumAppliedToTaxableTotal|DecimalPlaces|IsHomeCurrency|IsPrepaid|ShowInDocuments|IsFromSegment|IsThirdPartyCharge|Enforce3rdPartyBilling|PriceInCurrency|Price|Quantity|Email|Phone|EntityID|Balance|TransactionDueDays)\b[^>]*>[^<]*<\/\1>/g;
function __qeAchicar(x) {
  let y = x.replace(__QE_QUITAR_B, '').replace(__QE_QUITAR_B, '').replace(__QE_QUITAR_S, '');
  return y.replace(/<Currency Code="(\w+)"><Name>[^<]*<\/Name><ExchangeRate>[^<]*<\/ExchangeRate><\/Currency>/g, '<Currency Code="$1"/>');
}
function __qeDocsXml(xml, tipo) {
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
        const doc = __qeAchicar(xml.substring(st, re.lastIndex));
        const guid = (attrs.match(/GUID="([^"]+)"/) || [])[1];
        st = -1;
        if (!guid) continue;
        let dia = null;
        try { const o = __qeParser.parse(doc); const r = o[Object.keys(o).find((k) => !k.startsWith('?'))]; dia = __qeDate(r && r.CreatedOn); } catch {}
        if (!dia) continue;
        const number = (doc.match(/<Number>([^<]*)<\/Number>/) || [])[1] || null;
        rows.push({ company: 'EC', tx_type: tipo, guid, root_tag: tag, number, range_day: dia, xml: doc });
      }
    }
  }
  return rows;
}
async function __qeImportar(hastaMs, { soloVer = false } = {}) {
  await __qeAsegurar();
  // protección: la base de producción no puede llenarse (con 85% de su tamaño máximo no se importa más)
  const tam = (await (await __qePool()).request().query("SELECT CAST(DATABASEPROPERTYEX(DB_NAME(), 'MaxSizeInBytes') AS bigint) AS maxb, (SELECT SUM(CAST(size AS bigint)) * 8192 FROM sys.database_files WHERE type = 0) AS asignado, (SELECT SUM(CAST(FILEPROPERTY(name, 'SpaceUsed') AS bigint)) * 8192 FROM sys.database_files WHERE type = 0) AS usado")).recordset[0];
  if (tam && tam.maxb && tam.usado / tam.maxb > 0.85) return { error: 'base de datos sobre 85% de su tamaño máximo: importación detenida', tam, frontera: '2012-01-01', terminado: false };
  const cont = __qeArchivo();
  const est = await __qeLeerJson('importar.json', { hechas: {} });
  // carpetas de ventana por tipo (se listan una vez y se guardan; la copia de 2012-2026 ya está completa)
  if (!est.carpetas || soloVer) {
    const carpetas = [];
    for (const tipo of __QE_TIPOS) {
      const vistas = new Map();
      for await (const it of cont.listBlobsFlat({ prefix: `EC/${tipo}/` })) {
        const mm = it.name.match(/^EC\/(\w+)\/(\d{4})\/(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})\/(p\d+\.xml\.gz)$/);
        if (!mm) continue;
        const k = `EC/${tipo}/${mm[2]}/${mm[3]}_${mm[4]}/`;
        if (!vistas.has(k)) vistas.set(k, { k, tipo, s: mm[3], e: mm[4], p: [] });
        vistas.get(k).p.push(mm[5]);
      }
      carpetas.push(...vistas.values());
    }
    carpetas.sort((a, b) => (a.s < b.s ? -1 : a.s > b.s ? 1 : a.tipo < b.tipo ? -1 : 1));
    est.carpetas = carpetas.map((c) => ({ ...c, p: c.p.sort() }));
    if (!soloVer) await __qeEscribirJson('importar.json', est);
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
          const rows = __qeDocsXml(__qeGunzip(buf).toString('utf8'), c.tipo);
          await subir(rows);
          res.docs += rows.length; hechasP.add(p);
        }));
      }
      if (hechasP.size >= c.p.length) { est.hechas[c.k] = new Date().toISOString(); est.parcial = null; res.hechas++; }
      else est.parcial = { k: c.k, p: [...hechasP] };
      await __qeEscribirJson('importar.json', est);
    } catch (e) { res.errores.push(`${c.k}: ${String(e.message || e).slice(0, 200)}`); await __qeEscribirJson('importar.json', est); break; }
  }
  // frontera: por tipo, fin de la última ventana seguida ya importada (+1 día); si el tipo terminó, no limita
  let frontera = null;
  for (const tipo of __QE_TIPOS) {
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

const __qePausados = (process.env.TIMERS_PAUSADOS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
if (process.env.FN_TIMERS_OFF !== '1' && !__qePausados.includes(__QEC.timer)) {
  __appQE.timer(__QEC.timer, {
    schedule: '0 7-57/10 * * * *',
    handler: async () => {
      try {
        await __qeAsegurar();
        const cfg = { ...__QE_CONFIG_DEF, ...(await __qeLeerJson('config.json', {})) };
        if (cfg.comparar && cfg.comparar.hasta && !cfg.comparar.hecho) {
          if (cfg.comparar.enCurso && Date.now() - Date.parse(cfg.comparar.enCurso) < 40 * 60000) return; // otra instancia la está corriendo
          await __qeEscribirJson('config.json', { ...cfg, comparar: { ...cfg.comparar, enCurso: new Date().toISOString() } });
          let out;
          try { out = await __qeCompararMes(cfg.comparar.hasta); } catch (e) { out = { hasta: cfg.comparar.hasta, error: String(e.message || e).slice(0, 800) }; }
          await __qeEscribirJson(`comparar/${cfg.comparar.hasta}.json`, out);
          const c2 = { ...__QE_CONFIG_DEF, ...(await __qeLeerJson('config.json', {})) };
          c2.comparar = { ...cfg.comparar, hecho: new Date().toISOString() };
          await __qeEscribirJson('config.json', c2);
          console.log('[qbo-ecuador] comparar', cfg.comparar.hasta, out.error || JSON.stringify(out.resumen));
          return;
        }
        if (!cfg.activo) return;
        // importación desde la copia de Magaya (blob) antes de cargar: hasta 4 min por corrida; el cargador no pasa de la frontera
        let frontera = null;
        if (!cfg.importado) { const ri = await __qeImportar(Date.now() + 4 * 60000); console.log('[qbo-ecuador] importar', JSON.stringify(ri)); frontera = ri.frontera; if (ri.terminado) { const c3 = { ...__QE_CONFIG_DEF, ...(await __qeLeerJson('config.json', {})), importado: new Date().toISOString() }; await __qeEscribirJson('config.json', c3); cfg.importado = c3.importado; } }
        const hastaMax = frontera ? __qeDia(frontera, -1) : null;
        if (hastaMax && cfg.hasta > hastaMax) cfg.hasta = hastaMax;
        if (!cfg.importado) cfg.minutos = Math.max(3, (cfg.minutos || 8) - 4);
        if (cfg.cursor > cfg.hasta && !(cfg.pendientes || []).length && !(cfg.centavosFx && cfg.centavosFx.desde) && !(cfg.rehacer || []).length) return; // carga25: también corre por centavosFx y rehacer forzados
        const r = await __qeCorrer({ limiteMs: (cfg.minutos || 8) * 60000, avanzarCursor: true, hastaMax });
        console.log('[qbo-ecuador]', JSON.stringify({ ...r, errs: undefined, ventanas: (r.ventanas || []).length }));
      } catch (e) { console.log('[qbo-ecuador] error', String(e.message || e)); }
    },
  });
}

__appQE.http('qbo-ecuador', {
  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'api/qbo-ecuador',
  handler: async (req) => {
    const k = process.env.FN_SYSTEM_KEY;
    if (!k || req.headers.get('x-gloval-system-key') !== k) return { status: 401, jsonBody: { error: 'No autorizado' } };
    try {
      await __qeAsegurar();
      const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
      const fecha = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
      if (body.accion === 'config') {
        const cfg = { ...__QE_CONFIG_DEF, ...(await __qeLeerJson('config.json', {})) };
        for (const c of ['activo', 'cursor', 'hasta', 'ventanaDias', 'minutos', 'pendientes', 'rehacer', 'edicionesDias', 'centavosFx', 'paralelo']) if (c in body) cfg[c] = body[c];
        await __qeEscribirJson('config.json', cfg);
        return { jsonBody: { ok: true, config: { ...cfg, pendientes: (cfg.pendientes || []).length } } };
      }
      if (body.accion === 'correr') {
        // Corrida a pedido (prueba): una ventana de fechas, máx. ~3 min. No mueve el cursor del timer.
        if (!fecha(body.desde) || !fecha(body.hasta)) return { status: 400, jsonBody: { error: 'desde, hasta (YYYY-MM-DD)' } };
        const r = await __qeCorrer({ desde: body.desde, hasta: body.hasta, limiteMs: Math.min(Number(body.segundos) || 150, 180) * 1000 });
        return { jsonBody: r };
      }
      if (body.accion === 'consulta') {
        // Solo lectura en QBO Perú (select ... de la API de QBO)
        const q = String(body.q || '');
        if (!/^select /i.test(q)) return { status: 400, jsonBody: { error: 'solo select' } };
        const qbo = new __QeQbo(await __qeConectar());
        const rows = await qbo.query(q);
        return { jsonBody: { n: rows.length, rows: rows.slice(0, Number(body.max) || 200) } };
      }
      if (body.accion === 'reporte') {
        const qbo = new __QeQbo(await __qeConectar());
        return { jsonBody: await qbo.reporte(String(body.nombre || 'TrialBalance').replace(/[^A-Za-z]/g, ''), body.params || {}) };
      }
      if (body.accion === 'cuadre') {
        if (!fecha(body.desde) || !fecha(body.hasta)) return { status: 400, jsonBody: { error: 'desde, hasta' } };
        return { jsonBody: await __qeCuadre(body.desde, body.hasta) };
      }
      if (body.accion === 'doc') {
        // Solo lectura: fila(s) crudas de Magaya PE por GUID + documento interpretado
        const gs = (body.guids || [body.guid]).filter(Boolean).slice(0, 20);
        const ps = {}; gs.forEach((g, j) => { ps['g' + j] = [__mssqlQE.NVarChar(80), String(g)]; });
        const filas = gs.length ? await __qeFilas(`guid IN (${gs.map((_, j) => '@g' + j).join(',')})`, ps) : [];
        const max = Math.min(Number(body.maxXml) || 6000, 60000);
        return { jsonBody: filas.map((r) => { let d = null; try { d = qeParse(r); } catch (e) { d = { error: String(e.message || e) }; } return { guid: r.guid, tx_type: r.tx_type, number: r.number, range_day: r.range_day, d, xml: String(r.xml || '').slice(0, max) }; }) };
      }
      if (body.accion === 'cuenta') {
        // Actualización parcial de una cuenta QBO Perú (número, nombre, padre, descripción). Guarda la versión anterior en el blob.
        const qbo = new __QeQbo(await __qeConectar());
        const q = await qbo.query(`select * from Account where Id = '${String(body.id).replace(/\D/g, '')}'`);
        if (!q.length) return { status: 404, jsonBody: { error: 'no existe' } };
        await __qeEscribirJson(`reversa/cuenta-${q[0].Id}-${Date.now()}.json`, q[0]);
        const p = { Id: q[0].Id, SyncToken: q[0].SyncToken, sparse: true, Name: body.Name ?? q[0].Name };
        for (const c of ['AcctNum', 'Description']) if (c in body) p[c] = body[c];
        if ('ParentId' in body) { if (body.ParentId) { p.SubAccount = true; p.ParentRef = { value: String(body.ParentId) }; } else p.SubAccount = false; }
        return { jsonBody: { antes: { Id: q[0].Id, AcctNum: q[0].AcctNum, Name: q[0].Name, ParentRef: q[0].ParentRef || null }, despues: await qbo.update('Account', p) } };
      }
      if (body.accion === 'mover_je') {
        // Mueve las líneas de asientos (JournalEntry) de la cuenta "de" a la cuenta "a" (Id QBO), un lote por llamada.
        const qbo = new __QeQbo(await __qeConectar());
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
        return { jsonBody: await __qeComparar(body.hasta) };
      }
      if (body.accion === 'centavos_fx_ver') {
        if (!fecha(body.desde) || !fecha(body.hasta)) return { status: 400, jsonBody: { error: 'desde, hasta' } };
        await __qeAsegurar();
        const qbo = new __QeQbo(await __qeConectar()); const estado = new __QeEstado(); await estado.cargar();
        const C = new QeCargador({ qbo, estado }); await C.cargarCatalogos();
        return { jsonBody: await __qeCentavosFx(C, estado, body.desde, body.hasta, false, Date.now() + 200000) };
      }
      if (body.accion === 'comparar_cuenta') {
        if (!fecha(body.desde) || !fecha(body.hasta) || !body.num) return { status: 400, jsonBody: { error: 'num, desde, hasta' } };
        return { jsonBody: await __qeCompararCuenta(String(body.num), body.desde, body.hasta) };
      }
      if (body.accion === 'comparar_pedir') {
        if (!fecha(body.hasta)) return { status: 400, jsonBody: { error: 'hasta (YYYY-MM-DD)' } };
        const cfg = { ...__QE_CONFIG_DEF, ...(await __qeLeerJson('config.json', {})) };
        cfg.comparar = { hasta: body.hasta, pedido: new Date().toISOString() };
        await __qeEscribirJson('config.json', cfg);
        return { jsonBody: { ok: true, comparar: cfg.comparar } };
      }
      if (body.accion === 'comparar_leer') {
        if (!fecha(body.hasta)) return { status: 400, jsonBody: { error: 'hasta (YYYY-MM-DD)' } };
        const r = await __qeLeerJson(`comparar/${body.hasta}.json`, null);
        if (!r) return { jsonBody: { listo: false } };
        if (body.parte === 'meses') return { jsonBody: { hasta: r.hasta, meses: (r.meses || []).map((x) => ({ mes: x.mes, iguales: x.iguales, qbo: x.qbo, magaya: x.magaya, cuentasConDiferencia: x.cuentasConDiferencia })) } };
        if (body.parte === 'mes') return { jsonBody: (r.meses || []).find((x) => x.mes === body.mes) || null };
        if (body.parte === 'entidades') return { jsonBody: { hasta: r.hasta, entidades: r.entidades } };
        return { jsonBody: { listo: true, ...r, meses: undefined, entidades: undefined } };
      }
      if (body.accion === 'importar') {
        return { jsonBody: await __qeImportar(Date.now() + Math.min(Number(body.segundos) || 120, 200) * 1000, { soloVer: !!body.soloVer }) };
      }
      if (body.accion === 'conteo') {
        const pool = await __qePool();
        const r = await pool.request().query("SELECT tx_type, YEAR(range_day) AS anio, COUNT(*) AS n FROM dbo.qb_hist_magaya_raw WHERE company = 'EC' GROUP BY tx_type, YEAR(range_day) ORDER BY 2, 1");
        return { jsonBody: { filas: r.recordset, importar: await __qeLeerJson('importar.json', null) } };
      }
      if (body.accion === 'estado_clave') {
        const estado = new __QeEstado(); await estado.cargar();
        const ks = (body.claves || []).slice(0, 500);
        return { jsonBody: { total: estado.map.size, valores: Object.fromEntries(ks.map((x) => [x, estado.map.get(x) ?? null])) } };
      }
      const cfg = { ...__QE_CONFIG_DEF, ...(await __qeLeerJson('config.json', {})) };
      return { jsonBody: { config: { ...cfg, pendientes: (cfg.pendientes || []).length }, ultima: await __qeLeerJson('ultima.json', null) } };
    } catch (e) {
      return { status: 500, jsonBody: { error: String(e.message || e).slice(0, 800) } };
    }
  },
});
// ===== fin QBO-ECUADOR =====
