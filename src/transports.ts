// Printing from a phone (Android Chrome) with no PC: Web Bluetooth BLE, WebUSB (OTG cable) and RawBT via intent for
// Bluetooth Classic (SPP) printers that never show up in Web Bluetooth. No UI framework here: tested with fake
// navigator.bluetooth / navigator.usb objects (test/transports.test.ts).
//
// Verified on 2026-12-09:
// - Chrome Android does not open an intent without a user gesture (developer.chrome.com/docs/android/intents:
//   "initiated without user gesture", "A JavaScript timer tried to open an application"): RawBT prints only on tap,
//   so queue tickets and send them in one intent.
// - getDevices() (reconnecting after a page reload without a tap) is behind
//   chrome://flags/#enable-web-bluetooth-new-permissions-backend: use it when present, otherwise ask for a tap
//   ("Reconnect printer" button).
// - RawBT's WebSocket ws://127.0.0.1:40213 is the PC server (rawbt_ws_server, PHP); on Android the official example
//   navigates to the rawbt: URL (github.com/402d/rawbt_ws_server): there is no WebSocket on the phone.
import { chunk } from "./escpos.js";

/** GATT services of the most common Chinese thermal printers (they must be declared: with acceptAllDevices only these are visible). */
export const BLE_PRINTER_SERVICES: (string | number)[] = [
  0x18f0, // most 58/80 mm "BT Printer" models (characteristic 2af1)
  0xff00,
  0xff12,
  0xfee7,
  0xae30, // MPT / Goojprt clones
  0xff02,
  0xffe0, // HM-10 / JDY modules
  "e7810a71-73ae-499d-8c15-faa9aef0c3f2", // Xprinter, Munbyn, Rongta
  "49535343-fe7d-4ae5-8fa9-9fafd205e455", // Microchip ISSC (BLE+SPP)
  "000018f0-0000-1000-8000-00805f9b34fb",
];

/** Connection state, to show in the page. "lost" = disconnected, reconnecting on its own. */
export type PrinterState = "off" | "connecting" | "connected" | "lost";

