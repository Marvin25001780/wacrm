# Portal del cliente (bloque 140)

> El deudor abre un enlace personal y ve su estado de cuenta real sin
> crear usuario ni instalar nada.

## Qué resuelve

Hasta ahora el deudor dependía de que el gestor le dijera el saldo por
WhatsApp o de abrir el enlace de pago, que solo muestra el total y las
cuotas abiertas. El portal le da la vista completa: créditos, cuotas,
pagos ya registrados y comprobantes en revisión.

## Acceso: enlace firmado, no OTP

El plan original hablaba de OTP. Se implementó **enlace firmado** porque
un OTP exige un canal de entrega verificado (SMS o plantilla de WhatsApp
aprobada) y, sin él, el código se mostraría en pantalla: seguridad de
mentira. El enlace tiene la misma fuerza práctica:

- 32 bytes aleatorios (`randomBytes(32)`, 256 bits) en base64url.
- En la base solo se guarda el **SHA-256**; quien lea la tabla no puede
  reconstruir el enlace.
- Vence a los 30 días, se puede revocar y registra cada apertura.
- Se puede rotar: el agente genera uno nuevo cuando quiera.

Cuando exista un canal de envío verificado, el OTP se puede añadir como
segundo paso sobre este mismo token sin rehacer nada.

## Flujo del agente

1. Cartera → ficha del deudor → botón **Portal**.
2. **Generar enlace** → se muestra una sola vez, con botón de copiar.
3. Se comparte por WhatsApp, correo o como prefiera el negocio.
4. En el mismo diálogo se ve cuántos enlaces están vigentes, cuándo se
   abrió cada uno y se puede **revocar**.

Se conservan hasta **5 enlaces vigentes** por deudor; al generar el
sexto se revoca el más antiguo. Generar uno nuevo no invalida los demás.

## Qué ve el deudor

En `/portal/[token]`, con el look claro del resto de páginas públicas:

- Nombre del negocio y saludo con su nombre.
- Saldo total, monto vencido y próximo vencimiento.
- Créditos con sus cuotas abiertas (número, vencimiento, saldo, abono).
- Pagos registrados (últimos 12), con método y referencia.
- Aviso de comprobantes pendientes de revisión.
- Datos bancarios e instrucciones, si el negocio los cargó.
- Botón **Pagar y reportar** solo si existe un enlace de pago vigente;
  si no, le dice que se lo pida al asesor.
- Acuerdos de pago (PTP) abiertos, con el texto completo y un formulario
  para aceptarlos escribiendo el nombre.

Nunca se exponen documento, teléfono, correo ni datos de otros deudores.
El token identifica al deudor: la RPC no acepta un `debtor_id` como
parámetro.

## Aceptación de un acuerdo (bloque 146)

El deudor puede aceptar una PTP sin cuenta ni proveedor externo. Al
enviar el formulario:

1. La RPC valida que la PTP pertenezca al deudor dueño del token, que
   siga abierta (`pending`/`partial`) y que no esté vencida en la zona
   del negocio.
2. Genera el texto canónico y lo congela en
   `collection_promise_acceptances.agreement_text`.
3. Guarda el nombre escrito, la fecha/hora, la IP, el user-agent y el
   **SHA-256** del texto.
4. Devuelve un código de comprobante (`PTP-XXXXXXXXXXXX`) visible para
   el deudor y para el equipo.

La aceptación es idempotente: si el deudor recarga o envía dos veces,
se devuelve el mismo comprobante. Una PTP aceptada **no se puede
reescribir**: un trigger bloquea cambios de monto, fecha o crédito. Si
hay que renegociar, se crea un acuerdo nuevo.

El equipo ve la firma en la ficha del deudor y en la consola de
cobranza, junto a la PTP correspondiente.

## Renegociar un acuerdo (bloque 148)

El equipo crea el acuerdo nuevo desde la ficha del deudor o la consola
("Renegociar"). La RPC `collection_renegotiate_promise`:

1. Exige el mismo negocio, deudor y crédito del acuerdo anterior.
2. Solo acepta un acuerdo `pending`, `partial` o `broken`; una PTP
   cumplida o cancelada ya no se renegocia.
3. Rechaza reemplazar dos veces el mismo acuerdo (índice único sobre
   `renegotiated_from`).
4. Inserta el acuerdo nuevo con `renegotiated_from` y cierra el anterior:
   `broken` si ya venció, `cancelled` si seguía vigente. Si ya estaba
   roto, se queda roto. La nota guarda la fecha y el acuerdo que lo
   reemplazó.
5. No borra ni reescribe la firma anterior: el comprobante y el texto
   congelado siguen en `collection_promise_acceptances`.

La fecha se valida con la zona del negocio. El portal no expone el
enlace: es una acción interna.

## Agendar una llamada (bloque 147)

El deudor reserva una llamada con su gestor desde el mismo enlace, sin
Calendly ni cuenta externa. Reglas:

1. La RPC valida el token y toma al gestor de
   `collection_debtors.assigned_to`; si no hay gestor, la cita se
   reserva igual y la consola la muestra sin dueño.
2. Los turnos son de 30 minutos, de lunes a sábado, dentro de
   `collection_settings.business_hours_start/end` y en su `timezone`,
   entre hoy y 7 días, con 2 horas de anticipación.
