import type { BrandCollectedSignals, BrandUiSignals } from '../types';

function toNumberFromCss(value: string): number {
  const match = (value || '').match(/-?\d+(\.\d+)?/);
  return match ? Number(match[0]) : 0;
}

function average(nums: number[]): number {
  if (!nums.length) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function clamp01(n: number): number {
  if (Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

export function extractUiSignals(signals: BrandCollectedSignals): BrandUiSignals {
  const styles = signals.styleSamples || [];
  const buttonLike = styles.find(
    (s) =>
      s.selector.includes('button') ||
      s.selector.includes('[role="button"]') ||
      s.selector.includes('cta')
  );

  const radii = styles.map((s) => toNumberFromCss(s.borderRadius)).filter((n) => n > 0);
  const paddings = styles.map((s) => toNumberFromCss(s.padding)).filter((n) => n > 0);
  const margins = styles.map((s) => toNumberFromCss(s.margin)).filter((n) => n > 0);
  const shadows = styles.map((s) => (s.boxShadow || '').trim()).filter(Boolean);

  const avgRadius = average(radii);
  const avgSpacing = average([...paddings, ...margins]);

  let borderRadiusHint = 'mixed';
  if (avgRadius >= 16) borderRadiusHint = 'rounded';
  else if (avgRadius > 0 && avgRadius <= 6) borderRadiusHint = 'sharp';

  let spacingHint = 'balanced';
  if (avgSpacing >= 24) spacingHint = 'airy';
  else if (avgSpacing > 0 && avgSpacing <= 10) spacingHint = 'compact';

  const shadowHint = shadows.some((s) => s !== 'none') ? 'elevated' : 'flat';
  const buttonStyle = buttonLike?.borderRadius
    ? `${borderRadiusHint}-${shadowHint}`
    : shadowHint === 'elevated'
      ? 'elevated-cta'
      : 'minimal-cta';

  const densityScore = clamp01(1 - Math.min(1, avgSpacing / 40));

  return {
    buttonStyle,
    borderRadiusHint,
    spacingHint,
    shadowHint,
    densityScore: Number(densityScore.toFixed(3)),
  };
}
