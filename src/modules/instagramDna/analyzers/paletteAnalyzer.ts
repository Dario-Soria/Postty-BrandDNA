import sharp from 'sharp';

type PaletteSignals = {
  primary: string | null;
  secondary: string | null;
  accent: string | null;
  neutrals: string[];
  brightnessTendency: 'dark' | 'balanced' | 'bright';
  saturationTendency: 'muted' | 'balanced' | 'vivid';
};

type ColorSample = {
  r: number;
  g: number;
  b: number;
  hex: string;
  luminance: number;
  saturation: number;
};

function rgbToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

function luminance(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function saturation(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  if (max === 0) return 0;
  return (max - min) / max;
}

function tendency(
  mean: number,
  low: number,
  high: number,
  labels: [string, string, string]
): 'dark' | 'balanced' | 'bright' | 'muted' | 'vivid' {
  if (mean < low) return labels[0] as any;
  if (mean > high) return labels[2] as any;
  return labels[1] as any;
}

export async function analyzePalette(thumbnails: Buffer[]): Promise<PaletteSignals> {
  const samples: ColorSample[] = [];
  for (const thumbnail of thumbnails) {
    try {
      const stats = await sharp(thumbnail).stats();
      const dominant = stats.dominant;
      const hex = rgbToHex(dominant.r, dominant.g, dominant.b);
      samples.push({
        r: dominant.r,
        g: dominant.g,
        b: dominant.b,
        hex,
        luminance: luminance(dominant.r, dominant.g, dominant.b),
        saturation: saturation(dominant.r, dominant.g, dominant.b),
      });
    } catch {
      // Skip unreadable images and continue extraction.
    }
  }

  // Lightweight color clustering via quantized RGB buckets.
  const clusterCounts = new Map<string, { count: number; r: number; g: number; b: number }>();
  for (const sample of samples) {
    const bucketR = Math.floor(sample.r / 32);
    const bucketG = Math.floor(sample.g / 32);
    const bucketB = Math.floor(sample.b / 32);
    const key = `${bucketR}:${bucketG}:${bucketB}`;
    const prior = clusterCounts.get(key) || { count: 0, r: 0, g: 0, b: 0 };
    prior.count += 1;
    prior.r += sample.r;
    prior.g += sample.g;
    prior.b += sample.b;
    clusterCounts.set(key, prior);
  }
  const ordered = Array.from(clusterCounts.values())
    .sort((a, b) => b.count - a.count)
    .map((cluster) => rgbToHex(cluster.r / cluster.count, cluster.g / cluster.count, cluster.b / cluster.count));

  const luminanceMean =
    samples.length > 0 ? samples.reduce((sum, item) => sum + item.luminance, 0) / samples.length : 0.5;
  const saturationMean =
    samples.length > 0 ? samples.reduce((sum, item) => sum + item.saturation, 0) / samples.length : 0.5;

  const neutrals = ordered.filter((hex) => {
    const sample = samples.find((item) => item.hex === hex);
    return sample ? sample.saturation < 0.2 : false;
  });

  return {
    primary: ordered[0] || null,
    secondary: ordered[1] || null,
    accent: ordered[2] || null,
    neutrals: neutrals.slice(0, 3),
    brightnessTendency: tendency(luminanceMean, 0.35, 0.65, ['dark', 'balanced', 'bright']) as
      | 'dark'
      | 'balanced'
      | 'bright',
    saturationTendency: tendency(saturationMean, 0.25, 0.6, ['muted', 'balanced', 'vivid']) as
      | 'muted'
      | 'balanced'
      | 'vivid',
  };
}
