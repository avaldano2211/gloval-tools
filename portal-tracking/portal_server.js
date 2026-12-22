// ===== GLOVAL TRACKING (portal de clientes) — 18-dic-2026 =====
// Se AGREGA al final de dist/index.js del zip VIVO. Autocontenido: usa del paquete solo
// app, makeContext, getFile, sendMail, pdfReplica (verificar que existan con esos nombres).
// Tablas: azure/sql/340_portal_tracking.sql (el código también las crea si faltan).
// Rutas: GET /api/portal (página), POST /api/portal/api/{accion}, GET /api/portal/archivo.
// Acceso: clientes = correos con rol TO en dbo.client_notify_contacts (los mismos que reciben el aviso de bodega);
// personal Gloval = dbo.users activos (pueden ver como cualquier cliente). Login con código de 6 dígitos al correo.
// Timer portal-prealertas--cada-10-min (pausable con TIMERS_PAUSADOS=portal-prealertas).
import { createHash as __gtHash, createHmac as __gtHmac, randomBytes as __gtRand, randomInt as __gtRandInt, timingSafeEqual as __gtTse } from "node:crypto";

var __gtHTML = Buffer.from("__HTML_B64__", "base64").toString("utf8");
var __gtLOGO = Buffer.from("__LOGO_B64__", "base64");
var __gtDIAS = 120;
var __gtINTERNO = /@(glovalusa|glovalecuador|glovalgroup|glovalperu|glovalpanama|glovalshipping)\.com$/i;
var __gtEMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
var __gtSha = (s) => __gtHash("sha256").update(String(s)).digest("hex");
var __gtCtx = () => makeContext(null, true);
async function __gtQ(text, params = {}) {
  const ctx = __gtCtx();
  const r = (await ctx.pool()).request();
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined) r.input(k, ctx.sql.NVarChar(ctx.sql.MAX), null);
    else if (typeof v === "number") r.input(k, ctx.sql.Int, Math.trunc(v));
    else if (typeof v === "boolean") r.input(k, ctx.sql.Bit, v);
    else r.input(k, ctx.sql.NVarChar(ctx.sql.MAX), String(v));
  }
  const res = await r.query(text);
  return res.recordset ?? [];
}
var __gtListo = null;
function __gtTablas() {
  if (!__gtListo) __gtListo = __gtQ(`
IF OBJECT_ID(N'dbo.portal_codigos') IS NULL CREATE TABLE dbo.portal_codigos (id BIGINT IDENTITY PRIMARY KEY, email NVARCHAR(320) NOT NULL, code_hash CHAR(64) NOT NULL, expira DATETIMEOFFSET NOT NULL, intentos INT NOT NULL DEFAULT 0, usado BIT NOT NULL DEFAULT 0, creado DATETIMEOFFSET NOT NULL DEFAULT SYSDATETIMEOFFSET());
IF OBJECT_ID(N'dbo.portal_sesiones') IS NULL CREATE TABLE dbo.portal_sesiones (token_hash CHAR(64) NOT NULL PRIMARY KEY, email NVARCHAR(320) NOT NULL, staff BIT NOT NULL DEFAULT 0, expira DATETIMEOFFSET NOT NULL, creado DATETIMEOFFSET NOT NULL DEFAULT SYSDATETIMEOFFSET(), ultimo_uso DATETIMEOFFSET NULL);
IF OBJECT_ID(N'dbo.portal_vigilar') IS NULL CREATE TABLE dbo.portal_vigilar (id BIGINT IDENTITY PRIMARY KEY, email NVARCHAR(320) NOT NULL, client_id UNIQUEIDENTIFIER NULL, tracking NVARCHAR(80) NOT NULL, tracking_norm NVARCHAR(80) NOT NULL, creado DATETIMEOFFSET NOT NULL DEFAULT SYSDATETIMEOFFSET(), wr_number NVARCHAR(40) NULL, avisado_at DATETIMEOFFSET NULL, borrado BIT NOT NULL DEFAULT 0);
IF OBJECT_ID(N'dbo.portal_ingresos') IS NULL CREATE TABLE dbo.portal_ingresos (id BIGINT IDENTITY PRIMARY KEY, email NVARCHAR(320) NOT NULL, client_id UNIQUEIDENTIFIER NULL, accion NVARCHAR(40) NOT NULL, detalle NVARCHAR(400) NULL, creado DATETIMEOFFSET NOT NULL DEFAULT SYSDATETIMEOFFSET());
SELECT 1 AS ok;`).catch((e) => { __gtListo = null; throw e; });
  return __gtListo;
}
function __gtSecreto() {
  return __gtSha("gloval-tracking-v1|" + (process.env.AZURE_STORAGE_KEY ?? "") + "|" + (process.env.AZURE_SQL_SISTEMA_PASSWORD ?? ""));
}
var __gtFirma = (s) => __gtHmac("sha256", __gtSecreto()).update(s).digest("base64url");
function __gtIgual(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && __gtTse(x, y); }
var __gtLog = (email, cid, accion, det) => __gtQ("INSERT dbo.portal_ingresos (email, client_id, accion, detalle) VALUES (@e, TRY_CONVERT(uniqueidentifier, @c), @a, @d);", { e: email, c: cid ?? null, a: accion, d: det ? String(det).slice(0, 400) : null }).catch(() => {});

// ---- quién es ----
async function __gtEsStaff(email) {
  if (!__gtINTERNO.test(email)) return false;
  const r = await __gtQ("SELECT TOP (1) 1 AS ok FROM dbo.users WHERE LOWER(email) = @e AND (status IS NULL OR status = N'Active');", { e: email });
  return r.length > 0;
}
async function __gtContactosCliente(email) {
  return __gtQ(`SELECT DISTINCT CAST(c.client_id AS NVARCHAR(36)) AS client_id, c.consignee_hint
    FROM dbo.client_notify_contacts c WHERE LOWER(LTRIM(RTRIM(c.email))) = @e AND c.role = N'TO' AND c.consignee_hint IS NOT NULL;`, { e: email });
}
async function __gtPuedeEntrar(email) {
  if (await __gtEsStaff(email)) return true;
  if (__gtINTERNO.test(email)) return false;
  return (await __gtContactosCliente(email)).length > 0;
}
function __gtLimpiarHints(filas) {
  const s = new Set();
  for (const f of filas) {
    const h = String(f.consignee_hint ?? "").toUpperCase().split(" (")[0].trim();
    if (h.length >= 3) s.add(h);
  }
  return [...s];
}
async function __gtSesion(token) {
  if (!token || typeof token !== "string" || token.length < 30) return null;
  const r = await __gtQ(`UPDATE dbo.portal_sesiones SET ultimo_uso = SYSDATETIMEOFFSET()
     OUTPUT inserted.email, inserted.staff WHERE token_hash = @h AND expira > SYSDATETIMEOFFSET();`, { h: __gtSha(token) });
  return r[0] ? { email: String(r[0].email), staff: !!r[0].staff } : null;
}
// Alcance: qué cliente y qué textos de consignatario ve esta sesión.
async function __gtAlcance(ses, clientePedido) {
  if (ses.staff) {
    if (!clientePedido) return { staff: true, client_id: null, hints: [], nombre: null };
    // "Todos los clientes": pista vacía => LIKE '%%' coincide con todo consignee/shipper.
    if (clientePedido === "TODOS") return { staff: true, todos: true, client_id: null, hints: [""], nombre: "Todos los clientes" };
    const filas = await __gtQ(`SELECT CAST(c.client_id AS NVARCHAR(36)) AS client_id, c.consignee_hint, cl.company_name
      FROM dbo.client_notify_contacts c LEFT JOIN dbo.clients cl ON cl.id = c.client_id
      WHERE c.client_id = TRY_CONVERT(uniqueidentifier, @c) AND c.consignee_hint IS NOT NULL;`, { c: clientePedido });
    let hints = __gtLimpiarHints(filas), nombre = filas[0]?.company_name || filas[0]?.consignee_hint || null;
    if (!filas.length) { // cliente sin contactos de aviso (p. ej. exportador de Embarques): su nombre sirve de pista
      nombre = (await __gtQ("SELECT TOP (1) company_name FROM dbo.clients WHERE id = TRY_CONVERT(uniqueidentifier, @c);", { c: clientePedido }))[0]?.company_name ?? null;
      const base = String(nombre ?? "").toUpperCase().replace(/[.,]/g, " ").replace(/\b(S ?A ?C?|CIA|LTDA|LLC|INC|CORP|SAS|EIRL|SRL|S DE R L)\b/g, " ").replace(/\s+/g, " ").trim();
      hints = base.length >= 4 ? [base] : [];
    }
    return { staff: true, client_id: clientePedido, hints, nombre };
  }
  const filas = await __gtContactosCliente(ses.email);
  const ids = [...new Set(filas.map((f) => f.client_id).filter(Boolean))];
  let nombre = null;
  if (ids[0]) nombre = (await __gtQ("SELECT TOP (1) company_name FROM dbo.clients WHERE id = TRY_CONVERT(uniqueidentifier, @c);", { c: ids[0] }))[0]?.company_name ?? null;
  return { staff: false, client_id: ids[0] ?? null, hints: __gtLimpiarHints(filas), nombre: nombre || String(filas[0]?.consignee_hint ?? "").split(" (")[0] };
}
var __gtFILTRO = `EXISTS (SELECT 1 FROM OPENJSON(@hints) h WHERE UPPER(w.consignee) LIKE N'%' + REPLACE(REPLACE(REPLACE(h.value, N'[', N'[[]'), N'%', N'[%]'), N'_', N'[_]') + N'%')`;

