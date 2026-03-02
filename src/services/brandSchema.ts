export type BrightnessTendency = 'dark' | 'light' | 'balanced';
export type SaturationTendency = 'muted' | 'vibrant' | 'balanced';

export interface BrandStructuralDNA {
  palette: {
    primary: string;
    secondary: string;
    accent: string;
    neutrals: string[];
    brightnessTendency: BrightnessTendency;
    saturationTendency: SaturationTendency;
  };
  mediaMix: {
    imageRatio: number;
    videoRatio: number;
  };
  captionStrategy: {
    avgLength: number;
    avgEmojiDensity: number;
    avgHashtagDensity: number;
  };
}

export interface BrandSemanticDNA {
  archetype: string;
  emotionalTone: string;
  visualDensity: number;
  lightingStyle: string;
  framingBias: string;
  backgroundComplexity: string;
  productFocusLevel: number;
  storytellingPattern: string;
  contentPillars: string[];
  brandVoiceStyle: string;
  confidence: number;
}

export interface BrandDNA {
  version: 2;
  structural: BrandStructuralDNA;
  semantic: BrandSemanticDNA;
  sampleSize: number;
  createdAt: string;
  createdByUid: string;
}

export interface BrandProfileDocument {
  workspaceId: string;
  currentVersion: number;
  versions: BrandDNA[];
  updatedAt: string;
}

export interface BrandAnalyzeRequest {
  workspaceId: string;
  structural: BrandStructuralDNA;
  captionSamples: string[];
  mediaTypes: string[];
  sampleSize: number;
}

const BRIGHTNESS_VALUES: BrightnessTendency[] = ['dark', 'light', 'balanced'];
const SATURATION_VALUES: SaturationTendency[] = ['muted', 'vibrant', 'balanced'];

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function asFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${field} must be a finite number`);
  }
  return value;
}

function asUnitInterval(value: unknown, field: string): number {
  const numeric = asFiniteNumber(value, field);
  if (numeric < 0 || numeric > 1) {
    throw new Error(`${field} must be between 0 and 1`);
  }
  return numeric;
}

function asStringArray(value: unknown, field: string, maxLength: number): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`${field} must be an array of strings`);
  }
  if (value.length > maxLength) {
    throw new Error(`${field} length must be <= ${maxLength}`);
  }
  return value.map((item, index) => asNonEmptyString(item, `${field}[${index}]`));
}

export function parseBrandStructuralDNA(value: unknown): BrandStructuralDNA {
  if (!isObject(value)) {
    throw new Error('structural must be an object');
  }

  const paletteRaw = value.palette;
  const mediaMixRaw = value.mediaMix;
  const captionStrategyRaw = value.captionStrategy;

  if (!isObject(paletteRaw)) throw new Error('structural.palette must be an object');
  if (!isObject(mediaMixRaw)) throw new Error('structural.mediaMix must be an object');
  if (!isObject(captionStrategyRaw)) throw new Error('structural.captionStrategy must be an object');

  const brightness = asNonEmptyString(paletteRaw.brightnessTendency, 'structural.palette.brightnessTendency');
  if (!BRIGHTNESS_VALUES.includes(brightness as BrightnessTendency)) {
    throw new Error('structural.palette.brightnessTendency is invalid');
  }
  const saturation = asNonEmptyString(paletteRaw.saturationTendency, 'structural.palette.saturationTendency');
  if (!SATURATION_VALUES.includes(saturation as SaturationTendency)) {
    throw new Error('structural.palette.saturationTendency is invalid');
  }

  return {
    palette: {
      primary: asNonEmptyString(paletteRaw.primary, 'structural.palette.primary'),
      secondary: asNonEmptyString(paletteRaw.secondary, 'structural.palette.secondary'),
      accent: asNonEmptyString(paletteRaw.accent, 'structural.palette.accent'),
      neutrals: asStringArray(paletteRaw.neutrals, 'structural.palette.neutrals', 20),
      brightnessTendency: brightness as BrightnessTendency,
      saturationTendency: saturation as SaturationTendency,
    },
    mediaMix: {
      imageRatio: asUnitInterval(mediaMixRaw.imageRatio, 'structural.mediaMix.imageRatio'),
      videoRatio: asUnitInterval(mediaMixRaw.videoRatio, 'structural.mediaMix.videoRatio'),
    },
    captionStrategy: {
      avgLength: asFiniteNumber(captionStrategyRaw.avgLength, 'structural.captionStrategy.avgLength'),
      avgEmojiDensity: asUnitInterval(
        captionStrategyRaw.avgEmojiDensity,
        'structural.captionStrategy.avgEmojiDensity'
      ),
      avgHashtagDensity: asUnitInterval(
        captionStrategyRaw.avgHashtagDensity,
        'structural.captionStrategy.avgHashtagDensity'
      ),
    },
  };
}

export function parseBrandSemanticDNA(value: unknown): BrandSemanticDNA {
  if (!isObject(value)) {
    throw new Error('semantic payload must be an object');
  }

  return {
    archetype: asNonEmptyString(value.archetype, 'semantic.archetype'),
    emotionalTone: asNonEmptyString(value.emotionalTone, 'semantic.emotionalTone'),
    visualDensity: asUnitInterval(value.visualDensity, 'semantic.visualDensity'),
    lightingStyle: asNonEmptyString(value.lightingStyle, 'semantic.lightingStyle'),
    framingBias: asNonEmptyString(value.framingBias, 'semantic.framingBias'),
    backgroundComplexity: asNonEmptyString(value.backgroundComplexity, 'semantic.backgroundComplexity'),
    productFocusLevel: asUnitInterval(value.productFocusLevel, 'semantic.productFocusLevel'),
    storytellingPattern: asNonEmptyString(value.storytellingPattern, 'semantic.storytellingPattern'),
    contentPillars: asStringArray(value.contentPillars, 'semantic.contentPillars', 20),
    brandVoiceStyle: asNonEmptyString(value.brandVoiceStyle, 'semantic.brandVoiceStyle'),
    confidence: asUnitInterval(value.confidence, 'semantic.confidence'),
  };
}

export function parseBrandAnalyzeRequest(value: unknown): BrandAnalyzeRequest {
  if (!isObject(value)) {
    throw new Error('request body must be an object');
  }

  const sampleSize = asFiniteNumber(value.sampleSize, 'sampleSize');
  if (sampleSize <= 0) {
    throw new Error('sampleSize must be > 0');
  }

  return {
    workspaceId: asNonEmptyString(value.workspaceId, 'workspaceId'),
    structural: parseBrandStructuralDNA(value.structural),
    captionSamples: asStringArray(value.captionSamples, 'captionSamples', 30),
    mediaTypes: asStringArray(value.mediaTypes, 'mediaTypes', 30),
    sampleSize,
  };
}