export type CollectedAssetCandidate = {
  url: string;
  kind: 'favicon' | 'og_image' | 'logo_hint' | 'header_asset';
};

export type BrandCollectedSignals = {
  sourceType: 'website' | 'instagram';
  sourceValue: string;
  finalUrl: string;
  title: string;
  description: string;
  logoCandidates: CollectedAssetCandidate[];
  cssVariables: Array<{ name: string; value: string }>;
  styleColors: string[];
  fontSamples: Array<{ selector: string; family: string }>;
};

export type ExtractedLogo = {
  sourceUrl: string;
  s3Url: string;
  s3Bucket: string;
  s3Key: string;
  contentType: string;
  width: number | null;
  height: number | null;
};

export type ExtractedBrandSignals = {
  logos: ExtractedLogo[];
  colors: string[];
  fonts: string[];
};

export type ClassifiedStyle = {
  tone: string;
  ctaStyle: string;
  layoutTendency: string;
  notes: string;
};
