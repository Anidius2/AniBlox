import type { FlagValue } from "./api";

/**
 * Flags known to be on Roblox's allowlist (DevForum post "Allowlist for local client configuration
 * via Fast Flags", 30.09.2025). Roblox can change it at any time; flags missing here are not
 * forbidden, just most likely ignored by the client.
 */
export const ALLOWLIST = new Set<string>([
  // geometry
  "DFIntCSGLevelOfDetailSwitchingDistance",
  "DFIntCSGLevelOfDetailSwitchingDistanceL12",
  "DFIntCSGLevelOfDetailSwitchingDistanceL23",
  "DFIntCSGLevelOfDetailSwitchingDistanceL34",
  // rendering
  "FFlagHandleAltEnterFullscreenManually",
  "DFFlagTextureQualityOverrideEnabled",
  "DFIntTextureQualityOverride",
  "FIntDebugForceMSAASamples",
  "DFFlagDisableDPIScale",
  "FFlagDebugGraphicsPreferD3D11",
  "FFlagDebugSkyGray",
  "DFFlagDebugPauseVoxelizer",
  "DFIntDebugFRMQualityLevelOverride",
  "FIntFRMMaxGrassDistance",
  "FIntFRMMinGrassDistance",
  "FFlagDebugGraphicsPreferVulkan",
  "FFlagDebugGraphicsPreferOpenGL",
  // interface
  "FIntGrassMovementReducedMotionFactor",
]);

export type Flags = Record<string, FlagValue>;

export interface QuickOption {
  id: string;
  ru: string;
  en: string;
  set: Flags;
}

export interface QuickSetting {
  id: string;
  ru: string;
  en: string;
  hintRu: string;
  hintEn: string;
  /** every flag this setting may touch: cleared before applying an option */
  owns: string[];
  options: QuickOption[];
}

const auto: QuickOption = { id: "auto", ru: "Как в Roblox", en: "Roblox default", set: {} };
/** for on/off switches: off is simply Roblox's own behaviour */
const off: QuickOption = { ...auto, ru: "Выкл", en: "Off" };

