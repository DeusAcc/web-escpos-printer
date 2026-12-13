import { describe, expect, it } from "vitest";
import {
  ACCENT_TEST_LINE,
  chunk,
  concatBytes,
  EscPosBuilder,
  previewEscPos,
  rawbtUrl,
  textToEscPos,
  ticketToEscPos,
  transliterate,
  wrap,
  type KitchenTicket,
} from "../src/index.js";

const ticket: KitchenTicket = {
  title: "Cocina",
  table: "Mesa 4",
  time: "09/12 15:00",
  by: "Mesero: Ana",
  items: [
    { qty: 2, name: "Huevos pericos con arepa y queso campesino", modifiers: ["sin cebolla"], notes: "bien cocido", course: 1 },
    { qty: 1, name: "Tiramisù", course: 2 },
  ],
  footer: "3 piezas",
  labels: { course: (n) => `Tiempo ${n}`, note: (s) => `Nota: ${s}` },
};

/** Independent reader: strips the commands, returns text lines with bold/height/width/centre state. */
function read(b: Uint8Array) {
  const lines: { t: string; b: boolean; tall: boolean; wide: boolean; centre: boolean }[] = [];
  const cmd: string[] = [];
  let st = { b: false, tall: false, wide: false, centre: false };
  let t = "";
  for (let i = 0; i < b.length; i++) {
    const x = b[i];
    if (x === 0x1b && b[i + 1] === 0x40) { cmd.push("init"); i += 1; }
    else if (x === 0x1c && b[i + 1] === 0x2e) { cmd.push("kanji-off"); i += 1; }
    else if (x === 0x1b && b[i + 1] === 0x74) { cmd.push(`cp${b[i + 2]}`); i += 2; }
    else if (x === 0x1b && b[i + 1] === 0x45) { st = { ...st, b: b[i + 2] === 1 }; i += 2; }
    else if (x === 0x1b && b[i + 1] === 0x61) { st = { ...st, centre: b[i + 2] === 1 }; i += 2; }
    else if (x === 0x1d && b[i + 1] === 0x21) { st = { ...st, tall: (b[i + 2] & 0x01) === 1, wide: (b[i + 2] & 0x10) === 0x10 }; i += 2; }
    else if (x === 0x1b && b[i + 1] === 0x64) { cmd.push(`feed${b[i + 2]}`); i += 2; }
    else if (x === 0x1d && b[i + 1] === 0x56) { cmd.push("cut"); i += 3; }
    else if (x === 0x0a) { lines.push({ t, ...st }); t = ""; }
    else if (x < 0x20) throw new Error(`unexpected control byte ${x} at ${i}`);
    else t += x < 0x80 ? String.fromCharCode(x) : `<${x.toString(16)}>`;
  }
  return { lines, cmd, rest: t };
}

describe("transliterate", () => {
  it("strips accents and replaces what is not ASCII", () => {
    expect(transliterate("Tiramisù Crème brûlée ñandú Straße ação €5 漢")).toBe("Tiramisu Creme brulee nandu Strasse acao EUR5 ?");
  });
});

describe("wrap", () => {
  it("wraps by word with the indent on following lines", () => {
    expect(wrap("2 x Huevos pericos con arepa", 16, "    ")).toEqual(["2 x Huevos", "    pericos con", "    arepa"]);
  });
  it("splits a word longer than the line and keeps empty lines", () => {
    expect(wrap("abcdefghijkl", 5, " ")).toEqual(["abcde", " fghi", " jkl"]);
    expect(wrap("", 32)).toEqual([""]);
    expect(wrap("a\n\nb", 32)).toEqual(["a", "", "b"]);
  });
  it("no line exceeds the columns", () => {
    for (const r of wrap("Pizza margherita con bufala campana DOP e basilico fresco dell'orto", 32, "    ")) expect(r.length).toBeLessThanOrEqual(32);
  });
});

