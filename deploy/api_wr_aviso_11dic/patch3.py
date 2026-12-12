import sys
p=sys.argv[1]; s=open(p,encoding="utf-8").read()
old='''          } catch (e) {
            console.warn("[WR-AVISO-11DIC] refresco antes de enviar " + notice.wr_number + ": " + String(e?.message ?? e).slice(0, 160));
          }
        }'''
new='''          } catch (e) {
            console.warn("[WR-AVISO-11DIC] refresco antes de enviar " + notice.wr_number + ": " + String(e?.message ?? e).slice(0, 160));
          }
          // WR-NOTAS-12DIC: SIEMPRE se rehace el PDF del WR justo antes de enviar (filtro de notas internas vigente);
          // si no se puede rehacer, NO se envia.
          const gw = (await q3(ctx, "SELECT TOP (1) guid FROM dbo.magaya_warehouse_receipts WHERE wr_number = @wr;", { wr: P.s(ctx, String(notice.wr_number)) }))[0];
          const okPdf = await regenWrPdf(ctx, String(notice.wr_number), gw?.guid ?? null).catch(() => false);
          if (!okPdf) throw new FnError("no se pudo rehacer el PDF del WR antes de enviar; intenta de nuevo en un minuto", 503);
        }'''
assert s.count(old)==1, s.count(old)
s=s.replace(old,new); open(p,"w",encoding="utf-8").write(s); print("ok")
