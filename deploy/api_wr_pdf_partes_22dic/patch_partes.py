import sys
p=sys.argv[1]; s=open(p,encoding="utf-8").read()
def rep(old,new):
    global s
    assert s.count(old)==1, (old[:80], s.count(old))
    s=s.replace(old,new)

# 1) parser de direcciones (modulo magaya-wr-fetch-full)
rep('''function parseCabecera(inner, ahoraIso) {''','''/* WR-PDF-PARTES-22DIC: direccion y contacto de Shipper/Consignee/Supplier del RECIBO (bloques <XAddress> de nivel raiz),
   numero de factura del proveedor y chofer, para que el PDF del WR salga completo como el de Magaya.
   Solo campos de direccion/contacto: NUNCA <Notes> de la entidad (regla Andres 18-dic). */
function bloqueRaizWr(xml, tag) {
  const sinItems = String(xml ?? "").replace(/<Items\\b[^>]*>[\\s\\S]*<\\/Items>/, "");
  const m = sinItems.match(new RegExp(`<${tag}(?:\\\\s[^>]*)?>([\\\\s\\\\S]*?)<\\\\/${tag}>`));
  return m ? m[1] : "";
}
function lineasDireccionWr(b) {
  if (!b) return [];
  const v = (t) => { const m = b.match(new RegExp(`<${t}(?:\\\\s[^>]*)?>([^<]*)<\\\\/${t}>`)); return m ? decodeEntities(m[1]).replace(/\\s+/g, " ").trim() : ""; };
  const out = [];
  for (const m of b.matchAll(/<Street(?:\\s[^>]*)?>([^<]*)<\\/Street>/g)) { const x = decodeEntities(m[1]).replace(/\\s+/g, " ").trim(); if (x) out.push(x); }
  const ciudad = [v("City"), [v("State"), v("ZipCode")].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  if (ciudad) out.push(ciudad);
  if (v("Country")) out.push(v("Country"));
  if (v("ContactName")) out.push("Contact: " + v("ContactName"));
  if (v("ContactPhone")) out.push("Phone: " + v("ContactPhone"));
  if (v("ContactEmail")) out.push("Email: " + v("ContactEmail"));
  return out.slice(0, 9);
}
function partesWr(inner) {
  const nombre = (tag) => { const m = String(inner ?? "").match(new RegExp(`<${tag}>([^<]*)<\\\\/${tag}>`)); return m ? decodeEntities(m[1]).trim() : ""; };
  const parte = (k) => ({ name: nombre(k + "Name") || getNameInBlock(inner, k) || "", lines: lineasDireccionWr(bloqueRaizWr(inner, k + "Address")) });
  return {
    v: 1,
    shipper: parte("Shipper"),
    consignee: parte("Consignee"),
    supplier: parte("Supplier"),
    supplier_invoice: nombre("SupplierInvoiceNumber"),
    driver_name: nombre("DriverName")
  };
}
async function guardarPartesWr(ctx, wrNumber, inner) {
  try {
    const partes = partesWr(inner);
    await putFile(ctx.env, "wh-notices", `_partes/${wrNumber}.json`, Buffer.from(JSON.stringify(partes), "utf8"), "application/json", true);
    return partes;
  } catch (e) {
    console.warn("[WR-PDF-PARTES-22DIC] guardar " + wrNumber + ": " + String(e?.message ?? e).slice(0, 160));
    return null;
  }
}
/* Lee las partes guardadas; si no hay (WR leidos antes del 22-dic), las pide a Magaya UNA vez (1 GetTransaction) y las guarda. */
async function partesWrParaPdf(ctx, wrNumber) {
  try {
    const b = await getFile(ctx.env, "wh-notices", `_partes/${wrNumber}.json`);
    if (b && b.length) return JSON.parse(b.toString("utf8"));
  } catch {
  }
  let ak = null;
  try {
    ak = await startSession(ctx, 15e3);
    if (!ak) return null;
    const r = await soapPost(ctx, "GetTransaction", wrap(`<s0:GetTransaction>${xi("access_key", ak)}${xs("type", "WH")}${xi("flags", "255")}${xs("number", wrNumber)}</s0:GetTransaction>`), 2e4);
    if (!r.ok || r.text?.includes('xsi:nil="1"')) return null;
    const inner = extractTransXml(r.text || "");
    if (!inner) return null;
    return await guardarPartesWr(ctx, wrNumber, inner);
  } catch (e) {
    console.warn("[WR-PDF-PARTES-22DIC] magaya " + wrNumber + ": " + String(e?.message ?? e).slice(0, 160));
    return null;
  } finally {
    if (ak) await endSession(ctx, ak, 1e4).catch(() => {
    });
  }
}
function parseCabecera(inner, ahoraIso) {''')

