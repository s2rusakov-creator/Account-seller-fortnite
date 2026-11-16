import type { CollagePage } from './collage';
import type { EldoradoImage, UploadResult } from './marketplaces/types';

/** A failed image destination blocks only its own offer, never the other seller. */
export async function prepareMarketplaceImages(
  marketplaces: string[],
  pages: CollagePage[],
  accountId: string,
  progress: (label: string, share: number) => void,
) {
  const imageUrls: string[] = [];
  const eldoradoImages: EldoradoImage[] = [];
  const ready: string[] = [];
  const failures: UploadResult[] = [];
  const total = Math.max(1, marketplaces.length * pages.length);
  let completed = 0;
  for (const marketplace of marketplaces) {
    const label = marketplace === 'eldorado' ? 'Eldorado' : 'GameBoost';
    const urls: string[] = [];
    const images: EldoradoImage[] = [];
    try {
      for (const [index, page] of pages.entries()) {
        progress(`${label}: загружаем страницу ${index + 1} из ${pages.length}…`, completed / total);
        const response = await fetch('/api/collage-image', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            marketplace, accountId, filename: page.filename,
            contentType: page.contentType, base64: page.dataUrl.split(',')[1] ?? '',
          }),
        });
        const body = await response.json() as { url?: string; eldoradoImage?: EldoradoImage; error?: string };
        if (!response.ok) throw new Error(body.error ?? 'Не удалось загрузить страницу коллажа.');
        if (marketplace === 'eldorado') {
          if (!body.eldoradoImage) throw new Error('Eldorado не вернул загруженную картинку.');
          images.push(body.eldoradoImage);
        } else {
          if (!body.url) throw new Error('Хранилище не вернуло ссылку на картинку.');
          urls.push(body.url);
        }
        completed++;
      }
      ready.push(marketplace);
      imageUrls.push(...urls);
      eldoradoImages.push(...images);
    } catch (error) {
      completed += pages.length - urls.length - images.length;
      failures.push({
        marketplace, label, ok: false, dryRun: false,
        error: `Оффер не создавался: ${error instanceof Error ? error.message : 'Ошибка загрузки картинок.'}`,
      });
    }
  }
  return { imageUrls, eldoradoImages, ready, failures };
}
