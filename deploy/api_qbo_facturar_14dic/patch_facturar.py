# Parche QBO-FACTURAR-14DIC: agrega la función qbo-facturar (facturas y bills de Embarques -> QBO USA)
# al bundle vivo del API. Copia todas las entradas del zip base tal cual (mismos permisos) y
# reemplaza solo dist/index.js. Uso: python3 patch_facturar.py base.zip facturar.iife.js salida.zip
import sys, zipfile, hashlib
base, iife, out = sys.argv[1:4]
zin = zipfile.ZipFile(base)
src = zin.read('dist/index.js').decode('utf-8')
if 'QBO-FACTURAR-14DIC' in src: sys.exit('el zip base ya tiene el parche')
ancla = 'var CDC_MAX_DIAS, qboSync, qboTokenRefresh;'
assert src.count(ancla) == 1, 'ancla qbo-sync no encontrada'
fns = 'fns5 = [qboSync, qboTokenRefresh, qboConnectStatus, qboConnectStart, qboConnectFinish, qboDisconnect];'
assert src.count(fns) == 1, 'lista fns5 no encontrada'
code = open(iife).read()
src = src.replace(ancla, '// QBO-FACTURAR-14DIC (GES rama claude/project-thread-p03hlr)\n' + code + '\n' + ancla)
src = src.replace(fns, 'fns5 = [qboSync, qboTokenRefresh, qboConnectStatus, qboConnectStart, qboConnectFinish, qboDisconnect, __G1_QBO_FACT.qboFacturar];')
data = src.encode('utf-8')
zout = zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED)
for info in zin.infolist():
    zout.writestr(info, data if info.filename == 'dist/index.js' else zin.read(info.filename))
zout.close()
print('dist/index.js sha256', hashlib.sha256(data).hexdigest())
