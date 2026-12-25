
// ===== MAGAYA-ARCHIVO (14-dic-2026): copia completa de Magaya a Azure Blob antes del corte del 1-ene-2027 =====
// Se AGREGA al final de dist/index.js del zip VIVO (no reemplaza nada). Autocontenido.
// Qué hace: por oficina (US, EC, PA, PE) y por tipo de transacción baja TODO el historial con el cursor de Magaya
// (GetFirstTransbyDate / GetNextTransbyDate, 50 documentos por página) y guarda cada página tal cual la entrega
// Magaya (XML completo, sin recortar) comprimida con gzip en el contenedor "magaya-archivo" de la cuenta de archivos.
// Por cada ventana (un mes) deja un manifest.json con GUID, número, etiqueta y página de cada documento.
// También guarda la lista completa de entidades (GetEntities) de cada oficina.
// Estado y avance: _estado/<OF>.json en el mismo contenedor. Solo corre de NOCHE (regla de Andrés): 18:00-07:59 NY.
// USA: solo minutos :00-:29 (QBO usa el mismo usuario :35-:55), y no a las 04 UTC (barrido/P&L USA) ni 05-09 UTC
// (Magaya USA se cae de noche). USA no copia IN/BI/PM/CK/DP/JE: ya están completos en dbo.qb_hist_magaya_raw.
// Pausar: agregar "magaya-archivo--cada-10-min" a TIMERS_PAUSADOS (o MAGAYA_ARCHIVO_OFF=1). Consultar avance:
// GET /api/magaya-archivo con header x-gloval-system-key.
import { app as __appMA } from '@azure/functions';
import { BlobServiceClient as __BSCMA, StorageSharedKeyCredential as __SKCMA } from '@azure/storage-blob';
import { gzipSync as __gzipMA, gunzipSync as __gunzipMA } from 'zlib';
import __mssqlMA from 'mssql';

let __poolMA = null;
function __poolSisMA() {
  if (!__poolMA) {
    __poolMA = new __mssqlMA.ConnectionPool({
      server: process.env.AZURE_SQL_SERVER, database: process.env.AZURE_SQL_DATABASE,
      user: process.env.AZURE_SQL_SISTEMA_USER, password: process.env.AZURE_SQL_SISTEMA_PASSWORD,
      options: { encrypt: true }, pool: { max: 2, min: 0, idleTimeoutMillis: 30000 },
      connectionTimeout: 60000, requestTimeout: 600000,
    }).connect().catch((e) => { __poolMA = null; throw e; });
  }
  return __poolMA;
}

const __MA = {
  container: process.env.MAGAYA_ARCHIVO_CONTAINER || 'magaya-archivo',
  desde: process.env.MAGAYA_ARCHIVO_DESDE || '2012-01-01',
  hasta: process.env.MAGAYA_ARCHIVO_HASTA || '2026-12-31',
  pagina: 50,
  oficinas: {
    US: { url: process.env.MAGAYA_USA_URL || 'http://174.129.215.226:3691/Invoke?Handler=CSSoapService', u: 'MAGAYA_US_USER', p: 'MAGAYA_US_PASSWORD',
      tipos: ['PK', 'CR', 'WH', 'SH', 'BK', 'QT', 'PO', 'SO', 'TR', 'IV'] },
    EC: { url: process.env.MAGAYA_EC_URL || 'http://186.3.151.99:3691/Invoke?Handler=CSSoapService', u: 'MAGAYA_EC_USER', p: 'MAGAYA_EC_PASSWORD',
      tipos: ['SH', 'IN', 'BI', 'PM', 'CK', 'DP', 'JE', 'WH', 'CR', 'PK', 'BK', 'QT', 'PO', 'SO', 'TR', 'IV'] },
    PA: { url: process.env.MAGAYA_PA_URL || 'http://44.198.28.219:3691/Invoke?Handler=CSSoapService', u: 'MAGAYA_PA_USER', p: 'MAGAYA_PA_PASSWORD',
      tipos: ['SH', 'IN', 'BI', 'PM', 'CK', 'DP', 'JE', 'WH', 'CR', 'PK', 'BK', 'QT', 'PO', 'SO', 'TR', 'IV'] },
    PE: { url: process.env.MAGAYA_PE_URL || 'http://gvlpe-aws-rd01.cyzerg.net:3691/Invoke?Handler=CSSoapService', u: 'MAGAYA_PE_USER', p: 'MAGAYA_PE_PASSWORD',
      tipos: ['SH', 'IN', 'BI', 'PM', 'CK', 'DP', 'JE', 'WH', 'CR', 'PK', 'BK', 'QT', 'PO', 'SO', 'TR', 'IV'] },
  },
};

// ---------- utilidades ----------
const __maDec = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const __maEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const __maXi = (n, v) => `<${n} xsi:type="xsd:int">${v}</${n}>`;
const __maXs = (n, v) => `<${n} xsi:type="xsd:string">${__maEsc(v)}</${n}>`;
const __maIso = (d) => d.toISOString().slice(0, 10);
const __maAddDays = (s, n) => __maIso(new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5));
function __maFinVentana(s, meses) {
  const d = new Date(s + 'T00:00:00Z');
  return __maIso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + meses, 0)));
}

class __MaDenied extends Error {}

class __MaCliente {
  constructor(url, user, pass) { this.url = url; this.user = user; this.pass = pass; this.ak = null; }
  async call(action, inner, timeoutMs) {
    const body = `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:s0="urn:CSSoapService" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema"><soap:Body soap:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">${inner}</soap:Body></soap:Envelope>`;
    const r = await fetch(this.url, { method: 'POST', headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `urn:CSSoapService#${action}` }, body, signal: AbortSignal.timeout(timeoutMs) });
    const t = await r.text();
    if (!r.ok) throw new Error(`Magaya ${action} HTTP ${r.status}: ${t.slice(0, 200)}`);
    if (/<(?:\w+:)?return[^>]*>\s*access_denied\s*</i.test(t)) throw new __MaDenied(`Magaya ${action}: access_denied`);
    return t;
  }
  async start() {
    const t = await this.call('StartSession', `<s0:StartSession>${__maXs('user', this.user)}${__maXs('pass', this.pass)}</s0:StartSession>`, 30000);
    const ak = (t.match(/<[^>]*access_key[^>]*>(\d+)</) || [])[1];
    if (!ak || ak === '0') throw new Error('Magaya StartSession falló: ' + t.slice(0, 200));
    this.ak = ak;
  }
  async end() {
    if (!this.ak) return;
    const ak = this.ak; this.ak = null;
    await this.call('EndSession', `<s0:EndSession>${__maXi('access_key', ak)}</s0:EndSession>`, 10000).catch(() => {});
  }
}

