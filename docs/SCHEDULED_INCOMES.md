# Ingresos programados

Disponible en Preferencias, Presupuesto y Calendario. Requiere una cuenta de nómina activa. Solo contempla aguinaldo y fondo de ahorro del trabajo: no administra aportaciones ni un fondo interno.

## Programar

Usa «Programar ingreso», elige el concepto, fecha de disponibilidad e importe neto esperado. Puedes generar de una a diez entregas: aguinaldo cada doce meses y fondo laboral cada seis meses. Cada entrega queda independiente y editable; el día original se conserva al calcular meses cortos. No se crean entregas indefinidas: programa más cuando las necesites.

«El trabajo ya confirmó el importe y la fecha» distingue una estimación de un importe confirmado por recibir. Ninguno aumenta el saldo real. La fecha vencida se muestra como pendiente de recepción. Cancelar retira la previsión del presupuesto y del calendario; reactivar la recupera.

## Recibir

«Registrar recepción» propone el importe esperado y la fecha de hoy. Confirma los datos reales. Puedes vincular un depósito ya capturado en Cuentas para no duplicarlo: se conservan la fecha y el importe de ese registro.

La recepción crea/vincula un movimiento de ingreso y actualiza su previsión en una operación atómica. Repetir la confirmación no duplica el depósito. «Editar recepción» corrige fecha e importe; «Deshacer recepción» anula el depósito y deja de nuevo la previsión por recibir. Estas operaciones se gestionan desde Ingresos programados para conservar la relación con Cuentas.

## Cálculos

El presupuesto suma nómina e ingresos extraordinarios en la quincena correspondiente a la fecha del depósito (15 a penúltimo día; fin de mes a día 14). Muestra el desglose de extraordinarios y cuánto se recibió. La recepción sustituye el importe estimado: no suma ambos. El estado de recepción de nómina sigue siendo independiente.

La proyección de cuentas aplica el ingreso extraordinario en la fecha exacta esperada, sin adelantarlo a la quincena. Un ingreso vencido sin recibir no aumenta esa proyección. El presupuesto conserva la expectativa y el aviso pendiente; por ello una expectativa vencida no equivale a liquidez disponible. El horizonte abarca las entregas programadas.

## Datos y sincronización

Entidad independiente `scheduledIncome`, extensión del contrato v2. El contrato v1 y el contenedor cifrado permanecen sin cambios. Se almacena, respalda y sincroniza mediante el flujo cifrado existente. Cambios financieros concurrentes requieren revisión; la recepción usa identidad estable y grupo atómico.

## Verificación

- `node --test tests/unit/scheduled-incomes.test.ts`
- `node scripts/scheduled-incomes-browser-checks.cjs` (1440 y 390 px)
- `npm run check`
