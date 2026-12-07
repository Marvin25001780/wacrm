import { describe, expect, it } from "vitest";

import {
  buildDebtorContactIndex,
  filterDebtorConversations,
  phoneKey,
  type DebtorConversationRow,
} from "./debtor-conversations";

const conversation = (
  id: string,
  contactId: string | null,
  phone: string | null,
): DebtorConversationRow => ({
  id,
  contact_id: contactId,
  assigned_agent_id: null,
  channel: "whatsapp",
  status: "open",
  created_at: "2026-12-02T15:00:00.000Z",
  last_message_at: "2026-12-02T15:00:00.000Z",
  closed_at: null,
  close_reason: null,
  contact: phone ? { phone } : null,
});

describe("phoneKey", () => {
  it("iguala el formato internacional, el doméstico y el pelado", () => {
    expect(phoneKey("+58 414-123 45 67")).toBe("4141234567");
    expect(phoneKey("04141234567")).toBe("4141234567");
    expect(phoneKey("4141234567")).toBe("4141234567");
  });

  it("ignora lo que no alcanza para comparar", () => {
    expect(phoneKey("123")).toBeNull();
    expect(phoneKey(null)).toBeNull();
    expect(phoneKey("")).toBeNull();
  });
});

describe("índice de contacto de la cartera", () => {
  it("reúne teléfonos primarios, secundarios y contactos vinculados", () => {
    const index = buildDebtorContactIndex([
      {
        contact_id: "c1",
        phone_primary: "04141234567",
        phone_secondary: "+58 424-111 22 33",
      },
      { contact_id: null, phone_primary: "02121234567", phone_secondary: null },
      { contact_id: null, phone_primary: null, phone_secondary: null },
    ]);

    expect(index.debtors).toBe(3);
    expect(index.withPhone).toBe(2);
    expect(index.contactIds.has("c1")).toBe(true);
    expect(index.phones.has("4141234567")).toBe(true);
    expect(index.phones.has("4241112233")).toBe(true);
    expect(index.phones.has("2121234567")).toBe(true);
  });
});

describe("filtro de conversaciones de deudores", () => {
  const index = buildDebtorContactIndex([
    { contact_id: "linked", phone_primary: "04141234567" },
  ]);

  it("acepta la conversación del deudor por teléfono", () => {
    const rows = filterDebtorConversations(
      [conversation("a", "other", "+58 414 123 4567")],
      index,
    );
    expect(rows.map((r) => r.id)).toEqual(["a"]);
  });

  it("acepta la conversación por contacto ya vinculado", () => {
    const rows = filterDebtorConversations(
      [conversation("b", "linked", null)],
      index,
    );
    expect(rows.map((r) => r.id)).toEqual(["b"]);
  });

  it("deja fuera a quien no es deudor", () => {
    const rows = filterDebtorConversations(
      [
        conversation("c", "cliente", "+58 412 000 0000"),
        conversation("d", "otro", null),
      ],
      index,
    );
    expect(rows).toEqual([]);
  });

  it("sin cartera no hay conversaciones de cobranza", () => {
    expect(
      filterDebtorConversations(
        [conversation("e", "x", "04141234567")],
        buildDebtorContactIndex([]),
      ),
    ).toEqual([]);
  });
});
