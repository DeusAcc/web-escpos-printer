/** GATT services of the most common Chinese thermal printers (they must be declared: with acceptAllDevices only these are visible). */
export declare const BLE_PRINTER_SERVICES: (string | number)[];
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
type CharacteristicProperties = {
    write?: boolean;
    writeWithoutResponse?: boolean;
};
export type BleCharacteristic = {
    uuid: string;
    properties: CharacteristicProperties;
    writeValueWithResponse?: (d: BufferSource) => Promise<void>;
    writeValueWithoutResponse?: (d: BufferSource) => Promise<void>;
    writeValue?: (d: BufferSource) => Promise<void>;
};
type BleService = {
    uuid: string;
    getCharacteristics(): Promise<BleCharacteristic[]>;
};
type BleGatt = {
    connected: boolean;
    connect(): Promise<BleGatt>;
    disconnect(): void;
    getPrimaryServices(): Promise<BleService[]>;
};
export type BleDevice = {
    id: string;
    name?: string;
    gatt?: BleGatt;
    addEventListener(t: "gattserverdisconnected", f: () => void): void;
    removeEventListener(t: "gattserverdisconnected", f: () => void): void;
};
export type BluetoothApi = {
    requestDevice(o: {
        acceptAllDevices: boolean;
        optionalServices: (string | number)[];
    }): Promise<BleDevice>;
    getDevices?: () => Promise<BleDevice[]>;
};
/** navigator.bluetooth if usable, else null (iOS, Firefox, in-app WebViews, insecure http). */
export declare function getBluetooth(nav?: unknown): BluetoothApi | null;
export type BleOptions = {
    /** Pause between chunks written without response (ms). Default 30. */
    pauseMs?: number;
    /** Waits between reconnection attempts (ms); the last one repeats. Default 1s, 2s, 4s, 8s, 15s, 30s. */
    retryDelays?: number[];
    /** How long print() waits for a reconnection in progress before rejecting (ms). Default 12000. */
    printWaitMs?: number;
    onState?: (s: PrinterState) => void;
};
export declare class BlePrinter implements PrinterTransport {
    readonly device: BleDevice;
    readonly kind: "ble";
    state: PrinterState;
    /** Short UUIDs of the services found: useful in bug reports for unknown printer models. */
    services: string[];
    private characteristic;
    private closed;
    private reconnecting;
    private queue;
    private readonly opts;
    constructor(device: BleDevice, opts?: BleOptions);
    get name(): string;
    private set;
    /** Connects GATT and finds the characteristic; call right after requestDevice (or getDevices). */
    open(): Promise<this>;
    /** Disconnection (printer off, out of range): within the same page gatt.connect() needs no user gesture. */
    private lost;
    print(data: Uint8Array): Promise<void>;
    private write;
    close(): void;
}
/** Chrome's device picker (needs a tap) → connected printer. */
export declare function requestBlePrinter(bt: BluetoothApi, opts?: BleOptions): Promise<BlePrinter>;
/** After a reload: the already-permitted printer, if Chrome exposes getDevices() (today behind a flag). Else null. */
export declare function reconnectBlePrinter(bt: BluetoothApi, id: string, opts?: BleOptions): Promise<BlePrinter | null>;
type UsbEndpoint = {
    endpointNumber: number;
    direction: "in" | "out";
    type: string;
};
type UsbInterface = {
    interfaceNumber: number;
    alternate: {
        interfaceClass: number;
        endpoints: UsbEndpoint[];
    };
};
export type UsbDevice = {
    productName?: string;
    configuration: {
        interfaces: UsbInterface[];
    } | null;
    open(): Promise<void>;
    close(): Promise<void>;
    selectConfiguration(n: number): Promise<void>;
    claimInterface(n: number): Promise<void>;
    transferOut(ep: number, d: BufferSource): Promise<{
        status: string;
    }>;
};
export type UsbApi = {
    requestDevice(o: {
        filters: object[];
    }): Promise<UsbDevice>;
};
/** navigator.usb if usable, else null. */
export declare function getUsb(nav?: unknown): UsbApi | null;
export declare class UsbPrinter implements PrinterTransport {
    readonly device: UsbDevice;
    readonly kind: "usb";
    state: PrinterState;
    private endpoint;
    constructor(device: UsbDevice);
    get name(): string;
    open(): Promise<this>;
    print(data: Uint8Array): Promise<void>;
    close(): void;
}
/** Chrome's USB picker (needs a tap) → claimed printer interface. */
export declare function requestUsbPrinter(usb: UsbApi): Promise<UsbPrinter>;
export type Platform = "ios" | "android" | "other";
/** iOS has no Web Bluetooth/WebUSB in any browser (all are WebKit); iPadOS reports itself as a Mac with touch. */
export declare function detectPlatform(ua?: string, touchPoints?: number): Platform;
export {};
