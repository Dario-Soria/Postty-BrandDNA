type MediaMixSignals = {
  counts: {
    image: number;
    reel: number;
    carousel: number;
    other: number;
  };
  ratios: {
    image: number;
    reel: number;
    carousel: number;
    other: number;
  };
};

function roundRatio(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function analyzeMediaMix(mediaTypes: string[]): MediaMixSignals {
  const counts = {
    image: 0,
    reel: 0,
    carousel: 0,
    other: 0,
  };

  for (const mediaTypeRaw of mediaTypes) {
    const mediaType = mediaTypeRaw.toUpperCase();
    if (mediaType === 'IMAGE') counts.image += 1;
    else if (mediaType === 'VIDEO' || mediaType === 'REEL') counts.reel += 1;
    else if (mediaType === 'CAROUSEL_ALBUM') counts.carousel += 1;
    else counts.other += 1;
  }

  const total = Math.max(1, mediaTypes.length);
  return {
    counts,
    ratios: {
      image: roundRatio(counts.image / total),
      reel: roundRatio(counts.reel / total),
      carousel: roundRatio(counts.carousel / total),
      other: roundRatio(counts.other / total),
    },
  };
}
