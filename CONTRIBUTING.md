# Cómo contribuir a CanastaPY

1. Abrí un issue si encontrás un error. Incluí pasos para reproducirlo y el
   resultado esperado. Si es una vulnerabilidad, seguí [SECURITY.md](SECURITY.md).
2. Creá un fork, hacé el cambio en una rama y seguí los pasos de arranque del
   [README](README.md). Usá el catálogo demo o datos inventados.
3. Corré `npm test` y agregá una prueba si corregís un error. Para un cambio
   visual, incluí una captura con datos de ejemplo.
4. Abrí un pull request a `main`. Explicá qué cambió y qué probaste. No adjuntes
   recibos reales, datos personales ni credenciales.

## Cómo llegan los cambios al sitio

El repositorio público y el de producción tienen historiales separados.
El equipo puede incorporar un cambio aprobado en el repositorio privado
seleccionando los commits correspondientes, conservando su autoría. Antes de
hacerlo, revisa el diff, lo prueba en una rama privada y lo tramita mediante el
flujo habitual de revisión y despliegue. Fusionar un PR público no despliega el
sitio. No se sincroniza el historial privado al repositorio público.
