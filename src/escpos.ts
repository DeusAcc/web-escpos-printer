// Kitchen tickets and plain text as ESC/POS bytes for thermal printers attached to a phone (Bluetooth BLE, USB,
// RawBT): no driver, no print dialog. The printer model is unknown, so the default is transliterated ASCII (a ticket
// is never unreadable); CP850 only after the accent test line printed correctly. Line wrapping is computed here, and
// only double height is used for items (the column count never changes).

export type Encoding = "ascii" | "cp850";

export type EscPosOptions = {
  /** Characters per line: 32 for 58 mm paper, 48 for 80 mm paper (Font A). */
  columns: 32 | 48;
  /** "ascii" (transliterated, works on every printer) or "cp850" (accents, after a successful test print). */
  encoding: Encoding;
  /** Send a partial cut at the end (only printers with an auto-cutter, usually 80 mm). */
  cut: boolean;
};

export const DEFAULT_OPTIONS: EscPosOptions = { columns: 32, encoding: "ascii", cut: false };

/** Line printed in CP850 by the test ticket: if it reads correctly, switch the device to "cp850". */
export const ACCENT_TEST_LINE = "àéèñçüãõß ÀÉÑ";

const ESC = 0x1b;
const GS = 0x1d;
const FS = 0x1c;
const LF = 0x0a;

const SPECIAL: Record<string, string> = { ß: "ss", Æ: "AE", æ: "ae", Ø: "O", ø: "o", Œ: "OE", œ: "oe", Ł: "L", ł: "l", Đ: "D", đ: "d", "€": "EUR", "–": "-", "—": "-", "‘": "'", "’": "'", "“": '"', "”": '"', "…": "...", "×": "x", "·": "." };

const isPrintableAscii = (c: string) => c === "\n" || (c >= " " && c <= "~");

/** Strips diacritics, maps ß→ss and similar; anything left outside printable ASCII becomes "?". */
export function transliterate(s: string): string {
  return [...s.normalize("NFD").replace(/[̀-ͯ]/g, "")]
    .map((c) => SPECIAL[c] ?? (isPrintableAscii(c) ? c : "?"))
    .join("");
}

// CP850 (DOS Western European / Latin-1): covers English, Italian, Spanish, French, German, Portuguese and more.
// It is index 2 of ESC t on Epson and its clones.
const CP850 = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´­±‗¾¶§÷¸°¨·¹³²■ ";
const CP850_INDEX = new Map([...CP850].map((c, i) => [c, 0x80 + i]));

/** Code page number for ESC t n. */
const CODE_PAGE: Record<Encoding, number> = { ascii: 0, cp850: 2 };

/** Text → printer bytes. CP850 keeps accents as single bytes; characters it lacks are transliterated. */
export function encodeText(s: string, encoding: Encoding = "ascii"): number[] {
  if (encoding === "ascii") return [...transliterate(s)].map((c) => c.charCodeAt(0));
  return [...s].flatMap((c) => {
    if (isPrintableAscii(c)) return [c.charCodeAt(0)];
    const b = CP850_INDEX.get(c);
    return b !== undefined ? [b] : [...transliterate(c)].map((x) => x.charCodeAt(0));
  });
}

/**
 * Word wrap at `cols` columns. A word longer than the line is split; `indent` applies to continuation lines.
 * Leading whitespace of each input line is kept, empty lines are kept.
 */
export function wrap(text: string, cols: number, indent = ""): string[] {
  const out: string[] = [];
  for (const par of text.split("\n")) {
    const start = out.length;
    // Keep the line's own leading indent ("  + extra cheese"): split() would drop it.
    const lead = /^\s*/.exec(par)?.[0] ?? "";
    let line = "";
    for (let w of par.split(/\s+/).filter(Boolean)) {
      const attempt = line ? `${line} ${w}` : (out.length ? indent : lead) + w;
      if (attempt.length <= cols) { line = attempt; continue; }
      if (line) { out.push(line); line = ""; }
      let pre = out.length ? indent : lead;
      while (pre.length + w.length > cols) {
        out.push(pre + w.slice(0, cols - pre.length));
        w = w.slice(cols - pre.length);
        pre = indent;
      }
      line = pre + w;
    }
    if (line || out.length === start) out.push(line);
  }
  return out;
}

export type Align = "left" | "center" | "right";
export type TextStyle = { bold?: boolean; tall?: boolean; wide?: boolean };

