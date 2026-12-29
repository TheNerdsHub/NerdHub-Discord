import { EmbedBuilder, escapeMarkdown } from 'discord.js';
import { publicUrl } from './api.js';
import { gamePrice, type GamePrice } from './game-price.js';

interface Storefront {
  storeId?: string | null;
  name: string;
  url?: string | null;
  priority: number;
}

export interface LookupGame extends GamePrice {
  id?: string;
  appid: number | null;
  matchedAppId?: number | null;
  name: string;
  headerImage?: string | null;
  shortDescription?: string | null;
  listings?: { store: Storefront }[] | null;
  storefronts?: Storefront[] | null;
  usPrices?: { offers: { store: Storefront; expiry?: string | null }[] } | null;
  ownedBy?: { steamId?: string[] } | null;
  platforms?: Record<string, boolean> | null;
  genres?: { description: string }[] | null;
  categories?: { description: string }[] | null;
  releaseDate?: { date?: string } | null;
  metacritic?: { score?: number } | null;
  developers?: string[] | null;
  publishers?: string[] | null;
}

function shorten(value: string, limit: number): string {
  return value.length > limit ? value.slice(0, limit - 3) + '...' : value;
}

export function gameEmbed(
  game: LookupGame,
  ownerLabels: Record<string, string> | undefined,
  mode: 'random' | 'lookup',
  platformLabels?: string[],
): EmbedBuilder {
  const platforms = platformLabels ?? Object.entries(game.platforms ?? {})
    .filter(([, supported]) => supported)
    .map(([key]) => key.charAt(0).toUpperCase() + key.slice(1));
  const genres = (game.genres ?? []).map((g) => g.description).join(', ');
  const owners = (game.ownedBy?.steamId ?? [])
    .map((id) => ownerLabels?.[id] ?? 'Unknown User')
    .sort((a, b) => a.localeCompare(b))
    .join(', ');
  const embed = new EmbedBuilder()
    .setTitle(shorten(`\u{1F3AE} ${game.name}`, 256))
    .setColor(0x0099ff)
    .setFooter({ text: 'Powered by NerdHub' })
    .setTimestamp()
    .addFields({ name: '\u{1F4B0} Price', value: shorten(gamePrice(game), 256), inline: true });
  const storeId = game.matchedAppId ?? game.appid;
  if (storeId) embed.addFields({ name: '\u{1F522} App ID', value: String(storeId), inline: true });
  embed.addFields(
    { name: '\u{1F5A5}\uFE0F Platforms', value: shorten(platforms.map((name) => escapeMarkdown(name)).join(', ') || 'Unknown', 256), inline: true },
    { name: '\u{1F3AF} Genres', value: shorten(genres || 'Unknown', 512), inline: true },
  );
  if (mode === 'lookup') {
    const categories = (game.categories ?? [])
      .slice(0, 5)
      .map((c) => c.description)
      .join(', ');
    const developers = (game.developers ?? []).join(', ');
    const publishers = (game.publishers ?? []).join(', ');
    const date = game.releaseDate?.date;
    embed.addFields(
      { name: '\u{1F4C5} Release Date', value: date ? shorten(date, 100) : 'Unknown', inline: true },
      {
        name: '\u2B50 Metacritic',
        value: game.metacritic?.score ? `${game.metacritic.score}/100` : 'N/A',
        inline: true,
      },
      { name: '\u{1F3D7}\uFE0F Developer', value: shorten(developers || 'Unknown', 50), inline: true },
      { name: '\u{1F4E2} Publisher', value: shorten(publishers || 'Unknown', 50), inline: true },
      { name: '\u{1F4C2} Categories', value: shorten(categories || 'None', 50), inline: true },
    );
  }
  embed.addFields({ name: '\u{1F465} Owned By', value: shorten(owners || 'Unknown', 1024) });

  const key = storeId ?? game.id;
  const steam = storeId ? `https://store.steampowered.com/app/${storeId}` : undefined;
  const primary = key ? (publicUrl(`/games/${encodeURIComponent(key)}`) ?? steam) : steam;
  if (primary) embed.setURL(primary);

  const image = game.headerImage;
  if (image?.startsWith('/')) {
    const cover = publicUrl(image);
    if (cover) embed.setImage(cover);
  } else if (image && /^https?:\/\//i.test(image)) embed.setImage(image);

  const links = storefrontLinks(game);
  if (links) embed.addFields({ name: 'Storefronts', value: links });

  // Reserve space for every field before truncating the summary.
  const limit = Math.min(4096, 6000 - embed.length);
  if (limit > 0)
    embed.setDescription(game.shortDescription ? shorten(game.shortDescription, limit) : 'No description available.');
  return embed;
}

function storefrontLinks(game: LookupGame): string {
  const offers = (game.usPrices?.offers ?? [])
    .filter(({ expiry }) => !expiry || Date.parse(expiry) > Date.now())
    .map(({ store }) => store);
  const stores = game.listings?.map(({ store }) => store)
    ?? [...(game.storefronts ?? []), ...offers].sort((a, b) => a.priority - b.priority);

  const seen = new Set<string>();
  let links = '';
  for (const store of stores) {
    const name = store.name.trim();
    const url = store.url && URL.parse(store.url);
    const key = store.storeId ? 'id:' + store.storeId : 'label:' + name.toLowerCase();
    if (!name || !url || url.protocol !== 'https:' || url.username || url.password || seen.has(key))
      continue;
    const link = `[${escapeMarkdown(name)}](<${url.href}>)`;
    const next = links ? `${links} · ${link}` : link;
    if (next.length > 1024) continue;
    links = next;
    seen.add(key);
  }
  return links;
}
