import { describe, expect, it } from "vitest";

import {
  BOOKING_NOTE_MAX_LENGTH,
  bookingDateKey,
  bookingNoteError,
  bookingStatusLabel,
  formatBookingDay,
  formatBookingTime,
  formatBookingWhen,
  groupBookingSlots,
  type BookingSlot,
} from "./booking";

describe("bookingNoteError", () => {
  it("acepta una nota vacía: es opcional", () => {
    expect(bookingNoteError("")).toBeNull();
    expect(bookingNoteError("   ")).toBeNull();
  });

  it("acepta notas normales y las deja pasar", () => {
    expect(bookingNoteError("Estaré disponible después de las 10.")).toBeNull();
  });

  it("rechaza notas demasiado largas", () => {
    expect(bookingNoteError("a".repeat(BOOKING_NOTE_MAX_LENGTH))).toBeNull();
    expect(
      bookingNoteError("a".repeat(BOOKING_NOTE_MAX_LENGTH + 1))
    ).toMatch(/superar/);
  });

  it("rechaza caracteres de control", () => {
    expect(bookingNoteError("Hola\u0000mundo")).toMatch(/no válidos/);
    expect(bookingNoteError("Hola\u0007mundo")).toMatch(/no válidos/);
  });
});

describe("groupBookingSlots", () => {
  const slot = (date: string, time: string): BookingSlot => ({
    at: `${date}T${time}:00.000Z`,
    date,
    time,
  });

  it("agrupa por fecha sin perder el orden", () => {
    const days = groupBookingSlots([
      slot("2026-12-07", "09:00"),
      slot("2026-12-07", "09:30"),
      slot("2026-12-08", "09:00"),
    ]);

    expect(days).toHaveLength(2);
    expect(days[0].date).toBe("2026-12-07");
    expect(days[0].slots).toHaveLength(2);
    expect(days[1].slots).toHaveLength(1);
  });

  it("devuelve una lista vacía si no hay turnos", () => {
    expect(groupBookingSlots([])).toEqual([]);
  });
});

describe("formato de la cita", () => {
  it("convierte el instante a la zona del negocio", () => {
    // 13:00 UTC = 09:00 en Caracas (UTC-4).
    expect(
      formatBookingWhen("2026-12-08T13:00:00.000Z", "America/Caracas")
    ).toMatch(/08\/12\/2026/);
    expect(
      formatBookingWhen("2026-12-08T13:00:00.000Z", "America/Caracas")
    ).toMatch(/9:00/);
    expect(
      formatBookingTime("2026-12-08T13:00:00.000Z", "America/Caracas")
    ).toMatch(/9:00/);
  });

  it("cruza la medianoche al convertir la zona", () => {
    // 02:00 UTC del 9 = 22:00 del 8 en Caracas.
    expect(
      formatBookingWhen("2026-12-09T02:00:00.000Z", "America/Caracas")
    ).toMatch(/08\/12\/2026/);
  });

  it("devuelve el valor original si la fecha no sirve", () => {
    expect(formatBookingWhen("no-es-fecha", "America/Caracas")).toBe(
      "no-es-fecha"
    );
    expect(formatBookingTime("no-es-fecha", "America/Caracas")).toBe(
      "no-es-fecha"
    );
    expect(formatBookingDay("")).toBe("");
  });

  it("etiqueta el día local sin corrimiento", () => {
    // 2026-12-07 es lunes.
    expect(formatBookingDay("2026-12-07")).toMatch(/lun/i);
    expect(formatBookingDay("2026-12-07")).toMatch(/7/);
  });
});

describe("bookingDateKey", () => {
  it("devuelve la fecha local del negocio", () => {
    expect(
      bookingDateKey("2026-12-08T13:00:00.000Z", "America/Caracas")
    ).toBe("2026-12-08");
  });

  it("no adelanta el día cuando en UTC ya es medianoche", () => {
    // 02:00 UTC del 9 = 22:00 del 8 en Caracas.
    expect(
      bookingDateKey("2026-12-09T02:00:00.000Z", "America/Caracas")
    ).toBe("2026-12-08");
  });

  it("cae a los primeros 10 caracteres si la fecha no sirve", () => {
    expect(bookingDateKey("no-es-fecha", "America/Caracas")).toBe("no-es-fech");
  });
});

describe("bookingStatusLabel", () => {
  it("traduce cada estado", () => {
    expect(bookingStatusLabel("booked")).toBe("Agendada");
    expect(bookingStatusLabel("completed")).toBe("Cumplida");
    expect(bookingStatusLabel("no_show")).toBe("No asistió");
    expect(bookingStatusLabel("cancelled")).toBe("Cancelada");
  });
});