/** Minimal ESC/POS writer: the commands every cheap 58/80 mm thermal printer understands. */
export class EscPosBuilder {
  readonly options: EscPosOptions;
  private readonly b: number[] = [];

  constructor(options: Partial<EscPosOptions> = {}) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  /** ESC @ (reset), FS . (leave Chinese/Kanji mode, common on cheap clones), ESC t (code page). */
  init(): this {
    this.b.push(ESC, 0x40, FS, 0x2e, ESC, 0x74, CODE_PAGE[this.options.encoding]);
    return this;
  }

  align(a: Align): this {
    this.b.push(ESC, 0x61, a === "center" ? 1 : a === "right" ? 2 : 0);
    return this;
  }

  /** ESC E (bold) + GS ! (double width/height). Call with no argument to reset to normal text. */
  style({ bold = false, tall = false, wide = false }: TextStyle = {}): this {
    this.b.push(ESC, 0x45, bold ? 1 : 0, GS, 0x21, (wide ? 0x10 : 0) | (tall ? 0x01 : 0));
    return this;
  }

  /** One line as is (no wrapping) followed by a line feed. */
  line(text = ""): this {
    this.b.push(...encodeText(text, this.options.encoding), LF);
    return this;
  }

  /** Word-wrapped text; pass `cols` for double-width text (half the columns). */
  text(text: string, indent = "", cols: number = this.options.columns): this {
    for (const l of wrap(text, cols, indent)) this.line(l);
    return this;
  }

  /** A full-width separator line. */
  rule(char = "-"): this {
    return this.line(char.repeat(this.options.columns));
  }

  /** ESC d n: print and feed n lines. */
  feed(lines = 4): this {
    this.b.push(ESC, 0x64, lines);
    return this;
  }

  /** GS V B 0: feed to the cutter and partial cut (ignored by printers without a cutter). */
  cut(): this {
    this.b.push(GS, 0x56, 0x42, 0x00);
    return this;
  }

  /** Arbitrary bytes (your own commands: QR codes, cash drawer, logos...). */
  raw(bytes: ArrayLike<number>): this {
    for (let i = 0; i < bytes.length; i++) this.b.push(bytes[i]);
    return this;
  }

  build(): Uint8Array {
    return Uint8Array.from(this.b);
  }
}

export type TicketItem = {
  qty: number;
  name: string;
  /** Printed under the item as "  + …" (e.g. "no onions", "extra cheese"). */
  modifiers?: string[];
  /** Free-text note, printed as "  Note: …". */
  notes?: string;
  /** Course number (1, 2, 3...). Course headers are printed only when some item is course 2 or later. */
  course?: number;
};

export type KitchenTicket = {
  /** Station or department, printed centered in capitals (e.g. "Kitchen", "Bar"). */
  title?: string;
  /** Bold line above the title (e.g. "TEST", "REPRINT"). */
  banner?: string;
  /** Table or order label, printed double width and height (e.g. "Table 4", "Takeaway #12"). */
  table: string;
  /** Time string, already formatted (e.g. "20:15"). */
  time?: string;
  /** Who took the order (e.g. "Waiter: Ana"). Printed next to the time. */
  by?: string;
  items: TicketItem[];
  /** Centered lines after the items. Default: the number of pieces ("3 items"). */
  footer?: string | string[];
  /** Translations of the built-in labels. */
  labels?: {
    course?: (n: number) => string;
    note?: (text: string) => string;
    count?: (pieces: number) => string;
  };
};

const DEFAULT_LABELS = {
  course: (n: number) => `Course ${n}`,
  note: (s: string) => `Note: ${s}`,
  count: (n: number) => `${n} item${n === 1 ? "" : "s"}`,
};

/**
 * Kitchen ticket → ESC/POS bytes: banner, station, big table label, time, items grouped by course
 * (quantity and name in bold double height, modifiers and notes indented), item count, feed, optional cut.
 */