describe("ticketToEscPos", () => {
  it("58 mm ASCII: init, leaves Chinese mode, code page 0, 32-column lines, no cut", () => {
    const { lines, cmd, rest } = read(ticketToEscPos(ticket));
    expect(cmd).toEqual(["init", "kanji-off", "cp0", "feed4"]);
    expect(rest).toBe("");
    expect(lines.map((r) => r.t)).toEqual([
      "COCINA",
      "Mesa 4",
      "09/12 15:00  Mesero: Ana",
      "-".repeat(32),
      "-- Tiempo 1 --",
      "2 x Huevos pericos con arepa y",
      "    queso campesino",
      "  + sin cebolla",
      "  Nota: bien cocido",
      "-- Tiempo 2 --",
      "1 x Tiramisu",
      "-".repeat(32),
      "3 piezas",
    ]);
    for (const r of lines) expect(r.t.length).toBeLessThanOrEqual(r.wide ? 16 : 32);
    expect(lines[1]).toMatchObject({ b: true, tall: true, wide: true, centre: true });
    expect(lines[5]).toMatchObject({ b: true, tall: true, wide: false, centre: false });
    expect(lines[7]).toMatchObject({ b: false, tall: false });
  });

  it("80 mm with cut and test banner; CP850 encodes accents in one byte", () => {
    const b = ticketToEscPos({ ...ticket, banner: "PRUEBA", footer: ["3 piezas", ACCENT_TEST_LINE] }, { columns: 48, encoding: "cp850", cut: true });
    const { lines, cmd } = read(b);
    expect(cmd).toEqual(["init", "kanji-off", "cp2", "feed4", "cut"]);
    expect(lines[0]).toMatchObject({ t: "PRUEBA", b: true });
    expect(lines.find((r) => r.t.startsWith("2 x"))?.t).toBe("2 x Huevos pericos con arepa y queso campesino");
    expect(lines.find((r) => r.t.startsWith("1 x"))?.t).toBe("1 x Tiramis<97>");
    expect(lines.at(-1)?.t).toBe("<85><82><8a><a4><87><81><c6><e4><e1> <b7><90><a5>");
  });

  it("no course headers when there are no later courses", () => {
    const only = { ...ticket, items: [ticket.items[0]] };
    expect(read(ticketToEscPos(only)).lines.some((r) => r.t.startsWith("-- "))).toBe(false);
  });

  it("default labels: item count in English, optional fields skipped", () => {
    const { lines } = read(ticketToEscPos({ table: "T1", items: [{ qty: 2, name: "Fries", notes: "no salt" }, { qty: 1, name: "Cola" }] }));
    expect(lines.map((r) => r.t)).toEqual(["T1", "-".repeat(32), "2 x Fries", "  Note: no salt", "1 x Cola", "-".repeat(32), "3 items"]);
  });

  it("a long table label wraps at half the columns (double width)", () => {
    const { lines } = read(ticketToEscPos({ table: "Takeaway order 1234 Smith", items: [] }));
    for (const r of lines.filter((l) => l.wide)) expect(r.t.length).toBeLessThanOrEqual(16);
  });
});

describe("raw API", () => {
  it("textToEscPos wraps plain text to the paper width", () => {
    const { lines, cmd } = read(textToEscPos("Thank you for your visit, see you soon at Trattoria Da Mario!", { columns: 32, cut: true }));
    expect(cmd).toEqual(["init", "kanji-off", "cp0", "feed4", "cut"]);
    expect(lines.map((l) => l.t)).toEqual(["Thank you for your visit, see", "you soon at Trattoria Da Mario!"]);
  });
  it("builder emits standard commands and raw bytes", () => {
    const b = new EscPosBuilder({ encoding: "cp850" }).init().align("right").style({ wide: true }).line("é").raw([0x1b, 0x70, 0, 25, 250]).build();
    expect([...b]).toEqual([0x1b, 0x40, 0x1c, 0x2e, 0x1b, 0x74, 2, 0x1b, 0x61, 2, 0x1b, 0x45, 0, 0x1d, 0x21, 0x10, 0x82, 0x0a, 0x1b, 0x70, 0, 25, 250]);
  });
  it("previewEscPos reads back text, style and CP850 accents", () => {
    const p = previewEscPos(ticketToEscPos({ ...ticket, footer: ACCENT_TEST_LINE }, { encoding: "cp850" }));
    expect(p[1]).toMatchObject({ text: "Mesa 4", bold: true, tall: true, wide: true, align: "center" });
    expect(p.some((l) => l.text === "1 x Tiramisù")).toBe(true);
    expect(p.some((l) => l.text === ACCENT_TEST_LINE)).toBe(true);
  });
});

describe("transport helpers", () => {
  it("20-byte chunks without losing anything", () => {
    const d = ticketToEscPos(ticket);
    const p = chunk(d);
    expect(p.every((x) => x.length <= 20)).toBe(true);
    expect(p.reduce((s, x) => s + x.length, 0)).toBe(d.length);
  });
  it("RawBT url in base64", () => {
    expect(rawbtUrl(Uint8Array.from([0x1b, 0x40, 0x41]))).toBe("rawbt:base64,G0BB");
  });
  it("joins several tickets into one buffer (one intent)", () => {
    expect([...concatBytes([Uint8Array.from([1, 2]), Uint8Array.from([3])])]).toEqual([1, 2, 3]);
  });
});