/** Saca la lista de una respuesta (trans_list_xml decodificado), el cookie y si hay más. */
function __maPagina(resp) {
  const m = resp.match(/<(?:\w+:)?trans_list_xml[^>]*>([\s\S]*?)<\/(?:\w+:)?trans_list_xml>/);
  const rc = (resp.match(/<(?:\w+:)?return[^>]*>([^<]*)</) || [])[1] || '';
  const cookie = (resp.match(/<(?:\w+:)?cookie[^>]*>([^<]*)</) || [])[1] || '';
  const more = (resp.match(/<(?:\w+:)?more_results[^>]*>([^<]*)</) || [])[1] || '0';
  return { xml: m ? __maDec(m[1]) : '', rc: rc.trim(), cookie, more: more.trim() === '1' || more.trim() === 'true' };
}

/** Documentos de primer nivel de una lista Magaya: [{g, n, r, c}] (GUID, número, etiqueta, CreatedOn). */
function __maDocs(xml) {
  const out = [];
  const re = /<(\/?)([A-Za-z_][\w.:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  let depth = 0, st = -1, tag = '', attrs = '', m;
  while ((m = re.exec(xml)) !== null) {
    if (m[2].startsWith('?') || m[2].startsWith('!')) continue;
    const close = m[1] === '/', self = m[4] === '/';
    if (!close) {
      if (depth === 1) { st = m.index; tag = m[2]; attrs = m[3]; }
      if (!self) depth++;
      else if (depth === 1) {
        out.push({ g: (attrs.match(/GUID="([^"]+)"/) || [])[1] || null, n: null, r: tag, c: null });
        st = -1;
      }
    } else {
      depth--;
      if (depth === 1 && st >= 0) {
        const doc = xml.substring(st, re.lastIndex);
        const g = (attrs.match(/GUID="([^"]+)"/) || [])[1] || null;
        const n = (doc.match(/<Number>([^<]*)<\/Number>/) || [])[1] || null;
        const c = (doc.match(/<CreatedOn>([^<]*)<\/CreatedOn>/) || [])[1] || null;
        out.push({ g, n, r: tag, c });
        st = -1;
      }
    }
  }
  return out;
}

// ---------- blob ----------
let __maSvc = null;
function __maCont() {
  if (!__maSvc) {
    const acc = process.env.AZURE_STORAGE_ACCOUNT, key = process.env.AZURE_STORAGE_KEY;
    if (!acc || !key) throw new Error('magaya-archivo: faltan AZURE_STORAGE_ACCOUNT / AZURE_STORAGE_KEY');
    __maSvc = new __BSCMA(process.env.MAGAYA_ARCHIVO_BLOB_URL || `https://${acc}.blob.core.windows.net`, new __SKCMA(acc, key));
  }
  return __maSvc.getContainerClient(__MA.container);
}
let __maContListo = false;
async function __maAsegurar() {
  if (__maContListo) return;
  await __maCont().createIfNotExists();
  __maContListo = true;
}
async function __maPut(path, data, tipo) {
  await __maCont().getBlockBlobClient(path).uploadData(data, { blobHTTPHeaders: { blobContentType: tipo } });
}
// Enlaza los adjuntos de un documento Magaya con Gloval One (SQL 300: dbo.job_emb_adjuntos_magaya):
// el proc ubica la house/carpeta por magaya_guid, registra emb_adjuntos y devuelve la ruta destino en ops-documents.
async function __maAdjG1(of, guid, ij, res) {
  if (ij.g1 || (SP_ADJ_G1.falta && Date.now() < SP_ADJ_G1.falta)) return;
  try {
    const lista = ij.adjuntos.filter((a) => a.ruta).map((a) => ({ id: String(a.id), nombre: a.nombre, origen: a.ruta, bytes: a.bytes, mime: a.mime }));
    const pool = await __poolSisMA();
    const r = await pool.request()
      .input('p_oficina', __mssqlMA.NVarChar(10), of)
      .input('p_guid', __mssqlMA.NVarChar(80), guid)
      .input('p_json', __mssqlMA.NVarChar(__mssqlMA.MAX), JSON.stringify(lista))
      .execute('dbo.job_emb_adjuntos_magaya');
    const filas = r.recordset || [];
    if (!filas.length) { res.g1_sin_embarque++; return; } // embarque aún no cargado en G1: se reintenta en la próxima pasada
    const dest = __maSvc.getContainerClient('ops-documents');
    for (const f of filas) {
      const src = __maCont().getBlockBlobClient(f.origen);
      const props = await src.getProperties();
      await dest.getBlockBlobClient(f.ruta).uploadData(await src.downloadToBuffer(), { blobHTTPHeaders: { blobContentType: props.contentType || 'application/octet-stream' } });
    }
    ij.g1 = new Date().toISOString(); res.g1 += filas.length;
  } catch (e) {
    const msg = String(e.message || e).slice(0, 200);
    if (/Could not find stored procedure|job_emb_adjuntos_magaya/i.test(msg)) SP_ADJ_G1.falta = Date.now() + 300000; // SQL 300 aún no aplicado
    res.g1_error = msg;
  }
}
const SP_ADJ_G1 = { falta: 0 };
async function __maGetJson(path) {
  const b = __maCont().getBlockBlobClient(path);
  if (!(await b.exists())) return null;
  return JSON.parse((await b.downloadToBuffer()).toString('utf8'));
}
async function __maBorrarPrefijo(prefix) {
  const c = __maCont();
  for await (const it of c.listBlobsFlat({ prefix })) await c.getBlockBlobClient(it.name).deleteIfExists();
}

// ---------- estado ----------
async function __maEstado(of) {
  const e = (await __maGetJson(`_estado/${of}.json`)) || { oficina: of, tipos: {}, entidades: null, creado: new Date().toISOString() };
  for (const t of __MA.oficinas[of].tipos) {
    if (!e.tipos[t]) e.tipos[t] = { next: __MA.desde, docs: 0, paginas: 0, bytes: 0, ventanas: 0, error: null, errores: 0, ultimo_ok: null };
  }
  return e;
}
async function __maGuardarEstado(of, e) {
  e.actualizado = new Date().toISOString();
  await __maPut(`_estado/${of}.json`, Buffer.from(JSON.stringify(e, null, 1)), 'application/json');
}

// ---------- una ventana ----------
async function __maVentana(cli, of, tipo, s, e, deadline) {
  const pref = `${of}/${tipo}/${s.slice(0, 4)}/${s}_${e}/`;
  await __maBorrarPrefijo(pref); // re-hacer una ventana no deja páginas viejas
  const manifest = [];
  let pag = 0, bytes = 0;
  const guardar = async (xml) => {
    const docs = __maDocs(xml);
    if (!docs.length) return;
    const gz = __gzipMA(Buffer.from(xml, 'utf8'));
    const nombre = `p${String(pag).padStart(4, '0')}.xml.gz`;
    await __maPut(pref + nombre, gz, 'application/gzip');
    for (const d of docs) manifest.push({ ...d, p: nombre });
    bytes += xml.length; pag++;
  };
  const r0 = __maPagina(await cli.call('GetFirstTransbyDate',
    `<s0:GetFirstTransbyDate>${__maXi('access_key', cli.ak)}${__maXs('type', tipo)}${__maXs('start_date', s)}${__maXs('end_date', e)}${__maXi('flags', '0')}${__maXi('record_quantity', String(__MA.pagina))}${__maXi('backwards_order', '0')}</s0:GetFirstTransbyDate>`, 180000));
  if (r0.rc && r0.rc !== 'no_error') {
    // Algunos tipos no aceptan cursor: se pide la ventana entera con GetTransRangeByDate.
    const r1 = __maPagina(await cli.call('GetTransRangeByDate',
      `<s0:GetTransRangeByDate>${__maXi('access_key', cli.ak)}${__maXs('type', tipo)}${__maXs('start_date', s)}${__maXs('end_date', e)}${__maXi('flags', '0')}</s0:GetTransRangeByDate>`, 240000));
    if (r1.rc && r1.rc !== 'no_error') throw new Error(`GetFirstTransbyDate/GetTransRangeByDate ${tipo} ${s}..${e}: ${r0.rc} / ${r1.rc}`);
    r0.xml = r1.xml; r0.cookie = ''; r0.more = false;
  }
  await guardar(r0.xml);
  let cookie = r0.cookie, more = r0.more;
  while (more && cookie) {
    if (Date.now() > deadline + 120000) throw new Error(`ventana ${tipo} ${s}..${e} no terminó a tiempo (${pag} páginas); se repite`);
    const r = __maPagina(await cli.call('GetNextTransbyDate', `<s0:GetNextTransbyDate>${__maXs('cookie', cookie)}</s0:GetNextTransbyDate>`, 180000));
    if (r.rc && r.rc !== 'no_error') throw new Error(`GetNextTransbyDate ${tipo} ${s}..${e}: ${r.rc}`);
    await guardar(r.xml);
    cookie = r.cookie || cookie; more = r.more;
    if (!r.xml && more) break; // protección contra bucle sin datos
  }
  // GUIDs repetidos entre páginas: el manifest los deja una vez (la última página manda).
  const uniq = new Map(); for (const d of manifest) uniq.set(d.g || `${d.r}:${d.n}:${uniq.size}`, d);
  const docs = [...uniq.values()];
  await __maPut(pref + 'manifest.json', Buffer.from(JSON.stringify({ oficina: of, tipo, desde: s, hasta: e, docs: docs.length, paginas: pag, bytes_xml: bytes, copiado: new Date().toISOString(), lista: docs })), 'application/json');
  return { docs: docs.length, paginas: pag, bytes };
}

// ---------- una oficina ----------
async function __maOficina(of, deadline, soloTipo) {
  const cfg = __MA.oficinas[of];
  const estado = await __maEstado(of);
  const hoy = __maIso(new Date());
  const tope = __MA.hasta < hoy ? __MA.hasta : hoy;
  const res = { oficina: of, ventanas: 0, docs: 0, errores: [] };
  let denegados = 0;
  const cli = new __MaCliente(cfg.url, process.env[cfg.u], process.env[cfg.p]);
  if (!cli.user || !cli.pass) { res.errores.push(`faltan ${cfg.u}/${cfg.p}`); return res; }
  try {
    await cli.start();
    // Entidades: una vez al inicio y otra vez desde el 31-dic.
    if (!soloTipo && (!estado.entidades || (hoy >= __MA.hasta && estado.entidades.fecha < __MA.hasta))) {
      try {
        const t = await cli.call('GetEntities', `<s0:GetEntities>${__maXi('access_key', cli.ak)}${__maXi('flags', '0')}${__maXs('start_with', '')}</s0:GetEntities>`, 280000);
        const m = t.match(/<(?:\w+:)?entity_list_xml[^>]*>([\s\S]*?)<\/(?:\w+:)?entity_list_xml>/);
        const xml = m ? __maDec(m[1]) : '';
        const n = __maDocs(xml).length;
        if (n > 0) {
          await __maPut(`${of}/_entidades/${hoy}.xml.gz`, __gzipMA(Buffer.from(xml, 'utf8')), 'application/gzip');
          estado.entidades = { fecha: hoy, entidades: n, bytes: xml.length };
        } else res.errores.push('GetEntities sin entidades: ' + t.slice(0, 160));
      } catch (e) { res.errores.push('entidades: ' + (e.message || e)); }
      await __maGuardarEstado(of, estado);
    }
    for (const tipo of cfg.tipos) {
      if (soloTipo && tipo !== soloTipo) continue;
      const st = estado.tipos[tipo];
      while (st.next <= tope && Date.now() < deadline) {
        const s = st.next;
        const vacioViejo = st.ultimo_vacio && s < '2019-01-01';
        let e = __maFinVentana(s, vacioViejo ? 12 : 1);
        // Ventana que falla seguido: se achica (7 días, luego 1 día) para no trabar el tipo.
        if ((st.errores || 0) >= 6) e = s;
        else if ((st.errores || 0) >= 3) { const e7 = __maAddDays(s, 6); if (e7 < e) e = e7; }
        if (e > tope) e = tope;
        try {
          const r = await __maVentana(cli, of, tipo, s, e, deadline);
          st.docs += r.docs; st.paginas += r.paginas; st.bytes += r.bytes; st.ventanas++;
          st.next = __maAddDays(e, 1); st.error = null; st.errores = 0; st.ultimo_ok = new Date().toISOString();
          st.ultimo_vacio = r.docs === 0;
          res.ventanas++; res.docs += r.docs;
        } catch (err) {
          st.error = `${s}..${e}: ${String(err.message || err).slice(0, 300)}`; st.errores = (st.errores || 0) + 1;
          res.errores.push(`${tipo} ${st.error}`);
          await __maGuardarEstado(of, estado);
          // access_denied a mitad de ventana = otro proceso abrió sesión con el mismo usuario y tumbó la nuestra.
          // Sesión nueva y se reintenta la misma ventana (hasta 4 veces por corrida).
          if (err instanceof __MaDenied) {
            if (++denegados > 4) throw err;
            await cli.end(); await new Promise((r) => setTimeout(r, 15000)); await cli.start();
            continue;
          }
          // Sesión nueva tras un error (timeouts dejan la sesión rara); sigue con el próximo tipo.
          await cli.end(); await cli.start();
          break;
        }
        await __maGuardarEstado(of, estado);
      }
      if (Date.now() >= deadline) break;
    }
  } catch (e) {
    res.errores.push(String(e.message || e).slice(0, 300));
  } finally {
    await cli.end();
  }
  return res;
}

// ---------- horario ----------
let __maDiaCache = { t: 0, ofs: ['PE'] };
async function __maDia() {
  // Oficinas que también copian de día (17-dic, Andrés: "probemos con Peru hoy"). Se cambia con la acción POST dia.
  if (Date.now() - __maDiaCache.t < 120000) return __maDiaCache.ofs;
  try {
    const b = __maCont().getBlockBlobClient('_estado/dia.json');
    const ofs = (await b.exists()) ? (JSON.parse((await b.downloadToBuffer()).toString('utf8')).oficinas || []) : ['PE'];
    __maDiaCache = { t: Date.now(), ofs: ofs.filter((o) => ['US', 'EC', 'PA', 'PE'].includes(o)) };
  } catch (e) { __maDiaCache = { t: Date.now(), ofs: [] }; }
  return __maDiaCache.ofs;
}
function __maOficinasAhora(d = new Date(), dia = []) {
  const h = d.getUTCHours(), mi = d.getUTCMinutes();
  // Noche NY: 18:00-07:59 (EST = UTC-5) -> 23:00-12:59 UTC. De día solo las oficinas de _estado/dia.json.
  // 18-dic (Andrés: "el fin de semana trabaja 24 horas... desde las 6 p.m. hasta el lunes 8 a.m."): sábado y domingo UTC = noche todo el día.
  const finde = [0, 6].includes(d.getUTCDay());
  const usHueco = (mi < 31 || mi >= 56) && ![5, 6, 7, 8].includes(h);
  const finUSde = (fin) => (mi < 31 ? Math.min(fin, Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, 31, 0)) : fin);
  // 18-dic (Andrés): el lunes se para a las 7:00 a.m. NY (12:00 UTC).
  const lunes7 = d.getUTCDay() === 1 && h === 12;
  if (lunes7 || (!finde && !(h >= 23 || h <= 12))) {
    // De día USA solo si está en dia.json, y con el mismo hueco de QBO.
    const fin = d.getTime() + 9 * 60000;
    const ofsD = dia.filter((o) => o !== 'US' || usHueco);
    return { oficinas: ofsD, fin, finUS: ofsD.includes('US') ? finUSde(fin) : d.getTime(), dia: true };
  }
  const ofs = ['EC', 'PA', 'PE'];
  let fin = d.getTime() + 9 * 60000;
  if (h === 12 && !finde) fin = Math.min(fin, Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12, 55, 0));
  let finUS = fin;
  // 17-dic (Andrés: "darle más en las noches"): USA usa :00-:31 y :56-:59 (QBO usa Magaya USA :35-:55); fuera solo 05-08 UTC (502 nocturno de Magaya USA).
  if (usHueco) { ofs.unshift('US'); finUS = finUSde(fin); }
  return { oficinas: ofs, fin, finUS };
}

async function __maCiclo() {
  if (process.env.MAGAYA_ARCHIVO_OFF === '1') return { pausado: true };
  const { oficinas, fin, finUS } = __maOficinasAhora(new Date(), await __maDia());
  if (!oficinas.length) return { fuera_de_horario: true };
  await __maAsegurar();
  const out = await Promise.all(oficinas.map((of) => __maOficina(of, of === 'US' ? finUS : fin).catch((e) => ({ oficina: of, errores: [String(e.message || e)] }))));
  console.log('[magaya-archivo]', JSON.stringify(out));
  return out;
}

const __maPausados = (process.env.TIMERS_PAUSADOS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
if (process.env.FN_TIMERS_OFF !== '1' && !__maPausados.includes('magaya-archivo--cada-10-min')) {
  __appMA.timer('magaya-archivo--cada-10-min', {
    schedule: '0 */10 * * * *',
    handler: async () => { await __maCiclo(); },
  });
}

__appMA.http('magaya-archivo', {
  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'api/magaya-archivo', // 19-dic: host.json routePrefix "" (portal tracking v12)
  handler: async (req) => {
    const k = process.env.FN_SYSTEM_KEY;
    if (!k || req.headers.get('x-gloval-system-key') !== k) return { status: 401, jsonBody: { error: 'No autorizado' } };
    try {
      await __maAsegurar();
      const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
      if (body.accion === 'prueba') {
        // Una ventana chica a pedido (para verificar sin esperar la noche). Máx. 31 días y 3 min.
        const of = String(body.oficina || ''), tipo = String(body.tipo || '');
        if (!__MA.oficinas[of] || !/^\d{4}-\d{2}-\d{2}$/.test(body.desde || '') || !/^\d{4}-\d{2}-\d{2}$/.test(body.hasta || '')) return { status: 400, jsonBody: { error: 'oficina, tipo, desde, hasta' } };
        if ((Date.parse(body.hasta) - Date.parse(body.desde)) / 864e5 > 31) return { status: 400, jsonBody: { error: 'máximo 31 días' } };
        const cfg = __MA.oficinas[of];
        const cli = new __MaCliente(cfg.url, process.env[cfg.u], process.env[cfg.p]);
        await cli.start();
        try {
          const r = await __maVentana(cli, of, tipo, body.desde, body.hasta, Date.now() + 60000);
          return { jsonBody: { ok: true, ...r, carpeta: `${of}/${tipo}/${body.desde.slice(0, 4)}/${body.desde}_${body.hasta}/` } };
        } finally { await cli.end(); }
      }
      if (body.accion === 'listar') {
        // Lista nombres del contenedor (máx. 500) bajo un prefijo.
        const c = __maCont(), out = [];
        for await (const it of c.listBlobsFlat({ prefix: String(body.prefijo || '') })) { out.push({ n: it.name, b: it.properties.contentLength }); if (out.length >= 500) break; }
        return { jsonBody: { prefijo: body.prefijo || '', blobs: out } };
      }
      if (body.accion === 'adjuntos') {
        // Copia los adjuntos de los documentos de UNA página del archivo (SH por ahora) a <OF>/_adjuntos/<TIPO>/<GUID>/.
        // Idempotente y reanudable: salta GUID con index.json. Corta a los ~200 s y devuelve pendiente=true (volver a llamar).
        const ruta = String(body.ruta || '');
        const m = ruta.match(/^(US|EC|PA|PE)\/([A-Z]{2})\/\d{4}\/[\d-]+_[\d-]+\/p\d{4}\.xml\.gz$/);
        if (!m) return { status: 400, jsonBody: { error: 'ruta inválida' } };
        const of = m[1], tipo = m[2], cfg = __MA.oficinas[of];
        const limite = Date.now() + Math.min(Number(body.segundos) || 200, 220) * 1000;
        const bb = __maCont().getBlockBlobClient(ruta);
        if (!(await bb.exists())) return { status: 404, jsonBody: { error: 'no existe' } };
        const xml = __gunzipMA(await bb.downloadToBuffer()).toString('utf8');
        // Todos los documentos de la página, también los anidados (houses dentro de masters): GUID + Number propio.
        const docs = new Map();
        const reD = new RegExp('<(\\w+) GUID="([^"]+)" Type="' + tipo + '"><CreatedOn>[^<]*</CreatedOn><Number>([^<]*)</Number>', 'g');
        let dm; while ((dm = reD.exec(xml)) !== null) if (!docs.has(dm[2])) docs.set(dm[2], __maDec(dm[3]));
        const res = { ok: true, ruta, docs: docs.size, ya: 0, con_adjuntos: 0, sin_adjuntos: 0, archivos: 0, bytes: 0, fallidos: 0, g1: 0, g1_sin_embarque: 0, g1_error: null, errores: [], pendiente: false };
        const cli = new __MaCliente(cfg.url, process.env[cfg.u], process.env[cfg.p]);
        await cli.start();
        let denegados = 0;
        try {
          for (const [guid, numero] of docs) {
            if (Date.now() > limite) { res.pendiente = true; break; }
            const base = `${of}/_adjuntos/${tipo}/${guid}/`;
            const idx = __maCont().getBlockBlobClient(base + 'index.json');
            if (!body.forzar && (await idx.exists())) {
              // Índice viejo con fallas (antes del arreglo de GetAttachment): se rehace. Si está bien, solo falta enlazar a Gloval One.
              const ij = JSON.parse((await idx.downloadToBuffer()).toString('utf8'));
              if (!(ij.adjuntos || []).some((a) => a.error)) {
                res.ya++;
                if (!ij.g1 && (ij.adjuntos || []).length) { await __maAdjG1(of, guid, ij, res); await __maPut(base + 'index.json', Buffer.from(JSON.stringify(ij)), 'application/json'); }
                continue;
              }
            }
            try {
              const tl = await cli.call('GetAllAttachments', `<s0:GetAllAttachments>${__maXi('access_key', cli.ak)}${__maXi('flags', '0')}${__maXs('type', tipo)}${__maXs('number', numero)}</s0:GetAllAttachments>`, 60000);
              const lx = __maDec((tl.match(/<(?:\w+:)?attach_list_xml[^>]*>([\s\S]*?)<\/(?:\w+:)?attach_list_xml>/) || [])[1] || '');
              const lista = [];
              const reA = /<Attachment\b([^>]*)(?:\/>|>([\s\S]*?)<\/Attachment>)/g; let am;
              while ((am = reA.exec(lx)) !== null) {
                const at = am[1] || '', bl = am[2] || '';
                const val = (t) => ((bl.match(new RegExp('<' + t + '>([^<]*)</' + t + '>')) || [])[1] || '');
                const id = (at.match(/Identifier="([^"]+)"/) || [])[1] || (at.match(/\bId="([^"]+)"/) || [])[1] || val('Identifier') || val('Id');
                const nombre = (at.match(/Name="([^"]+)"/) || [])[1] || val('Name') || val('FileName') || ('adjunto-' + id);
                if (id) lista.push({ id, nombre: __maDec(nombre), ext: val('Extension'), creado: val('CreatedOn'), owner: val('OwnerGUID') });
              }
              const out = [];
              for (const a of lista) {
                if (Date.now() > limite) { res.pendiente = true; break; }
                try {
                  // Sin access_key (EC/PA/US). Si no trae datos (Perú), se reintenta con access_key y luego con el número.
                  const pedir = async (cuerpo) => {
                    const t1 = await cli.call('GetAttachment', `<s0:GetAttachment>${cuerpo}</s0:GetAttachment>`, 120000);
                    const ax = __maDec((t1.match(/<(?:\w+:)?attach_xml[^>]*>([\s\S]*?)<\/(?:\w+:)?attach_xml>/) || [])[1] || t1);
                    const dd = (ax.match(/<(?:\w+:)?Data(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?Data>/) || [])[1] || '';
                    return { b64: dd.replace(/&#x0*[dDaA];/g, '').replace(/[^A-Za-z0-9+/=]/g, ''), muestra: t1.slice(0, 300) };
                  };
                  // 17-dic: en Perú el adjunto cuelga de OwnerGUID (distinto del GUID del documento); con el GUID del documento Magaya devuelve attach_xml nil.
                  let r1 = await pedir(`${__maXs('app', tipo)}${__maXs('trans_uuid', a.owner || guid)}${__maXi('attach_id', a.id)}`);
                  if (r1.b64.length < 8) {
                    const r2 = await pedir(`${__maXi('access_key', cli.ak)}${__maXs('app', tipo)}${__maXs('trans_uuid', guid)}${__maXi('attach_id', a.id)}`);
                    if (r2.b64.length >= 8) r1 = r2;
                    else if (!res.muestra_sin_datos) res.muestra_sin_datos = r1.muestra + ' || ' + r2.muestra;
                  }
                  const b64 = r1.b64;
                  if (b64.length < 8) { res.fallidos++; out.push({ ...a, error: 'sin datos' }); continue; }
                  const buf = Buffer.from(b64, 'base64');
                  const pdf = buf[0] === 0x25 && buf[1] === 0x50, jpg = buf[0] === 0xff && buf[1] === 0xd8, png = buf[0] === 0x89 && buf[1] === 0x50;
                  const mime = pdf ? 'application/pdf' : jpg ? 'image/jpeg' : png ? 'image/png' : 'application/octet-stream';
                  let nom = a.nombre.replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 120);
                  if (a.ext && !nom.toLowerCase().endsWith('.' + a.ext.toLowerCase().replace(/^\./, ''))) nom += '.' + a.ext.replace(/^\./, '');
                  const rb = `${base}${a.id}__${nom}`;
                  await __maPut(rb, buf, mime);
                  out.push({ id: a.id, nombre: a.nombre, ruta: rb, bytes: buf.length, mime, creado: a.creado });
                  res.archivos++; res.bytes += buf.length;
                } catch (e) {
                  if (e instanceof __MaDenied) throw e;
                  res.fallidos++; out.push({ ...a, error: String(e.message || e).slice(0, 200) });
                }
              }
              if (res.pendiente) break;
              if (lista.length) res.con_adjuntos++; else res.sin_adjuntos++;
              const ij = { oficina: of, tipo, guid, numero, copiado: new Date().toISOString(), adjuntos: out };
              if (out.length && !out.some((a) => a.error)) await __maAdjG1(of, guid, ij, res);
              await __maPut(base + 'index.json', Buffer.from(JSON.stringify(ij)), 'application/json');
            } catch (e) {
              if (e instanceof __MaDenied && ++denegados <= 4) {
                await cli.end(); await new Promise((r) => setTimeout(r, 10000)); await cli.start();
                continue;
              }
              res.errores.push(`${numero}: ${String(e.message || e).slice(0, 200)}`);
              if (res.errores.length >= 5) { res.pendiente = true; break; }
            }
          }
        } finally { await cli.end(); }
        return { jsonBody: res };
      }
      if (body.accion === 'leer') {
        // Devuelve un blob (descomprimido si es .gz), recortado a 'max' caracteres (por defecto 1 MB).
        const b = __maCont().getBlockBlobClient(String(body.ruta || ''));
        if (!(await b.exists())) return { status: 404, jsonBody: { error: 'no existe' } };
        let buf = await b.downloadToBuffer();
        if (String(body.ruta).endsWith('.gz')) buf = __gunzipMA(buf);
        const txt = buf.toString('utf8'), max = Math.min(Number(body.max) || 1e6, 5e6);
        return { jsonBody: { ruta: body.ruta, largo: txt.length, texto: txt.slice(0, max) } };
      }
      if (body.accion === 'cargar' || body.accion === 'cargar_pk') {
        // Carga UNA página del archivo en Gloval One con el proc del tipo (idempotentes, upsert por oficina+GUID).
        const PROCS = { PK: 'dbo.job_pickup_importar_magaya_xml', SH: 'dbo.job_emb_importar_magaya_xml', IN: 'dbo.job_emb_cargos_importar_magaya_xml', BI: 'dbo.job_emb_cargos_importar_magaya_xml', CR: 'dbo.job_cr_items_importar_magaya_xml', WH: 'dbo.job_wr_archivo_importar_magaya_xml' }; // WH (25-dic): histórico aparte, sin triggers, solo GUID que faltan en magaya_warehouse_receipts
        const OFI = { CR: { US: 'USA' } }; // el proc de CR usa 'USA'
        const ruta = String(body.ruta || '');
        const m = ruta.match(/^(US|EC|PA|PE)\/([A-Z]{2})\/\d{4}\/[\d-]+_[\d-]+\/p\d{4}\.xml\.gz$/);
        if (!m || !PROCS[m[2]] || (body.accion === 'cargar_pk' && m[2] !== 'PK')) return { status: 400, jsonBody: { error: 'ruta inválida o tipo sin cargador', tipos: Object.keys(PROCS) } };
        const b = __maCont().getBlockBlobClient(ruta);
        if (!(await b.exists())) return { status: 404, jsonBody: { error: 'no existe' } };
        let xml = __gunzipMA(await b.downloadToBuffer()).toString('utf8');
        // Partes (24-dic): una página muy pesada pasa el límite de 230 s; con partes=N y parte=i (0..N-1) se carga solo
        // el i-ésimo tramo de documentos de primer nivel, con la misma raíz. Sin partes, igual que antes.
        const partes = Math.max(1, Math.min(50, Number(body.partes) || 1)), parte = Number(body.parte) || 0;
        let docsTot = null;
        if (partes > 1) {
          const re = /<(\/?)([A-Za-z_][\w.:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
          let d = 0, st = -1, m, iniRaiz = -1, finRaiz = -1; const docs = [];
          while ((m = re.exec(xml))) {
            if (m[0].startsWith('<?') || m[0].startsWith('<!')) continue;
            if (m[1] === '/') { if (d === 2 && st >= 0) { docs.push(xml.slice(st, m.index + m[0].length)); st = -1; } if (d === 1) finRaiz = m.index; d--; }
            else if (m[4] !== '/') { d++; if (d === 1) iniRaiz = m.index + m[0].length; if (d === 2) st = m.index; }
            else if (d === 1) docs.push(m[0]);
          }
          if (iniRaiz < 0 || finRaiz < 0) return { status: 422, jsonBody: { error: 'no se pudo partir el XML' } };
          docsTot = docs.length;
          const tam = Math.ceil(docs.length / partes);
          xml = xml.slice(0, iniRaiz) + docs.slice(parte * tam, (parte + 1) * tam).join('') + xml.slice(finRaiz);
        }
        const pool = await __poolSisMA();
        const r = await pool.request()
          .input('p_xml', __mssqlMA.NVarChar(__mssqlMA.MAX), xml)
          .input('p_oficina', __mssqlMA.NVarChar(10), (OFI[m[2]] || {})[m[1]] || m[1])
          .execute(PROCS[m[2]]);
        return { jsonBody: { ok: true, ruta, proc: PROCS[m[2]], largo: xml.length, partes, parte, docs: docsTot, resultado: (r.recordset || [])[0] || null } };
      }
      if (body.accion === 'esquema') {
        // Solo lectura: columnas de tablas (nombres simples) para armar el cotejo.
        const tablas = (Array.isArray(body.tablas) ? body.tablas : []).map(String).filter((t) => /^[a-z_][a-z0-9_]{1,80}$/i.test(t)).slice(0, 20);
        const pool = await __poolSisMA();
        const r = await pool.request().input('p', __mssqlMA.NVarChar(__mssqlMA.MAX), JSON.stringify(tablas))
          .query("SELECT t.name AS tabla, c.name AS columna, ty.name AS tipo FROM sys.tables t JOIN sys.columns c ON c.object_id = t.object_id JOIN sys.types ty ON ty.user_type_id = c.user_type_id WHERE t.name COLLATE DATABASE_DEFAULT IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@p)) ORDER BY t.name, c.column_id");
        const out = {}; for (const f of r.recordset || []) (out[f.tabla] = out[f.tabla] || []).push(f.columna + ':' + f.tipo);
        return { jsonBody: { ok: true, tablas: out } };
      }
      if (body.accion === 'cotejo') {
        // 25-dic (Andrés: "revisa que todo lo de Magaya esté cargado en Gloval 1"): GUIDs de los manifest del archivo
        // (<OF>/<TIPO>/<prefijo>) contra la tabla de Gloval One del tipo. Solo lectura. Devuelve conteos y los que faltan.
        const of = String(body.oficina || ''), tipo = String(body.tipo || ''), sub = String(body.prefijo || '');
        const OF3 = { US: 'USA', EC: 'ECU', PA: 'PAN', PE: 'PER' };
        const CHK = {
          SH: "EXISTS (SELECT 1 FROM dbo.emb_houses h WHERE h.magaya_oficina = @of AND h.magaya_guid = j.g) OR EXISTS (SELECT 1 FROM dbo.emb_carpetas c WHERE c.magaya_oficina = @of AND c.magaya_guid = j.g)",
          PK: "EXISTS (SELECT 1 FROM dbo.pickups k WHERE k.oficina = @of3 AND k.magaya_guid = j.g)",
          CR: "EXISTS (SELECT 1 FROM dbo.magaya_cr_archivo k WHERE k.cr_guid = j.g)",
          IN: "EXISTS (SELECT 1 FROM dbo.emb_cargos k WHERE k.magaya_doc_guid = j.g)",
          BI: "EXISTS (SELECT 1 FROM dbo.emb_cargos k WHERE k.magaya_doc_guid = j.g)",
        };
        if (body.condicion && /^[\w\s.=@()'<>,%:-]+$/.test(String(body.condicion)) && !/;|--|\b(insert|update|delete|drop|alter|exec|create|grant|truncate|merge)\b/i.test(String(body.condicion))) CHK[tipo] = String(body.condicion);
        if (!__MA.oficinas[of] || !CHK[tipo]) return { status: 400, jsonBody: { error: 'oficina y tipo (SH, PK, CR, IN, BI; otro con condicion)', tipos: Object.keys(CHK) } };
        const c = __maCont(), docs = new Map(); let manifests = 0;
        const t0 = Date.now();
        for await (const it of c.listBlobsFlat({ prefix: `${of}/${tipo}/${sub}` })) {
          if (!it.name.endsWith('/manifest.json')) continue;
          const mj = await __maGetJson(it.name); manifests++;
          const carpeta = it.name.slice(0, -'manifest.json'.length);
          for (const d of (mj && mj.lista) || []) if (d.g) docs.set(d.g, { g: d.g, n: d.n, c: d.c, p: carpeta + d.p });
          if (Date.now() - t0 > 150000) return { status: 413, jsonBody: { error: 'demasiado grande: usar un prefijo más chico (año o año/año-mes)', manifests } };
        }
        const lista = [...docs.values()], faltan = [];
        const pool = await __poolSisMA();
        for (let i = 0; i < lista.length; i += 4000) {
          const trozo = lista.slice(i, i + 4000).map((d) => d.g);
          const r = await pool.request().input('p', __mssqlMA.NVarChar(__mssqlMA.MAX), JSON.stringify(trozo))
            .input('of', __mssqlMA.NVarChar(10), of).input('of3', __mssqlMA.NVarChar(10), OF3[of])
            .query(`SELECT j.g FROM OPENJSON(@p) WITH (g NVARCHAR(80) '$') j WHERE NOT (${CHK[tipo].replace(/= j\.g\b/g, '= j.g COLLATE DATABASE_DEFAULT').replace(/= @of3\b/g, '= @of3 COLLATE DATABASE_DEFAULT').replace(/= @of\b/g, '= @of COLLATE DATABASE_DEFAULT')})`);
          for (const f of r.recordset || []) faltan.push(docs.get(f.g));
        }
        const porAnio = {}; for (const d of lista) { const y = (d.p.split('/')[2]) || '?'; (porAnio[y] = porAnio[y] || { archivo: 0, faltan: 0 }).archivo++; }
        for (const d of faltan) porAnio[d.p.split('/')[2] || '?'].faltan++;
        const paginas = [...new Set(faltan.map((d) => d.p))];
        const max = Math.min(Number(body.max) || 100, 1000);
        return { jsonBody: { ok: true, oficina: of, tipo, prefijo: sub, manifests, archivo: lista.length, faltan: faltan.length, por_anio: porAnio, paginas_con_faltantes: paginas.length, paginas: paginas.slice(0, 300), muestra: faltan.slice(0, max) } };
      }
      if (body.accion === 'transaccion') {
        // Pide documentos sueltos por número (GetTransaction) para ver si existen; guarda el XML crudo en <OF>/<TIPO>/_sueltos/<numero>.xml.gz.
        const of = String(body.oficina || ''), tipo = String(body.tipo || '');
        const nums = (Array.isArray(body.numeros) ? body.numeros : []).map(String).slice(0, 60);
        if (!__MA.oficinas[of] || !/^[A-Z]{2}$/.test(tipo) || !nums.length) return { status: 400, jsonBody: { error: 'oficina, tipo, numeros[]' } };
        const cfg = __MA.oficinas[of];
        const cli = new __MaCliente(cfg.url, process.env[cfg.u], process.env[cfg.p]);
        await cli.start();
        const res = [];
        try {
          for (const n of nums) {
            try {
              const t = await cli.call('GetTransaction', `<s0:GetTransaction>${__maXi('access_key', cli.ak)}${__maXs('type', tipo)}${__maXi('flags', '0')}${__maXs('number', n)}</s0:GetTransaction>`, 60000);
              const rc = ((t.match(/<(?:\w+:)?return[^>]*>([^<]*)</) || [])[1] || '').trim();
              const m = t.match(/<(?:\w+:)?trans_xml[^>]*>([\s\S]*?)<\/(?:\w+:)?trans_xml>/);
              const xml = m ? __maDec(m[1]) : '';
              const d = { numero: n, rc, largo: xml.length };
              if (xml) {
                d.guid = (xml.match(/GUID="([^"]+)"/) || [])[1] || null;
                d.creado = (xml.match(/<CreatedOn>([^<]*)</) || [])[1] || null;
                d.estado = (xml.match(/<Status>([^<]*)</) || [])[1] || null;
                d.ruta = `${of}/${tipo}/_sueltos/${n}.xml.gz`;
                await __maPut(d.ruta, __gzipMA(Buffer.from(xml, 'utf8')), 'application/gzip');
              }
              res.push(d);
            } catch (e) { res.push({ numero: n, error: String(e.message || e).slice(0, 160) }); }
          }
        } finally { await cli.end(); }
        return { jsonBody: { ok: true, oficina: of, tipo, resultados: res } };
      }
      if (body.accion === 'diag_adjunto') {
        // Diagnóstico de adjuntos (Perú no entrega Data): respuestas crudas de variantes + parte del WSDL.
        const of = String(body.oficina || ''), tipo = String(body.tipo || 'SH'), numero = String(body.numero || ''), guid = String(body.guid || ''), id = String(body.id || '');
        if (!__MA.oficinas[of] || !numero || !guid) return { status: 400, jsonBody: { error: 'oficina, numero, guid[, id]' } };
        const cfg = __MA.oficinas[of];
        const out = {};
        try {
          const w = await fetch(cfg.url.replace(/\/?$/, '') + '?wsdl', { signal: AbortSignal.timeout(30000) }).then((r) => r.text());
          out.wsdl_largo = w.length;
          out.wsdl_attach = (w.match(/<(?:\w+:)?message[^>]*name="GetAttachment[\s\S]*?<\/(?:\w+:)?message>/g) || []).join('\n').slice(0, 3000);
          out.wsdl_allattach = (w.match(/<(?:\w+:)?message[^>]*name="GetAllAttachments[\s\S]*?<\/(?:\w+:)?message>/g) || []).join('\n').slice(0, 2000);
        } catch (e) { out.wsdl_error = String(e.message || e).slice(0, 200); }
        const cli = new __MaCliente(cfg.url, process.env[cfg.u], process.env[cfg.p]);
        await cli.start();
        try {
          const prueba = async (nombre, accion, cuerpo) => {
            try { const t = await cli.call(accion, `<s0:${accion}>${cuerpo}</s0:${accion}>`, 120000); out[nombre] = { largo: t.length, inicio: t.slice(0, 1500), fin: t.length > 1500 ? t.slice(-500) : '' }; }
            catch (e) { out[nombre] = { error: String(e.message || e).slice(0, 500) }; }
          };
          for (const fl of ['0', '1', '2']) await prueba('all_flags_' + fl, 'GetAllAttachments', `${__maXi('access_key', cli.ak)}${__maXi('flags', fl)}${__maXs('type', tipo)}${__maXs('number', numero)}`);
          if (id) {
            await prueba('get_sin_ak', 'GetAttachment', `${__maXs('app', tipo)}${__maXs('trans_uuid', guid)}${__maXi('attach_id', id)}`);
            await prueba('get_con_ak', 'GetAttachment', `${__maXi('access_key', cli.ak)}${__maXs('app', tipo)}${__maXs('trans_uuid', guid)}${__maXi('attach_id', id)}`);
            await prueba('get_guid_llaves', 'GetAttachment', `${__maXs('app', tipo)}${__maXs('trans_uuid', '{' + guid + '}')}${__maXi('attach_id', id)}`);
          }
        } finally { await cli.end(); }
        return { jsonBody: out };
      }
      if (body.accion === 'dia') {
        // Oficinas que copian también de día: {oficinas:["PE"]}; [] lo apaga.
        const ofs = (Array.isArray(body.oficinas) ? body.oficinas : []).map(String).filter((o) => ['US', 'EC', 'PA', 'PE'].includes(o));
        await __maPut('_estado/dia.json', Buffer.from(JSON.stringify({ oficinas: ofs, cambiado: new Date().toISOString() })), 'application/json');
        __maDiaCache = { t: Date.now(), ofs };
        return { jsonBody: { ok: true, oficinas: ofs } };
      }
      if (body.accion === 'mover') {
        // Reposiciona el cursor de un tipo (p. ej. barrido final de los últimos meses tras el 31-dic).
        const of = String(body.oficina || ''), tipo = String(body.tipo || '');
        if (!__MA.oficinas[of] || !/^\d{4}-\d{2}-\d{2}$/.test(body.desde || '')) return { status: 400, jsonBody: { error: 'oficina, tipo, desde' } };
        const e = await __maEstado(of);
        if (!e.tipos[tipo]) return { status: 400, jsonBody: { error: 'tipo no copiado en esa oficina' } };
        e.tipos[tipo].next = body.desde; e.tipos[tipo].error = null; e.tipos[tipo].errores = 0;
        await __maGuardarEstado(of, e);
        return { jsonBody: { ok: true, estado: e.tipos[tipo] } };
      }
      const est = {};
      for (const of of Object.keys(__MA.oficinas)) est[of] = await __maEstado(of);
      return { jsonBody: { contenedor: __MA.container, desde: __MA.desde, hasta: __MA.hasta, horario: __maOficinasAhora(new Date(), await __maDia()), estado: est } };
    } catch (e) {
      return { status: 500, jsonBody: { error: String(e.message || e).slice(0, 500) } };
    }
  },
});
// ===== fin MAGAYA-ARCHIVO =====
