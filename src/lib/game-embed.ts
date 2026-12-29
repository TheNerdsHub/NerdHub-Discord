import { EmbedBuilder, escapeMarkdown } from 'discord.js';
import { env } from '../config.js';
import { publicUrl } from './api.js';
import { gamePrice, type GamePrice } from './game-price.js';

interface ImageCredit {
  source: string;
  author?: string | null;
}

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
  matchedEditionId?: string | null;
  editions?: { id: string; name?: string | null }[] | null;
  name: string | null;
  headerImage?: string | null;
  portraitImage?: string | null;
  headerCredit?: ImageCredit | null;
  portraitCredit?: ImageCredit | null;
  shortDescription?: string | null;
  availability?: { platforms: string[]; stores: string[] } | null;
  listings?: { store: Storefront }[] | null;
  storefronts?: Storefront[] | null;
  usPrices?: { offers: { store: Storefront; expiry?: string | null }[] } | null;
  ownedBy?: { steamId?: string[] } | null;
  ownerCount?: number;
  platforms?: Record<string, boolean> | null;
  genres?: { description: string }[] | null;
  categories?: { description: string }[] | null;
  releaseDate?: { date?: string | null; comingSoon?: boolean } | null;
  metacritic?: { score?: number } | null;
  developers?: string[] | null;
  publishers?: string[] | null;
}

function shorten(value: string, limit: number): string {
  return value.length > limit ? value.slice(0, limit - 3) + '...' : value;
}

function ownerText(game: LookupGame, labels?: Record<string, string>): string {
  // Counts cover all editions and include named owners. Only display account
  // labels supplied by the lookup API, never manual names or account IDs.
  const names = [...new Set(game.ownedBy?.steamId)]
    .map((id) => {
      const label = labels?.[id]?.trim();
      return label ? escapeMarkdown(label) : 'Unknown User';
    })
    .sort((a, b) => a.localeCompare(b));
  if (game.ownerCount == null) return names.join(', ') || 'Unknown';
  if (!game.ownerCount) return 'No recorded owners';
  if (!names.length) return `${game.ownerCount} recorded ${game.ownerCount === 1 ? 'owner' : 'owners'}`;
  const others = game.ownerCount - names.length;
  if (others > 0) names.push(`${others} other ${others === 1 ? 'owner' : 'owners'}`);
  return names.join(', ');
}