3. Un gestor no puede tener dos llamadas abiertas en el mismo turno.
4. Un deudor no acumula citas: si ya tiene una abierta, se devuelve esa
   (idempotente) y solo se ofrece liberarla.
5. Si el horario está apagado (`inicio >= fin`), la agenda no se
   muestra.
6. `GET /api/public/portal/[token]/cita` devuelve turnos y cita actual;
   `POST` reserva y `POST .../cita/cancelar` libera. Límite de 10/min
   por IP.
7. El gestor recibe una notificación interna (`collection_call_booked`).

El equipo ve la cita en la ficha del deudor y en `/cobranza/agenda`, y
puede marcarla como cumplida, no asistió o cancelada con
`POST /api/cobranza/citas/[id]/resolver`.

## Base de datos

Migración `140_collection_client_portal.sql`:

- `collection_portal_tokens`: `account_id`, `debtor_id`, `token_hash`,
  `expires_at`, `revoked_at`, `last_used_at`, `use_count`, `created_by`.
- RLS: cualquier miembro lee metadatos; crear/revocar requiere agente.
  `anon` no tiene acceso a la tabla.
- `collection_portal_open(p_token TEXT)` — `SECURITY DEFINER`,
  ejecutable por `anon`: valida hash, revocación y vencimiento, actualiza
  el uso y devuelve el JSON del deudor dueño del token (incluye
  `agreements` desde la 146).

Migración `146_collection_promise_acceptance.sql`:

- `collection_promise_acceptances`: texto congelado, hash SHA-256,
  nombre, código, fecha, IP y user-agent. RLS de solo lectura para el
  equipo; la escritura pasa solo por la RPC.
- `collection_portal_promise_accept(...)` — `SECURITY DEFINER`,
  ejecutable por `anon`: valida token y PTP, y devuelve el comprobante.
- Trigger `collection_promise_acceptance_guard`: impide cambiar monto,
  fecha o crédito de una PTP ya aceptada.

Migración `147_collection_call_booking.sql`:

- `collection_call_bookings`: `account_id`, `debtor_id`, `collector_id`,
  `portal_token_id`, `scheduled_at`, `duration_minutes`, `status`,
  `booking_code`, nota del deudor, IP y user-agent. RLS de solo lectura
  para el equipo; la escritura pasa solo por las RPC.
- Índice único parcial `(account_id, collector_id, scheduled_at)` sobre
  citas `booked` para impedir choques de agenda.
- `collection_portal_booking_options(token)`,
  `collection_portal_book_call(token, ...)` y
  `collection_portal_cancel_call(token, booking_id)` — `SECURITY
  DEFINER`, ejecutables por `anon`; nunca aceptan `debtor_id`.
- `collection_resolve_call_booking(booking_id, status)` — solo
  `authenticated` con rol agente.
- `collection_team_agenda(from, to)` — `SECURITY DEFINER`, solo
  `authenticated`: citas de las cuentas del usuario con nombres
  resueltos e `is_mine` para "mis llamadas".

## API

| Método | Ruta | Uso |
|---|---|---|
| `GET` | `/api/cobranza/portal/link?debtor_id=` | Lista los enlaces del deudor (sin token). |
| `POST` | `/api/cobranza/portal/link` | Genera un enlace. Devuelve la URL una sola vez. |
| `DELETE` | `/api/cobranza/portal/link?token_id=` | Revoca un enlace. |
| `GET` | `/api/public/portal/[token]` | Abre el portal sin sesión, con límite de 60/min por IP. |
| `POST` | `/api/public/portal/[token]/acuerdo` | Acepta una PTP; límite de 10/min por IP. |
| `GET` | `/api/public/portal/[token]/cita` | Turnos libres de los próximos 7 días y cita actual. |
| `POST` | `/api/public/portal/[token]/cita` | Reserva una llamada; límite de 10/min por IP. |
| `POST` | `/api/public/portal/[token]/cita/cancelar` | Libera la cita del deudor. |
| `POST` | `/api/cobranza/citas/[id]/resolver` | El equipo cierra la cita (`completed`/`no_show`/`cancelled`). |

Si falta la migración, las rutas responden `409` con `migration: "140"`
y la aceptación responde `503`.

## Decisiones

- El portal es **de solo lectura**, salvo la aceptación de una PTP y la
  reserva/liberación de una llamada.
  Reportar pagos sigue en `/pagar/[token]` para no duplicar la
  validación de comprobantes (bloque 135).
- El enlace de pago se reutiliza si está vigente; el portal no crea uno
  nuevo por su cuenta.
- Los pagos mostrados son los ya registrados en la cartera, no los
  comprobantes pendientes; esos se anuncian aparte como "en revisión".
- La agenda usa el horario del negocio, no disponibilidad por franjas
  del gestor: `agent_shifts` es para adherencia de turnos, no para
  reservas públicas.

## Pendiente (no comprometido)

- OTP como segundo factor cuando haya canal verificado.
- Descarga de un estado de cuenta en PDF.
- Notificar al deudor por WhatsApp cuando se le genera el enlace.
- Reagendar (hoy se libera y se reserva de nuevo) y recordatorio de la
  cita por WhatsApp.