# 2) fetchFullWr guarda las partes antes de rehacer PDF/cuerpo
rep('''    if (!wrId) return { status: 500, body: { error: "WR update: sin id" } };
    const items = parseItems(inner);''','''    if (!wrId) return { status: 500, body: { error: "WR update: sin id" } };
    await guardarPartesWr(ctx, wr_number, inner);
    const items = parseItems(inner);''')

# 3) generarPdfWr pasa las partes al PDF
rep('''  const logo = await getFile(ctx.env, "wh-notices", "_assets/gloval-logo.jpg").catch(() => null);
  return { filename: `WR ${wrNumber}.pdf`, bytes: buildWrPdf(wr, items, logo) };''','''  const logo = await getFile(ctx.env, "wh-notices", "_assets/gloval-logo.jpg").catch(() => null);
  wr.partes = await partesWrParaPdf(ctx, wrNumber).catch(() => null);
  return { filename: `WR ${wrNumber}.pdf`, bytes: buildWrPdf(wr, items, logo) };''')

# 4) columnas Shipper/Consignee/Carrier/Supplier completas
rep('''  const colBody = (x, valor, ancho) => {
    let y2 = 150;
    for (const line of wrapText(String(valor ?? ""), 8.25, ancho, 6)) {
      t(line, x, y2);
      y2 += 10.5;
    }
    maxY = Math.max(maxY, y2);
  };
  colBody(colX[0], wr.shipper, 120);
  colBody(colX[1], wr.consignee, 125);''','''  const pt = wr.partes || {};
  const colBody = (x, valor, ancho, lineas) => {
    let y2 = 150;
    for (const line of wrapText(String(valor ?? ""), 8.25, ancho, 3)) {
      t(line, x, y2, 8.25, true);
      y2 += 10.5;
    }
    for (const l of lineas || []) for (const line of wrapText(String(l ?? ""), 8.25, ancho, 2)) {
      t(line, x, y2);
      y2 += 10.5;
    }
    maxY = Math.max(maxY, y2);
  };
  colBody(colX[0], pt.shipper?.name || wr.shipper, 125, pt.shipper?.lines);
  colBody(colX[1], pt.consignee?.name || wr.consignee, 130, pt.consignee?.lines);''')

rep('''  t(wr.carrier_pro_number ?? "", colX[2], y3);
  y3 += 12;
  t("Driver's Name", colX[2], y3, 8.25, false, BLUE);
  y3 += 10.5;''','''  t(wr.carrier_pro_number ?? "", colX[2], y3);
  y3 += 12;
  t("Driver's Name", colX[2], y3, 8.25, false, BLUE);
  y3 += 10.5;
  for (const line of wrapText(String(pt.driver_name || ""), 8.25, 125, 2)) {
    t(line, colX[2], y3);
    y3 += 10.5;
  }''')

rep('''  let y4 = 150;
  t(wr.supplier ?? "", colX[3], y4);
  y4 += 12;
  t("Invoice Number", colX[3], y4, 8.25, false, BLUE);
  y4 += 12;''','''  let y4 = 150;
  for (const line of wrapText(String(pt.supplier?.name || wr.supplier || ""), 8.25, 125, 2)) {
    t(line, colX[3], y4);
    y4 += 10.5;
  }
  y4 += 1.5;
  t("Invoice Number", colX[3], y4, 8.25, false, BLUE);
  y4 += 10.5;
  if (pt.supplier_invoice) {
    t(pt.supplier_invoice, colX[3], y4);
    y4 += 10.5;
  }
  y4 += 1.5;''')

# 5) ubicacion no tapada por el cuadrito de estado
rep('''    tC(it.warehouse_zone ?? wr.location_code ?? "", 96, y + 75);''','''    t(it.warehouse_zone ?? wr.location_code ?? "", 62, y + 75);''')
open(p,"w",encoding="utf-8").write(s); print("ok")
