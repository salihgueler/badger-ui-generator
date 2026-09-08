export type OperationState =
  | "disconnected" | "selecting-device" | "connecting" | "inspecting-device"
  | "unsupported-device" | "ready" | "backing-up" | "transferring"
  | "verifying" | "restarting" | "awaiting-visual-confirmation" | "complete"
  | "failed" | "restoring";

export interface DeviceIdentity {
  id: string;
  model: "Badger 2040";
  firmware: string;
  freeBytes: number;
  totalBytes: number;
}

export interface DeviceBackup {
  device: DeviceIdentity;
  timestamp: string;
  files: Record<string, string | null>;
}

export interface Diagnostics {
  stage: OperationState;
  message: string;
  response?: string;
  deviceId?: string;
  firmware?: string;
  timestamp: string;
}

interface SerialPortInfo { usbVendorId?: number; usbProductId?: number; }
interface SerialOpenOptions { baudRate: number; bufferSize?: number; }
interface SerialPortLike {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open(options: SerialOpenOptions): Promise<void>;
  close(): Promise<void>;
  getInfo(): SerialPortInfo;
  addEventListener(type: "disconnect", listener: () => void): void;
}
interface SerialLike {
  requestPort(options?: { filters?: SerialPortInfo[] }): Promise<SerialPortLike>;
  getPorts(): Promise<SerialPortLike[]>;
}

const serialApi = (): SerialLike | null => (navigator as Navigator & { serial?: SerialLike }).serial ?? null;
const encoder = new TextEncoder();
const sleep = (milliseconds: number): Promise<void> => new Promise(resolve => window.setTimeout(resolve, milliseconds));

const serialError = (error: unknown): Error => {
  const name = error instanceof DOMException || error instanceof Error ? error.name : "SerialConnectionError";
  const detail = error instanceof DOMException || error instanceof Error ? error.message : "Unknown serial failure.";
  const message = name === "NetworkError"
    ? "The badge serial port could not be opened or was disconnected. Close Thonny and every serial monitor, unplug and reconnect the badge, then choose its serial port again."
    : `Serial connection failed: ${detail}`;
  const result = new Error(message);
  result.name = name;
  return result;
};

export class RawReplConnection {
  private port: SerialPortLike | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private decoder = new TextDecoder();
  onDisconnect?: () => void;

  static supported(): boolean { return serialApi() !== null && window.isSecureContext; }

  static async hasAuthorizedPort(): Promise<boolean> {
    return (await serialApi()?.getPorts() ?? []).length > 0;
  }

  async connect(reconnect = false): Promise<void> {
    const api = serialApi();
    if (!api) throw new Error("Web Serial is unavailable in this browser.");
    const authorized = reconnect ? await api.getPorts() : [];
    this.port = authorized.length === 1 ? authorized[0] ?? null : await api.requestPort();
    if (!this.port) this.port = await api.requestPort();
    try {
      await this.port.open({ baudRate: 115200, bufferSize: 16384 });
      if (!this.port.readable || !this.port.writable) throw new Error("The serial port did not expose readable and writable streams.");
      this.reader = this.port.readable.getReader();
      this.writer = this.port.writable.getWriter();
      this.port.addEventListener("disconnect", () => this.onDisconnect?.());
      await sleep(350);
      await this.interruptAndEnterRawRepl();
    } catch (error) {
      throw serialError(error);
    }
  }

  async close(): Promise<void> {
    try { await this.reader?.cancel(); } catch { /* Port may already be gone. */ }
    try { this.reader?.releaseLock(); } catch { /* Reader may already be released. */ }
    try { this.writer?.releaseLock(); } catch { /* Writer may already be released. */ }
    try { await this.port?.close(); } catch { /* Disconnected ports cannot be closed again. */ }
    this.reader = null;
    this.writer = null;
    this.port = null;
    this.decoder = new TextDecoder();
  }

  private async writeRaw(bytes: Uint8Array): Promise<void> {
    if (!this.writer) throw new Error("Badge is not connected.");
    try { await this.writer.write(bytes); } catch (error) { throw serialError(error); }
  }

