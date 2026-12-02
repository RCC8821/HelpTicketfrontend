// File ko upload se pehle chhota (compress) karne ke helpers.
// - Images: resize + JPEG quality kam karke
// - Baaki files (PDF, CSV, Excel, DWG, DXF...): gzip se pack karke (backend unzip karke Drive par original file rakhta hai)
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { gzipSync } from 'fflate';

// Vercel ek request mein ~4.5 MB tak hi leta hai. Base64 data ka total isse kam rakhna hai.
export const MAX_UPLOAD_BASE64 = 4_000_000; // ~3 MB asli file size (sabhi files milakar)
export const MAX_UPLOAD_MB = Math.floor((MAX_UPLOAD_BASE64 * 3) / 4 / (1024 * 1024));
// Isse badi file ko compress karne ki koshish bhi nahi (phone ki memory bachane ke liye)
const MAX_RAW_TO_TRY = 50 * 1024 * 1024;

export const ALLOWED_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'gif', 'pdf', 'csv', 'xls', 'xlsx', 'dwg', 'dxf'];

const EXT_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  csv: 'text/csv',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  dwg: 'application/acad',
  dxf: 'application/dxf',
};

export type PreparedFile = {
  uri: string;
  data: string; // base64
  type: string;
  name: string;
  encoding?: 'gzip';
  originalBytes: number;
  finalBytes: number; // upload hone wala size (base64 se pehle)
};

export type PrepareResult =
  | { ok: true; file: PreparedFile }
  | { ok: false; reason: 'too_big' | 'not_allowed' | 'error'; name: string; originalBytes: number; reducedBytes: number };

export const getExt = (name: string) => (name.split('.').pop() || '').toLowerCase();
export const formatMB = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(bytes < 1024 * 1024 ? 2 : 1)} MB`;
const base64Bytes = (b64: string) => Math.floor((b64.length * 3) / 4);

function isImage(type: string, name: string) {
  const ext = getExt(name);
  return (type || '').toLowerCase().startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif'].includes(ext);
}

async function readAsBase64(uri: string): Promise<string> {
  const response = await fetch(uri);
  const blob = await response.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = reader.result as string;
      resolve(res.includes(',') ? res.split(',')[1] : res);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }
  return btoa(bin);
}

// Image ko dheere-dheere chhota karo jab tak budget mein na aa jaye
async function compressImage(uri: string, budgetBase64: number): Promise<string | null> {
  const steps = [
    { maxSide: 1920, quality: 0.75 },
    { maxSide: 1600, quality: 0.65 },
    { maxSide: 1280, quality: 0.55 },
    { maxSide: 1024, quality: 0.45 },
    { maxSide: 800, quality: 0.4 },
  ];
  const original = await ImageManipulator.manipulate(uri).renderAsync();
  const { width, height } = original;
  let best: string | null = null;

  for (const s of steps) {
    const ctx = ImageManipulator.manipulate(uri);
    const longSide = Math.max(width, height);
    if (longSide > s.maxSide) {
      if (width >= height) ctx.resize({ width: s.maxSide });
      else ctx.resize({ height: s.maxSide });
    }
    const img = await ctx.renderAsync();
    const saved = await img.saveAsync({ compress: s.quality, format: SaveFormat.JPEG, base64: true });
    if (!saved.base64) continue;
    if (!best || saved.base64.length < best.length) best = saved.base64;
    if (saved.base64.length <= budgetBase64) break;
  }
  return best;
}

/**
 * Picker se aayi file ko padho, chhota karo, aur check karo ki bache hue budget mein aati hai ya nahi.
 * @param budgetBase64 kitna base64 data abhi aur bheja ja sakta hai (pehle se lagi files ke baad)
 */
export async function prepareFile(
  asset: { uri: string; name?: string | null; mimeType?: string | null; size?: number | null },
  budgetBase64: number,
  fallbackName: string
): Promise<PrepareResult> {
  const name = asset.name || fallbackName;
  const ext = getExt(name);
  const originalBytesHint = asset.size || 0;

  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    return { ok: false, reason: 'not_allowed', name, originalBytes: originalBytesHint, reducedBytes: originalBytesHint };
  }
  if (originalBytesHint > MAX_RAW_TO_TRY) {
    return { ok: false, reason: 'too_big', name, originalBytes: originalBytesHint, reducedBytes: originalBytesHint };
  }

  let type = asset.mimeType && asset.mimeType !== 'application/octet-stream' ? asset.mimeType : (EXT_MIME[ext] || 'application/octet-stream');

  try {
    const rawB64 = await readAsBase64(asset.uri);
    const originalBytes = base64Bytes(rawB64);
    let data = rawB64;
    let outName = name;
    let encoding: 'gzip' | undefined;

    // GIF ko chhed nahi rahe (animation toot jayegi)
    if (isImage(type, name) && ext !== 'gif') {
      if (rawB64.length > budgetBase64 || originalBytes > 1024 * 1024) {
        const small = await compressImage(asset.uri, budgetBase64);
        if (small && small.length < rawB64.length) {
          data = small;
          type = 'image/jpeg';
          outName = name.replace(/\.[^.]+$/, '') + '.jpg';
        }
      }
    } else if (!isImage(type, name)) {
      // PDF / CSV / Excel / DWG / DXF: gzip se pack karo, agar sach mein chhoti ho
      const bytes = base64ToBytes(rawB64);
      const packed = gzipSync(bytes, { level: 9 });
      if (packed.length < bytes.length * 0.95) {
        data = bytesToBase64(packed);
        encoding = 'gzip';
      }
    }

    if (data.length > budgetBase64) {
      return { ok: false, reason: 'too_big', name, originalBytes, reducedBytes: base64Bytes(data) };
    }

    return {
      ok: true,
      file: { uri: asset.uri, data, type, name: outName, encoding, originalBytes, finalBytes: base64Bytes(data) },
    };
  } catch (e) {
    console.log('prepareFile error:', e);
    return { ok: false, reason: 'error', name, originalBytes: originalBytesHint, reducedBytes: originalBytesHint };
  }
}
