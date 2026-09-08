import type { GenerationMode, ImagePlacement, TemplateFields } from "./core";

export interface DraftState {
  activeMode: GenerationMode;
  paintPixels: number[];
  image: { fields: TemplateFields; placement: ImagePlacement; dataUrl: string | null };
  qr: { fields: TemplateFields; url: string };
}

export const DEFAULT_DRAFT: DraftState = {
  activeMode: "paint",
  paintPixels: [],
  image: {
    fields: { name: "", title: "", company: "" },
    placement: { scale: 1, offsetX: 0, offsetY: 0, threshold: 128, conversion: "dither" },
    dataUrl: null,
  },
  qr: { fields: { name: "", title: "", company: "" }, url: "https://" },
};

const KEY = "badger-ui-drafts-v1";

export const loadDraft = (): DraftState => {
  try {
    const value = localStorage.getItem(KEY);
    if (!value) return structuredClone(DEFAULT_DRAFT);
    const parsed = JSON.parse(value) as Partial<DraftState>;
    return {
      ...structuredClone(DEFAULT_DRAFT),
      ...parsed,
      image: { ...structuredClone(DEFAULT_DRAFT.image), ...parsed.image },
      qr: { ...structuredClone(DEFAULT_DRAFT.qr), ...parsed.qr },
    };
  } catch { return structuredClone(DEFAULT_DRAFT); }
};

export const saveDraft = (draft: DraftState): void => localStorage.setItem(KEY, JSON.stringify(draft));
export const clearDrafts = (): void => localStorage.removeItem(KEY);
export const clearAllLocalData = (): void => {
  localStorage.clear();
  indexedDB.deleteDatabase("badger-ui-generator");
};
