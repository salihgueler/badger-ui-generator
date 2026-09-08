import QRCode from "qrcode";

export const FRAME_WIDTH = 296;
export const FRAME_HEIGHT = 128;
export const MEDIA_WIDTH = 128;
export const FRAME_BYTES = (FRAME_WIDTH * FRAME_HEIGHT) / 8;

export type GenerationMode = "paint" | "image" | "qr";
export type ConversionMode = "dither" | "threshold";
export type BrushSize = 1 | 3 | 5;

export interface TemplateFields {
  name: string;
  title: string;
  company: string;
}

export interface ImagePlacement {
  scale: number;
  offsetX: number;
  offsetY: number;
  threshold: number;
  conversion: ConversionMode;
}

export interface Point {
  x: number;
  y: number;
}

export class MonoFrame {
  readonly pixels: Uint8Array;

  constructor(pixels?: Uint8Array) {
    if (pixels && pixels.length !== FRAME_WIDTH * FRAME_HEIGHT) {
      throw new Error("Canonical frame has an invalid pixel count.");
    }
    this.pixels = pixels ? pixels.slice() : new Uint8Array(FRAME_WIDTH * FRAME_HEIGHT);
  }

  clone(): MonoFrame {
    return new MonoFrame(this.pixels);
  }

  clear(black = false): void {
    this.pixels.fill(black ? 1 : 0);
  }

  get(x: number, y: number): 0 | 1 {
    if (x < 0 || x >= FRAME_WIDTH || y < 0 || y >= FRAME_HEIGHT) return 0;
    return this.pixels[y * FRAME_WIDTH + x] === 1 ? 1 : 0;
  }

  set(x: number, y: number, black: boolean): void {
    if (x < 0 || x >= FRAME_WIDTH || y < 0 || y >= FRAME_HEIGHT) return;
    this.pixels[y * FRAME_WIDTH + x] = black ? 1 : 0;
  }

  drawDot(x: number, y: number, size: BrushSize, black: boolean): void {
    const radius = Math.floor(size / 2);
    for (let oy = -radius; oy <= radius; oy += 1) {
      for (let ox = -radius; ox <= radius; ox += 1) this.set(x + ox, y + oy, black);
    }
  }

  drawLine(from: Point, to: Point, size: BrushSize, black: boolean): void {
    let x0 = Math.round(from.x);
    let y0 = Math.round(from.y);
    const x1 = Math.round(to.x);
    const y1 = Math.round(to.y);
    const dx = Math.abs(x1 - x0);
    const sx = x0 < x1 ? 1 : -1;
    const dy = -Math.abs(y1 - y0);
    const sy = y0 < y1 ? 1 : -1;
    let error = dx + dy;
    while (true) {
      this.drawDot(x0, y0, size, black);
      if (x0 === x1 && y0 === y1) break;
      const doubled = 2 * error;
      if (doubled >= dy) { error += dy; x0 += sx; }
      if (doubled <= dx) { error += dx; y0 += sy; }
    }
  }

  toPackedBytes(): Uint8Array {
    const packed = new Uint8Array(FRAME_BYTES);
    for (let y = 0; y < FRAME_HEIGHT; y += 1) {
      for (let x = 0; x < FRAME_WIDTH; x += 1) {
        if (this.get(x, y)) {
          const index = (y * FRAME_WIDTH + x) >> 3;
          packed[index] = (packed[index] ?? 0) | (1 << (7 - (x & 7)));
        }
      }
    }
    return packed;
  }

  paintCanvas(canvas: HTMLCanvasElement): void {
    canvas.width = FRAME_WIDTH;
    canvas.height = FRAME_HEIGHT;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Canvas is unavailable.");
    const image = context.createImageData(FRAME_WIDTH, FRAME_HEIGHT);
    for (let i = 0; i < this.pixels.length; i += 1) {
      const value = this.pixels[i] === 1 ? 0 : 255;
      const index = i * 4;
      image.data[index] = value;
      image.data[index + 1] = value;
      image.data[index + 2] = value;
      image.data[index + 3] = 255;
    }
    context.putImageData(image, 0, 0);
  }

  async toPngBlob(): Promise<Blob> {
    const canvas = document.createElement("canvas");
    this.paintCanvas(canvas);
    return new Promise((resolve, reject) => canvas.toBlob(
      blob => blob ? resolve(blob) : reject(new Error("PNG export failed.")),
      "image/png",
    ));
  }
}

