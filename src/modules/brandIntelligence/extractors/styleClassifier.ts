import { GoogleGenerativeAI } from '@google/generative-ai';
import type { BrandCollectedSignals, ClassifiedStyle, ExtractedBrandSignals } from '../types';

const DEFAULT_STYLE: ClassifiedStyle = {
  tone: 'neutral',
  ctaStyle: 'unspecified',
  layoutTendency: 'balanced',
  notes: 'Fallback classification used',
};

function getGeminiModelName(): string {
  // Use a text model for classification (keep POSTTY_GEMINI_MODEL for image generation).
  return (process.env.GEMINI_TEXT_MODEL || 'gemini-1.5-pro').trim();
}

function safeJsonParse(raw: string): any | null {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function classifyStyleStructured(params: {
  collected: BrandCollectedSignals;
  extracted: ExtractedBrandSignals;
}): Promise<ClassifiedStyle> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return DEFAULT_STYLE;
  }

  const ai = new GoogleGenerativeAI(apiKey);
  const model = ai.getGenerativeModel({ model: getGeminiModelName() });

  // Never pass raw HTML: only compact structured brand signals.
  const signalEnvelope = {
    sourceType: params.collected.sourceType,
    sourceValue: params.collected.sourceValue,
    title: params.collected.title,
    description: params.collected.description,
    colors: params.extracted.palette.hex.slice(0, 8),
    fonts: params.extracted.fonts.families.slice(0, 6),
    hasLogo: params.extracted.logos.length > 0,
  };

  const prompt = [
    'Classify brand style from structured signals only.',
    'Return strict JSON with keys: tone, ctaStyle, layoutTendency, notes.',
    'Keep values concise strings.',
    JSON.stringify(signalEnvelope),
  ].join('\n');

  try {
    const result = await model.generateContent({
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
      },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
    });

    const text = result.response.text().trim();
    const parsed = safeJsonParse(text);
    if (!parsed || typeof parsed !== 'object') return DEFAULT_STYLE;

    const tone = typeof parsed.tone === 'string' ? parsed.tone.trim() : DEFAULT_STYLE.tone;
    const ctaStyle = typeof parsed.ctaStyle === 'string' ? parsed.ctaStyle.trim() : DEFAULT_STYLE.ctaStyle;
    const layoutTendency =
      typeof parsed.layoutTendency === 'string'
        ? parsed.layoutTendency.trim()
        : DEFAULT_STYLE.layoutTendency;
    const notes = typeof parsed.notes === 'string' ? parsed.notes.trim() : DEFAULT_STYLE.notes;

    return {
      tone: tone || DEFAULT_STYLE.tone,
      ctaStyle: ctaStyle || DEFAULT_STYLE.ctaStyle,
      layoutTendency: layoutTendency || DEFAULT_STYLE.layoutTendency,
      notes: notes || DEFAULT_STYLE.notes,
    };
  } catch {
    return DEFAULT_STYLE;
  }
}
