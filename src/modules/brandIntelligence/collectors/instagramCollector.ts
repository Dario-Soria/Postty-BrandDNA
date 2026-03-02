import type { BrandCollectedSignals } from '../types';
import { collectInstagramSignals } from './websiteCollector';

export async function collectInstagramProfileSignals(profileUrl: string): Promise<BrandCollectedSignals> {
  return await collectInstagramSignals(profileUrl);
}
