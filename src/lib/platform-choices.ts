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
  availabilityGroup?: string | null;
  cardLabel?: string | null;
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
  const options = new Map<string, string>();
  function suggest(label: string) {
    const key = label.toLowerCase();
    if (!options.has(key)) options.set(key, label);
  }
  for (const entry of entries.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))) {
    if (entry.hidden || entry.retired) continue;
    // A store can provide evidence for a family such as Nintendo without
    // identifying the console generation. Submit the group itself in that case.
    if (platform && (entry.platform || entry.system || entry.store)) {
      const family = entry.availabilityGroup ?? (entry.platform || entry.system ? entry.cardLabel : null);
      if (family && spelling(family).includes(search)) suggest(family);
    }
    if (!entry.platform && !(platform ? entry.system : entry.store || entry.source)) continue;
    // A context-specific alias only applies when the edition's platform is known.
    const rules = entry.rules.filter(
      (rule) =>
        !rule.platformId && (platform ? rule.role === 'platform' || rule.role === 'system' : rule.role !== 'system'),
    );
    const label = platform ? entry.systemLabel : entry.storeLabel;
    const aliases = [entry.name, label, ...entry.aliases, ...rules.map((rule) => rule.alias)];
    if (aliases.some((alias) => alias && spelling(alias).includes(search))) suggest(entry.name);
  }
  return interaction.respond([...options.values()].slice(0, 25).map((label) => ({ name: label, value: label })));
}
