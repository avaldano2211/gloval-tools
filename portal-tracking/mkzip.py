import zipfile,sys
src,app,dst=sys.argv[1:4]
add=open(app,'rb').read()
zi=zipfile.ZipFile(src)
zo=zipfile.ZipFile(dst,'w',zipfile.ZIP_DEFLATED)
n=0
for it in zi.infolist():
    data=zi.read(it.filename)
    if it.filename=='dist/index.js':
        data=data+b"\n"+add; n+=1
    zo.writestr(it,data)
zo.close();print('patched',n)
