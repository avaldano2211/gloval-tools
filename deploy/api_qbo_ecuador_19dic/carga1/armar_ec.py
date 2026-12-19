import re,zipfile,sys
name,src=sys.argv[1],sys.argv[2]
D='/tmp/ec/js'
core=open(f'{D}/qe_core.mjs').read(); ld=open(f'{D}/qe_loader.mjs').read(); az=open(f'{D}/qe_azure.mjs').read()
core=re.sub(r'^export ','',core,flags=re.M)
ld=re.sub(r"^import \{[^}]*\} from './qe_core.mjs';\n",'',ld,flags=re.M)
ld=re.sub(r'^export ','',ld,flags=re.M)
blk="\n// ===== QBO-ECUADOR núcleo (parser Magaya Ecuador + cargador) =====\n"+core+"\n"+ld+"\n"+az
FIN='// ===== fin QBO-ECUADOR ====='
assert blk.rstrip().endswith(FIN)
zi=zipfile.ZipFile(src)
out=zipfile.ZipFile(f'/tmp/ec/build/{name}.zip','w',zipfile.ZIP_DEFLATED)
for i in zi.infolist():
    data=zi.read(i.filename)
    if i.filename=='dist/index.js':
        t=data.decode('utf-8')
        if FIN in t:
            a=t.index("\n// ===== QBO-ECUADOR núcleo"); b=t.index(FIN)+len(FIN); t=t[:a]+blk.rstrip()+t[b:]
        else:
            p=t.index('// ===== fin QBO-PERU =====')+len('// ===== fin QBO-PERU =====')
            t=t[:p]+"\n"+blk.rstrip()+t[p:]
        assert t.count(FIN)==1
        data=t.encode('utf-8')
    zinfo=zipfile.ZipInfo(i.filename, date_time=i.date_time); zinfo.compress_type=zipfile.ZIP_DEFLATED
    zinfo.external_attr = i.external_attr if (i.external_attr>>16)&0o777 else (0o100644<<16)
    zinfo.create_system=i.create_system
    out.writestr(zinfo,data)
out.close()
open('/tmp/api/x/dist/load_test.mjs','wb').write(zipfile.ZipFile(f'/tmp/ec/build/{name}.zip').read('dist/index.js'))
print('ok')
