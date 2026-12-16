
// ===== PRICING-CORREOS (SQL 324, 16-dic-2026): correos de Pricing Perú =====
// Se AGREGA al final de dist/index.js del zip VIVO (no reemplaza nada). Autocontenido, igual que los append 258/261.
// pricing-correo-ofertas--cada-10-min: avisa al comercial cuando Pricing deja una oferta lista (POR ENVIAR).
// pricing-correo-cierres--lunes: lunes 8:15 a.m. Lima (reintenta cada hora hasta 3:15 p.m.), cierres de la semana pasada
// a supervisores/controller de Pricing + prc_correo_destinos. Pausables con TIMERS_PAUSADOS=pricing-correo-ofertas,pricing-correo-cierres.
import { app as __appPC } from '@azure/functions';
import __mssqlPC from 'mssql';

const __escPC = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[c]));
const __mailPC = (s) => String(s ?? '').split(/[;,]/).map((x) => x.trim()).filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
const __pausadoPC = (n) => String(process.env.TIMERS_PAUSADOS || '').split(',').map((s) => s.trim()).includes(n);
const __RESETPC = `EXEC sp_set_session_context @key = N'auth_uid', @value = NULL;
EXEC sp_set_session_context @key = N'email', @value = NULL;
EXEC sp_set_session_context @key = N'app_definer', @value = NULL;`;

let __poolPCv = null;
function __poolPC() {
  if (!__poolPCv) {
    __poolPCv = new __mssqlPC.ConnectionPool({
      server: process.env.AZURE_SQL_SERVER, database: process.env.AZURE_SQL_DATABASE,
      user: process.env.AZURE_SQL_SISTEMA_USER, password: process.env.AZURE_SQL_SISTEMA_PASSWORD,
      options: { encrypt: true }, pool: { max: 2, min: 0, idleTimeoutMillis: 30000 },
      connectionTimeout: 60000, requestTimeout: 120000,
    }).connect().catch((e) => { __poolPCv = null; throw e; });
  }
  return __poolPCv;
}

let __tokPC = null;
async function __graphTokenPC() {
  if (__tokPC && __tokPC.until > Date.now()) return __tokPC.token;
  const e = process.env;
  if (e.MSGRAPH_TENANT_ID && e.MSGRAPH_CLIENT_ID && e.MSGRAPH_CLIENT_SECRET) {
    const r = await fetch(`https://login.microsoftonline.com/${e.MSGRAPH_TENANT_ID}/oauth2/v2.0/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: e.MSGRAPH_CLIENT_ID,
        client_secret: e.MSGRAPH_CLIENT_SECRET, scope: 'https://graph.microsoft.com/.default' }),
    });
    if (!r.ok) throw new Error(`Graph token ${r.status}: ${await r.text()}`);
    const j = await r.json();
    __tokPC = { token: j.access_token, until: Date.now() + (j.expires_in - 120) * 1000 };
  } else {
    if (!e.IDENTITY_ENDPOINT || !e.IDENTITY_HEADER) throw new Error('Graph: sin MSGRAPH_* ni identidad administrada');
    const r = await fetch(`${e.IDENTITY_ENDPOINT}?resource=${encodeURIComponent('https://graph.microsoft.com')}&api-version=2019-08-01`,
      { headers: { 'X-IDENTITY-HEADER': e.IDENTITY_HEADER } });
    if (!r.ok) throw new Error(`Graph token (identidad) ${r.status}: ${await r.text()}`);
    const j = await r.json();
    __tokPC = { token: j.access_token, until: Number(j.expires_on) * 1000 - 120000 };
  }
  return __tokPC.token;
}

async function __enviarPC(to, subject, html) {
  const token = await __graphTokenPC();
  const rc = (xs) => xs.map((address) => ({ emailAddress: { address } }));
  const r = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(process.env.MAIL_NOREPLY_FROM)}/sendMail`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: { subject, body: { contentType: 'HTML', content: html }, toRecipients: rc(to) }, saveToSentItems: false }),
  });
  if (!r.ok) throw new Error(`Graph sendMail ${r.status}: ${await r.text()}`);
}

async function __marcarPC(pool, clave, tipo, solId, destinos, error) {
  await pool.request()
    .input('c', __mssqlPC.NVarChar(120), clave).input('t', __mssqlPC.NVarChar(20), tipo)
    .input('s', __mssqlPC.NVarChar(36), solId ? String(solId) : null)
    .input('d', __mssqlPC.NVarChar(2000), destinos ? String(destinos).slice(0, 2000) : null)
    .input('e', __mssqlPC.NVarChar(500), error ? String(error).slice(0, 500) : null)
    .query(`${__RESETPC}\nEXEC dbo.prc_correo_marcar @p_clave = @c, @p_tipo = @t, @p_solicitud_id = @s, @p_destinos = @d, @p_error = @e;`);
}

