import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  MonoFrame, PaintHistory, FRAME_WIDTH, FRAME_HEIGHT, type GenerationMode,
  type BrushSize, type Point, type TemplateFields, type ImagePlacement,
  renderImageRegion, renderTemplate, createQrMatrix, renderQrRegion,
  decodeImage, bytesToBase64, base64ToBytes,
} from "./core";
import {
  RawReplConnection, type OperationState, type DeviceIdentity, type DeviceBackup,
  type Diagnostics, inspectDevice, readFile, writeVerifiedTempFile, finalizeFiles,
  restartDevice, saveBackup, loadBackup, listBackups, clearBackups, downloadBackup,
  createRendererScript, createDiagnostics, copyDiagnostics, removeFiles,
} from "./device";
import { loadDraft, saveDraft, clearDrafts, clearAllLocalData, type DraftState } from "./storage";
import "./styles.css";

type Tool = "pencil" | "eraser";
const AFFECTED_FILES = ["main.py", "badger-ui.bin"] as const;
const emptyFields = (): TemplateFields => ({ name: "", title: "", company: "" });
const defaultPlacement = (): ImagePlacement => ({ scale: 1, offsetX: 0, offsetY: 0, threshold: 128, conversion: "dither" });
const downloadBlob = (blob: Blob, name: string): void => {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
};
const fileToDataUrl = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Image could not be stored."));
  reader.onerror = () => reject(reader.error ?? new Error("Image could not be read."));
  reader.readAsDataURL(file);
});
const dataUrlToBitmap = async (value: string): Promise<ImageBitmap> => {
  const response = await fetch(value);
  return createImageBitmap(await response.blob(), { imageOrientation: "from-image" });
};

const StatusDot = ({ status }: { status: "ready" | "waiting" | "error" }): React.ReactElement => (
  <span className={`status-dot ${status}`} aria-hidden="true" />
);

const FieldSet = ({ fields, onChange }: { fields: TemplateFields; onChange: (next: TemplateFields) => void }): React.ReactElement => (
  <>
    <label>Name · required<input value={fields.name} maxLength={120} onChange={event => onChange({ ...fields, name: event.target.value })} /></label>
    <label>Title<input value={fields.title} maxLength={160} onChange={event => onChange({ ...fields, title: event.target.value })} /></label>
    <label>Company<input value={fields.company} maxLength={160} onChange={event => onChange({ ...fields, company: event.target.value })} /></label>
  </>
);

