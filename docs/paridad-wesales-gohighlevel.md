# Paridad con WeSales / GoHighLevel

## Qué es WeSales en realidad

Sus propios términos lo dicen: WeSales CRM es un **white label sobre la
infraestructura de HighLevel (GoHighLevel)**. No es un CRM independiente y su
código no es público: no se puede “copiar”. Lo que se puede hacer es construir
las mismas capacidades con piezas propias o con software libre.

Los nombres de tu lista (BotConversa, Calendly, Clicksign, Memberkit, MLabs,
Zapier, Looker Studio, ManyChat, Zenvia, ClickFunnels, HubSpot…) son
**integraciones o partners** que ellos revenden, no funciones que vivan dentro
de su producto. Cada una se conecta por API y requiere una cuenta y una clave
de ese proveedor.

## Auditoría: qué tienes hoy

Ruta real en este repositorio.

| Capacidad | WeSales / GoHighLevel | Aquí | Estado |
|---|---|---|---|
| WhatsApp (conversaciones, plantillas, campañas) | Sí | `/inbox`, `/channels`, `/broadcasts`, API de Meta directa | **Sí, y sin intermediario** |
| CRM: contactos, empresas, leads, pipelines | Sí | `/contacts`, `/organizations`, `/leads`, `/pipelines` | **Sí** |
| Automatizaciones y bots | Sí (tipo n8n) | `/flows`, `/automations`, webhooks + API pública `/api/v1`, n8n | **Sí** |
| Calendario y citas | Sí (tipo Calendly) | `/calendar` + reserva de turnos por el asistente de IA + agenda pública de cobranza (147) | **Sí** |
| Analítica y reportes | Sí (vía Looker Studio) | `/metrics`, `/productivity`, `/segments`, `/audit`, `/cobranza/reportes` + CSV | **Sí, nativo** |
| Cobranza: cartera, PTP, consola, supervisión | No es su fuerte | `/cobranza/*` (073–145) | **Sí, más profundo que ellos** |
| Pagos y comprobantes | Facturación básica | Enlaces de pago (135), captura de comprobantes (136), conciliación (139), portal (140) | **Sí** |
| Portal del deudor | Área de miembros genérica | `/portal/[token]` con estado de cuenta real | **Sí, específico de cobranza** |
| IA | Sí | Asistente, respuestas y transcripción de llamadas | **Sí** |
| Integraciones autoalojadas | Partners | OpenReplay, Listmonk, VoiceSummary (132), Mailflare | **Sí** |
| API pública + Zapier/Make | Sí (vía Zapier) | API con claves y scopes + webhooks salientes | **Sí** |
| Telefonía / call center | Sí | `/telefonia` (LiveKit + SIP pendiente de infraestructura) | **Parcial** |
| **Firma electrónica** | ClickSign | `/portal/[token]` + aceptación de PTP (146) | **Sí, específico de cobranza** |
| **Embudos y páginas de captación** | ClickFunnels | — (solo la landing del producto) | **Falta** |
| **Área de miembros / cursos** | Memberkit | — (el portal no es un aula) | **Falta** |
| **Programador de redes** | MLabs | — | **Falta** |
| **Facturación fiscal / ERP** | Bling (“bilip”?) | POS y enlaces de pago, sin factura fiscal | **Falta** |
| **Reputación / reseñas** | GoHighLevel | — | **Falta** |
| **Formularios y encuestas** | GoHighLevel | — | **Falta** |

## Equivalentes libres (GitHub)

| Necesidad | Proyecto libre | Licencia | Veredicto |
|---|---|---|---|
| Calendly | [Cal.com](https://github.com/calcom/cal.com) | AGPL-3.0 | Ya cubierto: `/calendar` y la agenda pública de cobranza (147); no vale la pena |
| ClickSign | [Documenso](https://github.com/documenso/documenso) o [DocuSeal](https://github.com/docusealco/docuseal) | AGPL-3.0 | **Sí, útil para acuerdos de pago** |
| Zapier | [n8n](https://github.com/n8n-io/n8n), [Activepieces](https://github.com/activepieces/activepieces) | SUL / MIT | Ya cubierto por webhooks + n8n |
| Looker Studio | [Metabase](https://github.com/metabase/metabase), [Superset](https://github.com/apache/superset) | AGPL / Apache-2.0 | Opcional, si quieres BI aparte |
| HubSpot | [Twenty](https://github.com/twentyhq/twenty), [EspoCRM](https://github.com/espocrm/espocrm) | AGPL / GPL-3.0 | Ya cubierto por tu CRM |
| BotConversa / ManyChat / Zenvia | [Typebot](https://github.com/baptisteArno/typebot.io), [Evolution API](https://github.com/EvolutionAPI/evolution-api), [Chatwoot](https://github.com/chatwoot/chatwoot) | AGPL / Apache-2.0 | Ya cubierto; Chatwoot está en el repo |
| MLabs | [Postiz](https://github.com/gitroomhq/postiz-app), [Mixpost](https://github.com/inovector/mixpost) | AGPL / MIT | Fuera del foco de cobranza |
| Bling | [ERPNext](https://github.com/frappe/erpnext), Odoo Community | GPL-3.0 / LGPL | Solo si necesitas factura fiscal |
| ClickFunnels | No hay equivalente libre maduro | — | No recomendado |
| Memberkit | Paid Memberships Pro, Moodle | GPL | No recomendado |
| Lovable | No es una integración: es un generador de apps | — | Irrelevante aquí |

## Lo que NO voy a hacer

- **No voy a copiar el código de WeSales/GoHighLevel**: es propietario.
- **No voy a integrar 15 SaaS a la vez**: cada uno exige cuenta, clave y
  contrato; varios duplican lo que ya tienes y desvían el foco de cobranza.
- **No voy a inventar métricas ni datos** de esas herramientas.

## Orden recomendado

1. **Firma / aceptación del acuerdo de pago en el portal** (equivalente a
   ClickSign, nativo). Cierra el ciclo de la PTP: el deudor acepta el acuerdo
   con nombre, fecha, IP y texto congelado. Sin dependencias externas.
   **Hecho en la migración 146.**
2. **Agenda pública de cobranza**: enlace para que el deudor reserve una
   llamada con su gestor (equivalente a Calendly, usando el horario del
   negocio y la asignación de la cartera).
   **Hecho en la migración 147.**
3. **Conector BI opcional** (Metabase) sobre vistas de solo lectura, si quieres
   tableros fuera del CRM.
4. **Telefonía real** (LiveKit + SIP), que es lo único que hoy está a medias y
   sí afecta la operación diaria.

## Requisitos para las que dependen de terceros

- ClickSign, Zenvia, ManyChat, BotConversa, Bling, MLabs: cuenta activa + API
  key + (normalmente) plan de pago. Sin credenciales no hay integración posible.
- Documenso/Metabase/Typebot: servidor propio (Docker) + URL + token. Es el
  mismo patrón de la migración 132.
