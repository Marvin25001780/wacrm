"use client";

// ============================================================
// /portal/[token] — el deudor ve su estado de cuenta real.
//
// Sin login: la API pública valida el token y devuelve solo los
// datos del deudor dueño del enlace. Reglas de honestidad:
//   * Si no hay enlace de pago vigente, se invita a pedirlo al
//     asesor; no se inventa un botón de pago.
//   * Los comprobantes pendientes se muestran como pendientes; nada
//     promete aplicación inmediata.
//   * El enlace es personal y vence: se dice en el pie.
// ============================================================

import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
} from "react";
import { useParams } from "next/navigation";
import {
  AlertTriangle,
  BadgeCheck,
  CalendarClock,
  CheckCircle2,
  Clock,
  CreditCard,
  FileSignature,
  Landmark,
  Loader2,
  Lock,
  Receipt,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import Link from "next/link";

import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  BOOKING_NOTE_MAX_LENGTH,
  bookingNoteError,
  formatBookingDay,
  formatBookingTime,
  formatBookingWhen,
  groupBookingSlots,
  type PortalBooking,
  type PortalBookingOptions,
} from "@/lib/collections/booking";
import {
  formatDate,
  formatDateTime,
  formatUsd,
  todayIso,
} from "@/lib/collections/format";
import {
  portalDaysLeft,
  portalFailureMessage,
  signerNameError,
  type PortalAgreement,
  type PortalFailureReason,
  type PublicPortalPayload,
} from "@/lib/collections/portal";
import {
  COLLECTION_INSTALLMENT_STATUSES,
  labelFor,
} from "@/types/collections";

type LoadState =
  | { status: "loading" }
  | { status: "error"; reason: PortalFailureReason }
  | { status: "ready"; data: Extract<PublicPortalPayload, { ok: true }> };

const card = "rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-6";
const muted = "text-sm text-muted-foreground";

const METHOD_LABEL: Record<string, string> = {
  cash: "Efectivo",
  transfer: "Transferencia",
  card: "Tarjeta",
  check: "Cheque",
  other: "Otro",
};

