export type PlatformEngine = 'shopify' | 'tiendanube' | 'pretienda' | 'custom';

export type CollectedStyleSample = {
  selector: string;
  color: string;
  backgroundColor: string;
  borderColor: string;
  borderRadius: string;
  boxShadow: string;
  fontFamily: string;
  fontWeight: string;
  padding: string;
  margin: string;
};

export type CollectedAssetCandidate = {
  kind: 'header' | 'favicon' | 'ogimage' | 'svg';
  url: string;
  alt: string;
  width: number | null;
  height: number | null;
  bboxWidth: number | null;
  bboxHeight: number | null;
  signature: string;
  source: string;
};

export type BrandCollectedSignals = {
  sourceType: 'website' | 'instagram';
  sourceValue: string;
  finalUrl: string;
  title: string;
  description: string;
  h1: string;
  heroText: string;
  navTextSample: string;
  topTextSample: string;
  siteName: string;
  generator: string;
  ogImage: string;
  iconLinks: string[];
  assetHosts: string[];
  platformHints: string[];
  domSignatures: string[];
  logoCandidates: CollectedAssetCandidate[];
  cssVars: Array<{ name: string; value: string }>;
  styleSamples: CollectedStyleSample[];
  stylesheetColorHints: string[];
  fontFaceHints: string[];
  fontLinks: string[];
};

export type BrandPlatform = {
  engine: PlatformEngine;
  confidence: number;
  hints: string[];
};

export type BrandIdentity = {
  brandName: string;
  tagline: string;
  domain: string;
};

export type BrandLogo = {
  url: string;
  kind: 'header' | 'favicon' | 'ogimage' | 'svg';
  score: number;
  sourceUrl: string;
};

export type BrandFonts = {
  families: string[];
  primary: string;
  secondary: string;
  weights: string[];
};

export type BrandPalette = {
  hex: string[];
  primary: string;
  secondary: string;
  accent: string;
  neutrals: string[];
  sources: string[];
};

export type BrandUiSignals = {
  buttonStyle: string;
  borderRadiusHint: string;
  spacingHint: string;
  shadowHint: string;
  densityScore: number;
};

export type BrandTextSamples = {
  title: string;
  description: string;
  h1: string;
  heroText: string;
  navTextSample: string;
};

export type ClassifiedStyle = {
  tone: string;
  ctaStyle: string;
  layoutTendency: string;
  notes: string;
};

export type BrandSemanticProfile = {
  vertical: string;
  archetype: string;
  brandVoice: string;
  keywords: string[];
  confidence: number;
};

export type ExtractedBrandSignals = {
  logos: BrandLogo[];
  primaryLogoUrl: string;
  fonts: BrandFonts;
  palette: BrandPalette;
  platform: BrandPlatform;
  identity: BrandIdentity;
  uiSignals: BrandUiSignals;
  textSamples: BrandTextSamples;
};
