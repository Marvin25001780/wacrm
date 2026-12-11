import { describe, expect, it } from "vitest";

import {
  atcStatusMeta,
  ATC_STATUS_META,
  ATC_STATUS_OPTIONS,
} from "./status";

describe("estados ATC", () => {
  it("cubre los cinco estados y no deja opciones fuera del catálogo", () => {
    expect(ATC_STATUS_OPTIONS).toHaveLength(5);
    for (const option of ATC_STATUS_OPTIONS) {
      expect(ATC_STATUS_META[option.value]).toBe(option);
    }
  });

  it("muestra el cierre como Resuelto sin renombrar el valor de la base", () => {
    expect(ATC_STATUS_META.closed.value).toBe("closed");
    expect(ATC_STATUS_META.closed.label).toBe("Resuelto");
  });

  it("tolera un estado desconocido sin romper la bandeja", () => {
    expect(atcStatusMeta("archived").value).toBe("open");
    expect(atcStatusMeta(null).value).toBe("open");
  });
});
