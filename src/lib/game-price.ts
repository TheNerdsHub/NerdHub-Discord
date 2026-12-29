interface Offer {
  store: string;
  price?: { finalFormatted?: string | null; final?: number; currency?: string | null; discountPercent?: number } | null;
  status: string;
  expiry?: string | null;
}

export interface GamePrice {
  bestOffer?: Offer | null;
  steamOffer?: Offer | null;
  priceOverview?: Offer['price'];
  priceObservation?: { status: string } | null;
  isFree?: boolean | null;
}

export function gamePrice(game: GamePrice, includeDiscount = false): string {
  const offer = game.bestOffer ?? game.steamOffer;
  // A selected offer owns the amount, expiry and discount together. A Steam
  // fallback from a different store or edition can describe another product.
  const price = offer ? offer.price : game.priceOverview;
  const formatted = price?.finalFormatted?.trim();
  const amount = !formatted && price?.final != null && price.currency
    ? `${(price.final / 100).toFixed(2)} ${price.currency}`
    : formatted;
  const status = offer?.status ?? game.priceObservation?.status;
  const end = offer?.expiry ? Date.parse(offer.expiry) : null;
  if (end != null && !Number.isFinite(end)) return 'Price unavailable';
  if (status === 'expired' || (end != null && end <= Date.now())) return 'Offer expired';
  switch (status) {
    case 'free':
      return 'Free';
    case 'unavailable':
      return 'Unavailable';
    case 'failed':
      return 'Price unavailable';
    case 'stale':
      return amount ? `${amount} (last known)` : 'Price unavailable';
    case 'priced': {
      if (!amount) return 'Price unavailable';
      const store = offer ? ` · ${offer.store}` : '';
      const expires = end ? ` · Ends <t:${Math.floor(end / 1000)}:R>` : '';
      const sale = includeDiscount && price?.discountPercent ? ` (${price.discountPercent}% off)` : '';
      return amount + store + expires + sale;
    }
    default:
      return !status && game.isFree ? 'Free' : amount ? `${amount} (unverified)` : 'N/A';
  }
}