function App(): React.ReactElement {
  const [draft, setDraft] = useState<DraftState>(() => loadDraft());
  const [paintFrame, setPaintFrame] = useState(() => new MonoFrame(draft.paintPixels.length ? Uint8Array.from(draft.paintPixels) : undefined));
  const [frame, setFrame] = useState(() => paintFrame.clone());
  const [errors, setErrors] = useState<string[]>([]);
  const [tool, setTool] = useState<Tool>("pencil");
  const [brush, setBrush] = useState<BrushSize>(3);
  const [imageBitmap, setImageBitmap] = useState<ImageBitmap | null>(null);
  const [imageName, setImageName] = useState<string>(draft.image.dataUrl ? "Saved image" : "");
  const [stage, setStage] = useState<OperationState>("disconnected");
  const [device, setDevice] = useState<DeviceIdentity | null>(null);
  const [backup, setBackup] = useState<DeviceBackup | null>(null);
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [authorizedPort, setAuthorizedPort] = useState(false);
  const [announcement, setAnnouncement] = useState("Design editor ready.");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const connectionRef = useRef<RawReplConnection | null>(null);
  const historyRef = useRef(new PaintHistory());
  const previousPointRef = useRef<Point | null>(null);

  const setMode = (activeMode: GenerationMode): void => setDraft(current => ({ ...current, activeMode }));
  const setImageFields = (fields: TemplateFields): void => setDraft(current => ({ ...current, image: { ...current.image, fields } }));
  const setQrFields = (fields: TemplateFields): void => setDraft(current => ({ ...current, qr: { ...current.qr, fields } }));
  const setPlacement = (placement: ImagePlacement): void => setDraft(current => ({ ...current, image: { ...current.image, placement } }));

  useEffect(() => { saveDraft({ ...draft, paintPixels: Array.from(paintFrame.pixels) }); }, [draft, paintFrame]);
  useEffect(() => { RawReplConnection.hasAuthorizedPort().then(setAuthorizedPort).catch(() => setAuthorizedPort(false)); }, []);
  useEffect(() => {
    if (!draft.image.dataUrl || imageBitmap) return;
    dataUrlToBitmap(draft.image.dataUrl).then(setImageBitmap).catch(() => setErrors(["Saved image could not be decoded."]));
  }, [draft.image.dataUrl, imageBitmap]);

  useEffect(() => {
    let cancelled = false;
    const render = async (): Promise<void> => {
      if (draft.activeMode === "paint") {
        if (!cancelled) { setFrame(paintFrame.clone()); setErrors([]); }
        return;
      }
      const next = new MonoFrame();
      const nextErrors: string[] = [];
      if (draft.activeMode === "image") {
        if (!imageBitmap) nextErrors.push("Upload a PNG or JPEG image.");
        else renderImageRegion(next, imageBitmap, imageBitmap.width, imageBitmap.height, draft.image.placement);
        nextErrors.push(...renderTemplate(next, draft.image.fields));
      } else {
        const result = await createQrMatrix(draft.qr.url);
        nextErrors.push(...result.errors);
        if (result.matrix) renderQrRegion(next, result.matrix);
        nextErrors.push(...renderTemplate(next, draft.qr.fields));
      }
      if (!cancelled) { setFrame(next); setErrors(nextErrors); }
    };
    void render();
    return () => { cancelled = true; };
  }, [draft.activeMode, draft.image, draft.qr, imageBitmap, paintFrame]);

  useEffect(() => { if (canvasRef.current) frame.paintCanvas(canvasRef.current); }, [frame]);

  const environment = useMemo(() => {
    const supportedBrowser = /Chrome|Chromium|Edg/.test(navigator.userAgent) && !/OPR|Firefox/.test(navigator.userAgent);
    const serial = RawReplConnection.supported();
    const local = window.isSecureContext && new Set(["localhost", "127.0.0.1", "[::1]"]).has(location.hostname);
    return { supportedBrowser, serial, local, ready: supportedBrowser && serial && local };
  }, []);
  const designReady = errors.length === 0;
  const deviceReady = stage === "ready" && device !== null;
  const safetyReady = deviceReady && backup?.device.id === device.id;

  const pointFromEvent = (event: ReactPointerEvent<HTMLCanvasElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * FRAME_WIDTH / rect.width, y: (event.clientY - rect.top) * FRAME_HEIGHT / rect.height };
  };
  const beginStroke = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (draft.activeMode !== "paint" || event.pointerType === "touch") return;
    historyRef.current.checkpoint(paintFrame);
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = pointFromEvent(event);
    previousPointRef.current = point;
    const next = paintFrame.clone();
    next.drawDot(Math.round(point.x), Math.round(point.y), brush, tool === "pencil");
    setPaintFrame(next);
  };
  const continueStroke = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId) || !previousPointRef.current) return;
    const point = pointFromEvent(event);
    const next = paintFrame.clone();
    next.drawLine(previousPointRef.current, point, brush, tool === "pencil");
    previousPointRef.current = point;
    setPaintFrame(next);
  };
  const endStroke = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    previousPointRef.current = null;
  };

  const onImage = async (file: File): Promise<void> => {
    try {
      const bitmap = await decodeImage(file);
      imageBitmap?.close();
      setImageBitmap(bitmap);
      setImageName(file.name);
      const dataUrl = await fileToDataUrl(file);
      setDraft(current => ({ ...current, image: { ...current.image, dataUrl } }));
      setAnnouncement("Image loaded and converted locally.");
    } catch (error) { setErrors([error instanceof Error ? error.message : "Image could not be loaded."]); }
  };

  const downloadPng = async (): Promise<void> => {
    if (!designReady) return;
    downloadBlob(await frame.toPngBlob(), `badger-${draft.activeMode}-296x128.png`);
    setAnnouncement("PNG downloaded.");
  };

  const connect = async (reconnect = false): Promise<void> => {
    let failureStage: OperationState = "connecting";
    try {
      setDiagnostics(null);
      setStage(reconnect ? "connecting" : "selecting-device");
      const connection = new RawReplConnection();
      connection.onDisconnect = () => { setStage("disconnected"); setAnnouncement("Badge disconnected. Reconnect to continue the last operation."); };
      connectionRef.current = connection;
      setStage("connecting");
      await connection.connect(reconnect);
      failureStage = "inspecting-device";
      setStage("inspecting-device");
      const identity = await inspectDevice(connection);
      if (identity.freeBytes < 12_000) throw new Error("Badge does not have enough free storage for staged installation.");
      setDevice(identity);
      setBackup(await loadBackup(identity.id));
      setStage("ready");
      setAnnouncement(`Original Badger 2040 ${identity.id} is ready.`);
    } catch (error) {
      await connectionRef.current?.close();
      connectionRef.current = null;
      const nextStage: OperationState = failureStage === "inspecting-device" ? "unsupported-device" : "failed";
      const next = createDiagnostics(nextStage, error, device ?? undefined);
      setDiagnostics(next);
      setStage(nextStage);
      setAnnouncement(`Connection failed: ${next.message}`);
      setAuthorizedPort(await RawReplConnection.hasAuthorizedPort().catch(() => false));
    }
  };

  const ensureBackup = async (): Promise<DeviceBackup> => {
    const connection = connectionRef.current;
    if (!connection || !device) throw new Error("Connect and inspect a supported badge first.");
    if (backup?.device.id === device.id) return backup;
    setStage("backing-up");
    const files: Record<string, string | null> = {};
    for (const path of AFFECTED_FILES) files[path] = await readFile(connection, path);
    const next: DeviceBackup = { device, timestamp: new Date().toISOString(), files };
    await saveBackup(next);
    setBackup(next);
    setStage("ready");
    setAnnouncement("Verified backup saved locally. A downloadable archive is available.");
    return next;
  };

  const deploy = async (): Promise<void> => {
    if (!environment.ready || !designReady || !deviceReady || !connectionRef.current || !device) return;
    let operationStage: OperationState = "backing-up";
    try {
      const verifiedBackup = await ensureBackup();
      const changed = AFFECTED_FILES.join(", ");
      if (!window.confirm(`Install on Badger 2040 ${device.id}?\n\nFiles changed: ${changed}\nBackup: verified ${verifiedBackup.timestamp}\nRestore uses this device-only backup.\n\nDo not disconnect during installation.`)) return;
      operationStage = "transferring";
      setStage(operationStage);
      const frameBase64 = bytesToBase64(frame.toPackedBytes());
      const scriptBase64 = bytesToBase64(new TextEncoder().encode(createRendererScript()));
      await writeVerifiedTempFile(connectionRef.current, "badger-ui.bin", frameBase64);
      await writeVerifiedTempFile(connectionRef.current, "main.py", scriptBase64);
      operationStage = "verifying";
      setStage(operationStage);
      await finalizeFiles(connectionRef.current, ["badger-ui.bin", "main.py"]);
      if (await readFile(connectionRef.current, "badger-ui.bin") !== frameBase64 || await readFile(connectionRef.current, "main.py") !== scriptBase64) throw new Error("Finalized files failed byte verification.");
      setAnnouncement("Installed bytes verified. Testing the renderer on the physical display.");
      await connectionRef.current.execute(createRendererScript(), 30_000);
      operationStage = "restarting";
      setStage(operationStage);
      await restartDevice(connectionRef.current);
      connectionRef.current = null;
      setStage("awaiting-visual-confirmation");
      setAnnouncement("Installed and restarted. Confirm the physical screen matches the browser proof.");
    } catch (error) {
      const next = createDiagnostics(operationStage, error, device);
      setDiagnostics(next); setStage("failed"); setAnnouncement(`Installation failed: ${next.message}`);
    }
  };

  const restore = async (): Promise<void> => {
    if (!connectionRef.current || !device || !backup || backup.device.id !== device.id) return;
    if (!window.confirm(`Restore Badger 2040 ${device.id} from ${backup.timestamp}?\n\nFiles: ${Object.keys(backup.files).join(", ")}\nDo not disconnect during restoration.`)) return;
    try {
      setStage("restoring");
      const present: string[] = [];
      const absent: string[] = [];
      for (const [path, data] of Object.entries(backup.files)) {
        if (data === null) absent.push(path);
        else { await writeVerifiedTempFile(connectionRef.current, path, data); present.push(path); }
      }
      if (present.length) await finalizeFiles(connectionRef.current, present);
      if (absent.length) await removeFiles(connectionRef.current, absent);
      for (const path of present) if (await readFile(connectionRef.current, path) !== backup.files[path]) throw new Error(`Restored ${path} failed byte verification.`);
      setStage("restarting");
      await restartDevice(connectionRef.current);
      setStage("awaiting-visual-confirmation");
      setAnnouncement("Previous badge files restored and restarted. Confirm the physical screen.");
    } catch (error) {
      const next = createDiagnostics("restoring", error, device);
      setDiagnostics(next); setStage("failed"); setAnnouncement(`Restoration failed: ${next.message}`);
    }
  };

  const confirmVisual = (): void => { setStage("complete"); setAnnouncement("Complete: installed bytes and physical display visually confirmed."); };

  const clearDraftData = (): void => {
    if (!window.confirm("Clear all three editor drafts? Device backups will remain.")) return;
    clearDrafts();
    location.reload();
  };
  const clearBackupData = async (): Promise<void> => {
    const devices = await listBackups();
    if (!devices.length) return;
    if (!window.confirm(`Permanently delete ${devices.length} device backup(s)?\n\n${devices.map(item => item.device.id).join("\n")}\n\nThese badges cannot be restored from this browser afterward.`)) return;
    await clearBackups(); setBackup(null); setAnnouncement("Device backups cleared.");
  };

  const stageStatus = stage.replaceAll("-", " ");
  const fields = draft.activeMode === "qr" ? draft.qr.fields : draft.image.fields;

  return (
    <>
      <div className="narrow-screen" role="alert"><h1>Desktop workspace required</h1><p>Badger UI Generator supports editor widths of 1024 CSS pixels and above. Widen this Chrome or Edge window to continue.</p></div>
      <div className="app-shell">
        <header className="topbar">
          <div className="brand"><span className="brand-mark">B</span><strong>Badger UI Generator</strong></div>
          <nav className="modes" aria-label="Generation mode">
            {(["paint", "image", "qr"] as const).map(mode => <button key={mode} className={draft.activeMode === mode ? "active" : ""} aria-pressed={draft.activeMode === mode} onClick={() => setMode(mode)}>{mode === "qr" ? "QR Template" : mode === "image" ? "Image Template" : "Paint"}</button>)}
          </nav>
          <span className="privacy-stamp">Local only · no data leaves</span>
        </header>

        <aside className="composing-stick">
          <h1>{draft.activeMode === "paint" ? "Paint exact pixels" : draft.activeMode === "image" ? "Compose image badge" : "Compose QR badge"}</h1>
          <p>{draft.activeMode === "paint" ? "Draw directly into the canonical one-bit frame." : "Fit fixed content into the canonical frame without badge-side layout."}</p>
          {draft.activeMode === "paint" ? <>
            <div className="tool-grid"><button className={tool === "pencil" ? "selected" : ""} onClick={() => setTool("pencil")}>Pencil</button><button className={tool === "eraser" ? "selected" : ""} onClick={() => setTool("eraser")}>Eraser</button></div>
            <fieldset><legend>Brush size</legend><div className="segmented">{([1, 3, 5] as const).map(size => <button key={size} className={brush === size ? "active" : ""} onClick={() => setBrush(size)}>{size} px</button>)}</div></fieldset>
            <div className="history-actions"><button disabled={!historyRef.current.canUndo} onClick={() => setPaintFrame(current => historyRef.current.undo(current))}>Undo</button><button disabled={!historyRef.current.canRedo} onClick={() => setPaintFrame(current => historyRef.current.redo(current))}>Redo</button></div>
            <button className="secondary full" onClick={() => { if (paintFrame.pixels.some(Boolean) && !window.confirm("Clear the painted canvas?")) return; historyRef.current.checkpoint(paintFrame); setPaintFrame(new MonoFrame()); }}>Clear canvas</button>
          </> : <>
            {draft.activeMode === "image" && <label className="file-control">Media · PNG or JPEG<input type="file" accept="image/png,image/jpeg" onChange={event => { const file = event.target.files?.[0]; if (file) void onImage(file); }} /><span>{imageName || "Choose image"}</span></label>}
            {draft.activeMode === "qr" && <label>Absolute URL<input value={draft.qr.url} inputMode="url" onChange={event => setDraft(current => ({ ...current, qr: { ...current.qr, url: event.target.value } }))} /></label>}
            <FieldSet fields={fields} onChange={draft.activeMode === "qr" ? setQrFields : setImageFields} />
            {draft.activeMode === "image" && <>
              <fieldset><legend>Conversion</legend><div className="segmented"><button className={draft.image.placement.conversion === "dither" ? "active" : ""} onClick={() => setPlacement({ ...draft.image.placement, conversion: "dither" })}>Dithered</button><button className={draft.image.placement.conversion === "threshold" ? "active" : ""} onClick={() => setPlacement({ ...draft.image.placement, conversion: "threshold" })}>Threshold</button></div></fieldset>
              <label>Zoom · {Math.round(draft.image.placement.scale * 100)}%<input type="range" min="1" max="4" step="0.01" value={draft.image.placement.scale} onChange={event => setPlacement({ ...draft.image.placement, scale: Number(event.target.value) })} /></label>
              <label>Horizontal position<input type="range" min="-128" max="128" value={draft.image.placement.offsetX} onChange={event => setPlacement({ ...draft.image.placement, offsetX: Number(event.target.value) })} /></label>
              <label>Vertical position<input type="range" min="-128" max="128" value={draft.image.placement.offsetY} onChange={event => setPlacement({ ...draft.image.placement, offsetY: Number(event.target.value) })} /></label>
              {draft.image.placement.conversion === "threshold" && <label>Threshold · {draft.image.placement.threshold}<input type="range" min="0" max="255" value={draft.image.placement.threshold} onChange={event => setPlacement({ ...draft.image.placement, threshold: Number(event.target.value) })} /></label>}
              <button className="secondary full" onClick={() => setPlacement(defaultPlacement())}>Recenter image</button>
            </>}
          </>}
          {errors.length > 0 && <div className="validation" role="alert"><strong>Design needs attention</strong><ul>{errors.map(error => <li key={error}>{error}</li>)}</ul></div>}
        </aside>

        <main className="proof-workspace">
          <div className="proof-heading"><h2>Canonical proof</h2><span>296 × 128 px · 1 bit · scale 200%</span></div>
          <div className="proof-stage"><div className="registration-corners"><canvas ref={canvasRef} className={draft.activeMode === "paint" ? "paintable" : ""} aria-label="Exact 296 by 128 monochrome badge proof" onPointerDown={beginStroke} onPointerMove={continueStroke} onPointerUp={endStroke} onPointerCancel={endStroke} /></div></div>
          <div className="proof-actions"><p>The proof is the payload. PNG export and device installation use these exact pixels.</p><div><button className="secondary" disabled={!designReady} onClick={() => void downloadPng()}>Download PNG</button><button className="primary" onClick={() => void connect(false)}>Connect badge</button></div></div>
        </main>

        <aside className="readiness">
          <header><h2>Readiness galley</h2><p>All required checks stay visible.</p></header>
          <ol>
            <li><span>01</span><StatusDot status={environment.ready ? "ready" : "error"} /><div><strong>Environment {environment.ready ? "ready" : "unsupported"}</strong><small>{!environment.supportedBrowser ? "Use current Chrome or Edge" : !environment.local ? "Open from secure localhost" : !environment.serial ? "Web Serial unavailable" : "Chrome/Edge · Web Serial · localhost"}</small></div></li>
            <li><span>02</span><StatusDot status={designReady ? "ready" : "error"} /><div><strong>Design {designReady ? "ready" : "invalid"}</strong><small>{designReady ? "Required inputs and canonical frame valid" : errors[0]}</small></div></li>
            <li><span>03</span><StatusDot status={deviceReady ? "ready" : stage === "unsupported-device" || stage === "failed" ? "error" : "waiting"} /><div><strong>{deviceReady ? "Original Badger 2040 ready" : stageStatus}</strong><small>{device ? `${device.id} · firmware ${device.firmware}` : authorizedPort ? "Authorized port available for reconnect" : "Connect one original Badger 2040"}</small></div></li>
            <li><span>04</span><StatusDot status={safetyReady ? "ready" : "waiting"} /><div><strong>{safetyReady ? "Matching backup verified" : "Backup pending"}</strong><small>{backup ? `${backup.timestamp} · ${Object.keys(backup.files).join(", ")}` : "Begins before the first write"}</small></div></li>
          </ol>
          <section className={`ready-card ${environment.ready && designReady ? "positive" : "warning"}`}>
            <strong>{stage === "awaiting-visual-confirmation" ? "Installed — physical confirmation required" : stage === "complete" ? "Complete — visually confirmed" : designReady ? deviceReady ? safetyReady ? "Ready to deploy" : "Device ready — backup required" : "Design ready — connect a badge to continue" : "Resolve design checks to continue"}</strong>
            <small>{stage === "awaiting-visual-confirmation" ? "Compare the badge with the exact browser proof." : "Editing and PNG download remain available while disconnected."}</small>
            {stage === "awaiting-visual-confirmation" ? <button className="primary full" onClick={confirmVisual}>Physical screen matches</button> : <>
              {!deviceReady && <button className="primary full" onClick={() => void connect(authorizedPort)}>{authorizedPort ? "Reconnect badge" : "Connect badge"}</button>}
              {deviceReady && <button className="primary full" disabled={!environment.ready || !designReady} onClick={() => void deploy()}>{safetyReady ? "Deploy exact proof" : "Back up & deploy"}</button>}
              {deviceReady && backup?.device.id === device?.id && <button className="secondary full" onClick={() => void restore()}>Restore previous badge</button>}
              {backup && <button className="secondary full" onClick={() => downloadBackup(backup)}>Download backup archive</button>}
            </>}
          </section>
          <details className="data-tools"><summary>Local data & diagnostics</summary>
            <button onClick={clearDraftData}>Clear editor drafts</button>
            <button onClick={() => void clearBackupData()}>Delete device backups</button>
            <button onClick={() => { if (window.confirm("Clear drafts and all device backups from this browser?")) { clearAllLocalData(); location.reload(); } }}>Clear all local data</button>
            {diagnostics && <div className="diagnostics"><strong>Failed at {diagnostics.stage}</strong><p>{diagnostics.message}</p><button onClick={() => void copyDiagnostics(diagnostics)}>Copy diagnostics</button></div>}
          </details>
        </aside>
      </div>
      <p className="sr-only" aria-live="polite">{announcement}</p>
    </>
  );
}

export default App;