export interface PrinterTransport {
  readonly kind: "ble" | "usb";
  readonly name: string;
  readonly state: PrinterState;
  /** Writes all bytes; resolves only when the write is complete, rejects with a readable error. */
  print(data: Uint8Array): Promise<void>;
  close(): void;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---- Web Bluetooth (minimal types: lib.dom does not have them) ----
type CharacteristicProperties = { write?: boolean; writeWithoutResponse?: boolean };
export type BleCharacteristic = {
  uuid: string;
  properties: CharacteristicProperties;
  writeValueWithResponse?: (d: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (d: BufferSource) => Promise<void>;
  writeValue?: (d: BufferSource) => Promise<void>;
};
type BleService = { uuid: string; getCharacteristics(): Promise<BleCharacteristic[]> };
type BleGatt = { connected: boolean; connect(): Promise<BleGatt>; disconnect(): void; getPrimaryServices(): Promise<BleService[]> };
export type BleDevice = {
  id: string;
  name?: string;
  gatt?: BleGatt;
  addEventListener(t: "gattserverdisconnected", f: () => void): void;
  removeEventListener(t: "gattserverdisconnected", f: () => void): void;
};
export type BluetoothApi = {
  requestDevice(o: { acceptAllDevices: boolean; optionalServices: (string | number)[] }): Promise<BleDevice>;
  getDevices?: () => Promise<BleDevice[]>;
};

/** navigator.bluetooth if usable, else null (iOS, Firefox, in-app WebViews, insecure http). */
export function getBluetooth(nav: unknown = globalThis.navigator): BluetoothApi | null {
  const bt = (nav as { bluetooth?: BluetoothApi } | undefined)?.bluetooth;
  return bt && typeof bt.requestDevice === "function" ? bt : null;
}

export type BleOptions = {
  /** Pause between chunks written without response (ms). Default 30. */
  pauseMs?: number;
  /** Waits between reconnection attempts (ms); the last one repeats. Default 1s, 2s, 4s, 8s, 15s, 30s. */
  retryDelays?: number[];
  /** How long print() waits for a reconnection in progress before rejecting (ms). Default 12000. */
  printWaitMs?: number;
  onState?: (s: PrinterState) => void;
};

/** First writable characteristic, known services first. */
async function findWritable(gatt: BleGatt): Promise<{ characteristic: BleCharacteristic; services: string[] }> {
  const services = await gatt.getPrimaryServices();
  const seen = services.map((s) => s.uuid.replace(/^0000(....)-0000-1000-8000-00805f9b34fb$/, "$1"));
  for (const s of services) {
    const chars = await s.getCharacteristics().catch(() => [] as BleCharacteristic[]);
    const c = chars.find((x) => x.properties.write || x.properties.writeWithoutResponse);
    if (c) return { characteristic: c, services: seen };
  }
  throw new Error(`no writable characteristic (services: ${seen.join(",") || "none"})`);
}

export class BlePrinter implements PrinterTransport {
  readonly kind = "ble" as const;
  state: PrinterState = "off";
  /** Short UUIDs of the services found: useful in bug reports for unknown printer models. */
  services: string[] = [];
  private characteristic: BleCharacteristic | null = null;
  private closed = false;
  private reconnecting: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly opts: Required<Omit<BleOptions, "onState">> & Pick<BleOptions, "onState">;

  constructor(readonly device: BleDevice, opts: BleOptions = {}) {
    this.opts = { pauseMs: 30, retryDelays: [1000, 2000, 4000, 8000, 15000, 30000], printWaitMs: 12000, ...opts };
    this.lost = this.lost.bind(this);
  }

  get name() { return this.device.name || this.device.id.slice(0, 8); }

  private set(s: PrinterState) {
    this.state = s;
    this.opts.onState?.(s);
  }

  /** Connects GATT and finds the characteristic; call right after requestDevice (or getDevices). */
  async open(): Promise<this> {
    if (!this.device.gatt) throw new Error(`${this.name}: no GATT`);
    this.set("connecting");
    this.device.addEventListener("gattserverdisconnected", this.lost);
    try {
      const gatt = await this.device.gatt.connect();
      const w = await findWritable(gatt);
      this.characteristic = w.characteristic;
      this.services = w.services;
      this.set("connected");
      return this;
    } catch (e) {
      this.device.removeEventListener("gattserverdisconnected", this.lost);
      this.device.gatt.disconnect();
      this.set("off");
      throw new Error(`${this.name}: ${(e as Error).message}`);
    }
  }

  /** Disconnection (printer off, out of range): within the same page gatt.connect() needs no user gesture. */
  private lost() {
    if (this.closed || this.reconnecting) return;
    this.characteristic = null;
    this.set("lost");
    this.reconnecting = (async () => {
      for (let i = 0; !this.closed; i++) {
        await sleep(this.opts.retryDelays[Math.min(i, this.opts.retryDelays.length - 1)]);
        if (this.closed) return;
        try {
          const gatt = await this.device.gatt!.connect();
          // After a disconnection services and characteristics are invalid: read them again.
          this.characteristic = (await findWritable(gatt)).characteristic;
          this.set("connected");
          return;
        } catch { /* retry */ }
      }
    })().finally(() => { this.reconnecting = null; });
  }

  print(data: Uint8Array): Promise<void> {
    // One ticket at a time: chunks of two tickets never interleave.
    const p = this.queue.then(() => this.write(data));
    this.queue = p.catch(() => {});
    return p;
  }

  private async write(data: Uint8Array) {
    if (this.closed) throw new Error("printer closed");
    if (!this.characteristic && this.reconnecting) {
      await Promise.race([this.reconnecting, sleep(this.opts.printWaitMs)]);
    }
    const c = this.characteristic;
    if (!c) throw new Error(`${this.name}: disconnected`);
    // With response when the characteristic offers it (flow control), otherwise chunks with a pause.
    const withResponse = c.properties.write && (c.writeValueWithResponse || c.writeValue);
    try {
      for (const p of chunk(data, 20)) {
        const piece = p as Uint8Array<ArrayBuffer>;
        if (withResponse) await (c.writeValueWithResponse ?? c.writeValue)!.call(c, piece);
        else {
          await (c.writeValueWithoutResponse ?? c.writeValue)!.call(c, piece);
          await sleep(this.opts.pauseMs);
        }
      }
    } catch (e) {
      throw new Error(`${this.name}: ${(e as Error).message}`);
    }
  }

  close() {
    this.closed = true;
    this.device.removeEventListener("gattserverdisconnected", this.lost);
    try { this.device.gatt?.disconnect(); } catch { /* already closed */ }
    this.set("off");
  }
}

/** Chrome's device picker (needs a tap) → connected printer. */
export async function requestBlePrinter(bt: BluetoothApi, opts: BleOptions = {}): Promise<BlePrinter> {
  const device = await bt.requestDevice({ acceptAllDevices: true, optionalServices: BLE_PRINTER_SERVICES });
  return new BlePrinter(device, opts).open();
}

/** After a reload: the already-permitted printer, if Chrome exposes getDevices() (today behind a flag). Else null. */
export async function reconnectBlePrinter(bt: BluetoothApi, id: string, opts: BleOptions = {}): Promise<BlePrinter | null> {
  if (!bt.getDevices) return null;
  try {
    const device = (await bt.getDevices()).find((d) => d.id === id);
    return device ? await new BlePrinter(device, opts).open() : null;
  } catch {
    return null;
  }
}

// ---- WebUSB (Android with an OTG cable, desktop Chrome) ----
type UsbEndpoint = { endpointNumber: number; direction: "in" | "out"; type: string };
type UsbInterface = { interfaceNumber: number; alternate: { interfaceClass: number; endpoints: UsbEndpoint[] } };
export type UsbDevice = {
  productName?: string;
  configuration: { interfaces: UsbInterface[] } | null;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(n: number): Promise<void>;
  claimInterface(n: number): Promise<void>;
  transferOut(ep: number, d: BufferSource): Promise<{ status: string }>;
};
export type UsbApi = { requestDevice(o: { filters: object[] }): Promise<UsbDevice> };

/** navigator.usb if usable, else null. */
export function getUsb(nav: unknown = globalThis.navigator): UsbApi | null {
  const u = (nav as { usb?: UsbApi } | undefined)?.usb;
  return u && typeof u.requestDevice === "function" ? u : null;
}

export class UsbPrinter implements PrinterTransport {
  readonly kind = "usb" as const;
  state: PrinterState = "off";
  private endpoint = 0;
  constructor(readonly device: UsbDevice) {}
  get name() { return this.device.productName || "USB"; }

  async open(): Promise<this> {
    await this.device.open();
    if (!this.device.configuration) await this.device.selectConfiguration(1);
    const ifs = this.device.configuration?.interfaces ?? [];
    // Class 7 = printer; otherwise the first interface with a bulk OUT endpoint.
    const sorted = [...ifs].sort((a, b) => Number(b.alternate.interfaceClass === 7) - Number(a.alternate.interfaceClass === 7));
    for (const i of sorted) {
      const out = i.alternate.endpoints.find((e) => e.direction === "out" && e.type === "bulk");
      if (!out) continue;
      await this.device.claimInterface(i.interfaceNumber);
      this.endpoint = out.endpointNumber;
      this.state = "connected";
      return this;
    }
    throw new Error(`${this.name}: no bulk OUT endpoint`);
  }

  async print(data: Uint8Array) {
    const r = await this.device.transferOut(this.endpoint, data as BufferSource);
    if (r.status !== "ok") throw new Error(`${this.name}: ${r.status}`);
  }

  close() {
    this.state = "off";
    void this.device.close().catch(() => {});
  }
}

/** Chrome's USB picker (needs a tap) → claimed printer interface. */
export async function requestUsbPrinter(usb: UsbApi): Promise<UsbPrinter> {
  return new UsbPrinter(await usb.requestDevice({ filters: [] })).open();
}

// ---- Device ----
export type Platform = "ios" | "android" | "other";

/** iOS has no Web Bluetooth/WebUSB in any browser (all are WebKit); iPadOS reports itself as a Mac with touch. */
export function detectPlatform(ua: string = globalThis.navigator?.userAgent ?? "", touchPoints: number = globalThis.navigator?.maxTouchPoints ?? 0): Platform {
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return "ios";
  if (/Android/.test(ua)) return "android";
  return "other";
}