const __fechaPC = (v) => {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d.getTime())) return __escPC(v);
  const l = new Date(d.getTime() - 5 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(l.getUTCDate())}/${p(l.getUTCMonth() + 1)}/${l.getUTCFullYear()}`;
};
const __filaPC = (k, v) => `<tr><td style="padding:4px 12px 4px 0;color:#555">${k}</td><td style="padding:4px 0"><b>${v}</b></td></tr>`;
const __piePC = '<p style="color:#888;font-size:12px">Aviso automático de Gloval One (Pricing Perú). No responder a este correo.</p>';

function __htmlOfertaPC(o) {
  const ruta = [o.origen, o.destino].filter(Boolean).map(__escPC).join(' → ');
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">
<p>Hola ${__escPC(o.comercial_nombre ?? '')},</p>
<p>Pricing${o.pricing_nombre ? ` (${__escPC(o.pricing_nombre)})` : ''} dejó <b>lista la oferta</b>${o.codigo_rt ? ` del retrabajo <b>${__escPC(o.codigo_rt)}</b>` : ''}
para <b>${__escPC(o.cliente_nombre)}</b>. Ya la puedes enviar al cliente.</p>
<table style="border-collapse:collapse">
${__filaPC('Solicitud', __escPC(o.numero))}
${o.ref_pricing ? __filaPC('Ref. Pricing', __escPC(o.ref_pricing)) : ''}
${__filaPC('Servicio', __escPC([o.servicio, o.impo_expo].filter(Boolean).join(' ')))}
${ruta ? __filaPC('Ruta', ruta) : ''}
${o.incoterm ? __filaPC('Incoterm', __escPC(o.incoterm)) : ''}
${o.quote_number ? __filaPC('Cotización Gloval One', __escPC(o.quote_number)) : ''}
${o.vigente_hasta ? __filaPC('Vigente hasta', __fechaPC(o.vigente_hasta)) : ''}
${o.respuesta ? __filaPC('Comentario de Pricing', __escPC(o.respuesta)) : ''}
</table>
<p><a href="https://gloval1.com">Abrir Gloval One</a> &gt; Customer Service &gt; Pricing (Perú). Al enviarla, regístralo para que empiece el seguimiento.</p>
${__piePC}
</div>`;
}

async function __correoOfertasPC() {
  const pool = await __poolPC();
  const filas = (await pool.request().query(`${__RESETPC}\nEXEC dbo.prc_correo_ofertas_pendientes;`)).recordset ?? [];
  let enviados = 0, fallidos = 0, sinCorreo = 0;
  for (const o of filas) {
    const to = __mailPC(o.comercial_email);
    if (!to.length) { sinCorreo++; await __marcarPC(pool, o.clave, 'OFERTA_LISTA', o.solicitud_id, null, 'sin correo del comercial'); continue; }
    try {
      await __enviarPC(to, `Oferta lista de Pricing: ${o.numero} ${o.cliente_nombre ?? ''}`.trim(), __htmlOfertaPC(o));
      enviados++;
      await __marcarPC(pool, o.clave, 'OFERTA_LISTA', o.solicitud_id, to.join(';'), null);
    } catch (e) {
      fallidos++; // sin marcar: se reintenta en la próxima corrida
      console.error('[pricing-correo-ofertas] fallo', o.numero, e instanceof Error ? e.message : String(e));
    }
  }
  if (filas.length) console.log('[pricing-correo-ofertas]', JSON.stringify({ pendientes: filas.length, enviados, fallidos, sinCorreo }));
  return { pendientes: filas.length, enviados, fallidos, sinCorreo };
}

function __semanaPasadaPC(hoy = new Date()) {
  const lima = new Date(hoy.getTime() - 5 * 3600000);
  const dow = (lima.getUTCDay() + 6) % 7; // 0 = lunes
  const lunes = new Date(Date.UTC(lima.getUTCFullYear(), lima.getUTCMonth(), lima.getUTCDate() - dow - 7));
  const domingo = new Date(lunes.getTime() + 6 * 86400000);
  return { desde: lunes.toISOString().slice(0, 10), hasta: domingo.toISOString().slice(0, 10) };
}