export class PaintHistory {
  private undoStack: Uint8Array[] = [];
  private redoStack: Uint8Array[] = [];

  checkpoint(frame: MonoFrame): void {
    this.undoStack.push(frame.pixels.slice());
    if (this.undoStack.length > 80) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(frame: MonoFrame): MonoFrame {
    const previous = this.undoStack.pop();
    if (!previous) return frame;
    this.redoStack.push(frame.pixels.slice());
    return new MonoFrame(previous);
  }

  redo(frame: MonoFrame): MonoFrame {
    const next = this.redoStack.pop();
    if (!next) return frame;
    this.undoStack.push(frame.pixels.slice());
    return new MonoFrame(next);
  }

  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }
}

export const validateImageFile = (file: File): string | null => {
  if (!new Set(["image/png", "image/jpeg"]).has(file.type)) return "Choose a PNG or JPEG file.";
  if (file.size > 10 * 1024 * 1024) return "The image must be 10 MB or smaller.";
  return null;
};

export const decodeImage = async (file: File): Promise<ImageBitmap> => {
  const error = validateImageFile(file);
  if (error) throw new Error(error);
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  if (bitmap.width > 8192 || bitmap.height > 8192) {
    bitmap.close();
    throw new Error("Decoded image dimensions must not exceed 8192×8192 pixels.");
  }
  return bitmap;
};

const luminance = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export const renderImageRegion = (
  frame: MonoFrame,
  image: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  placement: ImagePlacement,
): void => {
  const canvas = document.createElement("canvas");
  canvas.width = MEDIA_WIDTH;
  canvas.height = FRAME_HEIGHT;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Image processing canvas is unavailable.");
  context.fillStyle = "white";
  context.fillRect(0, 0, MEDIA_WIDTH, FRAME_HEIGHT);
  const cover = Math.max(MEDIA_WIDTH / sourceWidth, FRAME_HEIGHT / sourceHeight) * placement.scale;
  const width = sourceWidth * cover;
  const height = sourceHeight * cover;
  context.drawImage(image, (MEDIA_WIDTH - width) / 2 + placement.offsetX, (FRAME_HEIGHT - height) / 2 + placement.offsetY, width, height);
  const data = context.getImageData(0, 0, MEDIA_WIDTH, FRAME_HEIGHT);
  const grey = new Float32Array(MEDIA_WIDTH * FRAME_HEIGHT);
  for (let i = 0; i < grey.length; i += 1) grey[i] = luminance(data.data[i * 4] ?? 255, data.data[i * 4 + 1] ?? 255, data.data[i * 4 + 2] ?? 255);
  if (placement.conversion === "dither") {
    for (let y = 0; y < FRAME_HEIGHT; y += 1) {
      for (let x = 0; x < MEDIA_WIDTH; x += 1) {
        const i = y * MEDIA_WIDTH + x;
        const oldValue = grey[i] ?? 255;
        const nextValue = oldValue < 128 ? 0 : 255;
        frame.set(x, y, nextValue === 0);
        const error = oldValue - nextValue;
        if (x + 1 < MEDIA_WIDTH) grey[i + 1] = (grey[i + 1] ?? 255) + error * 7 / 16;
        if (y + 1 < FRAME_HEIGHT) {
          if (x > 0) grey[i + MEDIA_WIDTH - 1] = (grey[i + MEDIA_WIDTH - 1] ?? 255) + error * 3 / 16;
          grey[i + MEDIA_WIDTH] = (grey[i + MEDIA_WIDTH] ?? 255) + error * 5 / 16;
          if (x + 1 < MEDIA_WIDTH) grey[i + MEDIA_WIDTH + 1] = (grey[i + MEDIA_WIDTH + 1] ?? 255) + error / 16;
        }
      }
    }
  } else {
    for (let y = 0; y < FRAME_HEIGHT; y += 1) {
      for (let x = 0; x < MEDIA_WIDTH; x += 1) frame.set(x, y, (grey[y * MEDIA_WIDTH + x] ?? 255) < placement.threshold);
    }
  }
};

const fitText = (context: CanvasRenderingContext2D, text: string, start: number, minimum: number, maxWidth: number, weight: number): number | null => {
  for (let size = start; size >= minimum; size -= 1) {
    context.font = `${weight} ${size}px BadgerSans, Arial, sans-serif`;
    if (context.measureText(text.toUpperCase()).width <= maxWidth) return size;
  }
  return null;
};

