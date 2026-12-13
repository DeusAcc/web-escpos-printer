import { describe, expect, it, vi } from "vitest";
import {
  BLE_PRINTER_SERVICES,
  detectPlatform,
  getBluetooth,
  getUsb,
  reconnectBlePrinter,
  requestBlePrinter,
  requestUsbPrinter,
  type BleCharacteristic,
  type BleDevice,
  type BluetoothApi,
  type UsbDevice,
} from "../src/index.js";

/** Fake navigator.bluetooth: a thermal printer with service 18f0 and characteristic 2af1 that can be switched off. */
function fakePrinter({ withResponse = false } = {}) {
  const written: number[][] = [];
  const listeners = new Set<() => void>();
  const c: BleCharacteristic = {
    uuid: "00002af1-0000-1000-8000-00805f9b34fb",
    properties: withResponse ? { write: true } : { writeWithoutResponse: true },
    writeValueWithResponse: withResponse ? async (d) => { written.push([...(d as Uint8Array)]); } : undefined,
    writeValueWithoutResponse: async (d) => {
      if (!gatt.connected) throw new Error("GATT Server is disconnected");
      written.push([...(d as Uint8Array)]);
    },
  };
  const gatt = {
    connected: false,
    async connect() {
      gatt.connected = true;
      return gatt;
    },
    disconnect() { gatt.connected = false; },
    async getPrimaryServices() {
      return [
        { uuid: "0000180a-0000-1000-8000-00805f9b34fb", getCharacteristics: async () => [{ uuid: "x", properties: {} }] },
        { uuid: "000018f0-0000-1000-8000-00805f9b34fb", getCharacteristics: async () => [c] },
      ];
    },
  };
  const device: BleDevice = {
    id: "dev-1",
    name: "BlueTooth Printer",
    gatt,
    addEventListener: (_t, f) => listeners.add(f),
    removeEventListener: (_t, f) => listeners.delete(f),
  };
  const switchOff = () => { gatt.connected = false; listeners.forEach((f) => f()); };
  const requests: unknown[] = [];
  const bt: BluetoothApi = { requestDevice: async (o) => { requests.push(o); return device; } };
  return { bt, device, written, switchOff, requests };
}

describe("BlePrinter", () => {
  it("asks for all devices with the known services and writes 20-byte chunks with a pause", async () => {
    vi.useFakeTimers();
    const f = fakePrinter();
    const p = await requestBlePrinter(f.bt, { pauseMs: 30 });
    expect(f.requests[0]).toEqual({ acceptAllDevices: true, optionalServices: BLE_PRINTER_SERVICES });
    expect(p.state).toBe("connected");
    expect(p.services).toEqual(["180a", "18f0"]);
    let done = false;
    const job = p.print(Uint8Array.from({ length: 45 }, (_, i) => i)).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(31);
    expect(done).toBe(false); // the ticket is not done until the last chunk is written
    await vi.advanceTimersByTimeAsync(100);
    await job;
    expect(f.written.map((s) => s.length)).toEqual([20, 20, 5]);
    expect(f.written.flat()).toEqual(Array.from({ length: 45 }, (_, i) => i));
    vi.useRealTimers();
  });

  it("with write-with-response it does not wait for pauses", async () => {
    const f = fakePrinter({ withResponse: true });
    const p = await requestBlePrinter(f.bt, { pauseMs: 10_000 });
    await p.print(new Uint8Array(41));
    expect(f.written.map((s) => s.length)).toEqual([20, 20, 1]);
  });

  it("two tickets never interleave", async () => {
    const f = fakePrinter({ withResponse: true });
    const p = await requestBlePrinter(f.bt);
    await Promise.all([p.print(new Uint8Array(30).fill(1)), p.print(new Uint8Array(30).fill(2))]);
    expect(f.written.flat()).toEqual([...Array(30).fill(1), ...Array(30).fill(2)]);
  });

  it("reconnects on its own with growing delays and the waiting ticket prints afterwards", async () => {
    vi.useFakeTimers();
    const f = fakePrinter();
    const states: string[] = [];
    const p = await requestBlePrinter(f.bt, { pauseMs: 0, retryDelays: [100, 200, 400], onState: (s) => states.push(s) });
    f.switchOff();
    expect(p.state).toBe("lost");
    // the printer comes back after two failed attempts
    let refusals = 2;
    const connect = f.device.gatt!.connect.bind(f.device.gatt);
    f.device.gatt!.connect = async () => { if (refusals-- > 0) throw new Error("no"); return connect(); };
    const job = p.print(Uint8Array.from([1, 2, 3]));
    await vi.advanceTimersByTimeAsync(100 + 200 + 400 + 10);
    await job;
    expect(p.state).toBe("connected");
    expect(f.written.flat()).toEqual([1, 2, 3]);
    expect(states).toEqual(["connecting", "connected", "lost", "connected"]);
    vi.useRealTimers();
  });

  it("if the printer does not come back, print() rejects with its name and the ticket stays with the caller", async () => {
    vi.useFakeTimers();
    const f = fakePrinter();
    const p = await requestBlePrinter(f.bt, { retryDelays: [50], printWaitMs: 500 });
    f.device.gatt!.connect = async () => { throw new Error("no"); };
    f.switchOff();
    const job = p.print(Uint8Array.from([1]));
    const expected = expect(job).rejects.toThrow("BlueTooth Printer: disconnected");
    await vi.advanceTimersByTimeAsync(600);
    await expected;
    p.close();
    expect(p.state).toBe("off");
    vi.useRealTimers();
  });

  it("without a writable characteristic the error lists the services seen (remote debugging)", async () => {
    const f = fakePrinter();
    f.device.gatt!.getPrimaryServices = async () => [{ uuid: "0000fff0-0000-1000-8000-00805f9b34fb", getCharacteristics: async () => [] }];
    await expect(requestBlePrinter(f.bt)).rejects.toThrow("BlueTooth Printer: no writable characteristic (services: fff0)");
  });

  it("reconnectBlePrinter uses getDevices only when present", async () => {
    const f = fakePrinter();
    expect(await reconnectBlePrinter(f.bt, "dev-1")).toBeNull();
    const p = await reconnectBlePrinter({ ...f.bt, getDevices: async () => [f.device] }, "dev-1");
    expect(p?.state).toBe("connected");
    expect(await reconnectBlePrinter({ ...f.bt, getDevices: async () => [f.device] }, "other")).toBeNull();
  });

  it("getBluetooth / getUsb: no API (iOS, WebView) → null", () => {
    expect(getBluetooth({})).toBeNull();
    expect(getBluetooth(undefined)).toBeNull();
    expect(getBluetooth({ bluetooth: fakePrinter().bt })).not.toBeNull();
    expect(getUsb({})).toBeNull();
  });
});

