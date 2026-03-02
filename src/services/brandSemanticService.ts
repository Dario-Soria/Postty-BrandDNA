import { GoogleGenerativeAI } from "@google/generative-ai";
import { BrandSemanticDNA, parseBrandSemanticDNA } from "./brandSchema";

function getGeminiClient(): GoogleGenerativeAI {
  const apiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("Missing Gemini API key (set GEMINI_API_KEY)");
  }
  return new GoogleGenerativeAI(apiKey);
}

function isModelNotFoundError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || "");
  return /models\/.*not found|is not supported for generateContent|404 Not Found/i.test(message);
}

async function generateSemanticJson(
  gemini: GoogleGenerativeAI,
  modelName: string,
  prompt: string
): Promise<string> {
  const model = gemini.getGenerativeModel({ model: modelName });
  const result = await model.generateContent(prompt);
  return result.response.text();
}

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? trimmed).trim();

  const first = candidate.indexOf("{");
  const last = candidate.lastIndexOf("}");
  if (first < 0 || last < 0 || last < first) {
    throw new Error("Invalid semantic JSON returned by Gemini");
  }
  return candidate.slice(first, last + 1);
}

export async function extractBrandSemanticProfile(input: {
  captionSamples: string[];
  mediaTypes: string[];
}): Promise<BrandSemanticDNA> {
  const gemini = getGeminiClient();
  const configuredTextModel = (process.env.GEMINI_TEXT_MODEL || "gemini-1.5-pro").trim();

  const prompt = `
You are a brand semantic extractor.
Analyze the Instagram profile samples and output STRICT JSON ONLY.
Do not include markdown, backticks, or commentary.

Required JSON schema:
{
  "archetype": "string",
  "emotionalTone": "string",
  "visualDensity": number (0..1),
  "lightingStyle": "string",
  "framingBias": "string",
  "backgroundComplexity": "string",
  "productFocusLevel": number (0..1),
  "storytellingPattern": "string",
  "contentPillars": ["string"],
  "brandVoiceStyle": "string",
  "confidence": number (0..1)
}

CAPTIONS:
${input.captionSamples.join("\n\n")}

MEDIA TYPES:
${input.mediaTypes.join(",")}
`.trim();

  let text: string;
  try {
    text = await generateSemanticJson(gemini, configuredTextModel, prompt);
  } catch (error) {
    if (!isModelNotFoundError(error)) throw error;

    // Compatibility fallback if the legacy default model is unavailable for this key/API version.
    text = await generateSemanticJson(gemini, "gemini-2.5-flash", prompt);
  }

  try {
    const parsed = JSON.parse(extractJsonObject(text));
    return parseBrandSemanticDNA(parsed);
  } catch {
    throw new Error("Invalid semantic JSON returned by Gemini");
  }
}