# CanastaPY

Comparador de precios de supermercados de Paraguay y planificador de compras.
El sitio de referencia es [canastapy.com](https://www.canastapy.com/). Esta copia
es el repositorio público para contribuir y probar el código en local.
No despliega ni administra el sitio activo.

## Arranque local

Requiere Node.js 22 o posterior y npm. Desde la raíz:

```sh
npm ci
npm test
npm run dev
```

Abrí http://127.0.0.1:8787. El comando genera el bundle del frontend y arranca en
modo local, en loopback. No se requieren credenciales de producción. La interfaz
y el catálogo de demostración se pueden usar para revisión; para probar
autenticación, listas persistentes, pagos, OCR o notificaciones hace falta
configurar servicios **propios de prueba**. No copies secretos del sitio activo.

## Organización

- `web/`: interfaz y recursos del sitio.
- `worker/`: API, lógica de comparación y conectores.
- `supabase/`: esquema y migraciones; no contiene registros de producción.
- `package.json`: comandos de desarrollo y pruebas.

## Colaborá

Reportá errores o proponé mejoras en Issues, o abrí un pull request.
Leé la [guía de contribución](CONTRIBUTING.md) para preparar el cambio.

El código de este repositorio se publica bajo la [licencia MIT](LICENSE).
No se incluyen secretos, datos de usuarios ni configuraciones de producción.