  private async readChunk(timeout: number, marker: string): Promise<ReadableStreamReadResult<Uint8Array>> {
    if (!this.reader) throw new Error("Badge is not connected.");
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error(`Timed out waiting for ${JSON.stringify(marker)}.`)), timeout);
      this.reader?.read().then(
        result => { window.clearTimeout(timer); resolve(result); },
        error => { window.clearTimeout(timer); reject(serialError(error)); },
      );
    });
  }

  private async readUntil(marker: string, timeout = 5000): Promise<string> {
    let output = "";
    const deadline = Date.now() + timeout;
    while (!output.includes(marker)) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`Timed out waiting for ${JSON.stringify(marker)}.`);
      const result = await this.readChunk(remaining, marker);
      if (result.done) throw new Error("Serial connection ended unexpectedly.");
      output += this.decoder.decode(result.value, { stream: true });
    }
    return output;
  }

  private async interruptAndEnterRawRepl(): Promise<void> {
    await this.writeRaw(encoder.encode("\r\u0003\u0003"));
    await sleep(150);
    await this.writeRaw(encoder.encode("\r\u0001"));
    await this.readUntil("raw REPL; CTRL-B to exit", 6000);
  }

  async execute(source: string, timeout = 8000, disconnectExpected = false): Promise<string> {
    await this.writeRaw(encoder.encode(source));
    await this.writeRaw(Uint8Array.of(4));
    let response: string;
    try {
      response = await this.readUntil("\u0004>", timeout);
    } catch (error) {
      const expectedEnd = error instanceof Error && (
        error.name === "NetworkError" ||
        error.message.includes("connection ended") ||
        error.message.includes("Timed out waiting")
      );
      if (disconnectExpected && expectedEnd) return "";
      throw error;
    }
    const acknowledgment = response.indexOf("OK");
    const stdoutEnd = response.indexOf("\u0004", acknowledgment + 2);
    const stderrEnd = response.indexOf("\u0004", stdoutEnd + 1);
    if (acknowledgment < 0 || stdoutEnd < 0 || stderrEnd < 0) {
      throw new Error("Badge returned an invalid raw REPL response.");
    }
    const stdout = response.slice(acknowledgment + 2, stdoutEnd).trim();
    const stderr = response.slice(stdoutEnd + 1, stderrEnd).trim();
    if (stderr) throw new Error(stderr);
    return stdout;
  }
}

const parseIdentityResponse = (raw: string): {
  uid?: string; machine?: string; firmware?: number[]; width?: number; height?: number;
  user?: number | null; led?: number; free?: number; total?: number; mods?: string[];
} => {
  if (!raw) throw new Error("Badge returned no identity data after entering raw REPL.");
  try {
    return JSON.parse(raw) as {
      uid?: string; machine?: string; firmware?: number[]; width?: number; height?: number;
      user?: number | null; led?: number; free?: number; total?: number; mods?: string[];
    };
  } catch {
    const preview = raw.length > 160 ? `${raw.slice(0, 160)}…` : raw;
    throw new Error(`Badge identity response was not valid JSON: ${JSON.stringify(preview)}`);
  }
};

export const inspectDevice = async (connection: RawReplConnection): Promise<DeviceIdentity> => {
  const source = `import os,sys,machine,badger2040,json\n` +
    `s=os.statvfs("/")\n` +
    `mods=[]\n` +
    `\ntry:\n import network\n mods.append("network")\nexcept ImportError:\n pass\n` +
    `print(json.dumps({"uid":machine.unique_id().hex(),"machine":os.uname().machine,"firmware":sys.implementation.version,"width":getattr(badger2040,"WIDTH",None),"height":getattr(badger2040,"HEIGHT",None),"user":getattr(badger2040,"BUTTON_USER",None),"led":getattr(badger2040,"LED",None),"free":s[0]*s[3],"total":s[0]*s[2],"mods":mods}))`;
  const parsed = parseIdentityResponse(await connection.execute(source));
  const original = parsed.width === 296 && parsed.height === 128 && parsed.user === 23 && parsed.led === 25 && !(parsed.mods ?? []).includes("network");
  if (!original || !parsed.uid || !parsed.machine?.toLowerCase().includes("rp2040")) {
    throw new Error("Identity could not be proven as an original Badger 2040 with compatible Pimoroni firmware.");
  }
  return {
    id: parsed.uid,
    model: "Badger 2040",
    firmware: (parsed.firmware ?? []).join("."),
    freeBytes: parsed.free ?? 0,
    totalBytes: parsed.total ?? 0,
  };
};

export const readFile = async (connection: RawReplConnection, path: string): Promise<string | null> => {
  const source = `import json,binascii\n` +
    `\ntry:\n f=open(${JSON.stringify(path)},"rb"); d=f.read(); f.close(); print(json.dumps({"data":binascii.b2a_base64(d).decode().strip()}))\n` +
    `except OSError:\n print(json.dumps({"data":None}))`;
  const parsed = JSON.parse(await connection.execute(source)) as { data: string | null };
  return parsed.data;
};

export const writeVerifiedTempFile = async (connection: RawReplConnection, path: string, base64: string): Promise<void> => {
  const temp = `${path}.badger-ui.tmp`;
  const source = `import binascii,json,os\n` +
    `d=binascii.a2b_base64(${JSON.stringify(base64)})\n` +
    `f=open(${JSON.stringify(temp)},"wb"); f.write(d); f.flush(); f.close()\n` +
    `f=open(${JSON.stringify(temp)},"rb"); r=f.read(); f.close()\n` +
    `print(json.dumps({"ok":r==d,"size":len(r)}))`;
  const result = JSON.parse(await connection.execute(source, 15000)) as { ok?: boolean };
  if (!result.ok) throw new Error(`Readback verification failed for ${path}.`);
};

