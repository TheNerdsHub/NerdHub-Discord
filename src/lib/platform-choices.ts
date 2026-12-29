import type { AutocompleteInteraction } from 'discord.js';
import { apiFetch } from './api.js';

interface Platform {
  name: string;
  order: number;
  hidden: boolean;
  retired: boolean;
  platform: boolean;
  system: boolean;
  source: boolean;
  store: boolean;
  systemLabel?: string | null;
  storeLabel?: string | null;
  aliases: string[];
  rules: { role: string; alias: string; platformId?: string | null }[];
}

function spelling(text: string): string {
  return text.replace(/[\s._-]/g, '').toLowerCase();
}

// Discord caches command definitions. Request suggestions at interaction time
// so an admin can change labels and aliases without registering commands again.
export async function platformChoices(interaction: AutocompleteInteraction): Promise<void> {
  const { name, value } = interaction.options.getFocused(true);
  const platform = name === 'platform';
  const search = spelling(value);
  const response = await apiFetch('/api/platforms', { signal: AbortSignal.timeout(2200) });
  if (!response.ok) return interaction.respond([]);
  const { entries } = (await response.json()) as { entries: Platform[] };
  const options = entries
    .filter((entry) => !entry.hidden && !entry.retired)
    .filter((entry) => entry.platform || (platform ? entry.system : entry.store || entry.source))
    .filter((entry) => {
      // A context-specific alias only applies when the edition's platform is known.
      const rules = entry.rules.filter(
        (rule) =>
          !rule.platformId && (platform ? rule.role === 'platform' || rule.role === 'system' : rule.role !== 'system'),
      );
      const label = platform ? entry.systemLabel : entry.storeLabel;
      return [entry.name, label, ...entry.aliases, ...rules.map((rule) => rule.alias)].some(
        (alias) => alias && spelling(alias).includes(search),
      );
    })
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
    .slice(0, 25)
    .map((entry) => ({ name: entry.name, value: entry.name }));
  return interaction.respond(options);
}
