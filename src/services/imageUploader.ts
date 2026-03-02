import crypto from 'crypto';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

let s3Singleton: S3Client | null = null;

function getS3Client(): S3Client {
  if (s3Singleton) return s3Singleton;
  s3Singleton = new S3Client({
    region: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-1',
  });
  return s3Singleton;
}

function getBucket(): string {
  const bucket = (process.env.AWS_BUCKET_NAME || '').trim();
  if (!bucket) {
    throw new Error('AWS_BUCKET_NAME is required');
  }
  return bucket;
}

function safeWorkspaceId(workspaceId: string): string {
  return workspaceId.trim().replace(/[^a-zA-Z0-9_-]/g, '');
}

function inferImageExtension(contentType: string): string {
  switch (contentType.toLowerCase()) {
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    case 'image/svg+xml':
      return 'svg';
    case 'image/jpeg':
    case 'image/jpg':
    default:
      return 'jpg';
  }
}

export type UploadedImage = {
  bucket: string;
  key: string;
  url: string;
};

export async function uploadBrandLogo(params: {
  workspaceId: string;
  buffer: Buffer;
  contentType: string;
}): Promise<UploadedImage> {
  if (!params.buffer?.byteLength) {
    throw new Error('Logo buffer is empty');
  }
  if (params.buffer.byteLength > MAX_IMAGE_BYTES) {
    throw new Error('Logo exceeds 10MB limit');
  }
  if (!params.contentType.toLowerCase().startsWith('image/')) {
    throw new Error('Logo content type must be image/*');
  }

  const bucket = getBucket();
  const workspaceId = safeWorkspaceId(params.workspaceId);
  if (!workspaceId) {
    throw new Error('Invalid workspaceId for upload');
  }

  const ext = inferImageExtension(params.contentType);
  const key = `brand-intelligence/${workspaceId}/logos/${Date.now()}-${crypto.randomUUID()}.${ext}`;

  await getS3Client().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: params.buffer,
      ContentType: params.contentType,
    })
  );

  const mediaBase = (process.env.POSTTY_MEDIA_BASE_URL || '').trim();
  const url = mediaBase
    ? `${mediaBase.replace(/\/+$/, '')}/${key}`
    : `https://${bucket}.s3.amazonaws.com/${key}`;

  return { bucket, key, url };
}
