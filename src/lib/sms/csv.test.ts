import { describe, expect, it } from "vitest";

import { parseCsv, planBulkSms, renderSmsTemplate } from "./csv";

describe("parseCsv", () => {
  it("lee encabezados y filas con CRLF y BOM", () => {
    const text = "\uFEFFtelefono,nombre\r\n04141234567,Ana\r\n4149876543,Luis\r\n";
    const { headers, rows } = parseCsv(text);
    expect(headers).toEqual(["telefono", "nombre"]);
    expect(rows).toEqual([
      { telefono: "04141234567", nombre: "Ana" },
      { telefono: "4149876543", nombre: "Luis" },
    ]);
  });

  it("respeta comas y comillas dentro de campos entrecomillados", () => {
    const text = 'telefono,nombre\n4141234567,"Pérez, ""Juan"""\n';
    const { rows } = parseCsv(text);
    expect(rows[0].nombre).toBe('Pérez, "Juan"');
  });

  it("ignora líneas vacías y tolera celdas faltantes", () => {
    const { headers, rows } = parseCsv("telefono,nombre\n\n4141234567\n");
    expect(headers).toEqual(["telefono", "nombre"]);
    expect(rows).toEqual([{ telefono: "4141234567", nombre: "" }]);
  });

  it("devuelve vacío con texto vacío", () => {
    expect(parseCsv("")).toEqual({ headers: [], rows: [] });
  });
});

describe("renderSmsTemplate", () => {
  it("sustituye variables con y sin espacios", () => {
    const row = { nombre: "Ana", saldo: "100" };
    expect(
      renderSmsTemplate("Hola {{ nombre }}, saldo {{saldo}} USD", row),
    ).toBe("Hola Ana, saldo 100 USD");
  });

  it("deja vacío lo que no existe en la fila", () => {
    expect(renderSmsTemplate("Hola {{falta}}!", {})).toBe("Hola !");
  });
});

describe("planBulkSms", () => {
  const rows = [
    { tel: "04141234567", nombre: "Ana" },
    { tel: "+584141234567", nombre: "Ana repetida" },
    { tel: "414-987-6543", nombre: "Luis" },
    { tel: "123", nombre: "Malo" },
    { tel: "", nombre: "Vacío" },
  ];

  it("normaliza, deduplica y separa inválidos", () => {
    const plan = planBulkSms(rows, "tel", "Hola {{nombre}}");
    expect(plan.items.map((i) => i.to)).toEqual([
      "+584141234567",
      "+584149876543",
    ]);
    expect(plan.items[0].message).toBe("Hola Ana");
    expect(plan.items[1].message).toBe("Hola Luis");
    expect(plan.duplicates).toHaveLength(1);
    expect(plan.invalid.map((i) => i.reason)).toEqual([
      "teléfono inválido",
      "sin teléfono",
    ]);
  });

  it("no produce envíos si no hay columna", () => {
    const plan = planBulkSms(rows, "", "Hola");
    expect(plan.items).toHaveLength(0);
    expect(plan.invalid).toHaveLength(rows.length);
  });
});