export const QUICK: QuickSetting[] = [
  {
    id: "renderer", ru: "Графический движок", en: "Graphics API",
    hintRu: "На Windows Roblox по умолчанию работает на Direct3D 11 — обычно он и самый быстрый. Vulkan и OpenGL — запасные, если игра вылетает.", hintEn: "On Windows Roblox uses Direct3D 11 by default — usually the fastest. Vulkan and OpenGL are fallbacks for crashes.",
    owns: ["FFlagDebugGraphicsPreferD3D11", "FFlagDebugGraphicsPreferVulkan", "FFlagDebugGraphicsPreferOpenGL"],
    options: [
      { ...auto, ru: "Авто (D3D11)", en: "Auto (D3D11)" },
      { id: "d3d11", ru: "Direct3D 11", en: "Direct3D 11", set: { FFlagDebugGraphicsPreferD3D11: "True" } },
      { id: "vulkan", ru: "Vulkan", en: "Vulkan", set: { FFlagDebugGraphicsPreferVulkan: "True" } },
      { id: "opengl", ru: "OpenGL", en: "OpenGL", set: { FFlagDebugGraphicsPreferOpenGL: "True" } },
    ],
  },
  {
    id: "textures", ru: "Качество текстур", en: "Texture quality",
    hintRu: "Низкое заметно разгружает видеопамять.", hintEn: "Low frees a lot of video memory.",
    owns: ["DFFlagTextureQualityOverrideEnabled", "DFIntTextureQualityOverride"],
    options: [
      auto,
      ...[["0", "Низкое", "Low"], ["1", "Среднее", "Medium"], ["2", "Высокое", "High"], ["3", "Максимум", "Max"]].map(([v, ru, en]) => ({
        id: v, ru, en, set: { DFFlagTextureQualityOverrideEnabled: "True", DFIntTextureQualityOverride: v },
      })),
    ],
  },
  {
    id: "msaa", ru: "Сглаживание (MSAA)", en: "Anti-aliasing (MSAA)",
    hintRu: "Выключенное сглаживание даёт прибавку FPS.", hintEn: "Turning it off gives extra FPS.",
    owns: ["FIntDebugForceMSAASamples"],
    options: [
      auto,
      { id: "1", ru: "Выкл", en: "Off", set: { FIntDebugForceMSAASamples: "1" } },
      { id: "2", ru: "2x", en: "2x", set: { FIntDebugForceMSAASamples: "2" } },
      { id: "4", ru: "4x", en: "4x", set: { FIntDebugForceMSAASamples: "4" } },
      { id: "8", ru: "8x", en: "8x", set: { FIntDebugForceMSAASamples: "8" } },
    ],
  },
  {
    id: "grass", ru: "Трава", en: "Grass",
    hintRu: "Без травы на земле — легче для слабых видеокарт.", hintEn: "No grass on terrain — easier on weak GPUs.",
    owns: ["FIntFRMMinGrassDistance", "FIntFRMMaxGrassDistance"],
    options: [auto, { id: "off", ru: "Убрать", en: "Remove", set: { FIntFRMMinGrassDistance: "0", FIntFRMMaxGrassDistance: "0" } }],
  },
  {
    id: "quality", ru: "Уровень детализации", en: "Detail level",
    hintRu: "Закрепляет минимальную детализацию вне зависимости от ползунка в игре.", hintEn: "Locks the lowest detail whatever the in-game slider says.",
    owns: ["DFIntDebugFRMQualityLevelOverride"],
    options: [auto, { id: "1", ru: "Минимум", en: "Lowest", set: { DFIntDebugFRMQualityLevelOverride: "1" } }],
  },
  {
    id: "dpi", ru: "Масштаб DPI", en: "DPI scaling",
    hintRu: "Выкл — чёткая картинка на экранах с масштабом 125–150%.", hintEn: "Off — sharp image on 125–150% scaled screens.",
    owns: ["DFFlagDisableDPIScale"],
    options: [auto, { id: "off", ru: "Выкл", en: "Off", set: { DFFlagDisableDPIScale: "True" } }],
  },
  {
    id: "fullscreen", ru: "Alt+Enter — настоящий полный экран", en: "Alt+Enter — exclusive fullscreen",
    hintRu: "Меньше задержка ввода в полноэкранном режиме.", hintEn: "Lower input lag in fullscreen.",
    owns: ["FFlagHandleAltEnterFullscreenManually"],
    options: [off, { id: "on", ru: "Вкл", en: "On", set: { FFlagHandleAltEnterFullscreenManually: "False" } }],
  },
  {
    id: "sky", ru: "Серое небо", en: "Gray sky",
    hintRu: "Однотонный фон вместо неба — силуэты и снаряды видно лучше.", hintEn: "A plain backdrop instead of the sky — silhouettes and projectiles stand out.",
    owns: ["FFlagDebugSkyGray"],
    options: [off, { id: "on", ru: "Вкл", en: "On", set: { FFlagDebugSkyGray: "True" } }],
  },
  {
    id: "grassMotion", ru: "Трава не колышется", en: "Still grass",
    hintRu: "Меньше мельтешения — движение игроков заметнее.", hintEn: "Less flicker — player movement is easier to spot.",
    owns: ["FIntGrassMovementReducedMotionFactor"],
    options: [off, { id: "on", ru: "Вкл", en: "On", set: { FIntGrassMovementReducedMotionFactor: "0" } }],
  },
  {
    id: "voxel", ru: "Заморозить освещение", en: "Freeze lighting",
    hintRu: "Свет не пересчитывается, когда мир меняется: больше FPS в играх с разрушениями, но тени могут отставать.", hintEn: "Lighting stops updating as the world changes: more FPS in destruction-heavy games, shadows may lag behind.",
    owns: ["DFFlagDebugPauseVoxelizer"],
    options: [off, { id: "on", ru: "Вкл", en: "On", set: { DFFlagDebugPauseVoxelizer: "True" } }],
  },
  {
    id: "lod", ru: "Упрощать сложные объекты", en: "Simplify complex parts",
    hintRu: "Сложные детали сразу показываются упрощёнными. Больше FPS на больших картах, но вблизи они выглядят грубее.", hintEn: "Complex parts always use their simplified version. More FPS on big maps, rougher up close.",
    owns: ["DFIntCSGLevelOfDetailSwitchingDistance", "DFIntCSGLevelOfDetailSwitchingDistanceL12", "DFIntCSGLevelOfDetailSwitchingDistanceL23", "DFIntCSGLevelOfDetailSwitchingDistanceL34"],
    options: [off, { id: "on", ru: "Вкл", en: "On", set: {
      DFIntCSGLevelOfDetailSwitchingDistance: "0", DFIntCSGLevelOfDetailSwitchingDistanceL12: "0",
      DFIntCSGLevelOfDetailSwitchingDistanceL23: "0", DFIntCSGLevelOfDetailSwitchingDistanceL34: "0" } }],
  },
];

