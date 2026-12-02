# Entrega de boletos PDF

El boleto se puede consultar y descargar en la aplicación sin servicios externos. Su QR abre el enlace de verificación del documento y sirve también para el panel de abordaje por QR.

## Activación por el responsable

Copiar los nombres de variables de `backend/.env.example` al entorno privado. Nunca subir claves ni tokens a Git.

- Definir `BOLETOS_DESDE` con fecha ISO y zona, por ejemplo la fecha real de puesta en servicio. No usar una fecha antigua salvo que se quiera procesar expresamente compras pendientes desde ese momento.
- Correo: configurar Brevo/remitente autorizado (`BREVO_API_KEY`, `BREVO_SENDER_EMAIL`) y `BOLETOS_EMAIL_ACTIVO=true`. Adjunta el PDF privado; la aceptación de Brevo no certifica recepción en la bandeja del destinatario.
- Reiniciar la API tras configurar el entorno. Sin fecha de corte, credenciales y activación explícita, el canal no consulta ni consume la cola.

La implementación usa [correo transaccional Brevo](https://developers.brevo.com/reference/send-transac-email) y soporte opcional de pase digital en Google Wallet. Las pruebas sustituyen los proveedores externos y no envían mensajes reales.

## Archivos y estados

Los PDF permanecen en el almacenamiento privado de cada backend. La emisión etiqueta la notificación con un identificador estable del equipo/carpeta; otro backend no puede tomarla. Puede definirse `BACKEND_ID` estable al desplegar, siempre asociado al mismo almacenamiento privado y con al menos ocho caracteres. No compartir el identificador entre equipos con carpetas privadas diferentes.

La API reclama filas con bloqueo para evitar envíos concurrentes. Correo usa la clave de idempotencia de la notificación; los errores explícitamente transitorios tienen hasta tres intentos. Un proceso interrumpido en estado `EN_PROCESO` requiere revisión; no se recupera automáticamente un envío cuyo resultado se desconoce.

La confirmación muestra pendiente, aceptación por proveedor o incidencia. No afirma entrega al destinatario.

## Reembolsos

La aprobación parcial regenera el boleto descargable con los pasajeros restantes. El comprobante original de compra conserva sus importes; la confirmación informa los importes solicitados y abonados. No se reenvía automáticamente un boleto modificado si la notificación original ya se procesó.

Los abonos en oficina registran la devolución y su evidencia; no realizan una transferencia bancaria automática. Las credenciales de pagos externos y las reglas comerciales definitivas se configuran por separado.
