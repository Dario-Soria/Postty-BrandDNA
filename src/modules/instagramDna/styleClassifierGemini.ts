import { GoogleGenerativeAI } from '@google/generative-ai';

export type InstagramDnaGeminiClassification = {
  tone: string;
  vertical: string;
  composition_bias: string;
  typography_style: string;
};

const URL_REGEX = /https?:\/\/\S+/gi;
const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F]/g;

function getGeminiModelName(): string {
  return (process.env.POSTTY_GEMINI_MODEL || 'gemini-1.5-flash').trim();
}

function safeJsonParse(raw: string): any | null {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function sanitizeCaptionForGemini(raw: string): string {
  const noUrls = raw.replace(URL_REGEX, ' ');
  const noControls = noUrls.replace(CONTROL_CHARS_REGEX, ' ');
  const normalizedSpace = noControls.replace(/\s+/g, ' ').trim();
  return normalizedSpace.slice(0, 500);
}

function validateClassification(parsed: any): InstagramDnaGeminiClassification | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const tone = typeof parsed.tone === 'string' ? parsed.tone.trim() : '';
  const vertical = typeof parsed.vertical === 'string' ? parsed.vertical.trim() : '';
  const compositionBias =
    typeof parsed.composition_bias === 'string' ? parsed.composition_bias.trim() : '';
  const typographyStyle =
    typeof parsed.typography_style === 'string' ? parsed.typography_style.trim() : '';
  if (!tone || !vertical || !compositionBias || !typographyStyle) return null;
  return {
    tone,
    vertical,
    composition_bias: compositionBias,
    typography_style: typographyStyle,
  };
}

export async function classifyInstagramDnaWithGemini(input: {
  profile: {
    username: string | null;
    biography: string | null;
    website: string | null;
  };
  deterministic: {
    palette: Record<string, unknown>;
    mediaMix: Record<string, unknown>;
    captionStats: Record<string, unknown>;
  };
  captionSamples: string[];
}): Promise<InstagramDnaGeminiClassification | null> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;

  const ai = new GoogleGenerativeAI(apiKey);
  const model = ai.getGenerativeModel({ model: getGeminiModelName() });

  const promptEnvelope = {
    profile: input.profile,
    deterministic: input.deterministic,
    captionSamples: input.captionSamples.map(sanitizeCaptionForGemini).filter(Boolean).slice(0, 10),
  };

  const prompt = [
    'You classify an Instagram professional account using structured aggregate features only.',
    'Do not invent unknown facts, do not include explanations, and return only JSON.',
    'JSON schema:',
    '{',
    '  "tone": "string",',
    '  "vertical": "string",',
    '  "composition_bias": "string",',
    '  "typography_style": "string"',
    '}',
    'All values must be short lowercase labels.',
    JSON.stringify(promptEnvelope),
  ].join('\n');

  try {
    const result = await model.generateContent({
      generationConfig: {
        temperature: 0.05,
        maxOutputTokens: 250,
        responseMimeType: 'application/json',
      },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
    });
    const text = result.response.text().trim();
    const parsed = safeJsonParse(text);
    return validateClassification(parsed);
  } catch {
    return null;
  }
}
