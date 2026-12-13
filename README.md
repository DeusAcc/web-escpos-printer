# web-escpos-printer: print kitchen tickets from a phone browser to a Bluetooth or USB thermal printer

Print kitchen order tickets and receipts straight from a web page on an Android phone to a cheap 58 mm or 80 mm ESC/POS thermal printer, over **Bluetooth (Web Bluetooth)**, **USB (WebUSB, OTG cable)** or **Bluetooth Classic via the RawBT app**. Free and MIT licensed: no POS, no printer driver, no print dialog, no native app of your own. A small TypeScript library (zero runtime dependencies) that turns a ticket into ESC/POS bytes and sends them.

**Live demo:** https://deusacc.github.io/web-escpos-printer/ (open it in Chrome on Android, connect the printer, tap print).

```js
import { getBluetooth, requestBlePrinter, ticketToEscPos } from "web-escpos-printer";

button.onclick = async () => {               // Chrome requires a user gesture
  const printer = await requestBlePrinter(getBluetooth());
  await printer.print(ticketToEscPos({
    title: "Kitchen",
    table: "Table 12",
    time: "20:15",
    items: [
      { qty: 2, name: "Margherita pizza", modifiers: ["extra basil"], notes: "well done" },
      { qty: 1, name: "Tiramisù", course: 2 },
    ],
  }, { columns: 32 }));                       // 32 = 58 mm paper, 48 = 80 mm
};
```

## What works where

