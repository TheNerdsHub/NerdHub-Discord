import { RESTJSONErrorCodes, type Client } from 'discord.js';
import { env } from '../config.js';
import { apiFetch } from '../lib/api.js';
import { lease, priceAlertClaim, priceAlertDigest } from '../lib/price-alert-digest.js';
import { logger } from '../utils/logger.js';

const endpoint = '/api/wishlist-deals/alerts/discord';
type Outcome = 'sent' | 'blocked' | 'retry';

function cannotMessage(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  return (
    error.code === RESTJSONErrorCodes.UnknownUser ||
    error.code === RESTJSONErrorCodes.CannotSendMessagesToThisUser ||
    error.code === RESTJSONErrorCodes.CannotSendMessagesToThisUserDueToHavingNoMutualGuilds
  );
}

async function complete(token: string, outcome: Outcome): Promise<boolean> {
  const response = await apiFetch(endpoint + '/complete', {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, outcome }),
  });
  if (response.status === 409) return false;
  if (response.status !== 204) throw new Error('Price alert completion failed');
  return true;
}

export async function deliverPriceAlerts(client: Client): Promise<void> {
  if (!env.NERDHUB_API_TOKEN?.trim()) return;
  try {
    // Every individual claim rechecks consent, account links, quiet hours
    // and price eligibility at the API. Never queue or prefetch recipients.
    for (let count = 0; count < 5 && client.isReady(); count++) {
      const response = await apiFetch(endpoint + '/claim', { method: 'POST', redirect: 'error' });
      if (response.status === 204) return;
      if (response.status !== 200) throw new Error('Price alert claim failed');
      const payload: unknown = await response.json();
      const claim = priceAlertClaim.safeParse(payload);
      if (!claim.success) {
        const validLease = lease.safeParse(payload);
        if (validLease.success) await complete(validLease.data.token, 'retry');
        return;
      }
      const { token, nonce, discordId, alerts } = claim.data;
      const current = alerts.filter((item) => !item.expiry || Date.parse(item.expiry) > Date.now());
      let outcome: Outcome = 'retry';
      if (client.isReady() && current.length) {
        try {
          await client.users.send(discordId, {
            content: priceAlertDigest(current),
            nonce,
            enforceNonce: true,
            allowedMentions: { parse: [] },
          });
          outcome = 'sent';
        } catch (error) {
          if (cannotMessage(error)) outcome = 'blocked';
        }
      }
      if (!(await complete(token, outcome)) || outcome !== 'sent') return;
    }
  } catch {
    // Discord and HTTP errors can contain private text, IDs and credentials.
    // The API controls retry timing, including recovery of abandoned leases.
    logger.warn('Could not finish the NerdHub price alert check');
  }
}

export function startPriceAlerts(client: Client): (() => void) | undefined {
  if (!env.NERDHUB_API_TOKEN?.trim()) return undefined;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void deliverPriceAlerts(client).finally(() => {
      busy = false;
    });
  }, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