export function ticketToEscPos(ticket: KitchenTicket, options: Partial<EscPosOptions> = {}): Uint8Array {
  const p = new EscPosBuilder(options);
  const cols = p.options.columns;
  const labels = { ...DEFAULT_LABELS, ...ticket.labels };

  p.init().align("center");
  if (ticket.banner) p.style({ bold: true }).line(ticket.banner).style();
  if (ticket.title) p.line(ticket.title.toUpperCase());
  // The table in double width and height: half the columns.
  p.style({ bold: true, tall: true, wide: true }).text(ticket.table, "", cols / 2).style();
  const when = [ticket.time, ticket.by].filter(Boolean).join("  ");
  if (when) p.line(when);
  p.align("left").rule();

  const items = ticket.items;
  const courses = items.some((l) => (l.course ?? 1) >= 2);
  items.forEach((l, i) => {
    const course = l.course ?? 1;
    if (courses && (i === 0 || course !== (items[i - 1].course ?? 1))) {
      p.style({ bold: true }).line(`-- ${labels.course(course)} --`).style();
    }
    const qty = `${l.qty} x `;
    p.style({ bold: true, tall: true }).text(`${qty}${l.name}`, " ".repeat(qty.length)).style();
    for (const m of l.modifiers ?? []) p.text(`  + ${m}`, "    ");
    if (l.notes) p.text(`  ${labels.note(l.notes)}`, "    ");
  });

  p.rule().align("center");
  const footer = ticket.footer ?? labels.count(items.reduce((n, l) => n + l.qty, 0));
  for (const f of typeof footer === "string" ? [footer] : footer) p.text(f);
  p.align("left").feed(4);
  if (p.options.cut) p.cut();
  return p.build();
}

/** Plain text (receipts, labels, notes) → ESC/POS bytes, word-wrapped to the paper width. */
export function textToEscPos(text: string, options: Partial<EscPosOptions> & { align?: Align; style?: TextStyle } = {}): Uint8Array {
  const p = new EscPosBuilder(options).init().align(options.align ?? "left");
  if (options.style) p.style(options.style);
  const cols = options.style?.wide ? p.options.columns / 2 : p.options.columns;
  p.text(text, "", cols).style().align("left").feed(4);
  if (p.options.cut) p.cut();
  return p.build();
}

/** Chunks of at most `max` bytes for BLE writes (typical MTU 23 → 20 usable bytes). */
export function chunk(data: Uint8Array, max = 20): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i < data.length; i += max) out.push(data.subarray(i, i + max));
  return out;
}

/** Several tickets in one buffer (e.g. one RawBT intent: one tap prints the whole queue). */
export function concatBytes(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}

/**
 * Intent URL for RawBT (Android app that talks Bluetooth Classic / SPP): the ESC/POS bytes in base64.
 * Navigate to it from a user gesture: `location.href = rawbtUrl(bytes)` inside a click handler.
 */
export function rawbtUrl(data: Uint8Array): string {
  let s = "";
  for (const x of data) s += String.fromCharCode(x);
  return `rawbt:base64,${btoa(s)}`;
}

export type PreviewLine = { text: string; bold: boolean; tall: boolean; wide: boolean; align: Align };

/**
 * Reads back the bytes this library produces as the printer would lay them out (for on-screen previews and tests).
 * Understands only the commands emitted here; other control bytes are skipped.
 */
export function previewEscPos(bytes: Uint8Array): PreviewLine[] {
  const lines: PreviewLine[] = [];
  let st = { bold: false, tall: false, wide: false, align: "left" as Align };
  let cp = 0;
  let t = "";
  for (let i = 0; i < bytes.length; i++) {
    const x = bytes[i];
    const n = bytes[i + 1];
    if (x === ESC && n === 0x40) { st = { bold: false, tall: false, wide: false, align: "left" }; i += 1; }
    else if (x === FS && n === 0x2e) i += 1;
    else if (x === ESC && n === 0x74) { cp = bytes[i + 2]; i += 2; }
    else if (x === ESC && n === 0x45) { st = { ...st, bold: bytes[i + 2] === 1 }; i += 2; }
    else if (x === ESC && n === 0x61) { st = { ...st, align: (["left", "center", "right"] as const)[bytes[i + 2]] ?? "left" }; i += 2; }
    else if (x === GS && n === 0x21) { st = { ...st, tall: (bytes[i + 2] & 0x01) === 1, wide: (bytes[i + 2] & 0x10) === 0x10 }; i += 2; }
    else if (x === ESC && n === 0x64) { for (let k = 0; k < bytes[i + 2]; k++) lines.push({ text: "", ...st }); i += 2; }
    else if (x === GS && n === 0x56) i += 3;
    else if (x === LF) { lines.push({ text: t, ...st }); t = ""; }
    else if (x >= 0x20) t += x < 0x80 ? String.fromCharCode(x) : cp === 2 ? CP850[x - 0x80] : "?";
  }
  if (t) lines.push({ text: t, ...st });
  return lines;
}
