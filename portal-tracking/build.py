import base64,sys
s=open('portal_server.js').read()
s=s.replace('__HTML_B64__',base64.b64encode(open('portal.html','rb').read()).decode())
s=s.replace('__LOGO_B64__',base64.b64encode(open('/home/user/gtportal/logo.png','rb').read()).decode())
open('portal_append.js','w').write(s)
