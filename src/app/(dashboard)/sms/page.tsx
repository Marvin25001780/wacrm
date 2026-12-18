"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { parseCsv, planBulkSms, renderSmsTemplate } from "@/lib/sms/csv";

function SmsIcon({ type }: { type: "send" | "sms" | "key" | "device" | "history" | "upload" | "bulk" | "clock" }) {
  const paths: Record<string, string> = {
    send: "M3 12l18-9-9 18-4-9z",
    sms: "M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z",
    key: "M21 2l-2 2m-7.61 7.61a5.5 5.5 0 11-7.78 7.78 5.5 5.5 0 017.78-7.78zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4",
    device: "M22 12h-4l-3 9L9 3l-3 9H2",
    history: "M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z",
    upload: "M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4m7-1l3 3m0 0l3-3m-3 3V3",
    bulk: "M17 20v-5m-5 5v-9M7 20v-3m13 3h-4M9 12l-4 4m0 0l4 4m-4-4h16",
    clock: "M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z",
  };
  return (
    <svg className="size-4 text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[type] || paths.sms} />
    </svg>
  );
}

type SmsProviderOption = "textbee" | "smsgate";
type SmsgateModeOption = "cloud" | "private" | "local";

const SMSGATE_CLOUD_URL = "https://api.sms-gate.app/3rdparty/v1";
const SMSGATE_MODE_URLS: Record<SmsgateModeOption, string> = {
  cloud: SMSGATE_CLOUD_URL,
  private: "https://tu-servidor.com/api/3rdparty/v1",
  local: "http://192.168.1.50:8080",
};

function detectSmsgateMode(url: string | null): SmsgateModeOption {
  if (!url) return "cloud";
  if (url.startsWith("https://api.sms-gate.app")) return "cloud";
  if (/\/api\/3rdparty\/v1\/?$/.test(url)) return "private";
  return "local";
}

interface SmsConfigState {
  configured: boolean;
  provider: SmsProviderOption | null;
  device_id: string | null;
  base_url: string | null;
  username: string | null;
  has_key: boolean;
  has_password: boolean;
  has_webhook_secret: boolean;
}

const EMPTY_CONFIG_STATE: SmsConfigState = {
  configured: false,
  provider: null,
  device_id: null,
  base_url: null,
  username: null,
  has_key: false,
  has_password: false,
  has_webhook_secret: false,
};

