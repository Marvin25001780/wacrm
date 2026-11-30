import { describe, expect, it } from "vitest";

import { startOfTodayIso, todayIso } from "./format";

describe("startOfTodayIso", () => {
  it("corta el día con el calendario de Venezuela, no con UTC", () => {
    // 02:30 UTC del 29 todavía es 28 de noviembre en Caracas (UTC-4).
    const lateNight = new Date("2026-11-29T02:30:00.000Z");

    expect(todayIso(lateNight)).toBe("2026-11-28");
    expect(startOfTodayIso(lateNight)).toBe("2026-11-28T04:00:00.000Z");
  });

  it("devuelve la medianoche local del mismo día", () => {
    const midday = new Date("2026-11-29T15:00:00.000Z");

    expect(todayIso(midday)).toBe("2026-11-29");
    expect(startOfTodayIso(midday)).toBe("2026-11-29T04:00:00.000Z");
  });
});