describe("UsbPrinter", () => {
  it("claims the printer-class interface (7) and writes to its bulk OUT endpoint", async () => {
    const sent: number[][] = [];
    const claimed: number[] = [];
    const device: UsbDevice = {
      productName: "POS-80",
      configuration: {
        interfaces: [
          { interfaceNumber: 0, alternate: { interfaceClass: 255, endpoints: [{ endpointNumber: 1, direction: "out", type: "bulk" }] } },
          { interfaceNumber: 1, alternate: { interfaceClass: 7, endpoints: [{ endpointNumber: 3, direction: "out", type: "bulk" }] } },
        ],
      },
      open: async () => {},
      close: async () => {},
      selectConfiguration: async () => {},
      claimInterface: async (n) => { claimed.push(n); },
      transferOut: async (ep, d) => { sent.push([ep, ...(d as Uint8Array)]); return { status: "ok" }; },
    };
    const p = await requestUsbPrinter({ requestDevice: async () => device });
    expect(p.name).toBe("POS-80");
    await p.print(Uint8Array.from([9, 8]));
    expect(claimed).toEqual([1]);
    expect(sent).toEqual([[3, 9, 8]]);
  });

  it("rejects when the transfer is not ok", async () => {
    const device: UsbDevice = {
      configuration: { interfaces: [{ interfaceNumber: 0, alternate: { interfaceClass: 7, endpoints: [{ endpointNumber: 2, direction: "out", type: "bulk" }] } }] },
      open: async () => {},
      close: async () => {},
      selectConfiguration: async () => {},
      claimInterface: async () => {},
      transferOut: async () => ({ status: "stall" }),
    };
    const p = await requestUsbPrinter({ requestDevice: async () => device });
    await expect(p.print(Uint8Array.from([1]))).rejects.toThrow("USB: stall");
  });
});

describe("detectPlatform", () => {
  it("recognises iOS even on an iPad pretending to be a Mac", () => {
    expect(detectPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe("ios");
    expect(detectPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5)).toBe("ios");
    expect(detectPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0)).toBe("other");
    expect(detectPlatform("Mozilla/5.0 (Linux; Android 14; SM-A146B)")).toBe("android");
    expect(detectPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("other");
  });
});