export default function SmsPage() {
  const [tab, setTab] = useState<"dashboard" | "messaging">("dashboard");
  const [msgTab, setMsgTab] = useState<"send" | "bulk" | "history">("send");
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [history, setHistory] = useState<Array<{ to: string; message: string; sentAt: string }>>([]);
  const [lastReceived, setLastReceived] = useState<Array<{ from: string; message: string; receivedAt: string }>>([]);

  // Account-scoped config, loaded from the server. Secrets stay
  // encrypted server-side and are never sent to the browser.
  const [config, setConfig] = useState<SmsConfigState>(EMPTY_CONFIG_STATE);
  const [showConfig, setShowConfig] = useState(false);
  const [providerInput, setProviderInput] = useState<SmsProviderOption>("smsgate");
  const [serverModeInput, setServerModeInput] = useState<SmsgateModeOption>("cloud");
  const [deviceIdInput, setDeviceIdInput] = useState("");
  const [baseUrlInput, setBaseUrlInput] = useState(SMSGATE_CLOUD_URL);
  const [usernameInput, setUsernameInput] = useState("");
  const [passwordInput, setPasswordInput] = useState("");
  const [webhookSecretInput, setWebhookSecretInput] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [savingConfig, setSavingConfig] = useState(false);

  // Bulk send state
  const [csvData, setCsvData] = useState<Array<Record<string, string>>>([]);
  const [csvColumns, setCsvColumns] = useState<string[]>([]);
  const [selectedColumn, setSelectedColumn] = useState("");
  const [bulkTemplate, setBulkTemplate] = useState("");
  const [delaySeconds, setDelaySeconds] = useState(5);
  const [bulkSending, setBulkSending] = useState(false);
  const [bulkProgress, setBulkProgress] = useState({ sent: 0, total: 0, fallidos: 0 });
  const [bulkErrors, setBulkErrors] = useState<Array<{ raw: string; reason: string }>>([]);
  const [previewRecipient, setPreviewRecipient] = useState("");
  const cancelRef = useRef(false);

  const configured = config.configured;
  const credentialsCount =
    config.provider === "smsgate"
      ? Number(config.has_password) + Number(config.has_webhook_secret)
      : config.has_key
        ? 1
        : 0;
  const providerLabel =
    config.provider === "smsgate"
      ? "SMS Gateway for Android"
      : config.provider === "textbee"
        ? "TextBee (heredado)"
        : "Sin proveedor";
  const webhookUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/api/sms/webhook`
      : "/api/sms/webhook";

  // Historial real: los últimos SMS salientes guardados en `messages`.
  // Antes solo se llevaba en memoria y se perdía al recargar.
  const loadHistory = useCallback(async () => {
    try {
      const res = await fetch("/api/sms/history");
      if (!res.ok) return;
      const data = (await res.json()) as {
        items?: Array<{ to: string; message: string; sentAt: string }>;
      };
      setHistory(
        (data.items ?? []).map((item) => ({
          to: item.to || "Sin teléfono",
          message: item.message,
          sentAt: item.sentAt,
        }))
      );
    } catch {
      // El historial es informativo; un fallo de red no rompe el envío.
    }
  }, []);

  const loadConfig = useCallback(async () => {
    try {
      const res = await fetch("/api/sms/config");
      if (!res.ok) return;
      const data = await res.json();
      setConfig({
        configured: !!data.configured,
        provider:
          data.provider === "smsgate" || data.provider === "textbee"
            ? data.provider
            : null,
        device_id: data.device_id ?? null,
        base_url: data.base_url ?? null,
        username: data.username ?? null,
        has_key: !!data.has_key,
        has_password: !!data.has_password,
        has_webhook_secret: !!data.has_webhook_secret,
      });
    } catch {
      // Network hiccup — keep the last known state.
    }
  }, []);

  useEffect(() => {
    loadConfig();
    void loadHistory();
  }, [loadConfig, loadHistory]);

  const openConfig = () => {
    const provider = config.provider ?? "smsgate";
    const baseUrl = config.base_url || SMSGATE_CLOUD_URL;
    setProviderInput(provider);
    setServerModeInput(detectSmsgateMode(config.base_url));
    setDeviceIdInput(config.device_id ?? "");
    setBaseUrlInput(baseUrl);
    setUsernameInput(config.username ?? "");
    setPasswordInput("");
    setWebhookSecretInput("");
    setApiKeyInput("");
    setShowConfig(true);
  };

  const saveConfig = async () => {
    if (!deviceIdInput.trim()) {
      toast.error("Ingresa el ID del dispositivo");
      return;
    }

    const payload: Record<string, unknown> = {
      provider: providerInput,
      device_id: deviceIdInput.trim(),
    };

    if (providerInput === "textbee") {
      const hasExistingKey = config.provider === "textbee" && config.has_key;
      if (!apiKeyInput.trim() && !hasExistingKey) {
        toast.error("Ingresa la clave de API de TextBee");
        return;
      }
      if (apiKeyInput.trim()) payload.api_key = apiKeyInput.trim();
    } else {
      const baseUrl = baseUrlInput.trim();
      if (!baseUrl) {
        toast.error("Ingresa la URL base de la API");
        return;
      }
      if (!usernameInput.trim()) {
        toast.error("Ingresa el usuario de la API");
        return;
      }
      const sameSmsgate = config.provider === "smsgate";
      if (!passwordInput.trim() && !(sameSmsgate && config.has_password)) {
        toast.error("Ingresa la contraseña de la API");
        return;
      }
      if (
        !webhookSecretInput.trim() &&
        !(sameSmsgate && config.has_webhook_secret)
      ) {
        toast.error("Ingresa la signing key del webhook");
        return;
      }
      payload.base_url = baseUrl;
      payload.username = usernameInput.trim();
      if (passwordInput.trim()) payload.password = passwordInput.trim();
      if (webhookSecretInput.trim()) {
        payload.webhook_secret = webhookSecretInput.trim();
      }
    }

    setSavingConfig(true);
    try {
      const res = await fetch("/api/sms/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Error al guardar las credenciales");
      toast.success("Credenciales guardadas");
      setShowConfig(false);
      setApiKeyInput("");
      setPasswordInput("");
      setWebhookSecretInput("");
      await loadConfig();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Error al guardar las credenciales");
    } finally {
      setSavingConfig(false);
    }
  };

  const sendSms = useCallback(async () => {
    if (!phone || !message || !configured) return;
    setSending(true);
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 25000);
      const res = await fetch("/api/sms/send", {
        signal: controller.signal,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: phone, message }),
      });
      clearTimeout(timeout);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Error al enviar SMS");
      }
      toast.success("SMS enviado exitosamente");
      setPhone("");
      setMessage("");
      // Refresca desde el servidor: el historial ya no vive solo en memoria.
      await loadHistory();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Error al enviar SMS");
    } finally {
      setSending(false);
    }
  }, [phone, message, configured, loadHistory]);

  const fetchReceived = useCallback(async () => {
    if (!configured) return;
    try {
      const res = await fetch("/api/sms/received", { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        setLastReceived(data.messages ?? []);
      }
    } catch {}
  }, [configured]);

  useEffect(() => {
    if (!configured) return;
    fetchReceived();
    const interval = setInterval(fetchReceived, 15000);
    return () => clearInterval(interval);
  }, [configured, fetchReceived]);

  // CSV upload handler
  const handleCsvUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > 1048576) { toast.error("Archivo demasiado grande (máx 1MB)"); return; }
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = (ev.target?.result as string) ?? "";
      const { headers, rows } = parseCsv(text);
      if (headers.length === 0 || rows.length === 0) {
        toast.error("El CSV debe tener una fila de encabezado y al menos una fila de datos");
        return;
      }
      setCsvColumns(headers);
      setCsvData(rows);
      setSelectedColumn((current) =>
        current && headers.includes(current) ? current : headers[0]
      );
      setPreviewRecipient("");
      setBulkErrors([]);
      setBulkReport(null);
      toast.success(`Cargados ${rows.length} contactos`);
    };
    reader.readAsText(file);
  };

  /** Resultado real del último masivo para mostrarlo en pantalla. */
  const [bulkReport, setBulkReport] = useState<{
    enviados: number;
    fallidos: number;
    omitidos: number;
    cancelado: boolean;
  } | null>(null);

  // Bulk send
  const startBulkSend = async () => {
    if (!configured || !selectedColumn || !bulkTemplate || csvData.length === 0) return;
    const preview = planBulkSms(csvData, selectedColumn, bulkTemplate);
    const omitidos = preview.invalid.length + preview.duplicates.length;

    if (preview.items.length === 0) {
      setBulkErrors([
        ...preview.invalid.map((i) => ({ raw: i.raw, reason: i.reason })),
        ...preview.duplicates.map((i) => ({ raw: i.raw, reason: i.reason })),
      ]);
      toast.error("No hay destinatarios válidos para enviar");
      return;
    }

    cancelRef.current = false;
    setBulkSending(true);
    setBulkErrors([]);
    setBulkReport(null);
    setBulkProgress({ sent: 0, total: preview.items.length, fallidos: 0 });

    let sent = 0;
    let fallidos = 0;
    let cancelado = false;

    for (let i = 0; i < preview.items.length; i++) {
      if (cancelRef.current) { cancelado = true; break; }
      const item = preview.items[i];

      try {
        const res = await fetch("/api/sms/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ to: item.to, message: item.message }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const reason = typeof data.error === "string" && data.error
            ? data.error
            : `Error ${res.status} del gateway`;
          throw new Error(reason);
        }
        sent++;
        setBulkProgress((p) => ({ ...p, sent }));
      } catch (err) {
        fallidos++;
        const reason = err instanceof Error ? err.message : "Error desconocido";
        setBulkErrors((prev) => [...prev, { raw: item.raw, reason }]);
        setBulkProgress((p) => ({ ...p, fallidos }));
      }

      if (i < preview.items.length - 1 && delaySeconds > 0) {
        await new Promise((r) => setTimeout(r, delaySeconds * 1000));
      }
    }

    if (cancelRef.current) cancelado = true;
    setBulkSending(false);
    setBulkReport({ enviados: sent, fallidos, omitidos, cancelado });
    await loadHistory();

    const resumen = `${sent} enviados, ${fallidos} fallidos, ${omitidos} omitidos`;
    if (cancelado) {
      toast.info(`Envío cancelado: ${resumen}`);
    } else if (fallidos > 0) {
      toast.error(`Envío masivo con fallos: ${resumen}`);
    } else {
      toast.success(`Envío masivo completado: ${resumen}`);
    }
  };

  // Preview for selected recipient
  const getPreview = () => {
    if (!previewRecipient || !bulkTemplate) return null;
    const row = csvData.find((r) => r[selectedColumn] === previewRecipient);
    if (!row) return null;
    return {
      phone: row[selectedColumn],
      message: renderSmsTemplate(bulkTemplate, row),
    };
  };

  return (
    <div className="flex h-full flex-col gap-4 p-4 lg:p-6">
      {/* Top nav tabs */}
      <div className="flex gap-6 border-b border-border pb-2">
        <button onClick={() => setTab("dashboard")} className={`pb-2 text-sm font-medium transition-colors ${tab === "dashboard" ? "border-b-2 border-primary text-foreground" : "text-muted-foreground hover:text-foreground"}`}>Panel</button>
        <button onClick={() => setTab("messaging")} className={`pb-2 text-sm font-medium transition-colors ${tab === "messaging" ? "border-b-2 border-primary text-foreground" : "text-muted-foreground hover:text-foreground"}`}>Mensajería</button>
        <button onClick={openConfig} className="pb-2 text-sm font-medium text-muted-foreground hover:text-foreground">Cuenta</button>
      </div>

      {tab === "dashboard" && (
        <div className="flex flex-col gap-4">
          <p className="text-lg font-semibold text-foreground">Bienvenido de nuevo</p>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-lg border border-border bg-card p-4">
              <div className="flex items-center justify-between"><span className="text-xs font-medium text-muted-foreground">Total de SMS Enviados</span><SmsIcon type="send" /></div>
              <p className="mt-1 text-2xl font-bold text-foreground">{history.length}</p>
              <span className="text-[10px] text-muted-foreground">Registros reales (últimos 100)</span>
            </div>
            <div className="rounded-lg border border-border bg-card p-4">
              <div className="flex items-center justify-between"><span className="text-xs font-medium text-muted-foreground">Dispositivos Activos</span><SmsIcon type="device" /></div>
              <p className="mt-1 text-2xl font-bold text-foreground">{configured ? 1 : 0}</p>
              <span className="text-[10px] text-muted-foreground">{configured ? "Conectado" : "Sin configurar"}</span>
            </div>
            <div className="rounded-lg border border-border bg-card p-4">
              <div className="flex items-center justify-between"><span className="text-xs font-medium text-muted-foreground">Credenciales</span><SmsIcon type="key" /></div>
              <p className="mt-1 text-2xl font-bold text-foreground">{credentialsCount}</p>
              <span className="text-[10px] text-muted-foreground">{configured ? providerLabel : "Sin configurar"}</span>
            </div>
            <div className="rounded-lg border border-border bg-card p-4">
              <div className="flex items-center justify-between"><span className="text-xs font-medium text-muted-foreground">SMS Recibidos</span><SmsIcon type="sms" /></div>
              <p className="mt-1 text-2xl font-bold text-foreground">{lastReceived.length}</p>
              <span className="text-[10px] text-muted-foreground">Recientes</span>
            </div>
          </div>
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-foreground">Conexión SMS</h3>
              <Button variant="outline" size="sm" onClick={openConfig}>Configurar</Button>
            </div>
            {(config.configured || config.provider) && (
              <div className="mt-3 rounded-md bg-muted/30 p-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2"><SmsIcon type="key" /><span className="text-xs font-mono text-muted-foreground">{config.device_id ? `${config.device_id.slice(0, 18)}${config.device_id.length > 18 ? "…" : ""}` : "Dispositivo configurado"}</span></div>
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${config.configured ? "bg-green-500/10 text-success" : "bg-amber-500/10 text-warning"}`}>{config.configured ? "Activo" : "Incompleto"}</span>
                </div>
                <p className="mt-1 text-[10px] text-muted-foreground">Proveedor: {providerLabel}. Las credenciales se guardan cifradas en el servidor y no se muestran aquí.</p>
              </div>
            )}
            {!config.configured && !config.provider && <p className="mt-3 text-xs text-muted-foreground">No hay proveedor de SMS configurado</p>}
          </div>
        </div>
      )}

      {tab === "messaging" && (
        <div className="flex flex-col gap-4">
          <div className="flex gap-4 border-b border-border pb-2">
            <button onClick={() => setMsgTab("send")} className={`pb-2 text-sm font-medium ${msgTab === "send" ? "border-b-2 border-primary text-foreground" : "text-muted-foreground hover:text-foreground"}`}>Enviar</button>
            <button onClick={() => setMsgTab("bulk")} className={`pb-2 text-sm font-medium ${msgTab === "bulk" ? "border-b-2 border-primary text-foreground" : "text-muted-foreground hover:text-foreground"}`}>Envío Masivo</button>
            <button onClick={() => setMsgTab("history")} className={`pb-2 text-sm font-medium ${msgTab === "history" ? "border-b-2 border-primary text-foreground" : "text-muted-foreground hover:text-foreground"}`}>Historial</button>
          </div>

          {msgTab === "send" && (
            <div className="rounded-lg border border-border bg-card p-4">
              <h3 className="mb-1 text-sm font-semibold text-foreground">Enviar SMS</h3>
              <p className="mb-3 text-xs text-muted-foreground">Envía un mensaje a cualquier destinatario</p>
              <div className="mb-3 flex items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
                <SmsIcon type="device" />
                <span className="flex-1 text-sm text-muted-foreground">{config.device_id ? config.device_id.slice(0, 16) + "..." : "Sin dispositivo configurado"}</span>
                <button onClick={openConfig} className="text-xs text-primary underline">{configured ? "Cambiar" : "Configurar"}</button>
              </div>
              <div className="flex flex-col gap-3">
                <Input placeholder="Agregar destinatario" value={phone} onChange={(e) => setPhone(e.target.value)} className="font-mono" />
                <textarea className="flex min-h-16 w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-base transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm" placeholder="Mensaje" value={message} onChange={(e) => setMessage(e.target.value)} rows={3} />
                <Button onClick={sendSms} disabled={sending || !phone || !message || !configured} className="self-start">{sending ? "Enviando..." : "Enviar mensaje"}</Button>
              </div>
            </div>
          )}

          {msgTab === "bulk" && (
            <div className="rounded-lg border border-border bg-card p-4">
              <h3 className="mb-1 text-sm font-semibold text-foreground">Enviar SMS Masivos</h3>
              <p className="mb-4 text-xs text-muted-foreground">Sube un CSV, configura tu mensaje y envía SMS masivos en 3 simples pasos.</p>

              {/* Step 1: Upload CSV */}
              <div className="mb-4">
                <p className="mb-2 text-sm font-medium text-foreground">1. Subir CSV</p>
                <div className="rounded-lg border-2 border-dashed border-border bg-muted/20 p-6 text-center">
                  <SmsIcon type="upload" />
                  <p className="mt-2 text-sm text-muted-foreground">Sube un archivo CSV con información de los destinatarios.</p>
                  <label className="mt-2 inline-block cursor-pointer rounded-md bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90">
                    Seleccionar archivo CSV
                    <input type="file" accept=".csv" onChange={handleCsvUpload} className="hidden" />
                  </label>
                  {csvData.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{csvData.length} contactos cargados</p>}
                  <p className="mt-1 text-[10px] text-muted-foreground">Tamaño máximo: 1MB</p>
                </div>
              </div>

              {/* Step 2: Configure */}
              <div className="mb-4">
                <p className="mb-2 text-sm font-medium text-foreground">2. Configurar SMS</p>
                <div className="flex flex-col gap-3">
                  <div className="flex items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
                    <SmsIcon type="device" />
                    <span className="text-sm text-muted-foreground">{config.device_id ? "Dispositivo: " + config.device_id.slice(0, 12) + "..." : "Sin dispositivo"}</span>
                  </div>
                  <select value={selectedColumn} onChange={(e) => setSelectedColumn(e.target.value)} className="flex h-8 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm">
                    <option value="">Seleccionar Columna de Destinatarios</option>
                    {csvColumns.filter((c) => c !== selectedColumn).map((col) => (<option key={col} value={col}>{col}</option>))}
                    {csvColumns.includes(selectedColumn) && <option value={selectedColumn}>{selectedColumn}</option>}
                  </select>
                  <textarea value={bulkTemplate} onChange={(e) => setBulkTemplate(e.target.value)} className="flex min-h-16 w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-base transition-colors placeholder:text-muted-foreground focus-visible:border-ring md:text-sm" placeholder={'Ingresa tu plantilla de mensaje aquí. Usa {{ nombre_columna }} para contenido dinámico.'} rows={3} />
                  {/* Delay configuration */}
                  <div className="flex items-center gap-2">
                    <SmsIcon type="clock" />
                    <span className="text-xs text-muted-foreground">Retraso entre SMS:</span>
                    <select value={delaySeconds} onChange={(e) => setDelaySeconds(Number(e.target.value))} className="h-7 rounded-md border border-input bg-transparent px-2 text-xs">
                      <option value={1}>1 segundo</option>
                      <option value={3}>3 segundos</option>
                      <option value={5}>5 segundos</option>
                      <option value={10}>10 segundos</option>
                      <option value={15}>15 segundos</option>
                      <option value={30}>30 segundos</option>
                      <option value={60}>1 minuto</option>
                    </select>
                    <span className="text-[10px] text-muted-foreground">Est. total: {csvData.length > 0 && delaySeconds > 0 ? `${Math.ceil((csvData.length * delaySeconds) / 60)} min` : "N/A"}</span>
                  </div>
                </div>
              </div>

              {/* Step 3: Preview */}
              <div className="mb-4">
                <p className="mb-2 text-sm font-medium text-foreground">3. Vista Previa del Mensaje</p>
                <select value={previewRecipient} onChange={(e) => setPreviewRecipient(e.target.value)} className="flex h-8 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm">
                  <option value="">Seleccionar un destinatario</option>
                  {csvData.map((row, i) => {
                    const val = selectedColumn ? row[selectedColumn] : `Row ${i + 1}`;
                    return <option key={i} value={val}>{val}</option>;
                  })}
                </select>
                {getPreview() && (
                  <div className="mt-2 rounded-md bg-muted/30 p-3">
                    <p className="text-xs text-muted-foreground">Para: {getPreview()?.phone}</p>
                    <p className="mt-1 text-sm text-foreground">{getPreview()?.message}</p>
                  </div>
                )}
              </div>

              {/* Progress */}
              {bulkSending && (
                <div className="mb-4">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>Enviando: {bulkProgress.sent + bulkProgress.fallidos} / {bulkProgress.total}</span>
                    <span>Enviados: {bulkProgress.sent}</span>
                    <span>Fallidos: {bulkProgress.fallidos}</span>
                    <span>{bulkProgress.total > 0 ? Math.round(((bulkProgress.sent + bulkProgress.fallidos) / bulkProgress.total) * 100) : 0}%</span>
                  </div>
                  <div className="mt-1 h-2 w-full rounded-full bg-muted">
                    <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${bulkProgress.total > 0 ? ((bulkProgress.sent + bulkProgress.fallidos) / bulkProgress.total) * 100 : 0}%` }} />
                  </div>
                </div>
              )}

              <div className="flex gap-2">
                <Button onClick={startBulkSend} disabled={bulkSending || !configured || !selectedColumn || !bulkTemplate || csvData.length === 0} className="self-start">
                  {bulkSending ? `Enviando... (${bulkProgress.sent + bulkProgress.fallidos}/${bulkProgress.total})` : "Enviar SMS Masivos"}
                </Button>
                {bulkSending && <Button variant="outline" size="sm" onClick={() => { cancelRef.current = true; toast.info("Cancelando tras el envío en curso..."); }} className="self-start">Cancelar</Button>}
              </div>

              {bulkReport && (
                <div className="mt-4 rounded-md border border-border bg-muted/30 p-3 text-xs">
                  <p className="font-medium text-foreground">
                    {bulkReport.cancelado ? "Envío cancelado" : "Resultado del envío"}
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    {bulkReport.enviados} enviados · {bulkReport.fallidos} fallidos · {bulkReport.omitidos} omitidos (inválidos o repetidos)
                  </p>
                </div>
              )}

              {bulkErrors.length > 0 && (
                <div className="mt-3 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs">
                  <p className="font-medium text-destructive">Destinatarios con problema ({bulkErrors.length})</p>
                  <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-muted-foreground">
                    {bulkErrors.map((err, i) => (
                      <li key={i}>
                        <span className="font-mono text-foreground">{err.raw || "(vacío)"}</span>: {err.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {msgTab === "history" && (
            <div className="rounded-lg border border-border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold text-foreground">Historial de Envíos</h3>
              {history.length === 0 && <p className="text-xs text-muted-foreground">Aún no se han enviado mensajes</p>}
              {history.map((item, i) => (
                <div key={i} className="mb-2 rounded-md bg-muted/30 p-3">
                  <div className="flex items-center gap-2 text-sm">
                    <SmsIcon type="send" />
                    <span className="font-medium text-foreground">{item.to}</span>
                    <span className="ml-auto text-[10px] text-muted-foreground">{new Date(item.sentAt).toLocaleString()}</span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{item.message}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {showConfig && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 backdrop-blur-sm">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg border border-border bg-card p-6 shadow-lg">
            <h3 className="mb-4 text-lg font-semibold text-foreground">Configuración de SMS</h3>
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Proveedor
                <select
                  value={providerInput}
                  onChange={(e) => setProviderInput(e.target.value as SmsProviderOption)}
                  className="flex h-8 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm text-foreground"
                >
                  <option value="smsgate">SMS Gateway for Android (recomendado)</option>
                  <option value="textbee">TextBee (heredado)</option>
                </select>
              </label>

              {providerInput === "smsgate" ? (
                <>
                  <div className="rounded-md bg-muted/30 p-3 text-[11px] leading-relaxed text-muted-foreground">
                    Instale <a href="https://github.com/capcom6/android-sms-gateway/releases" target="_blank" rel="noopener noreferrer" className="text-primary underline">SMS Gateway for Android</a> en el teléfono y consulte la <a href="https://docs.sms-gate.app/" target="_blank" rel="noopener noreferrer" className="text-primary underline">documentación</a>. En producción use la Nube o un servidor privado con URL pública; el modo Local solo sirve si el dispositivo es alcanzable desde internet.
                  </div>
                  <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                    Servidor
                    <select
                      value={serverModeInput}
                      onChange={(e) => {
                        const mode = e.target.value as SmsgateModeOption;
                        setServerModeInput(mode);
                        setBaseUrlInput(SMSGATE_MODE_URLS[mode]);
                      }}
                      className="flex h-8 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm text-foreground"
                    >
                      <option value="cloud">Nube (api.sms-gate.app)</option>
                      <option value="private">Servidor privado (self-hosted)</option>
                      <option value="local">Servidor local (red del dispositivo)</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                    URL base de la API
                    <Input
                      placeholder="https://api.sms-gate.app/3rdparty/v1"
                      value={baseUrlInput}
                      onChange={(e) => setBaseUrlInput(e.target.value)}
                      className="font-mono"
                    />
                  </label>
                  <p className="-mt-1 text-[10px] text-muted-foreground">
                    Nube: https://api.sms-gate.app/3rdparty/v1 · Privado: https://su-servidor/api/3rdparty/v1 · Local: http://ip-del-dispositivo:8080
                  </p>
                  <Input
                    placeholder="ID del dispositivo (deviceId)"
                    value={deviceIdInput}
                    onChange={(e) => setDeviceIdInput(e.target.value)}
                    className="font-mono"
                  />
                  <Input
                    placeholder="Usuario de la API (Basic Auth)"
                    value={usernameInput}
                    onChange={(e) => setUsernameInput(e.target.value)}
                    className="font-mono"
                  />
                  <Input
                    type="password"
                    placeholder={config.provider === "smsgate" && config.has_password ? "Dejar vacío para mantener la contraseña actual" : "Contraseña de la API (Basic Auth)"}
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    className="font-mono"
                  />
                  <Input
                    type="password"
                    placeholder={config.provider === "smsgate" && config.has_webhook_secret ? "Dejar vacío para mantener la signing key actual" : "Signing key (Ajustes > Webhooks)"}
                    value={webhookSecretInput}
                    onChange={(e) => setWebhookSecretInput(e.target.value)}
                    className="font-mono"
                  />
                  <div className="rounded-md border border-border bg-muted/20 p-3">
                    <p className="text-[11px] font-medium text-foreground">URL del webhook</p>
                    <p className="mt-1 break-all font-mono text-[11px] text-muted-foreground">{webhookUrl}</p>
                    <p className="mt-1 text-[10px] text-muted-foreground">
                      Regístrela en la app para <code>sms:received</code> y, si desea carga por lotes, <code>sms:batch:received</code>. Use la misma Signing Key de Ajustes → Webhooks.
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-xs text-muted-foreground">
                    Obtenga credenciales de <a href="https://app.textbee.dev/dashboard" target="_blank" rel="noopener noreferrer" className="text-primary underline">app.textbee.dev</a>. Proveedor heredado; manténgalo solo si ya tiene un dispositivo TextBee activo.
                  </p>
                  <Input
                    placeholder="ID del dispositivo"
                    value={deviceIdInput}
                    onChange={(e) => setDeviceIdInput(e.target.value)}
                    className="font-mono"
                  />
                  <Input
                    type="password"
                    placeholder={config.provider === "textbee" && config.has_key ? "Dejar vacío para mantener la clave actual" : "Clave de API"}
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    className="font-mono"
                  />
                </>
              )}
            </div>
            <p className="mt-2 text-[10px] text-muted-foreground">Los secretos se guardan cifrados en el servidor y nunca se envían al navegador.</p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setShowConfig(false)} disabled={savingConfig}>Cancelar</Button>
              <Button size="sm" onClick={saveConfig} disabled={savingConfig}>{savingConfig ? "Guardando..." : "Guardar"}</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
