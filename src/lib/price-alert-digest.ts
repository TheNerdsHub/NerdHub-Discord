import { escapeMarkdown } from 'discord.js';
import { z } from 'zod';
import { publicUrl } from './api.js';

export const lease = z.object({ token: z.string().regex(/^[0-9a-f]{32}$/i) });

const alert = z.object({
  appId: z.int().positive(),
  name: z.string().trim().min(1).max(4096),
  store: z.string().trim().min(1).max(4096),
  amount: z.int().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  country: z.string().regex(/^[a-z]{2}$/),
  expiry: z.iso.datetime({ offset: true }).nullish(),
});

export const priceAlertClaim = lease.extend({
  nonce: z.string().regex(/^[0-9a-f]{24}$/i),
  discordId: z
    .string()
    .regex(/^[1-9]\d{0,19}$/)
    .refine((id) => id.length < 20 || id <= '18446744073709551615'),
  alerts: z.array(alert).min(1).max(50),
});

// Catalog text can be supplied by members or stores. Disallow mention, URL
// and control syntax before adding the bot's own Markdown and relative times.
function label(value: string, limit: number, fallback: string): string {
  const plain = value
    .normalize('NFKC')
    .replace(/(?:https?:\/\/|www\.|discord\.gg\/)\S*/giu, ' ')
    .replace(/[.。｡]/gu, '·')
    .replace(/[^\p{L}\p{M}\p{N} '&’!?+(),·:–—-]+/gu, ' ')
    .replace(/ +/g, ' ')
    .trim();
  if (!plain) return fallback;
  const chars = Array.from(plain);
  return escapeMarkdown(chars.length <= limit ? plain : chars.slice(0, limit - 1).join('') + '…');
}

function line(item: z.infer<typeof alert>): string {
  const title = label(item.name, 72, `Steam app ${item.appId}`);
  const store = label(item.store, 32, 'Store unavailable');
  // NerdHub uses hundredths for every currency, including JPY.
  const price = item.amount === 0 ? 'Free' : `${(item.amount / 100).toFixed(2)} ${item.currency}`;
  const expiry = item.expiry ? ` · Ends <t:${Math.floor(Date.parse(item.expiry) / 1000)}:R>` : '';
  return `• **${title}** — ${price} · ${store} (${item.country.toUpperCase()})${expiry}`;
}

export function priceAlertDigest(alerts: z.infer<typeof alert>[]): string {
  const path = publicUrl('/wishlists?view=alerts');
  const url = path && new URL(path).href;
  const link = url && url.length <= 400 ? `[Price Alerts](<${url}>)` : 'Price Alerts';
  const footer = `Turn off Discord DMs in Wishlists → ${link}.`;
  const headline = `**NerdHub · ${alerts.length} price ${alerts.length === 1 ? 'target' : 'targets'} met**`;
  const lines: string[] = [];
  let available = 2000 - headline.length - footer.length - 48;
  for (const item of alerts.slice(0, 8)) {
    const row = line(item);
    if (row.length + 1 > available) break;
    lines.push(row);
    available -= row.length + 1;
  }
  const more = alerts.length - lines.length;
  if (more) lines.push(`… and ${more} more in Wishlists.`);
  return [headline, ...lines, '', footer].join('\n');
}
