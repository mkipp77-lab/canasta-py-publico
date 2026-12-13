# Revisión antes de publicar

Esta copia se preparó a partir de una sola instantánea del código. No incluye
historial de Git, otras ramas, PRs, logs de CI, ni exportaciones de producción.
No modifica el repositorio privado ni el despliegue del sitio.

- Se retiraron datos de contacto y cobro personales, identificadores del despliegue,
  archivos de verificación del dominio, plantillas con valores operativos, scripts
  contra producción y datos de feedback exportados.
- Las muestras de OCR basadas en tickets se excluyeron. Se añadió una prueba con
  datos inventados; no sustituye la cobertura de todos los formatos de recibos.
- Se quitaron las fuentes de terceros del paquete; la interfaz usa fuentes del
  sistema. El bundle se genera localmente a partir de las fuentes saneadas.
- Wrangler arranca en local, con alertas y escrituras públicas desactivadas y sin
  vínculos a Cloudflare ni tareas programadas del sitio activo.
- Esta copia pública usa MIT con aprobación del titular; no cambia la
  licencia de la copia privada ni de archivos que no se publicaron.

## Resultado de la verificación

- 237 pruebas automatizadas aprobadas con Node.js 24.
- Prueba directa del Worker: carga de la página y CSS, endpoint de salud y búsqueda
  del catálogo demo. Se bloquearon las solicitudes externas y no se intentó ninguna.
- Escaneo de credenciales de los archivos incluidos con Gitleaks, sin hallazgos.
  No equivale a una auditoría completa de seguridad.
- El chequeo de tipos no está en verde. No se verificó el arranque completo de
  Wrangler en este entorno (error del entorno al consultar interfaces de red), ni
  se probaron integraciones activas, una base real o pagos.
