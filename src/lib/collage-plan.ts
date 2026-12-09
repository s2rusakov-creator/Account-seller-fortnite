import { englishRarityLabel, englishTypeLabel } from '@/lib/fortnite/english';
import { compareItems, compareTypes } from '@/lib/fortnite/rarity';
import type { OwnedItem } from '@/lib/fortnite/types';

/**
 * How a locker is split into collages.
 *
 * One collage per whatever filter happens to be active is the wrong unit of
 * work: a seller who wants a picture of the skins and a picture of the emotes
 * has to filter, render, save, filter again, render again — and a marketplace
 * that keeps only the last upload silently drops the first set. Buyers read a
 * listing by category, so that is how the pictures are grouped, and all of
 * them are rendered in one go.
 */

export type GroupMode = 'single' | 'type' | 'rarity';

export interface CollageOptions {
  mode: GroupMode;
  selectedTypes: string[] | null;
  hideName: boolean;
}

export const DEFAULT_COLLAGE_OPTIONS: CollageOptions = {
  mode: 'single',
  selectedTypes: null,
  hideName: true,
};

export interface CollageGroup {
  key: string;
  /** Printed on the collage header and used to name the file. */
  label: string;
  items: OwnedItem[];
}

export const GROUP_LABELS: Record<GroupMode, string> = {
  single: 'Одним коллажем',
  type: 'Отдельно по типам',
  rarity: 'Отдельно по редкости',
};

export function planCollages(
  items: OwnedItem[],
  mode: GroupMode,
  filterLabel: string,
): CollageGroup[] {
  if (!items.length) return [];
  if (mode === 'single') {
    return [{ key: 'all', label: filterLabel, items }];
  }

  const buckets = new Map<string, OwnedItem[]>();
  for (const item of items) {
    const key = mode === 'type' ? item.type : item.rarity;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(item);
    else buckets.set(key, [item]);
  }

  const groups: CollageGroup[] = [...buckets.entries()].map(([key, bucket]) => ({
    key,
    label: mode === 'type' ? englishTypeLabel(key) : englishRarityLabel(key),
    // Each group is sorted on its own: a page of emotes ordered by the whole
    // locker's ranking would open on whatever emote happened to be rarest.
    items: [...bucket].sort(compareItems),
  }));

  if (mode === 'type') return groups.sort((a, b) => compareTypes(a.key, b.key));
  return groups.sort((a, b) => b.items.length - a.items.length);
}
