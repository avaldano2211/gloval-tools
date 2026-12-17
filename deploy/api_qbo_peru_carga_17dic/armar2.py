import re,zipfile,sys
name,src=sys.argv[1],sys.argv[2]
core=open('/tmp/pe/js/qp_core.mjs').read()
ld=open('/tmp/pe/js/qp_loader.mjs').read()
az=open('/tmp/pe/js/qp_azure.mjs').read()
core=re.sub(r'^export ','',core,flags=re.M)
ld=re.sub(r"^import \{[^}]*\} from './qp_core.mjs';\n",'',ld,flags=re.M)
ld=re.sub(r'^export ','',ld,flags=re.M)
blk="\n// ===== QBO-PERU núcleo (parser Magaya Perú + cargador) =====\n"+core+"\n"+ld+"\n"+az
assert blk.rstrip().endswith('// ===== fin QBO-PERU =====')
zi=zipfile.ZipFile(src)
out=zipfile.ZipFile(f'/tmp/pe/build/{name}.zip','w',zipfile.ZIP_DEFLATED)
for i in zi.infolist():
    data=zi.read(i.filename)
    if i.filename=='dist/index.js':
        t=data.decode('utf-8')
        a=t.index("\n// ===== QBO-PERU núcleo"); b=t.index('// ===== fin QBO-PERU =====')+len('// ===== fin QBO-PERU =====')
        assert t.count('// ===== fin QBO-PERU =====')==1
        t=t[:a]+blk.rstrip()+t[b:]
        data=t.encode('utf-8')
    zinfo=zipfile.ZipInfo(i.filename, date_time=i.date_time); zinfo.compress_type=zipfile.ZIP_DEFLATED
    zinfo.external_attr = i.external_attr if (i.external_attr>>16)&0o777 else (0o100644<<16)
    zinfo.create_system=i.create_system
    out.writestr(zinfo,data)
out.close()
open('/tmp/api/x/dist/load_test.mjs','wb').write(zipfile.ZipFile(f'/tmp/pe/build/{name}.zip').read('dist/index.js'))
print('ok')
