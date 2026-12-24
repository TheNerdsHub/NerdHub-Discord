import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, escapeMarkdown, InteractionContextType,
  MessageFlags, PermissionFlagsBits, SlashCommandBuilder,
} from 'discord.js';
import type { AutocompleteInteraction, ChatInputCommandInteraction } from 'discord.js';
import { apiFetch, publicUrl } from '../../lib/api.js';
import { logger } from '../../utils/logger.js';
import type { Command } from '../../types.js';

interface Summary {
  id: string;
  name: string;
  champion: string | null;
  template: boolean;
}

interface Match {
  number: number;
  round: number;
  first: string | null;
  second: string | null;
  winner: string | null;
  firstFrom: number | null;
  secondFrom: number | null;
}

interface Bracket {
  name: string;
  rounds: string[];
  revision: number;
  matches: Match[];
  pickDeadline?: string | null;
  picksLocked?: boolean;
}

function canUse(interaction: AutocompleteInteraction | ChatInputCommandInteraction) {
  return interaction.options.getSubcommand() === 'status' ||
    interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
}

function ready(match: Match) {
  return match.first && match.second && !match.winner;
}

async function listBrackets(guildId: string, signal?: AbortSignal) {
  const response = await apiFetch(`/api/brackets?guildId=${guildId}`, signal ? { signal } : {});
  if (!response.ok) throw new Error(`Bracket list failed (${response.status})`);
  const brackets = await response.json() as Summary[];
  return brackets.filter(b => !b.template);
}

async function getBracket(id: string, guildId: string, signal?: AbortSignal): Promise<Bracket | null> {
  if (!/^[a-f0-9]{24}$/.test(id)) return null;
  const response = await apiFetch(`/api/brackets/${id}?guildId=${guildId}`, signal ? { signal } : {});
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Bracket lookup failed (${response.status})`);
  return await response.json() as Bracket;
}

function label(text: string) {
  return escapeMarkdown(text.replace(/\s+/g, ' '));
}

function matchLine(match: Match) {
  function entrant(team: string | null, from: number | null) {
    if (!team) return `Winner of #${from}`;
    return team === match.winner ? `**${label(team)}** \u2713` : label(team);
  }
  return `#${match.number} · ${entrant(match.first, match.firstFrom)} vs ${entrant(match.second, match.secondFrom)}`;
}

function statusReply(id: string, bracket: Bracket) {
  const { matches, rounds } = bracket;
  const completed = matches.filter(m => m.winner).length;
  const champion = matches.at(-1)?.winner;
  const progress = `${completed} of ${matches.length} matches complete`;
  const embed = new EmbedBuilder().setTitle(bracket.name).setColor(0x9cecbd)
    .setDescription(champion ? `${progress}\n**Champion** · ${label(champion)}` : `${progress} · ${matches.filter(ready).length} ready`);

  if (bracket.pickDeadline) {
    const deadline = Math.floor(Date.parse(bracket.pickDeadline) / 1000);
    if (Number.isFinite(deadline)) {
      embed.setDescription(`${embed.data.description}\nPicks ${bracket.picksLocked ? 'closed' : 'close'} <t:${deadline}:f>`);
    }
  }

  // Keep every round visible, reserving space for headings, progress and the footer.
  const limit = Math.min(1024, Math.floor(4800 / rounds.length));
  for (const [index, round] of rounds.entries()) {
    const games = matches.filter(m => m.round === index);
    let value = games.map(matchLine).join('\n');
    if (value.length > limit) {
      const prioritized = games.filter(ready).concat(games.filter(m => !ready(m)));
      value = '';
      for (const [i, game] of prioritized.entries()) {
        const line = matchLine(game) + '\n';
        const omitted = `+ ${games.length - i} more matches`;
        if (value.length + line.length + omitted.length > limit) {
          value += omitted;
          break;
        }
        value += line;
      }
    }
    embed.addFields({ name: `${label(round)} · ${games.filter(m => m.winner).length}/${games.length}`, value });
  }

  const path = `/brackets/${id}`;
  const components: ActionRowBuilder<ButtonBuilder>[] = [];
  const url = publicUrl(path);
  if (url) {
    embed.setURL(url);
    const link = new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('View Full Bracket in NerdHub').setURL(url);
    components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(link));
  } else {
    embed.setFooter({ text: `NerdHub · ${path}` });
  }
  return { embeds: [embed], components, allowedMentions: { parse: [] } };
}

