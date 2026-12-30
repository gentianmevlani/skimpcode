// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT).
// Jargonaut: Openverse attribution removed (no external Openverse IPC in Jargonaut); retains strict IndexedDB data validation.
import { useEffect, useState } from 'react';
import { imageFilter, type CanvasImageAdjustments } from '../../shared/canvas-images';

export interface ImageAsset { readonly id: string; readonly name: string; readonly data: string; readonly width: number; readonly height: number }
const cache = new Map<string, ImageAsset>();
let database: Promise<IDBDatabase> | null = null;
function openAssets(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('wholestack-canvas-images', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('images', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Image storage is unavailable on this Mac.'));
  });
  return database;
}
function decodeImage(data: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error('This image could not be opened.')); image.src = data; });
}
export async function readImageAsset(id: string): Promise<ImageAsset | null> {
  const cached = cache.get(id); if (cached) return cached;
  const db = await openAssets();
  return new Promise((resolve, reject) => {
    const request = db.transaction('images').objectStore('images').get(id);
    request.onsuccess = () => {
      const raw = request.result as ImageAsset | undefined;
      if (!raw || raw.id !== id || typeof raw.name !== 'string' || typeof raw.data !== 'string' || !/^data:image\/(png|jpeg|webp|gif);base64,/.test(raw.data) || !Number.isFinite(raw.width) || !Number.isFinite(raw.height) || raw.width <= 0 || raw.height <= 0) { resolve(null); return; }
      const value: ImageAsset = { id, name: raw.name, data: raw.data, width: raw.width, height: raw.height };
      cache.set(id, value); resolve(value);
    };
    request.onerror = () => reject(new Error('The photo could not be loaded.'));
  });
}
export function useImageAsset(id?: string): ImageAsset | null {
  const [asset, setAsset] = useState<ImageAsset | null>(() => id ? cache.get(id) ?? null : null);
  useEffect(() => {
    let live = true; setAsset(id ? cache.get(id) ?? null : null);
    if (id) void readImageAsset(id).then(value => { if (live) setAsset(value); }, () => { if (live) setAsset(null); });
    return () => { live = false; };
  }, [id]);
  return asset;
}
export async function importImageAsset(file: File): Promise<ImageAsset> {
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) || file.size > 20 * 1024 * 1024) throw new Error('Choose a PNG, JPEG, WebP or GIF smaller than 20 MB.');
  const source = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('This photo could not be read.')); reader.readAsDataURL(file); });
  const image = await decodeImage(source);
  const scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d'); if (!context) throw new Error('The photo editor could not start.');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const asset: ImageAsset = { id: crypto.randomUUID(), name: file.name.slice(0, 180), data: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height };
  const db = await openAssets();
  await new Promise<void>((resolve, reject) => { const transaction = db.transaction('images', 'readwrite'); transaction.objectStore('images').put(asset); transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(new Error('The photo could not be saved. Free some storage and try again.')); transaction.onabort = () => reject(new Error('Saving this photo was interrupted.')); });
  cache.set(asset.id, asset); return asset;
}
export async function photoImage(id: string): Promise<HTMLImageElement | null> {
  const asset = await readImageAsset(id); return asset ? decodeImage(asset.data) : null;
}
export async function exportPhoto(id: string, adjustments?: CanvasImageAdjustments): Promise<void> {
  const asset = await readImageAsset(id); if (!asset) throw new Error('The original photo is missing.');
  const image = await decodeImage(asset.data), canvas = document.createElement('canvas'); canvas.width = asset.width; canvas.height = asset.height;
  const context = canvas.getContext('2d'); if (!context) throw new Error('The photo could not be exported.');
  context.filter = imageFilter(adjustments); context.drawImage(image, 0, 0);
  const link = document.createElement('a'); link.download = asset.name.replace(/\.[^.]*$/, '') + '-edited.png'; link.href = canvas.toDataURL('image/png'); link.click();
}
