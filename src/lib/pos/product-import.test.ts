import { describe, expect, it } from "vitest";

import {
  DROSTIG_IMPORT_HEADERS,
  isDrostigHeader,
  parseDrostigCsv,
  parseModelYear,
  parseProductsCsv,
  toDrostigPayload,
} from "./product-import";

const HEADER =
  "nombre;sku;codigo_barras;categoria;unidad;tipo;costo;precio;stock;stock_minimo;gravable;controla_inventario";

const CATEGORIES = [{ id: "cat-1", name: "Bebidas" }];

describe("parseProductsCsv", () => {
  it("lee números con coma decimal y asigna la categoría existente", () => {
    const result = parseProductsCsv(
      `${HEADER}\nCafé 250 g;CAFE-250;7591234567890;Bebidas;unidad;producto;2,50;5,00;12;4;si;si`,
      CATEGORIES,
      [],
    );

    expect(result.missingColumns).toEqual([]);
    expect(result.rows).toHaveLength(1);
    const row = result.rows[0];
    expect(row.name).toBe("Café 250 g");
    expect(row.cost).toBe(2.5);
    expect(row.price).toBe(5);
    expect(row.stock).toBe(12);
    expect(row.categoryId).toBe("cat-1");
    expect(row.taxable).toBe(true);
    expect(row.trackInventory).toBe(true);
    expect(row.error).toBeNull();
  });

  it("marca la fila sin nombre y la fila sin precio", () => {
    const result = parseProductsCsv(
      `${HEADER}\n;SIN-NOMBRE;;;;;;;5;;;;\nProducto sin precio;P-1;;;;;;;3;;;;`,
      CATEGORIES,
      [],
    );

    expect(result.rows[0].error).toBe("Falta el nombre");
    expect(result.rows[1].error).toBe("Falta el precio de venta");
  });

  it("detecta SKU repetido dentro del archivo y contra el catálogo", () => {
    const result = parseProductsCsv(
      `${HEADER}\nUno;SKU-1;;;;;;5;0;;;;\nDos;SKU-1;;;;;;5;0;;;;\nTres;SKU-2;;;;;;5;0;;;;`,
      CATEGORIES,
      [{ sku: "SKU-2", barcode: null }],
    );

    expect(result.rows[0].error).toBeNull();
    expect(result.rows[1].error).toBe("El SKU ya existe");
    expect(result.rows[2].error).toBe("El SKU ya existe");
  });

  it("acepta insumos sin precio y deja los servicios sin inventario", () => {
    const result = parseProductsCsv(
      `${HEADER}\nInsumo;I-1;;;;insumo;1,00;0;5;0;no;si\nInstalación;S-1;;;;servicio;0;15,00;9;0;no;si`,
      CATEGORIES,
      [],
    );

    expect(result.rows[0].error).toBeNull();
    expect(result.rows[1].kind).toBe("service");
    expect(result.rows[1].stock).toBe(0);
    expect(result.rows[1].trackInventory).toBe(false);
  });

  it("reporta la columna obligatoria que falta", () => {
    const result = parseProductsCsv("sku;precio\nA-1;5", CATEGORIES, []);
    expect(result.missingColumns).toEqual(["nombre"]);
  });
});

const DROSTIG_HEADER = DROSTIG_IMPORT_HEADERS.join(";");

describe("importación Drostig (repuestos de moto)", () => {
  it("detecta la cabecera Drostig y separa modelo y rango de años", () => {
    const text = `${DROSTIG_HEADER}\nDRO-1;Pastillas de freno;balatas, pastillas;Honda;CB 150 2015-2020;A-01;12,50;8;2;NO`;
    expect(isDrostigHeader([DROSTIG_IMPORT_HEADERS, []])).toBe(true);

    const result = parseDrostigCsv(text);
    expect(result.missingColumns).toEqual([]);
    expect(result.rows).toHaveLength(1);
    const row = result.rows[0];
    expect(row.error).toBeNull();
    expect(row.sku).toBe("DRO-1");
    expect(row.name).toBe("Pastillas de freno");
    expect(row.synonyms).toBe("balatas, pastillas");
    expect(row.brand).toBe("Honda");
    expect(row.model).toBe("CB 150");
    expect(row.yearFrom).toBe(2015);
    expect(row.yearTo).toBe(2020);
    expect(row.shelfLocation).toBe("A-01");
    expect(row.basePriceUsd).toBe(12.5);
    expect(row.stock).toBe(8);
    expect(row.minStock).toBe(2);
    expect(row.isElectrical).toBe(false);

    const payload = toDrostigPayload(result.rows);
    expect(payload).toEqual([
      {
        name: "Pastillas de freno",
        sku: "DRO-1",
        synonyms: "balatas, pastillas",
        brand: "Honda",
        model: "CB 150",
        year_from: 2015,
        year_to: 2020,
        shelf_location: "A-01",
        base_price_usd: 12.5,
        stock: 8,
        min_stock: 2,
        is_electrical: false,
      },
    ]);
  });

  it("marca partes eléctricas y años sueltos", () => {
    const info = parseModelYear("YBR 125 2018, 2019, 2020");
    expect(info.model).toBe("YBR 125");
    expect(info.yearFrom).toBe(2018);
    expect(info.yearTo).toBe(2020);
    expect(info.error).toBeNull();

    const result = parseDrostigCsv(
      `${DROSTIG_HEADER}\nREG-1;Regulador;regulador;Yamaha;YBR 125 2019;B-2;18;5;1;SI`,
    );
    expect(result.rows[0].isElectrical).toBe(true);
    expect(result.rows[0].yearFrom).toBe(2019);
    expect(result.rows[0].yearTo).toBe(2019);
  });

  it("reporta errores de nombre, costo, stock, años y SKU repetido", () => {
    const result = parseDrostigCsv(
      [
        DROSTIG_HEADER,
        "S-0;;Sin nombre;Honda;CB 150 2020;A-1;10;1;0;NO",
        "S-1;Sin costo;;Honda;CB 150 2020;A-1;;1;0;NO",
        "S-2;Años invertidos;;Honda;CB 150 2020-2015;A-1;10;1;0;NO",
        "S-3;Stock negativo;;Honda;CB 150 2020;A-1;10;-1;0;NO",
        "S-4;Repetido;;Honda;CB 150 2020;A-1;10;1;0;NO",
        "S-4;Repetido dos;;Honda;CB 150 2020;A-1;10;1;0;NO",
      ].join("\n"),
    );

    expect(result.rows[0].error).toBe("Falta el nombre de la pieza");
    expect(result.rows[1].error).toBe("Falta Costo_Base_USD");
    expect(result.rows[2].error).toBe("El año hasta es menor que el año desde");
    expect(result.rows[3].error).toBe("Stock_Actual inválido");
    expect(result.rows[4].error).toBeNull();
    expect(result.rows[5].error).toBe("SKU repetido en el archivo");
    expect(toDrostigPayload(result.rows)).toHaveLength(1);
  });

  it("reporta columnas obligatorias faltantes en plantilla Drostig", () => {
    const result = parseDrostigCsv("SKU;Marca_Moto\nA-1;Honda");
    expect(result.missingColumns).toEqual(["Nombre_Pieza", "Costo_Base_USD"]);
  });
});
