const URL_REGEX = /https?:\/\/\S+/gi;
const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F]/g;
const HASHTAG_REGEX = /#[\p{L}\p{N}_]+/gu;
const EMOJI_REGEX = /[\p{Extended_Pictographic}]/gu;
const CTA_PHRASES = [
  'shop now',
  'learn more',
  'link in bio',
  'comment below',
  'dm us',
  'save this',
  'follow us',
  'tap to',
];

export type CaptionSignals = {
  totalCaptions: number;
  avgLength: number;
  medianLength: number;
  avgEmojiDensity: number;
  avgHashtagDensity: number;
  ctaPhraseCounts: Record<string, number>;
  sanitizedSamples: string[];
};

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export function sanitizeCaption(raw: string, maxChars = 500): string {
  const noUrls = raw.replace(URL_REGEX, ' ');
  const noControls = noUrls.replace(CONTROL_CHARS_REGEX, ' ');
  const normalizedSpace = noControls.replace(/\s+/g, ' ').trim();
  if (normalizedSpace.length <= maxChars) return normalizedSpace;
  return normalizedSpace.slice(0, maxChars).trim();
}

export function analyzeCaptions(rawCaptions: string[]): CaptionSignals {
  const sanitized = rawCaptions
    .map((caption) => sanitizeCaption(caption))
    .filter((caption) => caption.length > 0);

  const lengths = sanitized.map((caption) => caption.length);
  const emojiDensity = sanitized.map((caption) => {
    const emojiCount = (caption.match(EMOJI_REGEX) || []).length;
    return caption.length > 0 ? emojiCount / caption.length : 0;
  });
  const hashtagDensity = sanitized.map((caption) => {
    const hashtagCount = (caption.match(HASHTAG_REGEX) || []).length;
    const tokenCount = caption.split(/\s+/).filter(Boolean).length || 1;
    return hashtagCount / tokenCount;
  });

  const ctaPhraseCounts: Record<string, number> = {};
  for (const phrase of CTA_PHRASES) ctaPhraseCounts[phrase] = 0;
  for (const caption of sanitized) {
    const lower = caption.toLowerCase();
    for (const phrase of CTA_PHRASES) {
      if (lower.includes(phrase)) ctaPhraseCounts[phrase] += 1;
    }
  }

  return {
    totalCaptions: sanitized.length,
    avgLength: round(lengths.reduce((sum, value) => sum + value, 0) / Math.max(1, lengths.length)),
    medianLength: round(median(lengths)),
    avgEmojiDensity: round(
      emojiDensity.reduce((sum, value) => sum + value, 0) / Math.max(1, emojiDensity.length)
    ),
    avgHashtagDensity: round(
      hashtagDensity.reduce((sum, value) => sum + value, 0) / Math.max(1, hashtagDensity.length)
    ),
    ctaPhraseCounts,
    sanitizedSamples: sanitized.slice(0, 10),
  };
}
