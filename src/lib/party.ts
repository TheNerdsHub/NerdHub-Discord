import { escapeMarkdown, userMention } from 'discord.js';
import { gamePrice, type GamePrice } from './game-price.js';
import { shufflePlayers } from './voice-split.js';

export interface UserMapping {
  steamId: string;
  discordId?: string | null;
  username: string;
  nickname?: string | null;
}

export interface SharedResponse {
  games: SharedGame[];
  users: UserMapping[];
  unresolved: string[];
  partySize: number;
  targetSize?: number;
  total: number;
}

export interface SharedGame extends GamePrice {
  name: string | null;
  metacritic?: { score?: number } | null;
  priceOverview?: (NonNullable<GamePrice['priceOverview']> & { discountPercent?: number }) | null;
  partyPlay?: {
    minPlayers: number | null;
    maxPlayers: number | null;
    mod?: { maxPlayers: number; allPlayers: boolean };
  };
  mode?: {
    unverified?: boolean;
    minPlayers: number | null;
    maxPlayers: number | null;
    connection: string;
    edition?: string | null;
    stores: string[];
    freeVersion?: { store: string; withAds: boolean; adFreePrice?: string | null } | null;
    mod?: {
      maxPlayers: number;
      allPlayers: boolean;
      name?: string | null;
      version?: string | null;
      setupUrl?: string | null;
    } | null;
  };
  compatibilityUnknown?: boolean;
  freeToClaim?: boolean;
  hostSteamId?: string | null;
  ownerSteamIds?: string[];
  buyersNeeded?: number;
  missingSteamIds?: string[];
}

export function pickGameGroup(game: SharedGame, participants: string[], size: number, users: UserMapping[]) {
  const players = [...participants];
  shufflePlayers(players);
  if (game.freeToClaim) return { players: players.slice(0, size) };

  const host = users.find((user) => user.steamId === game.hostSteamId)?.discordId;
  if (game.hostSteamId) {
    if (!host || !players.includes(host)) return null;
    return {
      players: [host, ...players.filter((id) => id !== host).slice(0, size - 1)],
      note: `Host: ${userMention(host)}`,
    };
  }

  const owners = new Set(game.ownerSteamIds);
  const accounts = new Map(users.map(({ discordId, steamId }) => [discordId, steamId]));
  const group = players.filter((id) => owners.has(accounts.get(id) ?? '')).slice(0, size);
  const missing = size - group.length;
  if (missing > (game.buyersNeeded ?? 0)) return null;
  const buyers = players.filter((id) => accounts.has(id) && !group.includes(id)).slice(0, missing);
  if (buyers.length < missing) return null;
  return {
    players: [...group, ...buyers],
    note: buyers.length ? `Needs a copy: ${buyers.map(userMention).join(', ')}` : undefined,
  };
}

// Older APIs can only express a mod that extends the native range.
function selectedMod(game: SharedGame, target: number) {
  if (game.mode) return game.mode.mod;
  return game.partyPlay?.maxPlayers != null && target > game.partyPlay.maxPlayers ? game.partyPlay.mod : undefined;
}

export function modeNote(game: SharedGame, target: number): string {
  const mod = selectedMod(game, target);
  const spec = game.mode?.mod;
  const notes: string[] = [];
  if (game.mode?.unverified) notes.push('Check multiplayer and group size');
  if (mod) {
    notes.push(`Mod required for ${mod.allPlayers ? 'all players' : 'the host'}`);
    if (spec?.name) notes.push(escapeMarkdown([spec.name, spec.version].filter(Boolean).join(' ')));
    const url = spec?.setupUrl && URL.parse(spec.setupUrl);
    if (url && url.protocol === 'https:' && !url.username && !url.password) notes.push(`[Setup](<${url.href}>)`);
  }
  if (game.mode?.edition) notes.push(escapeMarkdown(game.mode.edition.slice(0, 140)));
  if (game.mode?.connection === 'remote') notes.push('Remote play');
  const version = game.mode?.freeVersion;
  if (version) {
    notes.push(`${version.withAds ? 'Free with ads' : 'Free'} on ${escapeMarkdown(version.store)}`);
    if (version.adFreePrice) notes.push(`Ad-free option ${escapeMarkdown(version.adFreePrice)}`);
  }
  if (game.mode?.stores.length && (!version || game.mode.stores.length > 1)) {
    notes.push(escapeMarkdown(game.mode.stores.join(' / ').slice(0, 120)));
  }
  if (game.compatibilityUnknown) notes.push('Cross-play unverified');
  return notes.join(' · ');
}

export function sharedGameRow(
  game: SharedGame,
  number: number,
  targetSize: number,
  subgroup: boolean,
  userLabels: Map<string, string>,
): string {
  const metacritic = game.metacritic?.score ? ` (${game.metacritic.score}/100)` : '';
  const profile = game.partyPlay;
  const mod = selectedMod(game, targetSize);
  let playerRange = '';
  if (game.mode && !game.mode.unverified) {
    const { minPlayers, maxPlayers } = game.mode;
    playerRange = ` · ${minPlayers === maxPlayers ? maxPlayers : `${minPlayers}–${maxPlayers}`} players`;
  } else if (!game.mode && profile) {
    const range = mod
      ? `up to ${mod.maxPlayers}`
      : profile.minPlayers === profile.maxPlayers
        ? profile.maxPlayers
        : `${profile.minPlayers}–${profile.maxPlayers}`;
    playerRange = ` · ${range} players`;
  }
  const note = modeNote(game, targetSize);
  const modNote = note ? ' · ' + note : '';
  const host = game.hostSteamId ? (userLabels.get(game.hostSteamId) ?? game.hostSteamId) : null;
  const buyers = game.missingSteamIds?.map((id) => userLabels.get(id) ?? id) ?? [];
  const discount = game.bestOffer?.price?.discountPercent ?? game.priceOverview?.discountPercent;
  const sale = discount ? ` (${discount}% off)` : '';
  const price = game.mode?.unverified
    ? 'Shared ownership'
    : game.freeToClaim && !game.mode?.freeVersion
      ? 'Free to claim'
      : game.mode && !game.buyersNeeded
        ? 'No purchase needed'
        : gamePrice(game);
  let copies = '';
  if (!game.freeToClaim && host) copies = ` · One copy is enough. Host: ${host}`;
  else if (!game.freeToClaim && buyers.length) copies = `${sale} · Needs a copy: ${buyers.join(', ')}`;
  else if (!game.freeToClaim && subgroup) {
    const owners = game.ownerSteamIds?.map((id) => userLabels.get(id) ?? id) ?? [];
    const count = game.buyersNeeded ?? 0;
    const purchases = count > 0 ? ` · ${count} ${count === 1 ? 'copy' : 'copies'} needed` : '';
    copies = `${count > 0 ? sale : ''} · Owners: ${owners.join(', ').slice(0, 250)}${purchases}`;
  }
  return `\n${number}. **${(game.name ?? 'Unknown game').slice(0, 100)}**${metacritic} - ${price}${copies}${playerRange}${modNote}`;
}
