import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SMSGATE_CLOUD_BASE_URL,
  extractSmsgateError,
  normalizeSmsgateBaseUrl,
  smsgateFetchReceived,
  smsgateSendSms,
  verifySmsgateCredentials,
} from "./smsgate";

const creds = {
  baseUrl: "https://api.sms-gate.app/3rdparty/v1/",
  username: "usuario",
  password: "secreto",
  deviceId: "dev123",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("smsgate helpers", () => {
  it("normaliza la URL base quitando barras finales", () => {
    expect(normalizeSmsgateBaseUrl("  https://api.sms-gate.app/3rdparty/v1///  ")).toBe(
      SMSGATE_CLOUD_BASE_URL,
    );
    expect(normalizeSmsgateBaseUrl("")).toBe("");
  });

  it("extrae el mensaje real de error del gateway", () => {
    expect(extractSmsgateError(403, JSON.stringify({ message: "Device is disabled" }))).toBe(
      "Device is disabled",
    );
    expect(extractSmsgateError(500, JSON.stringify({ error: "boom" }))).toBe("boom");
    expect(extractSmsgateError(502, "Bad gateway")).toBe("Bad gateway");
    expect(extractSmsgateError(503, "")).toBe("HTTP 503");
  });
});

describe("smsgateSendSms", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("envía POST /messages con Basic Auth, E.164 y deviceId", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ id: "msg-1", state: "Pending" }, 202),
    );

    const result = await smsgateSendSms(creds, "04141234567", "Hola");

    expect(result).toEqual({
      ok: true,
      status: 202,
      data: { id: "msg-1", state: "Pending" },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.sms-gate.app/3rdparty/v1/messages");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(
      `Basic ${Buffer.from("usuario:secreto").toString("base64")}`,
    );
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual({
      phoneNumbers: ["+584141234567"],
      textMessage: { text: "Hola" },
      deviceId: "dev123",
    });
  });

  it("conserva el error real del gateway cuando rechaza el envío", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ message: "No active device" }, 422),
    );

    const result = await smsgateSendSms(creds, "+584141234567", "Hola");

    expect(result).toEqual({
      ok: false,
      status: 422,
      error: "No active device",
    });
  });

  it("devuelve error de red sin lanzar", async () => {
    fetchMock.mockRejectedValue(new Error("fetch failed"));

    const result = await smsgateSendSms(creds, "+584141234567", "Hola");

    expect(result).toEqual({ ok: false, status: 0, error: "fetch failed" });
  });
});

describe("smsgateFetchReceived", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("consulta la bandeja SMS del dispositivo y acepta un array", async () => {
    const inbox = [
      {
        id: "in-1",
        sender: "+584241234567",
        contentPreview: "Hola",
        createdAt: "2026-01-02T10:00:00.000Z",
        type: "SMS",
      },
    ];
    fetchMock.mockResolvedValue(jsonResponse(inbox));

    const result = await smsgateFetchReceived(creds);

    expect(result).toEqual({ ok: true, status: 200, data: inbox });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "https://api.sms-gate.app/3rdparty/v1/inbox?type=SMS&limit=100&deviceId=dev123",
    );
    expect(init.method).toBe("GET");
  });

  it("acepta respuestas envueltas en data/messages", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [{ id: "x" }] }));
    const result = await smsgateFetchReceived(creds);
    expect(result.ok && result.data).toEqual([{ id: "x" }]);
  });

  it("expone el 501 del modo local como error del gateway", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ message: "Not implemented" }, 501),
    );
    const result = await smsgateFetchReceived(creds);
    expect(result).toEqual({
      ok: false,
      status: 501,
      error: "Not implemented",
    });
  });
});

describe("verifySmsgateCredentials", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("acepta credenciales válidas con GET /devices", async () => {
    fetchMock.mockResolvedValue(jsonResponse([]));
    await expect(
      verifySmsgateCredentials({
        baseUrl: creds.baseUrl,
        username: creds.username,
        password: creds.password,
      }),
    ).resolves.toEqual({ ok: true });
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toBe("https://api.sms-gate.app/3rdparty/v1/devices");
  });

  it("rechaza 401/403 con el detalle del gateway", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ message: "invalid credentials" }, 401),
    );
    const result = await verifySmsgateCredentials({
      baseUrl: creds.baseUrl,
      username: creds.username,
      password: creds.password,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("invalid credentials");
  });

  it("no bloquea el guardado ante un fallo de red", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    await expect(
      verifySmsgateCredentials({
        baseUrl: creds.baseUrl,
        username: creds.username,
        password: creds.password,
      }),
    ).resolves.toEqual({ ok: true });
  });
});