// ---- acciones ----
// Cortes de la semana (consolidados ABIERTO marítimo y aéreo) + carga del cliente en cada uno, para que dé
// instrucciones de embarque desde el portal (Andrés 22-dic). Misma regla que la CS: registrarInstruccion
// (INSTRUIDO / NO_EMBARCA, solo sobre DISPONIBLE/AVISADO/INSTRUIDO/NO_EMBARCA) y nunca después del cierre de instrucciones.
async function __gtCortes(ses, b) {
  const al = await __gtAlcance(ses, b.cliente);
  const cortes = await __gtQ(`SELECT CAST(c.id AS NVARCHAR(36)) AS id, c.modo, c.anio, c.semana, c.servicio, c.origen, c.destino, c.transportista, c.motonave, c.viaje,
      CONVERT(NVARCHAR(30), c.etd, 127) AS etd, CONVERT(NVARCHAR(30), c.eta, 127) AS eta,
      CONVERT(NVARCHAR(30), c.cutoff_regular, 127) AS cutoff_regular, CONVERT(NVARCHAR(30), c.cutoff_hazmat, 127) AS cutoff_hazmat,
      CONVERT(NVARCHAR(30), c.cutoff_instrucciones, 127) AS cutoff_instrucciones, c.estado
     FROM dbo.consolidados c
     WHERE c.estado = N'ABIERTO' AND COALESCE(c.etd, c.cutoff_regular, c.cutoff_instrucciones) >= DATEADD(DAY, -2, SYSDATETIMEOFFSET())
     ORDER BY c.modo DESC, COALESCE(c.cutoff_instrucciones, c.cutoff_regular, c.etd);`, {});
  let lineas = [];
  if (al.hints.length && cortes.length) {
    lineas = await __gtQ(`SELECT CAST(l.id AS NVARCHAR(36)) AS id, CAST(l.consolidado_id AS NVARCHAR(36)) AS consolidado_id, l.wr_number, l.estado,
        l.piezas, CAST(l.peso_lb AS FLOAT) AS peso_lb, CAST(l.volumen_cft AS FLOAT) AS volumen_cft, l.hazmat, l.es_parcial, LEFT(l.instruccion_nota, 300) AS nota,
        CONVERT(NVARCHAR(30), l.instruido_at, 127) AS instruido_at, w.shipper, w.consignee
       FROM dbo.consolidado_lineas l
       JOIN dbo.consolidados c ON c.id = l.consolidado_id AND c.estado = N'ABIERTO'
       JOIN dbo.magaya_warehouse_receipts w ON w.wr_number = l.wr_number
       WHERE l.estado IN (N'DISPONIBLE', N'AVISADO', N'INSTRUIDO', N'NO_EMBARCA', N'APROBADO', N'EMBARCADO') AND ${al.todos ? "1 = 1" : __gtFILTRO}
       ORDER BY l.wr_number;`, { hints: JSON.stringify(al.hints) });
  }
  return { status: 200, body: { cortes, lineas } };
}
async function __gtInstruir(ses, b) {
  const al = await __gtAlcance(ses, b.cliente);
  const ids = (Array.isArray(b.ids) ? b.ids : []).map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 300);
  const estado = b.estado === "NO_EMBARCA" ? "NO_EMBARCA" : "INSTRUIDO";
  if (!ids.length || !al.hints.length) return { status: 400, body: { error: "Elige al menos un recibo." } };
  const nota = String(b.nota ?? "").replace(/[<>]/g, "").trim().slice(0, 240);
  const marca = `Portal ${ses.email}` + (nota ? `: ${nota}` : "");
  const r = await __gtQ(`SET NOCOUNT ON; DECLARE @o TABLE (id NVARCHAR(36));
      UPDATE l SET estado = @estado, instruido_at = SYSDATETIMEOFFSET(),
        instruccion_nota = LEFT(@marca, 400)
      OUTPUT CAST(inserted.id AS NVARCHAR(36)) INTO @o (id)
      FROM dbo.consolidado_lineas l
      JOIN dbo.consolidados c ON c.id = l.consolidado_id AND c.estado = N'ABIERTO'
      JOIN dbo.magaya_warehouse_receipts w ON w.wr_number = l.wr_number
      WHERE l.id IN (SELECT TRY_CONVERT(uniqueidentifier, value) FROM OPENJSON(@ids))
        AND l.estado IN (N'DISPONIBLE', N'AVISADO', N'INSTRUIDO', N'NO_EMBARCA')
        AND (c.cutoff_instrucciones IS NULL OR c.cutoff_instrucciones > SYSDATETIMEOFFSET())
        AND ${al.todos ? "1 = 1" : __gtFILTRO};
      SELECT id FROM @o;`, { ids: JSON.stringify(ids), estado, marca, hints: JSON.stringify(al.hints) });
  __gtLog(ses.email, al.client_id, "instruir", `${estado} ${r.length}/${ids.length}`);
  return { status: 200, body: { ok: true, actualizados: r.length, pedidos: ids.length } };
}
async function __gtCodigo(b) {
  const email = String(b.email ?? "").trim().toLowerCase();
  if (!__gtEMAIL.test(email) || email.length > 320) return { status: 400, body: { error: "Escribe un correo válido." } };
  const rec = await __gtQ("SELECT COUNT(*) AS n FROM dbo.portal_codigos WHERE email = @e AND creado > DATEADD(HOUR, -1, SYSDATETIMEOFFSET());", { e: email });
  if (Number(rec[0]?.n ?? 0) >= 5) return { status: 429, body: { error: "Pediste muchos códigos. Espera una hora e intenta otra vez." } };
  if (!(await __gtPuedeEntrar(email))) {
    await __gtLog(email, null, "codigo_rechazado", null);
    return { status: 200, body: { ok: true } }; // no revela si el correo existe
  }
  const code = String(__gtRandInt(0, 1e6)).padStart(6, "0");
  await __gtQ("INSERT dbo.portal_codigos (email, code_hash, expira) VALUES (@e, @h, DATEADD(MINUTE, 10, SYSDATETIMEOFFSET()));", { e: email, h: __gtSha(email + "|" + code) });
  const ctx = __gtCtx();
  const html = `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;color:#2B2D33"><div style="border-top:5px solid #235BA8;padding:24px 8px"><div style="font-size:20px;font-weight:700;color:#235BA8">Gloval Tracking</div><p>Tu código para entrar al portal es:</p><div style="font-size:34px;font-weight:700;letter-spacing:8px;color:#235BA8;margin:16px 0">${code}</div><p style="color:#5F6673;font-size:13px">Vence en 10 minutos. Si no lo pediste, ignora este correo.</p><p style="color:#5F6673;font-size:12px">Gloval Shipping · Miami · Guayaquil · Lima · Panamá</p></div></div>`;
  await sendMail(ctx.env, { from: ctx.env("MAIL_NOREPLY_FROM"), to: [email], subject: `Tu código de Gloval Tracking: ${code}`, html, saveToSentItems: false });
  await __gtLog(email, null, "codigo_enviado", null);
  return { status: 200, body: { ok: true } };
}
async function __gtEntrar(b) {
  const email = String(b.email ?? "").trim().toLowerCase();
  const code = String(b.codigo ?? "").replace(/\D/g, "");
  if (!__gtEMAIL.test(email) || code.length !== 6) return { status: 400, body: { error: "Revisa el correo y el código de 6 dígitos." } };
  const r = await __gtQ(`SELECT TOP (1) id, code_hash, intentos FROM dbo.portal_codigos
     WHERE email = @e AND usado = 0 AND expira > SYSDATETIMEOFFSET() ORDER BY id DESC;`, { e: email });
  const c = r[0];
  if (!c || Number(c.intentos) >= 5) return { status: 401, body: { error: "El código venció o ya se usó. Pide uno nuevo." } };
  if (!__gtIgual(c.code_hash, __gtSha(email + "|" + code))) {
    await __gtQ("UPDATE dbo.portal_codigos SET intentos = intentos + 1 WHERE id = @i;", { i: Number(c.id) });
    return { status: 401, body: { error: "Código incorrecto." } };
  }
  await __gtQ("UPDATE dbo.portal_codigos SET usado = 1 WHERE id = @i;", { i: Number(c.id) });
  const staff = await __gtEsStaff(email);
  if (!staff && !(await __gtPuedeEntrar(email))) return { status: 403, body: { error: "Este correo ya no tiene acceso." } };
  const token = __gtRand(32).toString("base64url");
  await __gtQ("INSERT dbo.portal_sesiones (token_hash, email, staff, expira) VALUES (@h, @e, @s, DATEADD(DAY, 30, SYSDATETIMEOFFSET()));", { h: __gtSha(token), e: email, s: staff });
  await __gtLog(email, null, "entrar", staff ? "staff" : "cliente");
  return { status: 200, body: { token, email, staff } };
}
var __gtCOLS = `w.wr_number, w.shipper, w.consignee, w.carrier, w.tracking_number, w.carrier_pro_number, w.status, w.pieces,
  CAST(w.weight AS FLOAT) AS weight, w.weight_unit, CAST(w.volume_cft AS FLOAT) AS volume_cft, CAST(w.volume_cbm AS FLOAT) AS volume_cbm, w.destination, w.destination_port,
  CONVERT(NVARCHAR(10), (SELECT MIN(v.d) FROM (VALUES (CAST(w.entry_date AS DATE)), (CAST(w.created_on AS DATE)), (CAST(w.created_at AS DATE))) v(d)), 23) AS fecha, CONVERT(NVARCHAR(30), w.created_at, 127) AS creado,
  CONVERT(NVARCHAR(10), w.out_date, 23) AS salida, w.has_attachments,
  (SELECT MAX(x.n) FROM (SELECT COUNT(*) AS n FROM dbo.magaya_wr_attachments a WHERE a.wr_id = w.id AND a.storage_path IS NOT NULL
     UNION ALL SELECT COUNT(*) FROM dbo.wh_notices n2 CROSS APPLY OPENJSON(CASE WHEN ISJSON(n2.attachments) = 1 THEN n2.attachments END) WITH (kind NVARCHAR(20) '$.kind') j
       WHERE n2.wr_number = w.wr_number AND ISNULL(j.kind, N'') NOT IN (N'INTERNO', N'WR_PDF')) x) AS adjuntos,
  (SELECT MAX(x.n) FROM (SELECT COUNT(*) AS n FROM dbo.magaya_wr_attachments a WHERE a.wr_id = w.id AND a.is_photo = 1 AND a.storage_path IS NOT NULL
     UNION ALL SELECT COUNT(*) FROM dbo.wh_notices n2 CROSS APPLY OPENJSON(CASE WHEN ISJSON(n2.attachments) = 1 THEN n2.attachments END) WITH (kind NVARCHAR(20) '$.kind') j
       WHERE n2.wr_number = w.wr_number AND j.kind = N'FOTO') x) AS fotos,
  LEFT(w.notes, 4000) AS notas,
  (SELECT TOP (1) n.invoice_status FROM dbo.wh_notices n WHERE n.wr_number = w.wr_number ORDER BY n.created_at DESC) AS factura,
  (SELECT TOP (1) LEFT(n.tracking, 300) FROM dbo.wh_notices n WHERE n.wr_number = w.wr_number AND NULLIF(LTRIM(n.tracking), N'') IS NOT NULL AND n.tracking NOT LIKE N'88EE-%' ORDER BY n.created_at DESC) AS trk_aviso,
  (SELECT TOP (1) CONVERT(NVARCHAR(30), n.sent_at, 127) FROM dbo.wh_notices n WHERE n.wr_number = w.wr_number AND n.sent_at IS NOT NULL ORDER BY n.sent_at DESC) AS avisado`;
