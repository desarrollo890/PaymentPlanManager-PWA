# Vocalía: navegación y edición contextual

Eventos y Alumnos tienen vistas separadas. La lista lateral de eventos permite buscar por nombre y filtrar activos, liquidados o todos. Se muestra un solo evento a la vez, con pestañas Cobranza, Entregas y Resumen y reportes.

La cobranza y el padrón admiten búsqueda sin distinción de acentos, filtros de estado y páginas de diez alumnos. Los reportes y CSV siempre incluyen el evento completo, independientemente de los filtros visuales.

Los formularios de grupo, evento, pago, exención y entrega se abren en un diálogo lateral con foco confinado, cierre con Escape y acciones accesibles. En pantallas pequeñas el editor ocupa la pantalla y la lista de eventos precede al detalle.

Se conservan altas y bajas por fecha, captura de varios alumnos, efectivo y transferencias, edición/anulación de pagos y entregas, exenciones reversibles, liquidación y reapertura, copia de pendientes, resumen sin datos individuales y CSV. El aviso por cuenta refleja transferencias aún no entregadas.

Cada alumno conserva un registro de pago por evento: para un pago parcial se usa Actualizar pago y se captura el total acumulado recibido. Esta revisión no modifica esa regla del dominio.

Validación: `npm test`, `npm run build` y `node scripts/vocalia-browser-checks.cjs` (escritorio y móvil con cartera sintética).
