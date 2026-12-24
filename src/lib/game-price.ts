interface Offer {
  store: string;
  price?: { finalFormatted?: string | null; final?: number; currency?: string | null; discountPercent?: number } | null;
  status: string;
  expiry?: string | null;
}

export interface GamePrice {
  bestOffer?: Offer | null;
  steamOffer?: Offer | null;
  priceOverview?: { finalFormatted?: string | null } | null;
  priceObservation?: { status: string } | null;
  isFree?: boolean | null;
}

export function gamePrice(game: GamePrice): string {
  const offer = game.bestOffer ?? game.steamOffer;
  if (offer?.status === 'free') return 'Free';
  const price = offer?.price;
  if (offer?.status === 'priced' && price) {
    const label =
      price.finalFormatted?.trim() ??
      (price.final != null && price.currency ? `${(price.final / 100).toFixed(2)} ${price.currency}` : null);
    if (label) {
      const end = offer.expiry && Date.parse(offer.expiry);
      return `${label} · ${offer.store}${end ? ` · Ends <t:${Math.floor(end / 1000)}:R>` : ''}`;
    }
  }
  const amount = offer ? price?.finalFormatted : game.priceOverview?.finalFormatted;
  switch (offer?.status ?? game.priceObservation?.status) {
    case 'free':
      return 'Free';
    case 'unavailable':
      return 'Unavailable';
    case 'failed':
      return 'Price unavailable';
    case 'stale':
      return amount ? `${amount} (last known)` : 'Price unavailable';
    case 'priced':
      return amount?.length ? amount : 'Price unavailable';
    default:
      return game.isFree ? 'Free' : amount ? `${amount} (unverified)` : 'N/A';
  }
}