// Tracking del camionero de los bultos y novedades de ingreso (UN / daño / embalaje) + días libres del perfil del cliente.
// Las notas de Magaya traen texto interno (tarifas, contactos): al portal solo van las frases con palabras de novedad.
var __gtKW = ["CORRID", "DAÑAD", "DANAD", "% ROTO", "% ROTA", "MOJAD", "ABIERT", "GOLPE", "MAL ESTADO", "DAMAGE", "CRUSH", "BROKEN", "HAZMAT", "DANGEROUS", "UN[0-9][0-9][0-9][0-9]", "UN [0-9][0-9][0-9][0-9]", "D_AS DE ALMACENAJE"];
var __gtLIKE = (c) => "(" + __gtKW.map((k) => `UPPER(${c}) LIKE N'%${k.replace(/^%/, "")}%'`).join(" OR ") + ")";
var __gtRX_NOV = /CORRID|DA[ÑN]AD|\bROT[OA]S?\b|MOJAD|ABIERT|GOLPE|MAL ESTADO|DAMAGE|CRUSH|BROKEN|\bWET\b|HAZMAT|DANGEROUS|\bDG\b|\bUN ?\d{4}\b/i;
var __gtRX_MAL = /CLAVE|PASSWORD|CONTRASE|USUARIO|\bPIN\b|TARIFA|\$|COMERCIAL|@|TEL[EÉ]F|CEL\b|WHATSAPP|EXT\.?\s*\d/i;
function __gtNov(textos) {
  const out = [];
  for (const t of textos) for (const frase of String(t ?? "").split(/\r?\n|\s\|\s|;|(?<=\.)\s+/)) {
    const f = frase.replace(/\s+/g, " ").trim();
    if (f.length < 3 || !__gtRX_NOV.test(f) || __gtRX_MAL.test(f)) continue;
    const tipo = /HAZMAT|DANGEROUS|\bDG\b|\bUN ?\d{4}\b/i.test(f) ? "un" : "dano";
    const txt = f.length > 160 ? f.slice(0, 157) + "…" : f;
    if (!out.some((o) => o.txt.toUpperCase() === txt.toUpperCase())) out.push({ tipo, txt });
  }
  return out.slice(0, 4);
}
function __gtLibre(textos) {
  for (const t of textos) { const m = String(t ?? "").match(/(\d{1,3})\s*D[IÍ]AS\s+(?:LIBRES\s+)?DE\s+ALMACENAJE/i); if (m && +m[1] >= 7 && +m[1] <= 365) return +m[1]; }
  return null;
}
function __gtTrkItems(notas) {
  const v = [...new Set(notas.map((n) => String(n ?? "").trim()).filter((s) => /^[A-Za-z0-9-]{8,40}$/.test(s) && /\d{6}/.test(s) && !/^88EE-/i.test(s)))];
  return v.slice(0, 6);
}
var __gtXC = new Map(); // caché 15 min por WR: la consulta de notas no se repite en cada refresco del portal
async function __gtExtras(wrs) {
  for (const w of wrs) w.notas = __gtNotas(w.notas);
  { // el mismo texto en 3+ recibos de la lista = texto fijo del perfil, no nota del recibo
    const c = new Map(); for (const w of wrs) if (w.notas) c.set(w.notas, (c.get(w.notas) || 0) + 1);
    for (const w of wrs) if (w.notas && c.get(w.notas) >= 3) w.notas = ""; }
  if (!wrs.length) return;
  const ahora = Date.now(), faltan = [...new Set(wrs.map((w) => w.wr_number).filter((k) => !(__gtXC.get(k)?.t > ahora - 9e5)))];
  if (faltan.length) await __gtExtrasCargar(faltan, ahora);
  if (__gtXC.size > 20000) for (const [k, v] of __gtXC) if (v.t < ahora - 9e5) __gtXC.delete(k);
  for (const w of wrs) { const x = __gtXC.get(w.wr_number)?.x; if (x) Object.assign(w, x); }
  // Días libres pactados por cliente (Andrés 22-dic): dbo.wh_storage_terms, igual que dbo.wh_dias_libres; 30 si no hay regla.
  const T = await __gtTerms();
  for (const w of wrs) { let d = null; for (const t of T) if (t.rx.test(String(w.consignee ?? "")) && (d == null || t.dias > d)) d = t.dias; w.libre = d ?? undefined; }
}
var __gtTC = { t: 0, v: [] };
async function __gtTerms() {
  if (Date.now() - __gtTC.t < 9e5) return __gtTC.v;
  try {
    const f = await __gtQ("SELECT dias_libres, patron FROM dbo.wh_storage_terms WHERE activo = 1 AND dias_libres BETWEEN 1 AND 365;", {});
    const v = [];
    for (const r of f) { try { v.push({ dias: Number(r.dias_libres), rx: new RegExp(String(r.patron).replace(/\\[mMy]/g, "\\b"), "i") }); } catch {} }
    __gtTC = { t: Date.now(), v };
  } catch { __gtTC = { t: Date.now() - 6e5, v: __gtTC.v }; }
  return __gtTC.v;
}
// Notas del WR = "IMPORTANTE" (Andrés 18-dic): se muestran tal cual, salvo líneas con credenciales.
var __gtRX_CRED = /CLAVE|PASSWORD|CONTRASE|USUARIO|\bPIN\b|\bUSER\b|LOGIN/i;
// REGLA Andrés 19-dic: al cliente NUNCA el texto del perfil (directorio interno de Gloval, tarifas, credenciales);
// solo lo que bodega escribe en Notas del recibo. Mismo filtro que el PDF y el aviso (notasPdfCliente, WR-NOTAS-11DIC) + tarifas.
var __gtRX_PERFIL = /@gloval|glovalecuador|glovalusa|glovalgroup|glovalperu|glovalpanama|\bext\.?\s*\d{3,}|.rea comercial|.rea administrativa|.rea contable|.rea operativ|customer service|password|passw|contrase|\bclave\b|\bpwd\b|magaya|login|usuario|credencial|nuestro equipo|@|\$|tarifa|categor[ií]a|loading del|mano de obra|d[ií]as de almacenaje|almacenaje libre|\b(tel|telf|cel|whatsapp|movil|m[oó]vil)\b|^\s*\d+\s*[.)-]\s*[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+ [A-ZÁÉÍÓÚÑ]/i;
function __gtNotas(t) {
  // Si la nota trae CUALQUIER rastro de perfil (directorio, tarifas, credenciales), no es la nota del recibo: no se muestra nada.
  const crudo = String(t ?? "").replace(/&#x0*[dDaA];/g, "\n").replace(/&#x[0-9a-fA-F]+;/g, " ").replace(/\s+/g, " ");
  if (__gtRX_CRED.test(crudo) || /@gloval|glovalecuador|\bext\.?\s*\d{3,}|.rea comercial|.rea administrativa|.rea contable|.rea operativ|customer service|nuestro equi|magaya|credencial|loading del|tarifa|mano de obra/i.test(crudo)) return "";
  return String(t ?? "").replace(/&#x0*[dDaA];/g, "\n").replace(/&#x0*9;/g, " ").replace(/&#x2013;/g, "-").replace(/&#x[0-9a-fA-F]+;/g, "").replace(/\r/g, "")
    .split(/\n+/).map((x) => x.replace(/\s+/g, " ").trim()).filter((x) => x && !__gtRX_CRED.test(x) && !__gtRX_PERFIL.test(x)).join("\n").slice(0, 1200);
}
async function __gtExtrasCargar(faltan, ahora) {
  for (const k of faltan) __gtXC.set(k, { t: ahora, x: null });
  const lista = JSON.stringify(faltan);
  const filas = await __gtQ(`WITH b AS (SELECT DISTINCT CAST(value AS NVARCHAR(60)) AS wr FROM OPENJSON(@wrs))
    SELECT w.wr_number, N'w' AS src, LEFT(w.notes, 4000) AS txt FROM b JOIN dbo.magaya_warehouse_receipts w ON w.wr_number = b.wr WHERE ${__gtLIKE("w.notes")}
    UNION ALL SELECT w2.wr_number, N'i', LEFT(i.notes, 2000) FROM b JOIN dbo.magaya_warehouse_receipts w2 ON w2.wr_number = b.wr JOIN dbo.magaya_wr_items i ON i.wr_id = w2.id
      WHERE i.notes LIKE N'1Z%' OR i.notes LIKE N'%[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]%' OR ${__gtLIKE("i.notes")}
    UNION ALL SELECT n.wr_number, N'n', LEFT(n.observaciones, 4000) FROM b JOIN dbo.wh_notices n ON n.wr_number = b.wr WHERE ${__gtLIKE("n.observaciones")}
    OPTION (RECOMPILE);`, { wrs: lista });
  const por = new Map();
  for (const f of filas) { const k = f.wr_number; if (!por.has(k)) por.set(k, { w: [], i: [] }); (f.src === "i" ? por.get(k).i : por.get(k).w).push(f.txt); }
  for (const [k, x] of por) {
    const o = {};
    const trk = __gtTrkItems(x.i); if (trk.length) o.trk_items = trk;
    const nv = __gtNov([...x.w, ...x.i]); if (nv.length) o.novedades = nv;
    __gtXC.set(k, { t: ahora, x: o });
  }
}
async function __gtDatos(ses, b) {
  const al = await __gtAlcance(ses, b.cliente);
  let clientes = null;
  if (ses.staff) {
    clientes = await __gtQ(`SELECT TOP (600) CAST(c.client_id AS NVARCHAR(36)) AS id,
        COALESCE(MAX(cl.company_name), MAX(c.consignee_hint)) AS nombre
      FROM dbo.client_notify_contacts c LEFT JOIN dbo.clients cl ON cl.id = c.client_id
      WHERE c.client_id IS NOT NULL AND c.role = N'TO' GROUP BY c.client_id
      UNION
      SELECT CAST(cl.id AS NVARCHAR(36)), cl.company_name FROM dbo.clients cl
      WHERE cl.company_name IS NOT NULL AND EXISTS (SELECT 1 FROM dbo.emb_houses h WHERE h.client_id = cl.id AND h.estado = N'ACTIVA'
        AND h.created_at >= DATEADD(YEAR, -2, SYSDATETIMEOFFSET()))
      ORDER BY 2;`);
  }
  let wrs = [];
  if (al.hints.length) {
    // Primero elige los recibos (TOP) y recién después calcula adjuntos/fotos/aviso solo para esos.
    // "Todos los clientes" no filtra por consignee (antes LIKE '%%' + subconsultas por fila colgaba la consulta).
    const filtro = al.todos ? "1 = 1" : __gtFILTRO;
    // Los OnHand (en bodega) entran siempre primero: el semáforo de almacenaje necesita todos, también los viejos.
    wrs = await __gtQ(`WITH b AS (SELECT TOP (${al.todos ? 3000 : 400}) w.wr_number FROM dbo.magaya_warehouse_receipts w
        WHERE ${filtro} AND (COALESCE(w.entry_date, w.created_on) >= DATEADD(DAY, -${__gtDIAS}, CAST(SYSDATETIMEOFFSET() AS DATE)) OR w.status = N'OnHand')
        ORDER BY CASE WHEN w.status = N'OnHand' AND w.out_date IS NULL THEN 0 ELSE 1 END, COALESCE(w.entry_date, w.created_on) DESC, w.wr_number DESC)
      SELECT ${__gtCOLS} FROM b JOIN dbo.magaya_warehouse_receipts w ON w.wr_number = b.wr_number
      ORDER BY COALESCE(w.entry_date, w.created_on) DESC, w.wr_number DESC
      OPTION (RECOMPILE);`, { hints: JSON.stringify(al.hints) });
    try { await __gtExtras(wrs); } catch (e) { /* sin extras: el portal sigue funcionando */ }
  }
  const vig = await __gtQ(`SELECT TOP (50) id, tracking, wr_number, CONVERT(NVARCHAR(30), creado, 127) AS creado, CONVERT(NVARCHAR(30), avisado_at, 127) AS avisado_at
     FROM dbo.portal_vigilar WHERE email = @e AND borrado = 0 AND (client_id = TRY_CONVERT(uniqueidentifier, @c) OR (@c IS NULL AND client_id IS NULL)) ORDER BY id DESC;`, { e: ses.email, c: al.client_id });
  if (!b.silencioso) __gtLog(ses.email, al.client_id, "datos", String(wrs.length));
  return { status: 200, body: { email: ses.email, staff: ses.staff, cliente: { id: al.client_id, nombre: al.nombre }, clientes, wrs, vigilar: vig, dias: __gtDIAS } };
}
function __gtInterno(nombre) {
  const n = String(nombre ?? "").toUpperCase().trim();
  if (/\bC?HECK\s*ID\b/.test(n) || /\sID\.(PDF|JPG|JPEG|PNG)$/.test(n)) return true;
  // Identificación del chofer que entrega: la bodega la sube con el nombre de la persona ("BRAULIO GORIS XPO.pdf").
  // Nombre solo de letras (2-5 palabras, sin números) y sin palabra de documento comercial => interno.
  const base = n.replace(/\.[A-Z0-9]{2,5}$/, "").replace(/[_-]+/g, " ").trim();
  if (/^BINDER IMAGE/.test(base)) return false;
  const doc = /\b(INV|INVOICE|FACTURA|FACT|PACKING|PACKLIST|LIST|PL|BOL|BL|AWB|HAWB|BILL|LADING|POD|DELIVERY|RECEIPT|RECIBO|CERT|CERTIFICATE|CERTIFICADO|COMMERCIAL|COMERCIAL|PROFORMA|ORDER|ORDEN|PO|QUOTE|COTIZACION|SDS|MSDS|DATA|SHEET|MANIFEST|GUIA|LABEL|ETIQUETA|PICTURE|PHOTO|FOTO|IMAGE|IMG|SCAN|DOC|DOCUMENT|DOCUMENTS|DOCUMENTOS)\b/;
  return !/\d/.test(base) && /^[A-ZÁÉÍÓÚÑÜ.]+( [A-ZÁÉÍÓÚÑÜ.]+){1,4}$/.test(base) && !doc.test(base);
}
function __gtUrl(email, tipo, id) {
  const exp = Math.floor(Date.now() / 1e3) + 3 * 3600;
  const f = __gtFirma(`${tipo}|${id}|${exp}|${email}`);
  return `/api/portal/archivo?t=${tipo}&id=${encodeURIComponent(id)}&e=${exp}&u=${encodeURIComponent(email)}&f=${f}`;
}
async function __gtWr(ses, b) {
  const al = await __gtAlcance(ses, b.cliente);
  const wrn = String(b.wr ?? "").trim();
  if (!wrn || !al.hints.length) return { status: 404, body: { error: "Recibo no encontrado." } };
  const h = await __gtQ(`SELECT TOP (1) ${__gtCOLS} FROM dbo.magaya_warehouse_receipts w WHERE w.wr_number = @wr AND ${__gtFILTRO};`, { wr: wrn, hints: JSON.stringify(al.hints) });
  if (!h[0]) return { status: 404, body: { error: "Recibo no encontrado." } };
  try { await __gtExtras(h); } catch (e) { /* sin extras */ }
  const items = await __gtQ(`SELECT TOP (60) COALESCE(NULLIF(description, N''), item_description, package_name) AS descripcion, package_name AS empaque, pieces,
      CAST(COALESCE(peso_lb, weight) AS FLOAT) AS peso_lb, CAST(length AS FLOAT) AS largo, CAST(width AS FLOAT) AS ancho, CAST(height AS FLOAT) AS alto,
      CAST(vol_cft AS FLOAT) AS vol_cft, supplier_invoice_number AS factura, supplier_po_number AS po
     FROM dbo.magaya_wr_items WHERE wr_number = @wr ORDER BY id;`, { wr: wrn });
  const adj = await __gtQ(`SELECT CAST(id AS NVARCHAR(36)) AS id, filename, content_type, size_bytes, is_photo
     FROM dbo.magaya_wr_attachments WHERE wr_id IN (SELECT r.id FROM dbo.magaya_warehouse_receipts r WHERE r.wr_number = @wr) AND storage_path IS NOT NULL ORDER BY is_photo DESC, created_at;`, { wr: wrn });
  const archivos = adj.filter((a) => !__gtInterno(a.filename)).map((a) => ({ nombre: a.filename, tipo: a.content_type, peso: a.size_bytes, foto: !!a.is_photo, url: __gtUrl(ses.email, "a", a.id) }));
  // Segunda fuente: adjuntos que el aviso de WR ya bajó de Magaya (contenedor wh-notices).
  const vistos = new Set(archivos.map((a) => String(a.nombre).toLowerCase()));
  const nadj = await __gtQ(`SELECT TOP (60) j.name, j.path, j.size, j.kind FROM dbo.wh_notices n
       CROSS APPLY OPENJSON(CASE WHEN ISJSON(n.attachments) = 1 THEN n.attachments END)
       WITH (name NVARCHAR(400) '$.name', path NVARCHAR(600) '$.path', size BIGINT '$.size', kind NVARCHAR(20) '$.kind') j
     WHERE n.wr_number = @wr;`, { wr: wrn });
  for (const a of nadj) {
    const ruta = String(a.path ?? "");
    if (!a.name || !ruta.startsWith(wrn + "/") || a.kind === "INTERNO" || a.kind === "WR_PDF" || __gtInterno(a.name)) continue;
    if (vistos.has(String(a.name).toLowerCase())) continue;
    vistos.add(String(a.name).toLowerCase());
    archivos.push({ nombre: a.name, tipo: null, peso: Number(a.size) || null, foto: a.kind === "FOTO", url: __gtUrl(ses.email, "n", ruta) });
  }
  archivos.sort((x, y) => Number(y.foto) - Number(x.foto));
  __gtLog(ses.email, al.client_id, "ver_wr", wrn);
  return { status: 200, body: { wr: h[0], items, archivos, pdf: __gtUrl(ses.email, "p", wrn) } };
}
// ---- Mis embarques (fase 1, hilo "Mostrar embarques y tracking de navieras", 18-dic-2026) ----
// Houses de Embarques (dbo.emb_houses + su master dbo.emb_carpetas). Alcance: la house es del cliente
// (emb_houses.client_id) o su shipper / consignee / cliente_nombre contiene un hint del cliente
// (un exportador como Frutrade es shipper, no consignee). Últimos __gtEMB_ANIOS años.
var __gtEMB_ANIOS = 4;
async function __gtEmbarques(ses, b) {
  const al = await __gtAlcance(ses, b.cliente);
  let ids = al.client_id ? [al.client_id] : [];
  if (!ses.staff) ids = [...new Set((await __gtContactosCliente(ses.email)).map((f) => f.client_id).filter(Boolean))];
  if (!ids.length && !al.hints.length) return { status: 200, body: { embarques: [], anios: __gtEMB_ANIOS } };
  const filas = await __gtQ(`SELECT TOP (1500) CAST(h.id AS NVARCHAR(36)) AS id, h.documento AS hbl, h.numero AS house, h.shipper, h.consignee, h.notify,
      h.mercaderia, h.incoterm, COALESCE(h.origen, c.origen) AS origen, COALESCE(h.destino, c.destino) AS destino,
      h.piezas, CAST(h.peso_kg AS FLOAT) AS peso_kg, CAST(h.volumen_m3 AS FLOAT) AS volumen_m3,
      c.master_numero AS mbl, c.booking, c.transportista AS naviera, c.nave_vuelo AS nave, c.viaje, c.contenedor, c.sello,
      CONVERT(NVARCHAR(10), c.etd, 23) AS etd, CONVERT(NVARCHAR(10), c.eta, 23) AS eta, c.estado, c.modo, c.direccion, c.oficina, c.tipo_carga
    FROM dbo.emb_houses h JOIN dbo.emb_carpetas c ON c.id = h.carpeta_id
    WHERE h.estado = N'ACTIVA' AND c.estado <> N'ANULADA'
      AND COALESCE(c.etd, c.eta, CAST(c.created_at AS DATE)) >= DATEADD(YEAR, -${__gtEMB_ANIOS}, CAST(SYSDATETIMEOFFSET() AS DATE))
      AND (h.client_id IN (SELECT TRY_CONVERT(uniqueidentifier, value) FROM OPENJSON(@ids))
        OR EXISTS (SELECT 1 FROM OPENJSON(@hints) x WHERE UPPER(CONCAT(h.shipper, N' | ', h.consignee, N' | ', h.cliente_nombre))
             LIKE N'%' + REPLACE(REPLACE(REPLACE(x.value, N'[', N'[[]'), N'%', N'[%]'), N'_', N'[_]') + N'%'))
    ORDER BY COALESCE(c.etd, c.eta, CAST(c.created_at AS DATE)) DESC, h.documento DESC;`, { ids: JSON.stringify(ids), hints: JSON.stringify(al.hints) });
  if (!b.silencioso) __gtLog(ses.email, al.client_id, "embarques", String(filas.length));
  return { status: 200, body: { embarques: filas, anios: __gtEMB_ANIOS } };
}
// ---- Tracking de naviera (COSCO, página pública elines.coscoshipping.com) ----
// Sin tablas: se consulta al abrir la ficha y se guarda en memoria 3 h por número.
var __gtNavCache = new Map();
var __gtCOSCO = "https://elines.coscoshipping.com/ebtracking/public/";
async function __gtCoscoGet(ruta) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(__gtCOSCO + ruta + (ruta.includes("?") ? "&" : "?") + "timestamp=" + Date.now(), { signal: ac.signal,
      headers: { Accept: "application/json", language: "en_US", "User-Agent": "Mozilla/5.0 (compatible; GlovalTracking/1.0)" } });
    if (!r.ok) return null;
    return (await r.json())?.data?.content ?? null;
  } catch { return null; } finally { clearTimeout(t); }
}
function __gtNumCosco(v) { const m = String(v ?? "").toUpperCase().replace(/\s/g, "").match(/(?:COSU)?(\d{8,12})/); return m ? m[1] : null; }
async function __gtCosco(numeros) {
  for (const n of numeros) {
    for (const tipo of ["booking", "bill"]) {
      const c = await __gtCoscoGet(`${tipo}/${n}`);
      const tp = c?.trackingPath, viajes = c?.actualShipment ?? [];
      if (!c || (!tp && !viajes.length)) continue;
      const cont = (c.cargoTrackingContainer ?? []).map((x) => x.cntrNum).filter(Boolean).slice(0, 12);
      const contenedores = [];
      for (const cn of cont) {
        const d = await __gtCoscoGet(`containers/${encodeURIComponent(cn)}`);
        const k = d?.containers?.[0];
        const ev = [...(k?.containerHistorys ?? []), ...(k?.containerCircleStatus ?? [])]
          .filter((e) => e?.containerNumberStatus)
          .map((e) => ({ evento: e.containerNumberStatus, lugar: e.location, fecha: e.timeOfIssue, medio: e.transportation }));
        const vistos = new Set();
        contenedores.push({ numero: cn, tipo: k?.container?.containerType ?? null,
          eventos: ev.filter((e) => { const key = e.evento + "|" + e.fecha; if (vistos.has(key)) return false; vistos.add(key); return true; })
            .sort((a, b) => String(b.fecha).localeCompare(String(a.fecha))) });
      }
      return { naviera: "COSCO", numero: n, estado: tp?.currentlyState ?? null, desde: tp?.fromCity ?? null, hasta: tp?.toCity ?? null,
        pol: tp?.pol ?? null, pod: tp?.pod ?? null, disponible: tp?.cgoAvailTm ?? null,
        tramos: viajes.map((v) => ({ buque: v.vesselName, viaje: v.voyageNo, servicio: v.service, carga: v.portOfLoading, descarga: v.portOfDischarge,
          cargado: v.actualShippingDate, etd: v.expectedDateOfDeparture, atd: v.actualDepartureDate, eta: v.estimatedDateOfArrival,
          ata: v.actualArrivalDate, descargado: v.actualDischargeDate })),
        contenedores, consultado: new Date().toISOString() };
    }
  }
  return null;
}
async function __gtNaviera(ses, b) {
  const al = await __gtAlcance(ses, b.cliente);
  let ids = al.client_id ? [al.client_id] : [];
  if (!ses.staff) ids = [...new Set((await __gtContactosCliente(ses.email)).map((f) => f.client_id).filter(Boolean))];
  if (!ids.length && !al.hints.length) return { status: 404, body: { error: "Embarque no encontrado." } };
  const f = (await __gtQ(`SELECT TOP (1) h.documento, c.master_numero, c.booking, c.transportista, c.contenedor
    FROM dbo.emb_houses h JOIN dbo.emb_carpetas c ON c.id = h.carpeta_id
    WHERE h.id = TRY_CONVERT(uniqueidentifier, @id) AND h.estado = N'ACTIVA'
      AND (h.client_id IN (SELECT TRY_CONVERT(uniqueidentifier, value) FROM OPENJSON(@ids))
        OR EXISTS (SELECT 1 FROM OPENJSON(@hints) x WHERE UPPER(CONCAT(h.shipper, N' | ', h.consignee, N' | ', h.cliente_nombre))
             LIKE N'%' + REPLACE(REPLACE(REPLACE(x.value, N'[', N'[[]'), N'%', N'[%]'), N'_', N'[_]') + N'%'));`,
    { id: String(b.id ?? ""), ids: JSON.stringify(ids), hints: JSON.stringify(al.hints) }))[0];
  if (!f) return { status: 404, body: { error: "Embarque no encontrado." } };
  const nav = String(f.transportista ?? "").toUpperCase();
  if (!/COSCO|\bCOSU\b|OOCL/.test(nav) && !/^COSU/i.test(String(f.master_numero ?? "")))
    return { status: 200, body: { tracking: null, motivo: "Seguimiento en vivo disponible por ahora solo para COSCO." } };
  const nums = [...new Set([f.booking, f.master_numero, f.documento].map(__gtNumCosco).filter(Boolean))];
  if (!nums.length) return { status: 200, body: { tracking: null, motivo: "El embarque todavía no tiene booking ni BL de la naviera." } };
  const key = nums.join(",");
  const c = __gtNavCache.get(key);
  if (c && Date.now() - c.t < 3 * 3600 * 1000) return { status: 200, body: { tracking: c.v } };
  const v = await __gtCosco(nums);
  if (v) __gtNavCache.set(key, { t: Date.now(), v });
  __gtLog(ses.email, al.client_id, "naviera", key + (v ? "" : " sin datos"));
  return { status: 200, body: { tracking: v, motivo: v ? null : "COSCO no devolvió datos para " + nums.join(" / ") + "." } };
}
async function __gtVigilar(ses, b) {
  const al = await __gtAlcance(ses, b.cliente);
  if (b.borrar) {
    await __gtQ("UPDATE dbo.portal_vigilar SET borrado = 1 WHERE id = @i AND email = @e;", { i: Number(b.borrar) || 0, e: ses.email });
    return { status: 200, body: { ok: true } };
  }
  const t = String(b.tracking ?? "").trim().slice(0, 80);
  const norm = t.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (norm.length < 6) return { status: 400, body: { error: "El tracking debe tener al menos 6 letras o números." } };
  const n = await __gtQ("SELECT COUNT(*) AS n FROM dbo.portal_vigilar WHERE email = @e AND borrado = 0 AND avisado_at IS NULL;", { e: ses.email });
  if (Number(n[0]?.n ?? 0) >= 50) return { status: 400, body: { error: "Ya vigilas 50 trackings. Borra alguno primero." } };
  await __gtQ("INSERT dbo.portal_vigilar (email, client_id, tracking, tracking_norm) VALUES (@e, TRY_CONVERT(uniqueidentifier, @c), @t, @n);", { e: ses.email, c: al.client_id, t, n: norm });
  __gtLog(ses.email, al.client_id, "vigilar", t);
  return { status: 200, body: { ok: true } };
}
async function __gtArchivo(url) {
  const t = url.searchParams.get("t"), id = url.searchParams.get("id") ?? "", e = Number(url.searchParams.get("e") ?? 0), u = url.searchParams.get("u") ?? "", f = url.searchParams.get("f") ?? "";
  if (!t || !id || !u || e < Date.now() / 1e3 || !__gtIgual(f, __gtFirma(`${t}|${id}|${e}|${u}`))) return { status: 403, body: "Enlace vencido. Vuelve a abrir el recibo." };
  const ctx = __gtCtx();
  if (t === "a") {
    const r = await __gtQ("SELECT TOP (1) filename, content_type, storage_path FROM dbo.magaya_wr_attachments WHERE id = TRY_CONVERT(uniqueidentifier, @i);", { i: id });
    if (!r[0] || __gtInterno(r[0].filename)) return { status: 404, body: "No encontrado" };
    const bytes = await getFile(ctx.env, "wr-attachments", r[0].storage_path);
    if (!bytes) return { status: 404, body: "No encontrado" };
    return { status: 200, bytes, tipo: r[0].content_type || "application/octet-stream", nombre: r[0].filename };
  }
  if (t === "n") {
    const nombre = id.split("/").pop() || "archivo";
    if (__gtInterno(nombre) || id.includes("..")) return { status: 404, body: "No encontrado" };
    const bytes = await getFile(ctx.env, "wh-notices", id);
    if (!bytes) return { status: 404, body: "No encontrado" };
    const ext = nombre.toLowerCase().split(".").pop();
    const tipos = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", heic: "image/heic", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xls: "application/vnd.ms-excel", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
    return { status: 200, bytes, tipo: tipos[ext] || "application/octet-stream", nombre };
  }
  if (t === "p") {
    const r = await pdfReplica(id);
    if (!r.bytes) return { status: 502, body: "No se pudo generar el PDF del recibo. Intenta en un momento." };
    return { status: 200, bytes: Buffer.from(r.bytes), tipo: "application/pdf", nombre: `${id}.pdf` };
  }
  return { status: 400, body: "Tipo inválido" };
}

app.http("portal-pagina", {
  route: "api/portal/{*ruta}",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: async (req2, context) => {
    const url = new URL(req2.url);
    const ruta = String(req2.params?.ruta ?? "");
    const seg = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY" };
    try {
      if (ruta === "logo.png") return { status: 200, headers: { ...seg, "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" }, body: __gtLOGO };
      if (ruta === "archivo") {
        await __gtTablas();
        const r = await __gtArchivo(url);
        if (r.status !== 200) return { status: r.status, headers: { ...seg, "Content-Type": "text/plain; charset=utf-8" }, body: r.body };
        const nombre = String(r.nombre).replace(/[^\w.\- ]/g, "_");
        return { status: 200, headers: { ...seg, "Content-Type": r.tipo, "Cache-Control": "private, max-age=3600", "Content-Disposition": `${url.searchParams.get("d") ? "attachment" : "inline"}; filename="${nombre}"` }, body: r.bytes };
      }
      return { status: 200, headers: { ...seg, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" }, body: __gtHTML };
    } catch (e) {
      context.error("[portal-pagina]", e instanceof Error ? e.message : String(e));
      return { status: 500, headers: { "Content-Type": "text/plain; charset=utf-8" }, body: "Error interno" };
    }
  }
});
// Raíz del dominio (tracking.gloval1.com/) -> portal. Requiere routePrefix "" en host.json y "api/" en cada ruta.
app.http("portal-raiz", {
  route: "{*raiz}",
  methods: ["GET", "HEAD"],
  authLevel: "anonymous",
  handler: async (req2) => {
    const r = String(req2.params?.raiz ?? "").replace(/^\/+/, "");
    if (r === "" || /^(portal|tracking|index\.html?)\/?$/i.test(r)) return { status: 302, headers: { Location: "/api/portal/", "Cache-Control": "no-store" } };
    if (r === "favicon.ico") return { status: 302, headers: { Location: "/api/portal/logo.png" } };
    return { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" }, body: "No encontrado" };
  }
});
app.http("portal-api", {
  route: "api/portal-api/{accion}",
  methods: ["POST"],
  authLevel: "anonymous",
  handler: async (req2, context) => {
    const headers = { "Cache-Control": "no-store" };
    const accion = String(req2.params?.accion ?? "");
    try {
      await __gtTablas();
      let b = {};
      try { b = await req2.json(); } catch {}
      if (!b || typeof b !== "object") b = {};
      if (accion === "codigo") { const r = await __gtCodigo(b); return { status: r.status, headers, jsonBody: r.body }; }
      if (accion === "entrar") { const r = await __gtEntrar(b); return { status: r.status, headers, jsonBody: r.body }; }
      const ses = await __gtSesion(String(req2.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, ""));
      if (!ses) return { status: 401, headers, jsonBody: { error: "Tu sesión venció. Entra otra vez." } };
      if (b.cliente && !ses.staff) b.cliente = null;
      const fn = { datos: __gtDatos, wr: __gtWr, vigilar: __gtVigilar, embarques: __gtEmbarques, naviera: __gtNaviera, cortes: __gtCortes, instruir: __gtInstruir }[accion];
      if (accion === "salir") { await __gtQ("DELETE dbo.portal_sesiones WHERE token_hash = @h;", { h: __gtSha(String(req2.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "")) }); return { status: 200, headers, jsonBody: { ok: true } }; }
      if (!fn) return { status: 404, headers, jsonBody: { error: "Acción desconocida" } };
      const r = await fn(ses, b);
      return { status: r.status, headers, jsonBody: r.body };
    } catch (e) {
      context.error("[portal-api]", accion, e instanceof Error ? e.message : String(e));
      return { status: 500, headers, jsonBody: { error: "Error interno. Intenta en un momento." } };
    }
  }
});
// Pre-alertas: cada 10 min busca trackings vigilados que ya llegaron a la bodega y avisa por correo.
// Una sola vez (Andrés 19-dic "arréglalo ahora"): borrar de los WR ya copiados la nota que era del PERFIL de una entidad
// (sync viejo tomaba la primera <Notes> del XML). La nota real vuelve cuando el WR se relee de Magaya (sync v14).
// Perfil = texto con el directorio/tarifas de Gloval, o el mismo texto repetido en 5+ WR. Marca: portal_ingresos accion notas_fix.
app.timer("portal-notas-fix", {
  schedule: "30 */5 * * * *",
  handler: async (_t, context) => {
    try {
      await __gtTablas();
      const ya = await __gtQ("SELECT TOP (1) id FROM dbo.portal_ingresos WHERE accion = N'notas_fix' AND detalle LIKE N'FIN%';", {});
      if (ya[0]) return;
      const r = await __gtQ(`SET NOCOUNT ON;
        DECLARE @n INT = 0, @k INT = 1;
        IF OBJECT_ID('tempdb..#rep') IS NOT NULL DROP TABLE #rep;
        SELECT h INTO #rep FROM (SELECT HASHBYTES('SHA2_256', LEFT(notes, 4000)) AS h FROM dbo.magaya_warehouse_receipts WHERE notes IS NOT NULL) x GROUP BY h HAVING COUNT(*) >= 5;
        WHILE @k > 0 BEGIN
          UPDATE TOP (3000) w SET notes = NULL FROM dbo.magaya_warehouse_receipts w
           WHERE w.notes IS NOT NULL AND (w.notes LIKE N'%glovalecuador%' OR w.notes LIKE N'%@gloval%' OR w.notes LIKE N'%rea Comercial%' OR w.notes LIKE N'%rea Contable%'
              OR w.notes LIKE N'%Customer Service%' OR w.notes LIKE N'%MAGAYA PAYMENT%' OR w.notes LIKE N'%nuestro equipo%' OR w.notes LIKE N'%Loading del%' OR w.notes LIKE N'%Tarifa MIN%'
              OR HASHBYTES('SHA2_256', LEFT(w.notes, 4000)) IN (SELECT h FROM #rep));
          SET @k = @@ROWCOUNT; SET @n += @k;
        END
        SELECT @n AS n;`, {});
      const n = r[0]?.n ?? 0;
      __gtLog("sistema", null, "notas_fix", "FIN " + n + " WR");
      context.log("[portal-notas-fix] notas de perfil borradas:", n);
    } catch (e) { context.error("[portal-notas-fix]", e instanceof Error ? e.message : String(e)); __gtLog("sistema", null, "notas_fix", "ERR " + String(e?.message ?? e).slice(0, 300)); }
  }
});
app.timer("portal-prealertas--cada-10-min", {
  schedule: "15 4-59/10 * * * *",
  handler: async (_t, context) => {
    if (String(process.env.TIMERS_PAUSADOS || "").split(",").map((s) => s.trim()).includes("portal-prealertas")) return;
    try {
      await __gtTablas();
      const pend = await __gtQ(`SELECT TOP (200) id, email, CAST(client_id AS NVARCHAR(36)) AS client_id, tracking, tracking_norm FROM dbo.portal_vigilar
        WHERE borrado = 0 AND avisado_at IS NULL AND creado > DATEADD(DAY, -90, SYSDATETIMEOFFSET()) ORDER BY id;`);
      let avisos = 0;
      for (const p of pend) {
        const staff = await __gtEsStaff(p.email);
        const al = await __gtAlcance({ email: p.email, staff }, p.client_id);
        if (!al.hints.length) continue;
        const m = await __gtQ(`SELECT TOP (1) w.wr_number, w.shipper, w.pieces, CAST(w.weight AS FLOAT) AS weight, w.carrier FROM dbo.magaya_warehouse_receipts w
          WHERE ${__gtFILTRO} AND COALESCE(w.entry_date, w.created_on) >= DATEADD(DAY, -120, CAST(SYSDATETIMEOFFSET() AS DATE))
            AND (REPLACE(REPLACE(UPPER(COALESCE(w.tracking_number, N'') + N'|' + COALESCE(w.carrier_pro_number, N'')), N' ', N''), N'-', N'') LIKE N'%' + @t + N'%'
              OR EXISTS (SELECT 1 FROM dbo.magaya_wr_items i WHERE i.wr_number = w.wr_number AND REPLACE(REPLACE(UPPER(COALESCE(i.notes, N'')), N' ', N''), N'-', N'') LIKE N'%' + @t + N'%'))
          ORDER BY w.created_at DESC;`, { hints: JSON.stringify(al.hints), t: p.tracking_norm });
        if (!m[0]) continue;
        const w = m[0], ctx = __gtCtx();
        const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
        const html = `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#2B2D33"><div style="border-top:5px solid #235BA8;padding:24px 8px"><div style="font-size:20px;font-weight:700;color:#235BA8">Gloval Tracking</div><h2 style="margin:12px 0 4px">Llegó tu carga a la bodega de Miami</h2><p>El tracking <b>${esc(p.tracking)}</b> que vigilabas llegó en el recibo <b>${esc(w.wr_number)}</b>.</p><p>${esc(w.shipper)} · ${esc(w.pieces)} piezas · ${Math.round(Number(w.weight) || 0)} lb · ${esc(w.carrier)}</p><p><a href="https://api.gloval1.com/api/portal/" style="display:inline-block;background:#235BA8;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:700">Ver fotos y documentos</a></p></div></div>`;
        await sendMail(ctx.env, { from: ctx.env("MAIL_NOREPLY_FROM"), to: [p.email], subject: `Llegó tu carga: ${p.tracking} · ${w.wr_number}`, html, saveToSentItems: false });
        await __gtQ("UPDATE dbo.portal_vigilar SET wr_number = @w, avisado_at = SYSDATETIMEOFFSET() WHERE id = @i;", { w: w.wr_number, i: Number(p.id) });
        avisos++;
      }
      if (avisos) context.log("[portal-prealertas]", avisos, "avisos");
    } catch (e) { context.error("[portal-prealertas]", e instanceof Error ? e.message : String(e)); }
  }
});
// Adjuntos de Magaya (facturas, packing list, fotos agregadas después del aviso) -> wr-attachments + magaya_wr_attachments.
// Usa processWr del backfill (una sesión Magaya por corrida). Evita los minutos de QBO (:35-:55) y de la copia US nocturna (:00-:31, 23-03 y 10-12 UTC).
app.timer("portal-adjuntos-magaya", {
  schedule: "0 32 * * * *",
  handler: async (_t, context) => {
    if (String(process.env.TIMERS_PAUSADOS || "").split(",").map((s) => s.trim()).includes("portal-adjuntos-magaya")) return;
    const ahora = new Date(), min = ahora.getUTCMinutes(), hora = ahora.getUTCHours();
    if (min < 31) return; // :00-:31 = copia Magaya USA; :35-:55 = QBO; solo :32
    const t0 = Date.now(), TOPE = 150e3;
    let ak = null, hechos = 0, archivos = 0, errores = 0;
    try {
      await __gtTablas();
      const ctx = __gtCtx();
      const cand = await __gtQ(`SELECT TOP (25) CAST(w.id AS NVARCHAR(36)) AS wr_id, w.wr_number, w.guid,
          CASE WHEN EXISTS (SELECT 1 FROM dbo.portal_ingresos v WHERE v.accion = N'ver_wr' AND v.detalle = w.wr_number AND v.creado > DATEADD(HOUR, -2, SYSDATETIMEOFFSET())) THEN 0
               WHEN w.status = N'OnHand' THEN 1 ELSE 2 END AS prio
        FROM dbo.magaya_warehouse_receipts w
        WHERE w.guid IS NOT NULL
          AND (w.status = N'OnHand' OR COALESCE(w.entry_date, w.created_on) >= DATEADD(DAY, -45, CAST(SYSDATETIMEOFFSET() AS DATE)))
          AND EXISTS (SELECT 1 FROM dbo.wh_notices n WHERE n.wr_number = w.wr_number)
          AND NOT EXISTS (SELECT 1 FROM dbo.portal_ingresos s WHERE s.accion = N'adj_sync' AND s.detalle = w.wr_number
                AND s.creado > CASE WHEN EXISTS (SELECT 1 FROM dbo.portal_ingresos v WHERE v.accion = N'ver_wr' AND v.detalle = w.wr_number AND v.creado > s.creado) THEN DATEADD(MINUTE, -20, SYSDATETIMEOFFSET())
                                    WHEN w.status = N'OnHand' THEN DATEADD(HOUR, -8, SYSDATETIMEOFFSET()) ELSE DATEADD(DAY, -3, SYSDATETIMEOFFSET()) END)
        ORDER BY prio, COALESCE(w.entry_date, w.created_on) DESC, w.wr_number DESC;`);
      if (!cand.length) return;
      ak = await startSession(ctx, 15e3);
      if (!ak) { context.log("[portal-adjuntos] Magaya ocupado (sin sesión)"); return; }
      for (const row of cand) {
        if (Date.now() - t0 > TOPE) break;
        try {
          const n = await processWr(ctx, ak, row, 40);
          archivos += n; hechos++;
          await __gtQ("INSERT dbo.portal_ingresos (email, accion, detalle) VALUES (N'sistema', N'adj_sync', @w);", { w: row.wr_number });
        } catch (e) {
          errores++;
          const m = e instanceof Error ? e.message : String(e);
          context.log("[portal-adjuntos]", row.wr_number, m);
          if (/SOAP fault|access_denied|invalid.?session/i.test(m)) break;
        }
      }
      context.log("[portal-adjuntos]", { hechos, archivos, errores, ms: Date.now() - t0 });
    } catch (e) { context.error("[portal-adjuntos]", e instanceof Error ? e.message : String(e)); }
    finally { if (ak) await endSession(__gtCtx(), ak, 5e3).catch(() => {}); }
  }
});
// ===== fin GLOVAL TRACKING =====