export const renderTemplate = (frame: MonoFrame, fields: TemplateFields): string[] => {
  const errors: string[] = [];
  if (!fields.name.trim()) errors.push("Name is required.");
  const canvas = document.createElement("canvas");
  canvas.width = FRAME_WIDTH;
  canvas.height = FRAME_HEIGHT;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) return ["Template canvas is unavailable."];
  context.fillStyle = "white";
  context.fillRect(MEDIA_WIDTH, 0, FRAME_WIDTH - MEDIA_WIDTH, FRAME_HEIGHT);
  context.fillStyle = "black";
  const x = MEDIA_WIDTH + 12;
  const max = FRAME_WIDTH - x - 8;
  const nameSize = fitText(context, fields.name, 25, 17, max, 800);
  const titleSize = fields.title ? fitText(context, fields.title, 16, 11, max, 700) : 0;
  const companySize = fields.company ? fitText(context, fields.company, 12, 9, max, 500) : 0;
  if (fields.name && nameSize === null) errors.push("Name does not fit the fixed text region.");
  if (fields.title && titleSize === null) errors.push("Title does not fit the fixed text region.");
  if (fields.company && companySize === null) errors.push("Company does not fit the fixed text region.");
  if (errors.length === 0 && nameSize) {
    context.font = `800 ${nameSize}px BadgerSans, Arial, sans-serif`;
    context.fillText(fields.name.toUpperCase(), x, 40);
    if (titleSize) { context.font = `700 ${titleSize}px BadgerSans, Arial, sans-serif`; context.fillText(fields.title.toUpperCase(), x, 70); }
    if (companySize) { context.font = `500 ${companySize}px BadgerSans, Arial, sans-serif`; context.fillText(fields.company.toUpperCase(), x, 94); }
    const image = context.getImageData(MEDIA_WIDTH, 0, FRAME_WIDTH - MEDIA_WIDTH, FRAME_HEIGHT);
    for (let y = 0; y < FRAME_HEIGHT; y += 1) {
      for (let localX = 0; localX < FRAME_WIDTH - MEDIA_WIDTH; localX += 1) {
        const i = (y * (FRAME_WIDTH - MEDIA_WIDTH) + localX) * 4;
        frame.set(MEDIA_WIDTH + localX, y, (image.data[i] ?? 255) < 128);
      }
    }
  }
  return errors;
};

export interface QrResult { errors: string[]; matrix?: boolean[][]; }

export const createQrMatrix = async (value: string): Promise<QrResult> => {
  let url: URL;
  try { url = new URL(value); } catch { return { errors: ["Enter a valid absolute URL."] }; }
  if (!new Set(["http:", "https:"]).has(url.protocol)) return { errors: ["URL scheme must be http or https."] };
  try {
    const qr = QRCode.create(value, { errorCorrectionLevel: "M" });
    const modules = qr.modules.size;
    const total = modules + 8;
    const scale = Math.floor(MEDIA_WIDTH / total);
    if (scale < 2) return { errors: ["This URL creates a QR code too dense for the fixed media region."] };
    const matrix = Array.from({ length: total }, (_, y) => Array.from({ length: total }, (_, x) => {
      const sourceX = x - 4;
      const sourceY = y - 4;
      return sourceX >= 0 && sourceY >= 0 && sourceX < modules && sourceY < modules && Boolean(qr.modules.get(sourceX, sourceY));
    }));
    return { errors: [], matrix };
  } catch { return { errors: ["The QR code could not be generated."] }; }
};

export const renderQrRegion = (frame: MonoFrame, matrix: boolean[][]): void => {
  const count = matrix.length;
  const scale = Math.floor(MEDIA_WIDTH / count);
  const size = count * scale;
  const originX = Math.floor((MEDIA_WIDTH - size) / 2);
  const originY = Math.floor((FRAME_HEIGHT - size) / 2);
  for (let y = 0; y < FRAME_HEIGHT; y += 1) for (let x = 0; x < MEDIA_WIDTH; x += 1) frame.set(x, y, false);
  matrix.forEach((row, y) => row.forEach((black, x) => {
    if (!black) return;
    for (let oy = 0; oy < scale; oy += 1) for (let ox = 0; ox < scale; ox += 1) frame.set(originX + x * scale + ox, originY + y * scale + oy, true);
  }));
};

export const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

export const base64ToBytes = (value: string): Uint8Array => Uint8Array.from(atob(value), character => character.charCodeAt(0));
