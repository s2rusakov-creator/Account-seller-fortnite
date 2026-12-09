import { RARITIES } from './rarity';

const TYPE_LABELS: Record<string, string> = {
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

const RARITY_LABELS: Record<string, string> = {
  mythic: 'Mythic',
  legendary: 'Legendary',
  epic: 'Epic',
  rare: 'Rare',
  uncommon: 'Uncommon',
  common: 'Common',
};

export function englishTypeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
}

export function englishRarityLabel(rarity: string): string {
  return RARITY_LABELS[rarity] ?? RARITIES[rarity]?.label ?? 'Other';
}

export function englishSeasonLabel(season: string): string {
  return season.replace(/^Глава (.+), сезон (.+)$/, 'Chapter $1, Season $2');
}

export function englishAccountName(name: string, manual?: boolean): string {
  return manual && name === 'Аккаунт Fortnite' ? 'Fortnite Account' : name;
}
