var __G1_QBO_FACT = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // ../../../tmp/apiz/entry.ts
  var entry_exports = {};
  __export(entry_exports, {
    qboFacturar: () => qboFacturar
  });

  // server/functions/qbo/client.ts
  var KV_API = "api-version=7.4";
  var TOKEN_URL = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
  var MINOR = "minorversion=75";
  var kvToken = null;
  async function kvAccessToken() {
    if (kvToken && kvToken.until > Date.now()) return kvToken.token;
    const ep = process.env.IDENTITY_ENDPOINT;
    const hdr = process.env.IDENTITY_HEADER;
    if (!ep || !hdr) throw new Error("QuickBooks: la Function App no tiene identidad administrada (IDENTITY_ENDPOINT)");
    const res = await fetch(`${ep}?resource=${encodeURIComponent("https://vault.azure.net")}&api-version=2019-08-01`, {
      headers: { "X-IDENTITY-HEADER": hdr }
    });
    if (!res.ok) throw new Error(`Key Vault token (identidad) ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const j = await res.json();
    const exp = Number(j.expires_on) * 1e3;
    kvToken = { token: j.access_token, until: Number.isFinite(exp) && exp > 0 ? exp - 12e4 : Date.now() + 20 * 6e4 };
    return kvToken.token;
  }
  async function kvGet(vault, name) {
    const res = await fetch(`${vault}/secrets/${name}?${KV_API}`, { headers: { Authorization: `Bearer ${await kvAccessToken()}` } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Key Vault: no se pudo leer ${name} (${res.status})`);
    const j = await res.json();
    return { value: j.value, tags: j.tags };
  }
  async function kvSet(vault, name, value, tags) {
    const res = await fetch(`${vault}/secrets/${name}?${KV_API}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${await kvAccessToken()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ value, tags })
    });
    if (!res.ok) throw new Error(`Key Vault: no se pudo guardar ${name} (${res.status})`);
  }
  function qboEnv(ctx) {
    const e = (process.env.QBO_ENV ?? "sandbox").toLowerCase();
    if (e !== "sandbox" && e !== "production") throw new Error(`QBO_ENV inv\xE1lido: ${e}`);
    return e;
  }
  function confVault(ctx) {
    const env = qboEnv(ctx);
    const vault = ctx.env("QBO_KEYVAULT_URL").replace(/\/+$/, "");
    const pref = process.env.QBO_KV_PREFIX ?? `qbo-${env}`;
    if (!/^[a-z0-9-]+$/.test(pref)) throw new Error("QBO_KV_PREFIX inv\xE1lido");
    return { env, vault, p: `${pref}-` };
  }
  var DESCONECTADO = "desconectado";
  async function conBloqueoToken(ctx, env, fn) {
    const pool = await ctx.pool();
    const tx = new ctx.sql.Transaction(pool);
    await tx.begin();
    try {
      const lock = await new ctx.sql.Request(tx).input("r", ctx.sql.NVarChar(255), `qbo-token-${env}`).query(`DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource = @r, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 60000; SELECT @rc AS rc;`);
      if ((lock.recordset[0]?.rc ?? -1) < 0) throw new Error("QuickBooks: no se pudo tomar el bloqueo del token");
      const r = await fn();
      await tx.commit();
      return r;
    } catch (e) {
      try {
        await tx.rollback();
      } catch {
      }
      throw e;
    }
  }
  async function conectar(ctx, forzarRefresh = false, margenMin = 5) {
    const { env, vault, p } = confVault(ctx);
    const realm = (await kvGet(vault, `${p}realm-id`))?.value;
    if (!realm) throw new Error(`Key Vault: falta ${p}realm-id`);
    const base = env === "sandbox" ? "https://sandbox-quickbooks.api.intuit.com" : "https://quickbooks.api.intuit.com";
    const vigente = async () => {
      const at = await kvGet(vault, `${p}access-token`);
      const exp = Date.parse(at?.tags?.expires_at ?? "");
      return at && Number.isFinite(exp) && exp - Date.now() > margenMin * 6e4 ? at.value : null;
    };
    if (process.env.QBO_TOKEN_OWNER !== "1") {
      for (let i = 0; i < 12; i++) {
        const t = await vigente();
        if (t && !(forzarRefresh && i === 0)) return { env, realm, base, token: t };
        await new Promise((r) => setTimeout(r, Number(process.env.QBO_TOKEN_WAIT_MS ?? 2e4)));
      }
      throw new Error("QuickBooks: el token de acceso est\xE1 vencido y nadie lo renov\xF3 (el cargador es el due\xF1o del refresco)");
    }
    if (!forzarRefresh) {
      const t = await vigente();
      if (t) return { env, realm, base, token: t };
    }
    return conBloqueoToken(ctx, env, async () => {
      if (!forzarRefresh) {
        const t = await vigente();
        if (t) return { env, realm, base, token: t };
      }
      const [cid, csec, rt] = await Promise.all([kvGet(vault, `${p}client-id`), kvGet(vault, `${p}client-secret`), kvGet(vault, `${p}refresh-token`)]);
      if (!cid?.value || !csec?.value || !rt?.value) throw new Error(`Key Vault: faltan claves ${p}client-id / client-secret / refresh-token`);
      if (rt.value === DESCONECTADO) throw new Error("QuickBooks est\xE1 desconectado. Usa \xABConectar QuickBooks\xBB en Finanzas \u2192 QuickBooks.");
      const res = await fetch(TOKEN_URL, {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${cid.value}:${csec.value}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json"
        },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: rt.value })
      });
      if (!res.ok) {
        const tid = res.headers.get("intuit_tid");
        throw new Error(`QuickBooks: refresh del token fall\xF3 (HTTP ${res.status}${tid ? `, intuit_tid ${tid}` : ""}). Si es invalid_grant hay que volver a conectar QuickBooks.`);
      }
      const tok = await res.json();
      if (tok.refresh_token && tok.refresh_token !== rt.value) {
        await kvSet(vault, `${p}refresh-token`, tok.refresh_token, { rotated_at: (/* @__PURE__ */ new Date()).toISOString(), rotated_by: "gloval-one-api" });
      }
      const exp = new Date(Date.now() + (tok.expires_in ?? 3600) * 1e3).toISOString();
      await kvSet(vault, `${p}access-token`, tok.access_token, { expires_at: exp, by: "gloval-one-api" });
      return { env, realm, base, token: tok.access_token };
    });
  }
  async function qboGet(ctx, conn, path, params = {}) {
    const qs = new URLSearchParams(params).toString();
    const url = `${conn.base}/v3/company/${conn.realm}/${path}?${qs ? qs + "&" : ""}${MINOR}`;
    let refreshed = false;
    for (let intento = 0; intento < 6; intento++) {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${conn.token}`, Accept: "application/json" } });
      if (res.ok) return await res.json();
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        const c = await conectar(ctx, true);
        conn.token = c.token;
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, Math.min(3e4, 1e3 * 2 ** intento)));
        continue;
      }
      const txt = (await res.text()).slice(0, 400);
      const tid = res.headers.get("intuit_tid");
      throw new Error(`QuickBooks ${path}: HTTP ${res.status}${tid ? ` (intuit_tid ${tid})` : ""} ${txt}`);
    }
    throw new Error(`QuickBooks ${path}: sin respuesta tras varios intentos`);
  }
  async function qboPost(ctx, conn, path, body, requestId, params = {}) {
    const qs = new URLSearchParams({ ...params, requestid: requestId.slice(0, 50) }).toString();
    const url = `${conn.base}/v3/company/${conn.realm}/${path}?${qs}&${MINOR}`;
    let refreshed = false;
    for (let intento = 0; intento < 6; intento++) {
      let res;
      try {
        res = await fetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${conn.token}`, Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(6e4)
        });
      } catch (e) {
        if (intento === 5) throw e;
        await new Promise((r) => setTimeout(r, Math.min(3e4, 1e3 * 2 ** intento)));
        continue;
      }
      if (res.ok) return await res.json();
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        const c = await conectar(ctx, true);
        conn.token = c.token;
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, Math.min(3e4, 1e3 * 2 ** intento)));
        continue;
      }
      const txt = await res.text();
      let det = txt.slice(0, 600);
      try {
        const e = JSON.parse(txt)?.Fault?.Error?.[0];
        if (e) det = `${e.code ?? ""} ${e.Message ?? ""}: ${e.Detail ?? ""}`.trim();
      } catch {
      }
      const tid = res.headers.get("intuit_tid");
      throw new QboError(`QuickBooks ${path}: HTTP ${res.status}${tid ? ` (intuit_tid ${tid})` : ""} ${det}`, res.status, det);
    }
    throw new Error(`QuickBooks ${path}: sin respuesta tras varios intentos`);
  }
  var QboError = class extends Error {
    constructor(msg, status, detalle) {
      super(msg);
      this.status = status;
      this.detalle = detalle;
    }
  };

  // server/functions/qbo/facturar-payload.ts
  var MARCA = (id) => `G1:${id.toLowerCase()}`;
  function qEsc(s) {
    return s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  }
  function nombreQbo(s, max = 100) {
    return s.replace(/[:\t\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
  }
  function nombreHouse(h) {
    const hbl = (h.hbl || h.house_numero || "").trim();
    const mbl = (h.mbl || "").trim();
    if (!hbl) throw new Error("La house no tiene HBL ni n\xFAmero");
    return nombreQbo(mbl ? `${hbl} - ${mbl}` : hbl);
  }
  var r2 = (n) => Math.round(n * 100) / 100;
  function nota(d) {
    const partes = [MARCA(d.id), `${d.clase} ${d.numero}`];
    if (d.carpeta_numero) partes.push(`Carpeta ${d.carpeta_numero}`);
    if (d.mbl) partes.push(`MBL ${d.mbl}`);
    if (d.hbl) partes.push(`HBL ${d.hbl}`);
    if (d.memo) partes.push(d.memo);
    return partes.join(" | ").slice(0, 4e3);
  }
  function validar(d) {
    const err = [];
    if (!d.lineas?.length) err.push("sin l\xEDneas");
    const suma = r2((d.lineas ?? []).reduce((a, l) => a + Number(l.monto || 0), 0));
    if (Math.abs(suma - r2(Number(d.total))) > 5e-3) err.push(`las l\xEDneas suman ${suma.toFixed(2)} y el total es ${Number(d.total).toFixed(2)}`);
    if (d.total_doc != null && Math.abs(r2(Number(d.total_doc)) - r2(Number(d.total))) > 5e-3) {
      err.push(`el total del documento (${Number(d.total_doc).toFixed(2)}) no es igual a su total en USD (${Number(d.total).toFixed(2)}): revisa el tipo de cambio`);
    }
    if (!d.lineas?.length && d.clase === "BILL") err.push("el costo del master no tiene houses activas para repartirse");
    for (const l of d.lineas ?? []) {
      if (Number(l.monto) < 0) err.push(`l\xEDnea ${l.linea}: monto negativo`);
      if (d.clase === "FACTURA" && !l.item_id) err.push(`l\xEDnea ${l.linea}: el concepto ${l.concepto} no existe en QuickBooks`);
      if (d.clase === "BILL" && !l.cuenta_id) err.push(`l\xEDnea ${l.linea}: el concepto ${l.concepto} no tiene cuenta en QuickBooks`);
      const esperado = d.clase === "FACTURA" ? "INGRESO" : "COSTO";
      if (l.concepto_tipo && l.concepto_tipo !== esperado) err.push(`l\xEDnea ${l.linea}: ${l.concepto} es un concepto de ${l.concepto_tipo.toLowerCase()}, no de ${esperado.toLowerCase()}`);
      if (Number(l.monto) === 0) err.push(`l\xEDnea ${l.linea}: monto 0`);
    }
    return err;
  }
  function invoicePayload(d, qboHouseId) {
    return {
      CustomerRef: { value: qboHouseId },
      DocNumber: d.numero.slice(0, 21),
      TxnDate: d.fecha,
      ...d.vence ? { DueDate: d.vence } : {},
      PrivateNote: nota(d),
      ...d.memo ? { CustomerMemo: { value: d.memo.slice(0, 1e3) } } : {},
      Line: d.lineas.map((l) => {
        let qty = Number(l.cantidad ?? 1) || 1;
        const amt = r2(Number(l.monto));
        let up = Math.round(amt / qty * 1e6) / 1e6;
        if (Math.abs(qty * up - amt) >= 5e-3) {
          qty = 1;
          up = amt;
        }
        return {
          LineNum: l.linea,
          Amount: amt,
          DetailType: "SalesItemLineDetail",
          Description: (l.descripcion || l.concepto).slice(0, 4e3),
          SalesItemLineDetail: {
            ItemRef: { value: l.item_id },
            Qty: qty,
            UnitPrice: up
          }
        };
      })
    };
  }
  function billPayload(d, houseRefs) {
    if (!d.qbo_vendor_id) throw new Error("el proveedor no est\xE1 enlazado a QuickBooks");
    return {
      VendorRef: { value: d.qbo_vendor_id },
      // DocNumber = factura del proveedor (así la reconocen en el estado de cuenta); si no hay, el número G1.
      DocNumber: docNumberBill(d),
      TxnDate: d.fecha,
      ...d.vence ? { DueDate: d.vence } : {},
      PrivateNote: nota(d),
      Line: d.lineas.map((l) => {
        const cust = l.house_id ? houseRefs.get(l.house_id) : void 0;
        return {
          LineNum: l.linea,
          Amount: r2(Number(l.monto)),
          DetailType: "AccountBasedExpenseLineDetail",
          Description: (l.descripcion || l.concepto).slice(0, 4e3),
          AccountBasedExpenseLineDetail: {
            AccountRef: { value: l.cuenta_id },
            ...cust ? { CustomerRef: { value: cust }, BillableStatus: "NotBillable" } : {}
          }
        };
      })
    };
  }
  function adoptar(encontrados, id, vendorId) {
    const marca = MARCA(id).toLowerCase();
    const propios = encontrados.filter((x) => String(x.PrivateNote ?? "").toLowerCase().includes(marca));
    if (propios.length) return { qboId: String(propios[0].Id), ajeno: false };
    const mismos = (vendorId ? encontrados.filter((x) => String(x.VendorRef?.value) === String(vendorId)) : encontrados).filter((x) => !/(^|\W)g1:[0-9a-f-]{36}/i.test(String(x.PrivateNote ?? "")));
    return { qboId: null, ajeno: mismos.length > 0 };
  }
  function docNumberBill(d) {
    return (d.ref_proveedor || d.numero).slice(0, 21);
  }
  function nombreHouseOtroCliente(base, cliente) {
    const suf = ` (${nombreQbo(cliente, 40)})`;
    return nombreQbo(base.slice(0, 100 - suf.length) + suf);
  }

  // server/functions/qbo/qbo-facturar.ts
  async function exec(ctx, sqlText, inputs) {
    const pool = await ctx.pool();
    const req = pool.request();
    for (const [k, v] of Object.entries(inputs)) {
      if (typeof v === "number") req.input(k, ctx.sql.Int, v);
      else if (typeof v === "boolean") req.input(k, ctx.sql.Bit, v);
      else req.input(k, ctx.sql.NVarChar(ctx.sql.MAX), v);
    }
    return req.query(sqlText);
  }
  async function guardarMapa(ctx, realm, tipo, g1Id, g1Id2, qboId, metodo) {
    await exec(
      ctx,
      "EXEC dbo.qbo_map_guardar @realm=@realm, @g1_tipo=@t, @g1_id=@g, @g1_id2=@g2, @qbo_kind=@k, @qbo_id=@q, @metodo=@m;",
      { realm, t: tipo, g: g1Id, g2: g1Id2, k: "Customer", q: qboId, m: metodo }
    );
  }
  async function resultado(ctx, id, op, ok, qboId, error) {
    await exec(ctx, "EXEC dbo.qbo_doc_resultado @id=@id, @ok=@ok, @qbo_id=@q, @error=@e, @op=@op;", { id, ok, q: qboId, e: error, op });
  }
  async function query(ctx, conn, q) {
    return (await qboGet(ctx, conn, "query", { query: q }))?.QueryResponse ?? {};
  }
  async function porNombre(ctx, conn, entity, nombre) {
    const r = await query(ctx, conn, `SELECT * FROM ${entity} WHERE DisplayName = '${qEsc(nombre)}' AND Active IN (true, false)`);
    return r[entity] ?? [];
  }
  function activo(x, que) {
    if (x.Active === false) throw new Error(`${que} "${x.DisplayName}" est\xE1 INACTIVO en QuickBooks: react\xEDvalo all\xE1 y reintenta`);
    return x;
  }
  async function asegurarCliente(ctx, conn, cache, clientId, nombre, mapeado) {
    if (mapeado) return mapeado;
    const c = cache.get(`C:${clientId}`);
    if (c) return c;
    const dn = nombreQbo(nombre);
    if (!dn) throw new Error("El cliente no tiene nombre");
    const mismo = await porNombre(ctx, conn, "Customer", dn);
    const hay = mismo.filter((x) => !x.Job && !x.ParentRef);
    let id;
    let metodo;
    if (hay.length) {
      id = String(activo(hay[0], "El cliente").Id);
      metodo = "NOMBRE";
    } else {
      const tomado = mismo.length > 0 || (await porNombre(ctx, conn, "Vendor", dn)).length > 0 || (await porNombre(ctx, conn, "Employee", dn)).length > 0;
      const nombre2 = tomado ? nombreQbo(`${dn.slice(0, 96)} (C)`) : dn;
      if (tomado) {
        const ya = (await porNombre(ctx, conn, "Customer", nombre2)).filter((x) => !x.Job && !x.ParentRef);
        if (ya.length) {
          id = String(activo(ya[0], "El cliente").Id);
          await guardarMapa(ctx, conn.realm, "CLIENT", clientId, null, id, "NOMBRE");
          cache.set(`C:${clientId}`, id);
          return id;
        }
      }
      const nuevo = await qboPost(ctx, conn, "customer", { DisplayName: nombre2, CompanyName: dn.slice(0, 100), Notes: `G1:client:${clientId}` }, `cli-${clientId}-${nombre2.length}`);
      id = String(nuevo.Customer.Id);
      metodo = "CREADO";
    }
    await guardarMapa(ctx, conn.realm, "CLIENT", clientId, null, id, metodo);
    cache.set(`C:${clientId}`, id);
    return id;
  }
  async function asegurarHouse(ctx, conn, cache, h, parentId) {
    const key = `H:${h.house_id}:${h.client_id}`;
    if (h.qbo_house_id) return h.qbo_house_id;
    const c = cache.get(key);
    if (c) return c;
    const base = nombreHouse(h);
    let id = null;
    let metodo = "NOMBRE";
    for (const dn of [base, nombreHouseOtroCliente(base, h.cliente_nombre || parentId)]) {
      const mismo = await porNombre(ctx, conn, "Customer", dn);
      const propio = mismo.find((x) => String(x.ParentRef?.value ?? "") === parentId);
      if (propio) {
        id = String(activo(propio, "El subcliente").Id);
        break;
      }
      if (mismo.length || (await porNombre(ctx, conn, "Vendor", dn)).length) continue;
      const nuevo = await qboPost(ctx, conn, "customer", {
        DisplayName: dn,
        ParentRef: { value: parentId },
        Job: true,
        BillWithParent: true,
        Notes: `G1:house:${h.house_id}`
      }, `house-${h.house_id}-${parentId}`.slice(0, 50));
      id = String(nuevo.Customer.Id);
      metodo = "CREADO";
      break;
    }
    if (!id) throw new Error(`No se pudo crear el subcliente de la house ${base}: el nombre ya est\xE1 tomado en QuickBooks`);
    await guardarMapa(ctx, conn.realm, "HOUSE", h.house_id, h.client_id, id, metodo);
    cache.set(key, id);
    return id;
  }
  async function asegurarVendor(ctx, conn, d) {
    if (d.qbo_vendor_id) return d.qbo_vendor_id;
    const hay = await porNombre(ctx, conn, "Vendor", nombreQbo(d.entidad_nombre));
    if (hay.length === 1) activo(hay[0], "El proveedor");
    if (hay.length !== 1) {
      throw new Error(hay.length ? `Hay ${hay.length} proveedores "${d.entidad_nombre}" en QuickBooks: elige el correcto en el cargo` : `El proveedor "${d.entidad_nombre}" no existe en QuickBooks: cr\xE9alo all\xE1 o elige uno existente en el cargo`);
    }
    const id = String(hay[0].Id);
    await exec(ctx, "EXEC dbo.qbo_doc_vendor_guardar @id=@id, @qbo_vendor_id=@v;", { id: d.id, v: id });
    return id;
  }
  async function buscarExistente(ctx, conn, entity, docNumber, d, vendorId) {
    const r = await query(ctx, conn, `SELECT * FROM ${entity} WHERE DocNumber = '${qEsc(docNumber)}'`);
    return adoptar(r[entity] ?? [], d.id, vendorId);
  }
  async function enviar(ctx, conn, cache, d) {
    const err = validar(d);
    if (Number(d.impuesto ?? 0) !== 0 || d.lineas.some((l) => Number(l.impuesto_pct ?? 0) !== 0)) {
      err.push("QuickBooks USA no maneja impuestos: el documento tiene impuesto");
    }
    if (err.length) throw new Error(err.join("; "));
    const rid = `${d.id}-${d.qbo_intentos}`;
    if (d.clase === "FACTURA") {
      if (!d.client_id || !d.house_id) throw new Error("La factura no tiene cliente o house");
      const parent = await asegurarCliente(ctx, conn, cache, d.client_id, d.cliente_nombre || d.entidad_nombre, d.qbo_customer_id);
      const sub = await asegurarHouse(ctx, conn, cache, {
        house_id: d.house_id,
        client_id: d.client_id,
        cliente_nombre: d.cliente_nombre,
        hbl: d.hbl,
        house_numero: d.house_numero,
        mbl: d.mbl,
        qbo_house_id: d.qbo_house_id
      }, parent);
      const ya2 = await buscarExistente(ctx, conn, "Invoice", d.numero.slice(0, 21), d);
      if (ya2.qboId) return ya2.qboId;
      if (ya2.ajeno) throw new Error(`Ya existe en QuickBooks una factura ${d.numero} que no es de Gloval One`);
      const r3 = await qboPost(ctx, conn, "invoice", invoicePayload(d, sub), rid);
      return String(r3.Invoice.Id);
    }
    const vendor = await asegurarVendor(ctx, conn, d);
    d.qbo_vendor_id = vendor;
    const refs = /* @__PURE__ */ new Map();
    for (const l of d.lineas) {
      if (!l.house_id || refs.has(l.house_id)) continue;
      if (!l.client_id) continue;
      const parent = await asegurarCliente(ctx, conn, cache, l.client_id, l.cliente_nombre || "", l.qbo_customer_id ?? null);
      refs.set(l.house_id, await asegurarHouse(ctx, conn, cache, {
        house_id: l.house_id,
        client_id: l.client_id,
        cliente_nombre: l.cliente_nombre,
        hbl: l.hbl,
        house_numero: l.house_numero,
        mbl: d.mbl,
        qbo_house_id: l.qbo_house_id
      }, parent));
    }
    const docNumber = docNumberBill(d);
    const ya = await buscarExistente(ctx, conn, "Bill", docNumber, d, vendor);
    if (ya.qboId) return ya.qboId;
    if (ya.ajeno) throw new Error(`El proveedor ya tiene en QuickBooks un bill ${docNumber} (\xBFduplicado?)`);
    const r = await qboPost(ctx, conn, "bill", billPayload(d, refs), rid);
    return String(r.Bill.Id);
  }
  async function anular(ctx, conn, d) {
    const entity = d.clase === "FACTURA" ? "Invoice" : "Bill";
    let qboId = d.qbo_id ?? null;
    if (!qboId) {
      const docNumber = d.clase === "FACTURA" ? d.numero.slice(0, 21) : docNumberBill(d);
      qboId = (await buscarExistente(ctx, conn, entity, docNumber, d)).qboId;
      if (!qboId) return null;
    }
    let actual;
    try {
      actual = (await qboGet(ctx, conn, `${entity.toLowerCase()}/${qboId}`))?.[entity];
    } catch (e) {
      if (/Object Not Found|"610"|\b610\b/i.test(e.message)) return qboId;
      throw e;
    }
    if (!actual) return qboId;
    const nota2 = String(actual.PrivateNote ?? "");
    if (d.clase === "FACTURA" && d.qbo_id && /^voided/i.test(nota2) && Number(actual.TotalAmt) === 0) return qboId;
    if (!nota2.toLowerCase().includes(MARCA(d.id).toLowerCase())) {
      throw new Error(`El ${entity} ${qboId} de QuickBooks no tiene la marca de este documento: no se toca`);
    }
    if (Number(actual.Balance ?? actual.TotalAmt) < Number(actual.TotalAmt) - 5e-3 || (actual.LinkedTxn ?? []).length) {
      throw new Error(`El ${entity} ${qboId} ya tiene pagos o cr\xE9ditos aplicados en QuickBooks: qu\xEDtalos all\xE1 (o haz una nota de cr\xE9dito) antes de anular`);
    }
    await qboPost(
      ctx,
      conn,
      entity.toLowerCase(),
      { Id: actual.Id, SyncToken: actual.SyncToken },
      `anular-${d.id}-${d.qbo_intentos}`,
      { operation: d.clase === "FACTURA" ? "void" : "delete" }
    );
    return qboId;
  }
  async function correrFacturar(ctx) {
    const pool = await ctx.pool();
    const lockTx = new ctx.sql.Transaction(pool);
    await lockTx.begin();
    const lk = await new ctx.sql.Request(lockTx).query(
      `DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource = N'qbo-facturar', @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 0; SELECT @rc AS rc;`
    );
    if ((lk.recordset[0]?.rc ?? -1) < 0) {
      await lockTx.rollback();
      return { ok: true, ocupado: true, mensaje: "Ya hay un env\xEDo a QuickBooks en curso" };
    }
    try {
      const conn = await conectar(ctx);
      const esperado = process.env.QBO_REALM_ESPERADO;
      if (esperado && conn.realm !== esperado) throw new Error(`QuickBooks conectado a otra empresa (${conn.realm})`);
      const r = await exec(ctx, "EXEC dbo.qbo_doc_pendientes @realm=@realm;", { realm: conn.realm });
      const raw = r.recordset?.[0]?.docs;
      const docs = raw ? JSON.parse(raw) : [];
      const cache = /* @__PURE__ */ new Map();
      const res = { ok: true, enviados: 0, anulados: 0, errores: [] };
      for (const d of docs) {
        d.lineas = Array.isArray(d.lineas) ? d.lineas : [];
        try {
          if (d.qbo_estado === "ANULAR") {
            const id = await anular(ctx, conn, d);
            await resultado(ctx, d.id, "ANULAR", true, id, null);
            res.anulados++;
          } else {
            const id = await enviar(ctx, conn, cache, d);
            await resultado(ctx, d.id, "ENVIAR", true, id, null);
            res.enviados++;
          }
        } catch (e) {
          const msg = e.message.slice(0, 2e3);
          res.errores.push({ numero: d.numero, error: msg });
          await resultado(ctx, d.id, d.qbo_estado === "ANULAR" ? "ANULAR" : "ENVIAR", false, null, msg);
        }
      }
      if (docs.length) ctx.log("[qbo-facturar]", res);
      return res;
    } finally {
      try {
        await lockTx.commit();
      } catch {
      }
    }
  }
  var qboFacturar = {
    name: "qbo-facturar",
    access: "user",
    schedules: process.env.QBO_FACTURAR_ON === "1" ? [{ id: "qbo-facturar", cron: "0 */5 * * * *" }] : [],
    run: async (ctx) => {
      if (process.env.QBO_FACTURAR_ON !== "1") return { ok: false, mensaje: "El env\xEDo a QuickBooks est\xE1 apagado (QBO_FACTURAR_ON)" };
      return correrFacturar(ctx);
    }
  };
  return __toCommonJS(entry_exports);
})();
