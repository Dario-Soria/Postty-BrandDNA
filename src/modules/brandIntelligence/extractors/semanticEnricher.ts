import { GoogleGenerativeAI } from '@google/generative-ai';
import type { BrandCollectedSignals, BrandSemanticProfile, ExtractedBrandSignals } from '../types';

const DEFAULT_SEMANTIC: BrandSemanticProfile = {
  vertical: 'unknown',
  archetype: 'unspecified',
  brandVoice: 'neutral',
  keywords: [],
  confidence: 0,
};

function getGeminiTextModelName(): string {
  // Keep image model separate. Prefer a text model here.
  return (process.env.GEMINI_TEXT_MODEL || 'gemini-1.5-pro').trim();
}

function safeJsonParse(raw: string): any | null {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function clamp01(n: number): number {
  if (Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

export async function enrichBrandSemanticProfile(params: {
  collected: BrandCollectedSignals;
  extracted: ExtractedBrandSignals;
}): Promise<BrandSemanticProfile> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return DEFAULT_SEMANTIC;

  const ai = new GoogleGenerativeAI(apiKey);
  const model = ai.getGenerativeModel({ model: getGeminiTextModelName() });

  const envelope = {
    sourceType: params.collected.sourceType,
    finalUrl: params.collected.finalUrl,
    identity: params.extracted.identity,
    platform: params.extracted.platform,
    textSamples: params.extracted.textSamples,
    palette: {
      primary: params.extracted.palette.primary,
      secondary: params.extracted.palette.secondary,
      accent: params.extracted.palette.accent,
      hex: params.extracted.palette.hex.slice(0, 8),
    },
    fonts: params.extracted.fonts.families.slice(0, 8),
    uiSignals: params.extracted.uiSignals,
    hasLogos: params.extracted.logos.length > 0,
  };

  const prompt = [
    'You are extracting a compact semantic brand profile from SAFE structured signals only.',
    'Return STRICT JSON only with keys: vertical, archetype, brandVoice, keywords, confidence.',
    'vertical should be a concise market/industry label (e.g. streetwear, supplements, home decor).',
    'keywords MUST be an array of <= 12 short strings.',
    'confidence must be a number between 0 and 1.',
    'If signals are mixed or unclear, lower confidence.',
    'Do not invent facts. Use only the provided signals.',
    JSON.stringify(envelope),
  ].join('\n');

  try {
    const result = await model.generateContent({
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
    });

    const text = result.response.text().trim();
    const parsed = safeJsonParse(text);
    if (!parsed || typeof parsed !== 'object') return DEFAULT_SEMANTIC;

    const out: BrandSemanticProfile = {
      vertical: typeof parsed.vertical === 'string' ? parsed.vertical.trim() : DEFAULT_SEMANTIC.vertical,
      archetype: typeof parsed.archetype === 'string' ? parsed.archetype.trim() : DEFAULT_SEMANTIC.archetype,
      brandVoice: typeof parsed.brandVoice === 'string' ? parsed.brandVoice.trim() : DEFAULT_SEMANTIC.brandVoice,
      keywords: Array.isArray(parsed.keywords)
        ? parsed.keywords.map((k: any) => String(k).trim()).filter(Boolean).slice(0, 12)
        : DEFAULT_SEMANTIC.keywords,
      confidence: clamp01(Number(parsed.confidence ?? 0)),
    };

    // If we only have weak text, cap confidence.
    const hasText = (params.collected.topTextSample || '').trim().length >= 40;
    if (!hasText) out.confidence = Math.min(out.confidence, 0.5);
    if (!params.extracted.logos.length) out.confidence = Math.min(out.confidence, 0.65);

    return out;
  } catch {
    return DEFAULT_SEMANTIC;
  }
}