function __htmlCierresPC(rango, filas) {
  const th = (x) => `<th style="padding:5px 8px;text-align:left;background:#1F3864;color:#fff;font-size:12px">${x}</th>`;
  const td = (x, r) => `<td style="padding:4px 8px;border-bottom:1px solid #eee${r ? ';text-align:right' : ''}">${x}</td>`;
  const por = new Map();
  for (const f of filas) { const k = f.comercial_nombre || '(sin comercial)'; por.set(k, [...(por.get(k) || []), f]); }
  const resumen = (k, l, b) => {
    const g = l.filter((x) => x.resultado === 'GANADO').length, p = l.filter((x) => x.resultado === 'PERDIDO').length;
    const c = l.filter((x) => x.resultado === 'CANCELADO').length;
    const conv = g + p ? `${(Math.round((g / (g + p)) * 1000) / 10).toLocaleString('es-PE')} %` : '-';
    const w = (x) => (b ? `<b>${x}</b>` : x);
    return `<tr>${td(w(__escPC(k)))}${td(w(g), 1)}${td(w(p), 1)}${td(w(c), 1)}${td(w(l.length), 1)}${td(w(conv), 1)}</tr>`;
  };
  const det = filas.map((f) => `<tr>${td(__escPC(f.numero))}${td(__escPC(f.cliente_nombre))}${td(__escPC(f.comercial_nombre ?? ''))}${td(__escPC(f.pricing_nombre ?? ''))}${td(__escPC(f.servicio ?? ''))}${td(__escPC([f.origen, f.destino].filter(Boolean).join(' → ')))}${td(__fechaPC(f.f_cierre))}${td(`<b style="color:${f.resultado === 'GANADO' ? '#067647' : f.resultado === 'PERDIDO' ? '#B42318' : '#555'}">${__escPC(f.resultado)}</b>`)}${td(__escPC(f.motivo_perdida ?? ''))}${td(__escPC(f.ro_numero ?? ''))}</tr>`).join('');
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">
<p>Cierres de Pricing Perú de la semana del <b>${__fechaPC(rango.desde + 'T12:00:00Z')}</b> al <b>${__fechaPC(rango.hasta + 'T12:00:00Z')}</b> (por fecha de cierre).</p>
${filas.length ? `<table style="border-collapse:collapse;font-size:13px">
<tr>${th('Comercial')}${th('Ganadas')}${th('Perdidas')}${th('Canceladas')}${th('Total')}${th('Conversión')}</tr>
${[...por.entries()].map(([k, l]) => resumen(k, l, false)).join('')}
${resumen('TOTAL', filas, true)}
</table>
<p style="font-size:12px;color:#555">Conversión = ganadas / (ganadas + perdidas).</p>
<p><b>Detalle</b></p>
<table style="border-collapse:collapse;font-size:12px">
<tr>${th('N°')}${th('Cliente')}${th('Comercial')}${th('Pricing')}${th('Servicio')}${th('Ruta')}${th('Cierre')}${th('Resultado')}${th('Motivo')}${th('RO')}</tr>
${det}
</table>` : '<p><b>No hubo cierres registrados esa semana.</b></p>'}
<p>El Excel está en <a href="https://gloval1.com">Gloval One</a> &gt; Pricing (Perú) &gt; Tablero &gt; "Reporte de cierres semanal".</p>
${__piePC}
</div>`;
}

async function __correoCierresPC(rango = __semanaPasadaPC()) {
  const pool = await __poolPC();
  const clave = `CS:${rango.desde}`;
  const dest = ((await pool.request().input('c', __mssqlPC.NVarChar(120), clave)
    .query(`${__RESETPC}\nEXEC dbo.prc_correo_destinos_cierres @p_clave = @c;`)).recordset ?? []).map((r) => r.email);
  const to = [...new Set(dest.flatMap(__mailPC).map((x) => x.toLowerCase()))];
  if (!to.length) return { ya_enviado_o_sin_destinos: true, clave };
  const filas = (await pool.request()
    .input('d', __mssqlPC.NVarChar(10), rango.desde).input('h', __mssqlPC.NVarChar(10), rango.hasta)
    .query(`${__RESETPC}\nEXEC dbo.prc_correo_cierres_semana @p_desde = @d, @p_hasta = @h;`)).recordset ?? [];
  await __enviarPC(to, `Pricing Perú: cierres de la semana ${rango.desde} al ${rango.hasta}`, __htmlCierresPC(rango, filas));
  await __marcarPC(pool, clave, 'CIERRES_SEMANA', null, to.join(';'), null);
  console.log('[pricing-correo-cierres]', JSON.stringify({ clave, cierres: filas.length, destinos: to.length }));
  return { clave, cierres: filas.length, destinos: to.length };
}

if (process.env.FN_TIMERS_OFF !== '1') {
  __appPC.timer('pricing-correo-ofertas--cada-10-min', {
    schedule: '0 3-59/10 * * * *',
    handler: async (_t, context) => {
      if (__pausadoPC('pricing-correo-ofertas')) return;
      try { await __correoOfertasPC(); }
      catch (e) { context.error('[pricing-correo-ofertas]', e instanceof Error ? e.message : String(e)); throw e; }
    },
  });
  __appPC.timer('pricing-correo-cierres--lunes', {
    schedule: '0 15 13-20 * * 1',
    handler: async (_t, context) => {
      if (__pausadoPC('pricing-correo-cierres')) return;
      try { await __correoCierresPC(); }
      catch (e) { context.error('[pricing-correo-cierres]', e instanceof Error ? e.message : String(e)); throw e; }
    },
  });
}
// ===== fin PRICING-CORREOS =====
