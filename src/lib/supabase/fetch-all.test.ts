import { describe, expect, it } from "vitest";

import { fetchAllPages } from "./fetch-all";

function loader(total: number, pageSize = 2) {
  const calls: Array<[number, number]> = [];
  const load = async (from: number, to: number) => {
    calls.push([from, to]);
    const size = Math.min(pageSize, Math.max(0, total - from), to - from + 1);
    return {
      data: Array.from({ length: size }, (_, index) => from + index),
      error: null,
    };
  };
  return { load, calls };
}

describe("fetchAllPages", () => {
  it("recorre todas las páginas hasta una corta", async () => {
    const { load, calls } = loader(5);
    const result = await fetchAllPages(load, { pageSize: 2 });

    expect(result.rows).toEqual([0, 1, 2, 3, 4]);
    expect(result.error).toBeNull();
    expect(result.truncated).toBe(false);
    expect(calls).toEqual([
      [0, 1],
      [2, 3],
      [4, 5],
    ]);
  });

  it("corta exacto cuando el total es múltiplo de la página", async () => {
    const { load, calls } = loader(4);
    const result = await fetchAllPages(load, { pageSize: 2 });

    expect(result.rows).toEqual([0, 1, 2, 3]);
    expect(calls).toEqual([
      [0, 1],
      [2, 3],
      [4, 5],
    ]);
  });

  it("respeta el tope y avisa que truncó", async () => {
    const { load } = loader(10);
    const result = await fetchAllPages(load, { pageSize: 2, maxRows: 4 });

    expect(result.rows).toEqual([0, 1, 2, 3]);
    expect(result.truncated).toBe(true);
  });

  it("devuelve lo leído si una página falla", async () => {
    let call = 0;
    const result = await fetchAllPages(
      async (from, to) => {
        call += 1;
        if (call === 2) {
          return { data: null, error: { message: "sin conexión" } };
        }
        return { data: [from, to], error: null };
      },
      { pageSize: 2 },
    );

    expect(result.rows).toEqual([0, 1]);
    expect(result.error?.message).toBe("sin conexión");
    expect(result.truncated).toBe(false);
  });
});
