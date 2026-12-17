# API 17-dic: botón "Conectar QuickBooks" acepta Perú y Ecuador

Base: deploy/api_pricing_correos_16dic/api_pricing_correos_16dic.zip (vivo 16-dic 23:0xZ, 71469a6).
Cambio (patch_connect.py, marca PE-QBO-17DIC en dist/index.js): en qbo-connect-finish, si la empresa elegida
en Intuit es Perú (9341458596192961) o Ecuador (9341458596113935), los tokens se guardan en el Key Vault con
prefijo qbo-pe- / qbo-ec- (credenciales de la app = las del prefijo actual). No toca el token de USA ni
purga la copia de QuickBooks. Lo usa el cargador Magaya -> QBO Perú.

Reversa: apuntar deploy/PUBLICAR_API.txt a deploy/api_pricing_correos_16dic/api_pricing_correos_16dic.zip.