async function showStatus(interaction: ChatInputCommandInteraction, guildId: string) {
  let id = interaction.options.getString('bracket');
  if (!id) {
    const brackets = await listBrackets(guildId);
    const current = brackets.find(b => !b.champion) ?? brackets[0];
    if (!current) {
      await interaction.editReply('No brackets are linked to this server. Select Enable Discord commands when creating a bracket in NerdHub.');
      return;
    }
    id = current.id;
  }
  const bracket = await getBracket(id, guildId);
  if (!bracket) {
    await interaction.editReply('Choose a bracket linked to this Discord server in NerdHub.');
    return;
  }
  await interaction.editReply(statusReply(id, bracket));
}

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('bracket')
    .setDescription('View and manage NerdHub brackets for this server.')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand(sub => sub.setName('status').setDescription('Show the current bracket and its results.')
      .addStringOption(opt => opt.setName('bracket').setDescription('Choose a specific bracket, including past events')
        .setAutocomplete(true)))
    .addSubcommand(sub => sub.setName('winner').setDescription('Record a winner in a master bracket.')
      .addStringOption(opt => opt.setName('bracket').setDescription('Choose a bracket linked to this server')
        .setRequired(true).setAutocomplete(true))
      .addIntegerOption(opt => opt.setName('match').setDescription('Choose a ready matchup or enter its number')
        .setRequired(true).setMinValue(1).setMaxValue(127).setAutocomplete(true))
      .addStringOption(opt => opt.setName('winner').setDescription('Choose the winning team or player')
        .setRequired(true).setAutocomplete(true))),

  async autocomplete(interaction) {
    if (!interaction.guildId || !canUse(interaction)) return interaction.respond([]);
    const focused = interaction.options.getFocused(true);
    if (focused.name === 'bracket') {
      const query = focused.value.toLowerCase();
      const brackets = await listBrackets(interaction.guildId, AbortSignal.timeout(2200));
      const includeCompleted = interaction.options.getSubcommand() === 'status';
      return interaction.respond(brackets
        .filter(b => (includeCompleted || !b.champion) && b.name.toLowerCase().includes(query))
        .slice(0, 25).map(b => ({ name: `${b.name} · ${b.id.slice(-6)}`, value: b.id })));
    }
    const bracket = await getBracket(interaction.options.getString('bracket') ?? '', interaction.guildId, AbortSignal.timeout(2200));
    if (!bracket || bracket.pickDeadline && !bracket.picksLocked) return interaction.respond([]);
    const matches = bracket.matches.filter(ready);
    if (focused.name === 'match') {
      return interaction.respond(matches
        .filter(m => String(m.number).startsWith(focused.value)).slice(0, 25)
        .map(m => ({ name: `#${m.number} · ${m.first} vs ${m.second}`, value: m.number })));
    }
    const match = matches.find(m => m.number === interaction.options.getInteger('match'));
    if (!match?.first || !match.second) return interaction.respond([]);
    const query = focused.value.toLowerCase();
    return interaction.respond([match.first, match.second]
      .filter(name => name.toLowerCase().includes(query)).map(name => ({ name, value: name })));
  },

  async execute(interaction) {
    if (!interaction.guildId || !canUse(interaction)) {
      await interaction.reply({ content: 'Manage Server permission is required.', flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferReply();
    if (interaction.options.getSubcommand() === 'status') {
      try {
        await showStatus(interaction, interaction.guildId);
      } catch (error) {
        logger.error({ error }, 'Could not load bracket status');
        await interaction.editReply('Could not load bracket status from NerdHub. Try again shortly.');
      }
      return;
    }
    const id = interaction.options.getString('bracket', true);
    const number = interaction.options.getInteger('match', true);
    const winner = interaction.options.getString('winner', true);
    const bracket = await getBracket(id, interaction.guildId);
    if (!bracket) {
      await interaction.editReply('Choose a bracket linked to this Discord server in NerdHub.');
      return;
    }
    if (bracket.pickDeadline && !bracket.picksLocked) {
      await interaction.editReply('Results can be entered once picks close.');
      return;
    }
    const match = bracket.matches.find(m => m.number === number);
    if (!match || !ready(match) || (winner !== match.first && winner !== match.second)) {
      await interaction.editReply('Choose a ready match and one of its entrants. Correct existing results in NerdHub.');
      return;
    }
    const response = await apiFetch(`/api/brackets/${id}/winner?guildId=${interaction.guildId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ match: number, winner, revision: bracket.revision }),
    });
    if (!response.ok) {
      await interaction.editReply(response.status === 409
        ? 'The bracket changed. Select the matchup again.'
        : 'Could not record the winner. Check the master bracket in NerdHub.');
      return;
    }
    const updated = await response.json() as Bracket;
    const next = updated.matches.find(m => m.firstFrom === number || m.secondFrom === number);
    const status = next
      ? `Next · #${next.number} · ${next.first ?? `Winner of #${next.firstFrom}`} vs ${next.second ?? `Winner of #${next.secondFrom}`}`
      : `Champion · ${winner}`;
    const embed = new EmbedBuilder().setTitle(updated.name).setColor(0x9cecbd)
      .setDescription(`Match #${number} · ${winner} won\n${status}`);
    await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
  },
};

export default command;