export default function PortalPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token;

  const [state, setState] = useState<LoadState>({ status: "loading" });

  const load = useCallback(async () => {
    if (!token) return;
    setState({ status: "loading" });
    try {
      const res = await fetch(
        `/api/public/portal/${encodeURIComponent(token)}`,
        { cache: "no-store" }
      );
      const json = (await res.json().catch(() => ({}))) as PublicPortalPayload;
      if (!json.ok) {
        setState({
          status: "error",
          reason: json.reason ?? "server_error",
        });
        return;
      }
      setState({ status: "ready", data: json });
    } catch {
      setState({ status: "error", reason: "server_error" });
    }
  }, [token]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (state.status === "loading") {
    return (
      <div className={`${card} flex items-center justify-center gap-2 py-16`}>
        <Loader2 className="h-4 w-4 animate-spin text-primary" />
        <span className={muted}>Abriendo tu estado de cuenta…</span>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className={`${card} space-y-3 py-12 text-center`}>
        <Lock className="mx-auto h-8 w-8 text-muted-foreground" />
        <h1 className="text-lg font-semibold text-foreground">
          No pudimos abrir el portal
        </h1>
        <p className={`${muted} mx-auto max-w-md`}>
          {portalFailureMessage(state.reason)}
        </p>
      </div>
    );
  }

  const data = state.data;
  const today = todayIso();
  const daysLeft = portalDaysLeft(data.expires_at);
  const hasDebt = data.total_balance > 0;
  const agreements = data.agreements ?? [];

  return (
    <div className="space-y-5">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-primary">
          {data.business_name}
        </p>
        <h1 className="text-2xl font-semibold text-foreground">
          Hola, {data.debtor_name}
        </h1>
        <p className={muted}>
          Este es el resumen real de tu cuenta. Si algo no coincide, habla
          con tu asesor antes de pagar.
        </p>
      </header>

      <section className="grid gap-3 sm:grid-cols-3">
        <div className={card}>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Wallet className="h-4 w-4" />
            Saldo total
          </div>
          <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
            {formatUsd(data.total_balance)}
          </p>
        </div>
        <div className={card}>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <AlertTriangle className="h-4 w-4" />
            Vencido
          </div>
          <p
            className={`mt-1 text-xl font-semibold tabular-nums ${
              data.overdue_balance > 0 ? "text-red-600" : "text-foreground"
            }`}
          >
            {formatUsd(data.overdue_balance)}
          </p>
        </div>
        <div className={card}>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <CalendarClock className="h-4 w-4" />
            Próximo vencimiento
          </div>
          <p className="mt-1 text-xl font-semibold text-foreground">
            {data.next_due_date ? formatDate(data.next_due_date) : "—"}
          </p>
        </div>
      </section>

      {data.pending_receipts > 0 ? (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-900">
          <Clock className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            Tienes{" "}
            <span className="font-medium">
              {data.pending_receipts} comprobante
              {data.pending_receipts === 1 ? "" : "s"} en revisión
            </span>
            . Un administrador lo valida y el pago se refleja en tu saldo. No
            necesitas enviarlo otra vez.
          </p>
        </div>
      ) : null}

      {agreements.length > 0 && token ? (
        <section className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <FileSignature className="h-4 w-4 text-primary" />
              Acuerdos de pago
            </h2>
            <p className="text-xs text-muted-foreground">
              Revisa el texto y acepta con tu nombre. No necesitas cuenta.
            </p>
          </div>
          {agreements.map((agreement) => (
            <AgreementCard
              key={agreement.id}
              token={token}
              agreement={agreement}
              onAccepted={load}
            />
          ))}
        </section>
      ) : null}

      {token ? <BookingSection token={token} /> : null}

      {hasDebt ? (
        <section className={`${card} space-y-3`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <CreditCard className="h-4 w-4 text-primary" />
              Cómo pagar
            </h2>
            {data.payment_link_token ? (
              <Link
                href={`/pagar/${data.payment_link_token}`}
                className={buttonVariants({ size: "sm" })}
              >
                <Receipt className="mr-1.5 h-4 w-4" />
                Pagar y reportar
              </Link>
            ) : (
              <span className="text-xs text-muted-foreground">
                Tu asesor debe generarte un enlace de pago.
              </span>
            )}
          </div>

          {data.instructions.enabled ? (
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              {data.instructions.bank_name ? (
                <div>
                  <dt className="text-xs text-muted-foreground">Banco</dt>
                  <dd className="text-foreground">
                    {data.instructions.bank_name}
                  </dd>
                </div>
              ) : null}
              {data.instructions.account_number ? (
                <div>
                  <dt className="text-xs text-muted-foreground">Cuenta</dt>
                  <dd className="font-mono text-foreground">
                    {data.instructions.account_number}
                  </dd>
                </div>
              ) : null}
              {data.instructions.account_holder ? (
                <div>
                  <dt className="text-xs text-muted-foreground">Titular</dt>
                  <dd className="text-foreground">
                    {data.instructions.account_holder}
                  </dd>
                </div>
              ) : null}
              {data.instructions.holder_document ? (
                <div>
                  <dt className="text-xs text-muted-foreground">
                    Documento del titular
                  </dt>
                  <dd className="text-foreground">
                    {data.instructions.holder_document}
                  </dd>
                </div>
              ) : null}
              {data.instructions.mobile_payment_phone ? (
                <div>
                  <dt className="text-xs text-muted-foreground">Pago móvil</dt>
                  <dd className="text-foreground">
                    {data.instructions.mobile_payment_phone}
                    {data.instructions.mobile_payment_bank
                      ? ` · ${data.instructions.mobile_payment_bank}`
                      : ""}
                  </dd>
                </div>
              ) : null}
              {data.instructions.support_phone ? (
                <div>
                  <dt className="text-xs text-muted-foreground">Soporte</dt>
                  <dd className="text-foreground">
                    {data.instructions.support_phone}
                  </dd>
                </div>
              ) : null}
            </dl>
          ) : (
            <p className={muted}>
              El negocio todavía no cargó sus datos bancarios. Pídeselos a tu
              asesor antes de transferir.
            </p>
          )}

          {data.instructions.notes ? (
            <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              {data.instructions.notes}
            </p>
          ) : null}
        </section>
      ) : (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          No tienes saldo pendiente. Gracias por mantener tu cuenta al día.
        </div>
      )}

      <section className={`${card} space-y-4`}>
        <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Landmark className="h-4 w-4 text-primary" />
          Tus créditos
        </h2>

        {data.credits.length === 0 ? (
          <p className={muted}>No hay créditos con saldo pendiente.</p>
        ) : (
          <div className="space-y-4">
            {data.credits.map((credit) => (
              <div
                key={credit.id}
                className="rounded-xl border border-border bg-muted/20 p-4"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium text-foreground">
                      {credit.product?.trim() || "Crédito"}{" "}
                      <span className="font-mono text-xs text-muted-foreground">
                        {credit.folio}
                      </span>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {credit.opened_at
                        ? `Abierto el ${formatDate(credit.opened_at)}`
                        : "Sin fecha de apertura"}
                    </p>
                  </div>
                  <p className="text-sm font-semibold tabular-nums text-foreground">
                    {formatUsd(credit.balance)}
                  </p>
                </div>

                <ul className="mt-3 divide-y divide-border text-sm">
                  {credit.installments.map((installment) => {
                    const overdue =
                      installment.balance > 0 && installment.due_date < today;
                    return (
                      <li
                        key={`${credit.id}-${installment.number}`}
                        className="flex flex-wrap items-center justify-between gap-2 py-2"
                      >
                        <div className="flex items-center gap-2">
                          <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-md bg-background px-1.5 text-xs font-medium text-foreground">
                            {installment.number}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            Vence {formatDate(installment.due_date)}
                          </span>
                          {overdue ? (
                            <span className="rounded-full border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[10px] font-medium text-red-700">
                              Vencida
                            </span>
                          ) : (
                            <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
                              {labelFor(
                                COLLECTION_INSTALLMENT_STATUSES,
                                installment.status
                              )}
                            </span>
                          )}
                        </div>
                        <div className="text-right text-xs tabular-nums">
                          <p className="font-medium text-foreground">
                            {formatUsd(installment.balance)}
                          </p>
                          {installment.paid_amount > 0 ? (
                            <p className="text-muted-foreground">
                              Abonado {formatUsd(installment.paid_amount)}
                            </p>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className={`${card} space-y-3`}>
        <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Receipt className="h-4 w-4 text-primary" />
          Pagos registrados
        </h2>

        {data.payments.length === 0 ? (
          <p className={muted}>
            Todavía no hay pagos registrados a tu nombre.
          </p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {data.payments.map((payment, index) => (
              <li
                key={`${payment.paid_at}-${index}`}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
              >
                <div>
                  <p className="text-foreground">
                    {formatUsd(payment.amount)}
                    {payment.method
                      ? ` · ${METHOD_LABEL[payment.method] ?? payment.method}`
                      : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatDate(payment.paid_at)}
                    {payment.reference
                      ? ` · Ref. ${payment.reference}`
                      : ""}
                  </p>
                </div>
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              </li>
            ))}
          </ul>
        )}
      </section>

      <footer className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5" />
          Enlace personal y privado. No lo compartas.
        </span>
        <span>
          {daysLeft > 0
            ? `Vence en ${daysLeft} día${daysLeft === 1 ? "" : "s"}`
            : "Vence hoy"}
        </span>
      </footer>
    </div>
  );
}

function AgreementCard({
  token,
  agreement,
  onAccepted,
}: {
  token: string;
  agreement: PortalAgreement;
  onAccepted: () => void;
}) {
  const acceptance = agreement.acceptance;
  const [name, setName] = useState("");
  const [checked, setChecked] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nameError = name.length > 0 ? signerNameError(name) : null;
  const canSubmit = checked && !sending && !signerNameError(name);
  const creditLabel = agreement.credit_product?.trim()
    ? `${agreement.credit_product.trim()} · ${agreement.credit_folio}`
    : agreement.credit_folio;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending || signerNameError(name)) return;

    setSending(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/public/portal/${encodeURIComponent(token)}/acuerdo`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            promise_id: agreement.id,
            signer_name: name,
            website: "",
          }),
        }
      );
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };

      if (!response.ok || !json.ok) {
        setError(
          json.error ??
            "No pudimos registrar la aceptación. Intenta de nuevo."
        );
        return;
      }

      onAccepted();
    } catch {
      setError("No pudimos conectar con el servidor. Intenta de nuevo.");
    } finally {
      setSending(false);
    }
  }

  if (acceptance) {
    return (
      <div
        className={`${card} space-y-3 border-emerald-500/40 bg-emerald-500/5`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="text-sm font-semibold text-foreground">
              Acuerdo aceptado
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {formatUsd(agreement.amount)} · vence{" "}
              {formatDate(agreement.due_date)} · {creditLabel}
            </p>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-700">
            <BadgeCheck className="h-3.5 w-3.5" />
            Firmado
          </span>
        </div>

        <p className="text-sm text-foreground">
          Aceptado por{" "}
          <span className="font-medium">{acceptance.signer_name}</span> el{" "}
          {formatDateTime(acceptance.accepted_at)}.
        </p>
        <p className="font-mono text-xs text-muted-foreground">
          Comprobante {acceptance.acceptance_code}
        </p>

        <details className="rounded-lg border border-border bg-background/60 px-3 py-2">
          <summary className="cursor-pointer text-xs font-medium text-foreground">
            Ver el texto aceptado
          </summary>
          <p className="mt-2 whitespace-pre-line text-xs leading-relaxed text-muted-foreground">
            {agreement.agreement_text}
          </p>
        </details>
      </div>
    );
  }

  return (
    <div className={`${card} space-y-4`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-foreground">
            Tienes un acuerdo pendiente
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {formatUsd(agreement.amount)} · vence{" "}
            {formatDate(agreement.due_date)} · {creditLabel}
          </p>
        </div>
        <span className="rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
          Por aceptar
        </span>
      </div>

      <div className="rounded-xl border border-border bg-muted/30 px-3 py-3">
        <p className="whitespace-pre-line text-xs leading-relaxed text-foreground/80">
          {agreement.agreement_text}
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor={`firma-${agreement.id}`}>
            Escribe tu nombre completo
          </Label>
          <Input
            id={`firma-${agreement.id}`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoComplete="name"
            maxLength={120}
            placeholder="Nombre y apellido"
            aria-invalid={Boolean(nameError)}
            disabled={sending}
          />
          {nameError ? (
            <p className="text-xs text-red-600">{nameError}</p>
          ) : null}
        </div>

        <label className="flex cursor-pointer items-start gap-2 text-xs leading-relaxed text-muted-foreground">
          <input
            type="checkbox"
            checked={checked}
            onChange={(event) => setChecked(event.target.checked)}
            disabled={sending}
            className="mt-0.5 size-4 shrink-0 rounded border-border accent-primary"
          />
          <span>
            He leído el acuerdo y acepto pagar el monto indicado en la fecha
            límite.
          </span>
        </label>

        {error ? (
          <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700">
            {error}
          </p>
        ) : null}

        <Button type="submit" disabled={!canSubmit} className="w-full sm:w-auto">
          {sending ? (
            <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
          ) : (
            <FileSignature className="mr-1.5 h-4 w-4" />
          )}
          Aceptar acuerdo
        </Button>

        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Al aceptar se guarda tu nombre, la fecha y hora, tu dirección IP y una
          huella digital del texto. El texto no cambia después de aceptado.
        </p>
      </form>
    </div>
  );
}

/**
 * Agenda de llamadas.
 *
 * Se oculta sin ruido cuando el negocio no tiene agenda abierta o el
 * enlace no sirve. Si ya hay una cita, esa manda y solo se ofrece
 * liberarla.
 */
function BookingSection({ token }: { token: string }) {
  const [options, setOptions] = useState<PortalBookingOptions | null>(null);
  const [loading, setLoading] = useState(true);
  const [day, setDay] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch(
        `/api/public/portal/${encodeURIComponent(token)}/cita`,
        { cache: "no-store" }
      );
      if (!response.ok) {
        // Agenda apagada o enlace vencido: no se muestra nada.
        setOptions(null);
        return;
      }
      const json = (await response.json().catch(() => null)) as
        | PortalBookingOptions
        | null;
      setOptions(json?.ok ? json : null);
    } catch {
      setOptions(null);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const days = options ? groupBookingSlots(options.slots) : [];
  const activeDay = days.find((entry) => entry.date === day) ?? days[0];

  async function handleBook() {
    if (!selectedSlot || sending) return;
    const noteProblem = bookingNoteError(note);
    if (noteProblem) {
      setError(noteProblem);
      return;
    }

    setSending(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/public/portal/${encodeURIComponent(token)}/cita`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scheduled_at: selectedSlot,
            note,
            website: "",
          }),
        }
      );
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!response.ok || !json.ok) {
        setError(
          json.error ?? "No pudimos agendar la llamada. Intenta de nuevo."
        );
        return;
      }
      setSelectedSlot(null);
      setNote("");
      await load();
    } catch {
      setError("No pudimos conectar con el servidor. Intenta de nuevo.");
    } finally {
      setSending(false);
    }
  }

  async function handleCancel(booking: PortalBooking) {
    if (cancelling) return;
    if (
      !window.confirm(
        "¿Liberar el turno? Podrás agendar otro si queda disponibilidad."
      )
    ) {
      return;
    }

    setCancelling(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/public/portal/${encodeURIComponent(token)}/cita/cancelar`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ booking_id: booking.id }),
        }
      );
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!response.ok || !json.ok) {
        setError(json.error ?? "No pudimos liberar la cita.");
        return;
      }
      await load();
    } catch {
      setError("No pudimos conectar con el servidor. Intenta de nuevo.");
    } finally {
      setCancelling(false);
    }
  }

  if (loading) return null;

  if (options?.booking) {
    const booking = options.booking;
    return (
      <section className={`${card} space-y-3 border-primary/30`}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <CalendarClock className="h-4 w-4 text-primary" />
              Tu llamada agendada
            </h2>
            <p className="mt-1 text-sm text-foreground">
              {formatBookingWhen(booking.scheduled_at, options.timezone)}
              {booking.collector_name
                ? ` · con ${booking.collector_name}`
                : ""}
            </p>
            <p className="mt-0.5 font-mono text-xs text-muted-foreground">
              {booking.booking_code}
            </p>
          </div>
          <span className="rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
            Agendada
          </span>
        </div>

        {booking.note ? (
          <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            Tu nota: {booking.note}
          </p>
        ) : null}

        {error ? (
          <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700">
            {error}
          </p>
        ) : null}

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => handleCancel(booking)}
          disabled={cancelling}
        >
          {cancelling ? (
            <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
          ) : null}
          Liberar el turno
        </Button>
      </section>
    );
  }

  if (!options?.enabled || days.length === 0) return null;

  return (
    <section className={`${card} space-y-4`}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <CalendarClock className="h-4 w-4 text-primary" />
          Agenda una llamada
        </h2>
        <p className="text-xs text-muted-foreground">
          Turnos de 30 minutos, hora de {options.timezone}.
        </p>
      </div>

      <div className="flex gap-2 overflow-x-auto pb-1">
        {days.map((entry) => (
          <button
            key={entry.date}
            type="button"
            onClick={() => {
              setDay(entry.date);
              setSelectedSlot(null);
            }}
            className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium capitalize transition ${
              activeDay?.date === entry.date
                ? "border-primary bg-primary/10 text-primary"
                : "border-border text-muted-foreground hover:text-foreground"
            }`}
          >
            {formatBookingDay(entry.date)}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        {(activeDay?.slots ?? []).map((slot) => (
          <button
            key={slot.at}
            type="button"
            onClick={() => setSelectedSlot(slot.at)}
            aria-pressed={selectedSlot === slot.at}
            className={`rounded-lg border px-2 py-2 text-xs font-medium tabular-nums transition ${
              selectedSlot === slot.at
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border text-foreground hover:border-primary/50"
            }`}
          >
            {formatBookingTime(slot.at, options.timezone)}
          </button>
        ))}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="cita-nota">Nota (opcional)</Label>
        <textarea
          id="cita-nota"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={BOOKING_NOTE_MAX_LENGTH}
          rows={2}
          placeholder="Ej.: puedo atender después de las 10."
          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      </div>

      {error ? (
        <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700">
          {error}
        </p>
      ) : null}

      <Button
        type="button"
        onClick={handleBook}
        disabled={!selectedSlot || sending}
        className="w-full sm:w-auto"
      >
        {sending ? (
          <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
        ) : (
          <CalendarClock className="mr-1.5 h-4 w-4" />
        )}
        Reservar llamada
      </Button>
    </section>
  );
}
