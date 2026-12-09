export interface GamePrice {
  priceOverview?: { finalFormatted?: string | null } | null;
  priceObservation?: { status: string } | null;
  isFree?: boolean | null;
}

export function gamePrice(game: GamePrice): string {
  switch (game.priceObservation?.status) {
    case 'free': return 'Free';
    case 'unavailable': return 'Unavailable';
    case 'failed': return 'Price unavailable';
    case 'stale': return game.priceOverview?.finalFormatted
      ? `${game.priceOverview.finalFormatted} (last known)` : 'Price unavailable';
    case 'priced': return game.priceOverview?.finalFormatted || 'Price unavailable';
    default: return game.isFree ? 'Free' :
      game.priceOverview?.finalFormatted ? `${game.priceOverview.finalFormatted} (unverified)` : 'N/A';
  }
}