export const finalizeFiles = async (connection: RawReplConnection, paths: string[]): Promise<void> => {
  const source = `import os,json\n` +
    `paths=${JSON.stringify(paths)}\n` +
    `\nfor p in paths:\n` +
    ` try:\n  os.remove(p+".badger-ui.previous")\n except OSError:\n  pass\n` +
    ` try:\n  os.rename(p,p+".badger-ui.previous")\n except OSError:\n  pass\n` +
    ` os.rename(p+".badger-ui.tmp",p)\n` +
    `print(json.dumps({"ok":True}))`;
  await connection.execute(source, 15000);
};

export const restartDevice = async (connection: RawReplConnection): Promise<void> => {
  await connection.execute("import machine\nmachine.reset()", 1500, true);
};

const DB_NAME = "badger-ui-generator";
const DB_VERSION = 1;
const STORE = "backups";

const openDatabase = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  const request = indexedDB.open(DB_NAME, DB_VERSION);
  request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: "device.id" }); };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error ?? new Error("Could not open backup storage."));
});

export const saveBackup = async (backup: DeviceBackup): Promise<void> => {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction(STORE, "readwrite").objectStore(STORE).put(backup);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error("Could not save backup."));
  });
  db.close();
};

export const loadBackup = async (deviceId: string): Promise<DeviceBackup | null> => {
  const db = await openDatabase();
  const backup = await new Promise<DeviceBackup | null>((resolve, reject) => {
    const request = db.transaction(STORE).objectStore(STORE).get(deviceId);
    request.onsuccess = () => resolve((request.result as DeviceBackup | undefined) ?? null);
    request.onerror = () => reject(request.error ?? new Error("Could not read backup."));
  });
  db.close();
  return backup;
};

export const listBackups = async (): Promise<DeviceBackup[]> => {
  const db = await openDatabase();
  const backups = await new Promise<DeviceBackup[]>((resolve, reject) => {
    const request = db.transaction(STORE).objectStore(STORE).getAll();
    request.onsuccess = () => resolve(request.result as DeviceBackup[]);
    request.onerror = () => reject(request.error ?? new Error("Could not list backups."));
  });
  db.close();
  return backups;
};

export const clearBackups = async (): Promise<void> => {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction(STORE, "readwrite").objectStore(STORE).clear();
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error("Could not clear backups."));
  });
  db.close();
};

export const downloadBackup = (backup: DeviceBackup): void => {
  const blob = new Blob([JSON.stringify({ format: "badger-ui-backup-v1", ...backup }, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `badger-backup-${backup.device.id}-${backup.timestamp.replaceAll(":", "-")}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
};

export const createRendererScript = (): string => `import badger2040\nb=badger2040.Badger2040()\nd=bytearray(296*128//8)\nf=open("badger-ui.bin","rb")\nn=f.readinto(d)\nf.close()\nif n!=len(d):\n raise ValueError("badger-ui.bin has the wrong size")\npen=b.set_pen if hasattr(b,"set_pen") else b.pen\nspeed=b.set_update_speed if hasattr(b,"set_update_speed") else b.update_speed\nspeed(badger2040.UPDATE_NORMAL)\npen(15)\nb.clear()\npen(0)\nfor y in range(128):\n x=0\n while x<296:\n  if d[y*37+(x>>3)]&(128>>(x&7)):\n   start=x\n   x+=1\n   while x<296 and d[y*37+(x>>3)]&(128>>(x&7)):\n    x+=1\n   b.rectangle(start,y,x-start,1)\n  else:\n   x+=1\nb.update()\n`;

export const createDiagnostics = (stage: OperationState, error: unknown, device?: DeviceIdentity): Diagnostics => ({
  stage,
  message: error instanceof Error ? error.message : "Unknown device error.",
  response: error instanceof Error ? error.name : "UnknownError",
  deviceId: device?.id,
  firmware: device?.firmware,
  timestamp: new Date().toISOString(),
});

export const copyDiagnostics = async (diagnostics: Diagnostics): Promise<void> => navigator.clipboard.writeText(JSON.stringify(diagnostics, null, 2));

export const removeFiles = async (connection: RawReplConnection, paths: string[]): Promise<void> => {
  const source = `import os,json\npaths=${JSON.stringify(paths)}\n\nfor p in paths:\n try:\n  os.remove(p)\n except OSError:\n  pass\nprint(json.dumps({"ok":True}))`;
  await connection.execute(source, 8000);
};
