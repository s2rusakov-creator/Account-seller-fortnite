import { notableName } from '@/lib/fortnite/notable';
import { RARITIES, rarityStyle, typeLabel } from '@/lib/fortnite/rarity';
import type { LockerResult, OwnedItem } from '@/lib/fortnite/types';

const LISTING_TYPE_LABELS: Record<string, string> = {
  outfit: 'Skins',
  backpack: 'Back Blings',
  pickaxe: 'Pickaxes',
  glider: 'Gliders',
  emote: 'Emotes',
  wrap: 'Wraps',
  contrail: 'Contrails',
  loadingscreen: 'Loading Screens',
  music: 'Lobby Tracks',
  spray: 'Sprays',
  emoji: 'Emoticons',
  banner: 'Banners',
  pet: 'Pets',
  petcarrier: 'Pet Carriers',
  toy: 'Toys',
  shoe: 'Kicks',
  sidekick: 'Sidekicks',
  aura: 'Auras',
  bundle: 'Bundles',
  jamtrack: 'Jam Tracks',
  legotrack: 'LEGO Tracks',
  buildinginstruction: 'LEGO Builds',
  buildingprop: 'LEGO Decor',
  unknown: 'Other Cosmetics',
};

const LISTING_RARITY_LABELS: Record<string, string> = {
  mythic: 'Mythic',
  legendary: 'Legendary',
  epic: 'Epic',
  rare: 'Rare',
  uncommon: 'Uncommon',
  common: 'Common',
};

export function headlineItems(items: OwnedItem[]): string[] {
  const found: string[] = [];
  for (const item of items) {
    const name = notableName(item.id);
    if (name) found.push(name);
  }
  return found;
}

export interface Breakdown {
  byType: { key: string; label: string; count: number }[];
  byRarity: { key: string; label: string; count: number }[];
  /** Items introduced in Chapter 1, seasons 1–4 — what a listing calls OG. */
  ogCount: number;
}

const OG_MAX_SEASON = 4;

export function breakdown(items: OwnedItem[]): Breakdown {
  const types = new Map<string, number>();
  const rarities = new Map<string, number>();
  let ogCount = 0;

  for (const item of items) {
    types.set(item.type, (types.get(item.type) ?? 0) + 1);
    rarities.set(item.rarity, (rarities.get(item.rarity) ?? 0) + 1);
    if (item.season && item.season <= OG_MAX_SEASON) ogCount += 1;
  }

  return {
    byType: [...types.entries()]
      .map(([key, count]) => ({ key, label: typeLabel(key), count }))
      .sort((a, b) => b.count - a.count),
    byRarity: [...rarities.entries()]
      .map(([key, count]) => ({ key, label: rarityStyle(key).label, count }))
      .sort((a, b) => rarityStyle(b.key).weight - rarityStyle(a.key).weight),
    ogCount,
  };
}

/** A marketplace title: short, and front-loaded with what sells. */
export function buildTitle(locker: LockerResult, items: OwnedItem[]): string {
  const outfits = items.filter((item) => item.type === 'outfit').length;
  const parts = [`Fortnite Account | ${outfits} ${outfits === 1 ? 'Skin' : 'Skins'}`];

  const headline = headlineItems(items);
  if (headline.length) parts.push(headline.slice(0, 3).join(', '));

  const { ogCount } = breakdown(items);
  if (ogCount > 0) parts.push(`${ogCount} OG`);

  if (locker.stats.vbucks) parts.push(`${locker.stats.vbucks.toLocaleString('en-US')} V-Bucks`);

  return parts.join(' | ');
}

/** The description body, generated but meant to be edited before publishing. */
export function buildDescription(locker: LockerResult, items: OwnedItem[]): string {
  const { byType, byRarity, ogCount } = breakdown(items);
  const lines: string[] = [];

  lines.push(`Fortnite account with ${items.length} locker ${items.length === 1 ? 'item' : 'items'}.`);
  lines.push('');

  const headline = headlineItems(items);
  if (headline.length) {
    lines.push('Featured cosmetics:');
    for (const name of headline) lines.push(`  • ${name}`);
    lines.push('');
  }

  lines.push('Locker by type:');
  for (const { key, count } of byType.slice(0, 12)) {
    lines.push(`  • ${LISTING_TYPE_LABELS[key] ?? key}: ${count}`);
  }
  lines.push('');

  lines.push('Locker by rarity:');
  for (const { key, count } of byRarity) {
    const rarity = LISTING_RARITY_LABELS[key] ?? RARITIES[key]?.label ?? 'Other';
    lines.push(`  • ${rarity}: ${count}`);
  }
  lines.push('');

  const stats = locker.stats;
  const statLines: string[] = [];
  if (ogCount) statLines.push(`Items from Chapter 1, Seasons 1–4: ${ogCount}`);
  if (stats.accountLevel) statLines.push(`Account level: ${stats.accountLevel}`);
  if (stats.seasonLevel) statLines.push(`Battle Pass level: ${stats.seasonLevel}`);
  if (stats.pastSeasons.length) statLines.push(`Seasons played: ${stats.pastSeasons.length}`);
  if (stats.lifetimeWins !== undefined) statLines.push(`Lifetime wins: ${stats.lifetimeWins}`);
  if (stats.vbucks !== undefined) statLines.push(`V-Bucks: ${stats.vbucks.toLocaleString('en-US')}`);
  if (statLines.length) {
    lines.push('Account stats:');
    for (const line of statLines) lines.push(`  • ${line}`);
    lines.push('');
  }

  const account = locker.account;
  if (account) {
    const lines2: string[] = [];
    if (account.platforms.length) {
      lines2.push(`Linked platforms: ${account.platforms.join(', ')}`);
    } else {
      lines2.push('No linked consoles');
    }
    if (account.emailVerified !== undefined) {
      lines2.push(account.emailVerified ? 'Email verified' : 'Email unverified');
    }
    if (account.canChangeName !== undefined) {
      lines2.push(account.canChangeName ? 'Display name can be changed' : 'Display name change currently unavailable');
    }
    // 2FA is stated only when it is on: it is a thing the buyer must be helped
    // through, and "2FA выключена" in a listing reads as a security boast the
    // seller did not intend to make.
    if (account.tfaEnabled) lines2.push('Two-factor authentication is enabled');
    lines.push('Account details:');
    for (const line of lines2) lines.push(`  • ${line}`);
    lines.push('');
  }

  const oldest = items
    .filter((item) => item.season)
    .sort((a, b) => (a.season ?? 0) - (b.season ?? 0))[0];
  if (oldest) {
    const season = oldest.seasonName?.replace(/^Глава (.+), сезон (.+)$/, 'Chapter $1, Season $2');
    lines.push(`Earliest cosmetic: ${oldest.name}${season ? ` (${season})` : ''}.`);
    lines.push('');
  }

  lines.push('See the listing images for a preview of the locker.');

  return lines.join('\n');
}
