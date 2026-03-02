type InstagramMediaItem = {
  id: string;
  mediaType: string;
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  caption: string;
  timestamp: string | null;
  permalink: string | null;
  likeCount: number | null;
  commentsCount: number | null;
};

type InstagramProfileSnapshot = {
  igUserId: string;
  username: string | null;
  biography: string | null;
  website: string | null;
  followersCount: number | null;
  mediaCount: number | null;
};

const GRAPH_API_BASE = 'https://graph.instagram.com';
const DEFAULT_GRAPH_VERSION = 'v22.0';

function getGraphVersion(): string {
  return (process.env.POSTTY_META_GRAPH_VERSION || process.env.META_GRAPH_VERSION || DEFAULT_GRAPH_VERSION).trim();
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { method: 'GET' });
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as any) : {};
  if (!res.ok || parsed?.error) {
    const msg = parsed?.error?.message || `Meta API request failed (${res.status})`;
    throw new Error(msg);
  }
  return parsed as T;
}

export async function fetchInstagramProfile(params: {
  igUserId: string;
  accessToken: string;
}): Promise<InstagramProfileSnapshot> {
  const fields = ['id', 'username', 'biography', 'website', 'followers_count', 'media_count'].join(',');
  const qs = new URLSearchParams({
    fields,
    access_token: params.accessToken,
  });
  const raw = await fetchJson<any>(`${GRAPH_API_BASE}/${params.igUserId}?${qs.toString()}`);
  return {
    igUserId: String(raw.id || params.igUserId),
    username: typeof raw.username === 'string' ? raw.username : null,
    biography: typeof raw.biography === 'string' ? raw.biography : null,
    website: typeof raw.website === 'string' ? raw.website : null,
    followersCount: Number.isFinite(Number(raw.followers_count)) ? Number(raw.followers_count) : null,
    mediaCount: Number.isFinite(Number(raw.media_count)) ? Number(raw.media_count) : null,
  };
}

export async function fetchInstagramRecentMedia(params: {
  igUserId: string;
  accessToken: string;
  limit: number;
}): Promise<InstagramMediaItem[]> {
  const maxItems = Math.max(1, Math.min(18, Math.round(params.limit)));
  const fields = [
    'id',
    'media_type',
    'media_url',
    'thumbnail_url',
    'caption',
    'timestamp',
    'like_count',
    'comments_count',
  ].join(',');
  const qs = new URLSearchParams({
    fields,
    limit: String(maxItems),
    access_token: params.accessToken,
  });
  const raw = await fetchJson<any>(`${GRAPH_API_BASE}/${params.igUserId}/media?${qs.toString()}`);
  const list: any[] = Array.isArray(raw?.data) ? raw.data : [];
  return list
    .map((item) => ({
      id: typeof item.id === 'string' ? item.id : '',
      mediaType: String(item.media_type || 'UNKNOWN'),
      mediaUrl: typeof item.media_url === 'string' ? item.media_url : null,
      thumbnailUrl:
        typeof item.thumbnail_url === 'string'
          ? item.thumbnail_url
          : typeof item.media_url === 'string'
            ? item.media_url
            : null,
      caption: typeof item.caption === 'string' ? item.caption : '',
      timestamp: typeof item.timestamp === 'string' ? item.timestamp : null,
      permalink: null,
      likeCount: Number.isFinite(Number(item.like_count)) ? Number(item.like_count) : null,
      commentsCount: Number.isFinite(Number(item.comments_count)) ? Number(item.comments_count) : null,
    }))
    .filter((item) => Boolean(item.id) && Boolean(item.thumbnailUrl))
    .slice(0, 18);
}

export async function downloadThumbnailBuffer(url: string): Promise<Buffer> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') {
    throw new Error('Thumbnail URL must be https');
  }
  const res = await fetch(url, { method: 'GET' });
  if (!res.ok) {
    throw new Error(`Failed to download thumbnail (${res.status})`);
  }
  const arrayBuffer = await res.arrayBuffer();
  return Buffer.from(arrayBuffer);
}