/** Which option of a quick setting the flags currently match. */
export function currentOption(q: QuickSetting, flags: Flags): string {
  const present = q.owns.filter((k) => k in flags);
  if (present.length === 0) return "auto";
  const hit = q.options.find(
    (o) => o.id !== "auto" && Object.keys(o.set).length === present.length && Object.entries(o.set).every(([k, v]) => String(flags[k]) === String(v)),
  );
  return hit?.id ?? "custom";
}

export function applyOption(q: QuickSetting, optionId: string, flags: Flags): Flags {
  const next = { ...flags };
  for (const k of q.owns) delete next[k];
  const o = q.options.find((x) => x.id === optionId);
  return { ...next, ...(o?.set ?? {}) };
}

export interface Preset {
  id: string;
  ru: string;
  en: string;
  descRu: string;
  descEn: string;
  choose: Record<string, string>;
}

export const PRESETS: Preset[] = [
  {
    id: "low", ru: "Слабый ПК", en: "Low-end PC",
    descRu: "Низкие текстуры, без сглаживания и травы, минимум деталей.", descEn: "Low textures, no AA or grass, lowest detail.",
    choose: { textures: "0", msaa: "1", grass: "off", quality: "1" },
  },
  {
    id: "balanced", ru: "Баланс", en: "Balanced",
    descRu: "Средние текстуры, остальное как в Roblox.", descEn: "Medium textures, the rest as Roblox sets it.",
    choose: { textures: "1", msaa: "auto", grass: "auto", quality: "auto" },
  },
  {
    id: "max", ru: "Красота", en: "Quality",
    descRu: "Максимальные текстуры и сглаживание 4x.", descEn: "Max textures and 4x anti-aliasing.",
    choose: { textures: "3", msaa: "4", grass: "auto", quality: "auto" },
  },
];

export function applyPreset(p: Preset, flags: Flags): Flags {
  let next = flags;
  for (const [qid, opt] of Object.entries(p.choose)) {
    const q = QUICK.find((x) => x.id === qid);
    if (q) next = applyOption(q, opt, next);
  }
  return next;
}

/** Accepts the JSON people share ({"Flag": "Value"}), also with comments or trailing commas. */
export function parseFlagJson(text: string): Flags {
  const cleaned = text
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/,\s*([}\]])/g, "$1")
    .trim();
  const obj = JSON.parse(cleaned.startsWith("{") ? cleaned : `{${cleaned}}`);
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("not an object");
  const out: Flags = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!/^[A-Za-z0-9_]+$/.test(k)) continue;
    out[k] = typeof v === "object" ? JSON.stringify(v) : (v as FlagValue);
  }
  return out;
}