export function gameEmbed(
  game: LookupGame,
  ownerLabels: Record<string, string> | undefined,
  mode: 'random' | 'lookup',
  platformLabels?: string[],
): EmbedBuilder {
  // Older platformLabels can include sibling editions. An explicit empty list
  // for this edition must stay empty even if another version supports a system.
  const platforms = game.availability?.platforms ?? platformLabels ?? Object.entries(game.platforms ?? {})
    .filter(([, supported]) => supported)
    .map(([key]) => key.charAt(0).toUpperCase() + key.slice(1));
  const genres = (game.genres ?? []).map((g) => g.description).join(', ');
  const edition = game.matchedEditionId && game.editions?.find((item) => item.id === game.matchedEditionId)?.name;
  const title = game.name ?? edition ?? 'Unknown game';
  const embed = new EmbedBuilder()
    .setTitle(shorten(`\u{1F3AE} ${title}`, 256))
    .setColor(0x0099ff)
    .setFooter({ text: 'Powered by NerdHub' })
    .setTimestamp()
    .addFields({ name: '\u{1F4B0} Price', value: shorten(gamePrice(game), 256), inline: true });
  // A non-Steam edition can be grouped under a Steam title. The root's
  // app ID must not direct members away from the edition in this embed.
  const storeId = game.matchedAppId ?? (game.matchedEditionId ? null : game.appid);
  if (storeId) embed.addFields({ name: '\u{1F522} App ID', value: String(storeId), inline: true });
  embed.addFields(
    { name: '\u{1F5A5}\uFE0F Platforms', value: shorten(platforms.map((name) => escapeMarkdown(name)).join(', ') || 'Unknown', 256), inline: true },
    { name: '\u{1F3AF} Genres', value: shorten(genres || 'Unknown', 512), inline: true },
  );
  if (edition && edition !== title) {
    embed.addFields({ name: 'Edition', value: shorten(escapeMarkdown(edition), 256), inline: true });
  }
  if (mode === 'lookup') {
    const categories = (game.categories ?? [])
      .slice(0, 5)
      .map((c) => c.description)
      .join(', ');
    const developers = (game.developers ?? []).join(', ');
    const publishers = (game.publishers ?? []).join(', ');
    const date = game.releaseDate?.date?.trim();
    let release = date ? shorten(date, 100) : 'Unknown';
    if (game.releaseDate?.comingSoon) {
      release = date && !/^coming soon$/i.test(date) ? `${shorten(date, 85)} (coming soon)` : 'Coming soon';
    }
    embed.addFields(
      { name: '\u{1F4C5} Release Date', value: release, inline: true },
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
  embed.addFields({ name: '\u{1F465} Owned By', value: shorten(ownerText(game, ownerLabels), 1024) });

  const key = storeId ?? game.matchedEditionId ?? game.id;
  const steam = storeId ? `https://store.steampowered.com/app/${storeId}` : undefined;
  const primary = key ? (publicUrl(`/games/${encodeURIComponent(key)}`) ?? steam) : steam;
  if (primary) embed.setURL(primary);

  for (const slot of ['header', 'portrait'] as const) {
    const image = artworkUrl(game, slot);
    if (!image) continue;
    embed.setImage(image);
    const credit = game[`${slot}Credit`];
    if (credit?.source === 'SteamGridDB' && credit.author) {
      // Embed footers are plain text. Credit only the image actually displayed.
      const author = credit.author.replace(/[\p{C}\s]+/gu, ' ').trim();
      if (author) {
        const name = Array.from(author).slice(0, 160).join('');
        embed.setFooter({ text: `Powered by NerdHub · Art by ${name} on SteamGridDB` });
      }
    }
    break;
  }

  const links = storefrontLinks(game);
  if (links) embed.addFields({ name: 'Storefronts', value: links });

  // Reserve space for every field before truncating the summary.
  const limit = Math.min(4096, 6000 - embed.length);
  if (limit > 0)
    embed.setDescription(game.shortDescription ? shorten(game.shortDescription, limit) : 'No description available.');
  return embed;
}

function artworkUrl(game: LookupGame, slot: 'header' | 'portrait'): string | undefined {
  const image = game[`${slot}Image`];
  if (!image || image.length > 2048 || /[\p{C}\\]/u.test(image)) return;
  if (image.startsWith('/')) {
    // Only the public cover route is shareable. Never expose preview tokens
    // or resolve catalog-supplied paths relative to the internal API.
    if (!/^\/api\/Games\/by-id\/[a-f0-9]{1,24}\/cover(?:\?|$)/i.test(image)) return;
    const path = publicUrl(image);
    const url = path && URL.parse(path);
    if (!url || url.hash || (url.searchParams.get('slot') ?? 'header') !== slot) return;
    for (const [key, value] of url.searchParams) {
      if (key === 'slot' && value === slot) continue;
      if (key !== 'v' || !/^[a-f0-9]{1,64}$/i.test(value)) return;
    }
    return url.href;
  }
  if (game[`${slot}Credit`]?.source === 'SteamGridDB' || !/^https?:\/\//i.test(image)) return;
  const url = URL.parse(image);
  if (!url || url.username || url.password || url.origin === new URL(env.API_URL_INTERNAL).origin) return;
  if (env.NERDHUB_PUBLIC_URL && url.origin === new URL(env.NERDHUB_PUBLIC_URL).origin) return;
  return url.href;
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
