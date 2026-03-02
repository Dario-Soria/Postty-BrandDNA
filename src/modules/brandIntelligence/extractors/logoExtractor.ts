import sharp from 'sharp';
import { uploadBrandLogo } from '../../../services/imageUploader';
import type { BrandCollectedSignals, ExtractedLogo } from '../types';
import { assertHostIsPublic, assertSafeHttpUrl } from '../collectors/networkGuards';

const MAX_LOGO_BYTES = 10 * 1024 * 1024;
const MAX_DOWNLOADS = 15;
const MAX_REDIRECTS = 3;

async function fetchImageWithGuards(rawUrl: string): Promise<{ buffer: Buffer; contentType: string }> {
  let currentUrl = rawUrl;

  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    const parsed = assertSafeHttpUrl(currentUrl);
    await assertHostIsPublic(parsed.hostname);

    const response = await fetch(parsed.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': 'postty-brand-intelligence/1.0',
        accept: 'image/*,*/*;q=0.8',
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('Redirect without location');
      currentUrl = new URL(location, parsed.toString()).toString();
      continue;
    }

    if (!response.ok) {
      throw new Error(`Failed to fetch image (${response.status})`);
    }

    const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!contentType.startsWith('image/')) {
      throw new Error('Logo candidate is not image content');
    }

    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader && Number(contentLengthHeader) > MAX_LOGO_BYTES) {
      throw new Error('Logo candidate too large');
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (buffer.byteLength > MAX_LOGO_BYTES) {
      throw new Error('Logo candidate too large');
    }

    return { buffer, contentType };
  }

  throw new Error('Too many redirects while fetching logo');
}

function rankedCandidates(signals: BrandCollectedSignals): string[] {
  const rank = { favicon: 1, og_image: 2, logo_hint: 3, header_asset: 4 } as const;
  return [...signals.logoCandidates]
    .sort((a, b) => rank[a.kind] - rank[b.kind])
    .map((candidate) => candidate.url);
}

export async function extractLogos(params: {
  workspaceId: string;
  signals: BrandCollectedSignals;
}): Promise<ExtractedLogo[]> {
  const candidates = rankedCandidates(params.signals).slice(0, MAX_DOWNLOADS);
  const results: ExtractedLogo[] = [];

  for (const url of candidates) {
    try {
      const { buffer, contentType } = await fetchImageWithGuards(url);
      const meta = await sharp(buffer).metadata().catch(() => null);
      const uploaded = await uploadBrandLogo({
        workspaceId: params.workspaceId,
        buffer,
        contentType,
      });
      results.push({
        sourceUrl: url,
        s3Url: uploaded.url,
        s3Bucket: uploaded.bucket,
        s3Key: uploaded.key,
        contentType,
        width: meta?.width ?? null,
        height: meta?.height ?? null,
      });
    } catch {
      // Fail-safe extraction keeps trying next deterministic candidate.
    }
  }

  return results;
}
