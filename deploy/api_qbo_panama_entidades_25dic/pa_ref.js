// ===== QBO-PA-ENTIDADES-REFRESCAR (25-dic-2026) =====
// Baja de Magaya Panamá la lista de entidades (GetEntities) y la guarda en magaya-archivo PA/_entidades/<hoy>.xml.gz,
// para que /api/qbo-panama-clientes complete y cree en QBO los clientes/proveedores nuevos o cambiados cada día.
// No toca _estado/PA.json (cursores de la copia). POST /api/qbo-panama-entidades-refrescar {}.
import { app as __appQPR } from '@azure/functions';
async function __qprRefrescar() {
  const cfg = __MA.oficinas.PA;
  const cli = new __MaCliente(cfg.url, process.env[cfg.u], process.env[cfg.p]);
  if (!cli.user || !cli.pass) throw new Error('faltan credenciales Magaya PA');
  let ultimoError = null;
  for (let intento = 0; intento < 4; intento++) {
    try {
      await cli.start();
      try {
        const t = await cli.call('GetEntities', `<s0:GetEntities>${__maXi('access_key', cli.ak)}${__maXi('flags', '0')}${__maXs('start_with', '')}</s0:GetEntities>`, 280000);
        const m = t.match(/<(?:\w+:)?entity_list_xml[^>]*>([\s\S]*?)<\/(?:\w+:)?entity_list_xml>/);
        const xml = m ? __maDec(m[1]) : '';
        const n = __maDocs(xml).length;
        if (!n) throw new Error('GetEntities sin entidades: ' + t.slice(0, 160));
        const hoy = new Date().toISOString().slice(0, 10);
        await __maPut(`PA/_entidades/${hoy}.xml.gz`, __gzipMA(Buffer.from(xml, 'utf8')), 'application/gzip');
        return { ok: true, ruta: `PA/_entidades/${hoy}.xml.gz`, entidades: n, bytes: xml.length, intentos: intento + 1 };
      } finally { await cli.end(); }
    } catch (e) {
      ultimoError = e;
      if (!(e instanceof __MaDenied)) break;
      await new Promise((r) => setTimeout(r, 15000));
    }
  }
  throw ultimoError;
}
__appQPR.http('qbo-panama-entidades-refrescar', {
  methods: ['POST'], authLevel: 'anonymous', route: 'api/qbo-panama-entidades-refrescar',
  handler: async (req) => {
    const k = process.env.FN_SYSTEM_KEY;
    if (!k || req.headers.get('x-gloval-system-key') !== k) return { status: 401, jsonBody: { error: 'No autorizado' } };
    try { return { jsonBody: await __qprRefrescar() }; }
    catch (e) { return { status: 500, jsonBody: { error: String(e.message || e).slice(0, 800) } }; }
  },
});
// ===== fin QBO-PA-ENTIDADES-REFRESCAR =====
