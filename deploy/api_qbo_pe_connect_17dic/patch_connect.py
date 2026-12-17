import sys
p=sys.argv[1]; s=open(p,encoding='utf-8').read()
old='''        const esperado = process.env.QBO_REALM_ESPERADO;
        if (esperado && realm !== esperado) throw new FnError2(`Elegiste otra empresa de QuickBooks (${realm}). Vuelve a conectar y elige la empresa ${esperado}.`, 400);
        const { cid, csec } = await credenciales(vault, p);'''
assert s.count(old)==1
new='''        const OTRAS_EMPRESAS_G1 = { "9341458596192961": "qbo-pe-", "9341458596113935": "qbo-ec-" };
        if (OTRAS_EMPRESAS_G1[realm]) {
          // PE-QBO-17DIC: Perú / Ecuador guardan su propio token (prefijo aparte). No tocan el de USA ni purgan nada.
          const p2 = OTRAS_EMPRESAS_G1[realm];
          const { cid: cid2, csec: csec2 } = await credenciales(vault, p);
          const res2 = await fetch(TOKEN_URL, {
            method: "POST",
            headers: { Authorization: basic(cid2, csec2), "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
            body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: ctx.env("QBO_REDIRECT_URI") })
          });
          if (!res2.ok) throw new FnError2(`Intuit rechaz\\xF3 la conexi\\xF3n (HTTP ${res2.status}). Vuelve a intentarlo.`, 502);
          const tok2 = await res2.json();
          if (!tok2.access_token || !tok2.refresh_token) throw new FnError2("Intuit no devolvi\\xF3 los tokens", 502);
          const ahora2 = (/* @__PURE__ */ new Date()).toISOString();
          await conBloqueoToken(ctx, `${env2}-${p2}`, async () => {
            await kvSet(vault, `${p2}refresh-token`, tok2.refresh_token, { connected_at: ahora2, rotated_at: ahora2, rotated_by: "gloval-one-api" });
            await kvSet(vault, `${p2}realm-id`, realm, { connected_at: ahora2 });
            await kvSet(vault, `${p2}access-token`, tok2.access_token, { expires_at: new Date(Date.now() + (tok2.expires_in ?? 3600) * 1e3).toISOString(), by: "gloval-one-api" });
          });
          ctx.log(`[qbo-connect] ${email} conect\\xF3 la empresa ${realm} con prefijo ${p2} (${env2})`);
          return { ok: true, realm, ambiente: env2, empresaCambio: false };
        }
''' + old
s=s.replace(old,new)
open(p,'w',encoding='utf-8').write(s)
print("ok")