| Transport | Browser / device | Printers | Notes |
|---|---|---|---|
| **Web Bluetooth (BLE)** | Chrome on Android; Chrome / Edge on desktop | Most cheap 58/80 mm "BT Printer" models, Xprinter, Munbyn, Rongta, MPT/Goojprt clones, HM-10/JDY modules | The printer must expose BLE (GATT). The library declares the [common printer services](src/transports.ts) and writes in 20-byte chunks. |
| **WebUSB** | Chrome on Android with a USB OTG cable; Chrome / Edge on desktop | USB thermal printers (USB printer class 7, or any bulk OUT interface) | On Windows the installed printer driver usually owns the device and WebUSB cannot claim it. |
| **RawBT intent** | Android (Chrome), with the [RawBT](https://play.google.com/store/apps/details?id=ru.a402d.rawbtprinter) app installed | Bluetooth Classic (SPP) printers that never appear in the Web Bluetooth picker | The page navigates to a `rawbt:base64,…` URL. Chrome opens intents only from a tap, so batch tickets and print them with one tap. |
| **iPhone / iPad** | none | none | iOS Safari has no Web Bluetooth and no WebUSB, and every iOS browser uses the same WebKit engine. There is no way to print ESC/POS from a web page on iOS. |
| Firefox, in-app browsers (WebView) | none | none | No Web Bluetooth / WebUSB. `getBluetooth()` / `getUsb()` return `null` so you can show a message. |

Pages must be served over HTTPS (or `localhost`).

## Why it is reliable on unknown printers

- **Never an unreadable ticket.** The default encoding is transliterated ASCII (`Crème brûlée` → `Creme brulee`, `€` → `EUR`). Print the **accent test** once; if the line `àéèñçüãõß ÀÉÑ` comes out right, switch that device to `encoding: "cp850"` (code page 2, single bytes for Western European accents).
- **Cheap clones in Chinese mode** are switched out of it (`FS .`) after `ESC @`.
- **Word wrap is done here**, at 32 or 48 columns, with hanging indents for long dish names. The table label is double width and height (half the columns), items are double height only, so the column count never changes.
- **BLE flow control:** write-with-response when the characteristic supports it, otherwise 20-byte chunks with a 30 ms pause. `print()` resolves only when the last chunk is written.
- **One ticket at a time:** concurrent `print()` calls are queued, so chunks of two tickets never interleave.
- **Auto-reconnect:** if the printer is switched off or goes out of range, `BlePrinter` reconnects on its own (1 s, 2 s, 4 s … 30 s; no tap needed within the same page). A `print()` issued meanwhile waits up to 12 s, then rejects with `"<name>: disconnected"` so the caller keeps the ticket.
- **Debuggable:** when no writable characteristic is found, the error lists the services the printer exposes (`no writable characteristic (services: fff0)`).

Notes verified against Chrome on Android (December 2026):

- Chrome does not open an intent without a user gesture ("A JavaScript timer tried to open an application"): RawBT can only print on tap. Queue tickets and send them in one intent with `concatBytes()`.
- `navigator.bluetooth.getDevices()` (reconnecting after a page reload without a tap) is still behind `chrome://flags/#enable-web-bluetooth-new-permissions-backend`. `reconnectBlePrinter()` uses it when present and returns `null` otherwise: show a "Reconnect printer" button.
- RawBT's WebSocket `ws://127.0.0.1:40213` is its PC server; on the phone the official integration is the `rawbt:` URL. There is no WebSocket on Android.

## Install

```sh
npm install github:DeusAcc/web-escpos-printer
```

`dist/` is committed, so this needs no build step. Or copy [`dist/`](dist/) into your project and import `dist/index.js` as an ES module (zero dependencies).

## Quick start

### Bluetooth (BLE)

```js
import { getBluetooth, requestBlePrinter, reconnectBlePrinter, ticketToEscPos } from "web-escpos-printer";

const bt = getBluetooth();              // null on iOS / Firefox / WebView
if (!bt) showMessage("Open this page in Chrome on Android");

connectButton.onclick = async () => {
  const printer = await requestBlePrinter(bt, { onState: (s) => statusEl.textContent = s });
  localStorage.printerId = printer.device.id;
  await printer.print(ticketToEscPos(ticket, { columns: 32 }));
};

// after a reload (works only where Chrome exposes getDevices)
const again = await reconnectBlePrinter(bt, localStorage.printerId);
```

### USB (OTG cable)

```js
import { getUsb, requestUsbPrinter, textToEscPos } from "web-escpos-printer";

usbButton.onclick = async () => {
  const printer = await requestUsbPrinter(getUsb());
  await printer.print(textToEscPos("Hello from the browser!", { columns: 48, cut: true }));
};
```

### RawBT (Bluetooth Classic printers)

```js
import { concatBytes, rawbtUrl, ticketToEscPos } from "web-escpos-printer";

printButton.onclick = () => {           // must be a tap
  location.href = rawbtUrl(concatBytes(queue.map((t) => ticketToEscPos(t))));
};
```

### Accent test (once per device)

```js
import { ACCENT_TEST_LINE, ticketToEscPos } from "web-escpos-printer";

await printer.print(ticketToEscPos(
  { banner: "TEST PRINT", table: "Test", items: [], footer: [ACCENT_TEST_LINE] },
  { encoding: "cp850" },
));
// ask the user: did "àéèñçüãõß ÀÉÑ" print correctly? yes → save encoding "cp850", no → keep "ascii"
```

## API

### Bytes

| Export | Description |
|---|---|
| `ticketToEscPos(ticket, options?)` | `KitchenTicket` → `Uint8Array`. Banner, station title, big table label, time and waiter, items grouped by course, modifiers and notes, centered footer (default: item count), feed, optional cut. |
| `textToEscPos(text, options?)` | Plain text (receipts, notes) → bytes, word-wrapped. Extra options: `align`, `style`. |
| `new EscPosBuilder(options?)` | Low-level writer: `init()`, `align()`, `style({ bold, tall, wide })`, `line()`, `text()` (wrapped), `rule()`, `feed()`, `cut()`, `raw(bytes)`, `build()`. |
| `encodeText(s, encoding)` | Text → byte values (ASCII transliteration or CP850). |
| `transliterate(s)` | Removes diacritics and maps `ß`, `€`, typographic quotes…; anything else non-ASCII becomes `?`. |
| `wrap(text, cols, indent?)` | Word wrap used for tickets; splits words longer than a line. |
| `previewEscPos(bytes)` | Reads back the lines (text, bold, tall, wide, align) for an on-screen preview or tests. |
| `chunk(bytes, max = 20)` / `concatBytes(parts)` / `rawbtUrl(bytes)` | Transport helpers. |
| `DEFAULT_OPTIONS`, `ACCENT_TEST_LINE` | `{ columns: 32, encoding: "ascii", cut: false }` and the test line. |

```ts
type EscPosOptions = { columns: 32 | 48; encoding: "ascii" | "cp850"; cut: boolean };

type KitchenTicket = {
  title?: string;            // "Kitchen", "Bar" (printed in capitals)
  banner?: string;           // "TEST", "REPRINT" (bold, on top)
  table: string;             // double width and height
  time?: string;
  by?: string;               // "Waiter: Ana"
  items: { qty: number; name: string; modifiers?: string[]; notes?: string; course?: number }[];
  footer?: string | string[];
  labels?: { course?: (n: number) => string; note?: (s: string) => string; count?: (n: number) => string };
};
```

Course headers (`-- Course 2 --`) are printed only when at least one item has `course >= 2`. Translate them with `labels`.

### Transports

| Export | Description |
|---|---|
| `getBluetooth(navigator?)` / `getUsb(navigator?)` | The API object, or `null` when unavailable. |
| `requestBlePrinter(bt, opts?)` | Opens Chrome's device picker (needs a tap), connects GATT, finds the first writable characteristic. Returns a `BlePrinter`. |
| `reconnectBlePrinter(bt, id, opts?)` | Reconnects a previously permitted printer without a tap, via `getDevices()`; `null` if unavailable. |
| `requestUsbPrinter(usb)` | Opens the USB picker, claims the printer interface. Returns a `UsbPrinter`. |
| `printer.print(bytes)` / `printer.close()` / `printer.state` / `printer.name` | Common `PrinterTransport` interface. `state`: `"off" \| "connecting" \| "connected" \| "lost"`. |
| `BleOptions` | `pauseMs` (30), `retryDelays` ([1000, 2000, 4000, 8000, 15000, 30000]), `printWaitMs` (12000), `onState`. |
| `BLE_PRINTER_SERVICES` | GATT service UUIDs requested as `optionalServices`. |
| `detectPlatform(ua?, touchPoints?)` | `"ios" \| "android" \| "other"` (detects iPadOS posing as a Mac). |

Tip for a kitchen display: request a [Screen Wake Lock](https://developer.mozilla.org/docs/Web/API/Screen_Wake_Lock_API) while a printer is connected, so the phone does not sleep and drop the connection.

## Development

```sh
npm install
npm test          # vitest: ESC/POS bytes, fake navigator.bluetooth and navigator.usb
npm run build     # tsc → dist/, copied to docs/lib/ for the GitHub Pages demo
```

## Used in production by GrazieChef

This code is extracted from [GrazieChef](https://graziechef.com/kitchen-printer?src=rt-oss-github&utm_source=github&utm_medium=oss&utm_campaign=web-escpos-printer), a free restaurant ordering app where waiters take orders on their phones and the kitchen phone prints the tickets on a thermal printer.

## License

MIT
