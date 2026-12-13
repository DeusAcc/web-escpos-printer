export type Encoding = "ascii" | "cp850";
export type EscPosOptions = {
    /** Characters per line: 32 for 58 mm paper, 48 for 80 mm paper (Font A). */
    columns: 32 | 48;
    /** "ascii" (transliterated, works on every printer) or "cp850" (accents, after a successful test print). */
    encoding: Encoding;
    /** Send a partial cut at the end (only printers with an auto-cutter, usually 80 mm). */
    cut: boolean;
};
export declare const DEFAULT_OPTIONS: EscPosOptions;
/** Line printed in CP850 by the test ticket: if it reads correctly, switch the device to "cp850". */
export declare const ACCENT_TEST_LINE = "\u00E0\u00E9\u00E8\u00F1\u00E7\u00FC\u00E3\u00F5\u00DF \u00C0\u00C9\u00D1";
/** Strips diacritics, maps ß→ss and similar; anything left outside printable ASCII becomes "?". */
export declare function transliterate(s: string): string;
/** Text → printer bytes. CP850 keeps accents as single bytes; characters it lacks are transliterated. */
export declare function encodeText(s: string, encoding?: Encoding): number[];
/**
 * Word wrap at `cols` columns. A word longer than the line is split; `indent` applies to continuation lines.
 * Leading whitespace of each input line is kept, empty lines are kept.
 */
export declare function wrap(text: string, cols: number, indent?: string): string[];
export type Align = "left" | "center" | "right";
export type TextStyle = {
    bold?: boolean;
    tall?: boolean;
    wide?: boolean;
};
/** Minimal ESC/POS writer: the commands every cheap 58/80 mm thermal printer understands. */
export declare class EscPosBuilder {
    readonly options: EscPosOptions;
    private readonly b;
    constructor(options?: Partial<EscPosOptions>);
    /** ESC @ (reset), FS . (leave Chinese/Kanji mode, common on cheap clones), ESC t (code page). */
    init(): this;
    align(a: Align): this;
    /** ESC E (bold) + GS ! (double width/height). Call with no argument to reset to normal text. */
    style({ bold, tall, wide }?: TextStyle): this;
    /** One line as is (no wrapping) followed by a line feed. */
    line(text?: string): this;
    /** Word-wrapped text; pass `cols` for double-width text (half the columns). */
    text(text: string, indent?: string, cols?: number): this;
    /** A full-width separator line. */
    rule(char?: string): this;
    /** ESC d n: print and feed n lines. */
    feed(lines?: number): this;
    /** GS V B 0: feed to the cutter and partial cut (ignored by printers without a cutter). */
    cut(): this;
    /** Arbitrary bytes (your own commands: QR codes, cash drawer, logos...). */
    raw(bytes: ArrayLike<number>): this;
    build(): Uint8Array;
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
/**
 * Kitchen ticket → ESC/POS bytes: banner, station, big table label, time, items grouped by course
 * (quantity and name in bold double height, modifiers and notes indented), item count, feed, optional cut.
 */
export declare function ticketToEscPos(ticket: KitchenTicket, options?: Partial<EscPosOptions>): Uint8Array;
/** Plain text (receipts, labels, notes) → ESC/POS bytes, word-wrapped to the paper width. */
export declare function textToEscPos(text: string, options?: Partial<EscPosOptions> & {
    align?: Align;
    style?: TextStyle;
}): Uint8Array;
/** Chunks of at most `max` bytes for BLE writes (typical MTU 23 → 20 usable bytes). */
export declare function chunk(data: Uint8Array, max?: number): Uint8Array[];
/** Several tickets in one buffer (e.g. one RawBT intent: one tap prints the whole queue). */
export declare function concatBytes(parts: Uint8Array[]): Uint8Array;
/**
 * Intent URL for RawBT (Android app that talks Bluetooth Classic / SPP): the ESC/POS bytes in base64.
 * Navigate to it from a user gesture: `location.href = rawbtUrl(bytes)` inside a click handler.
 */
export declare function rawbtUrl(data: Uint8Array): string;
export type PreviewLine = {
    text: string;
    bold: boolean;
    tall: boolean;
    wide: boolean;
    align: Align;
};
/**
 * Reads back the bytes this library produces as the printer would lay them out (for on-screen previews and tests).
 * Understands only the commands emitted here; other control bytes are skipped.
 */
export declare function previewEscPos(bytes: Uint8Array): PreviewLine[];
