import { sharedRoster } from '../../lib/shared-roster.js';
import { sharedResults } from '../../lib/shared-results.js';
import { pickGameGroup, modeNote, type SharedResponse } from '../../lib/party.js';
import { apiFetch } from '../../lib/api.js';
import { platformChoices } from '../../lib/platform-choices.js';
import { publishSharedResult } from '../../lib/shared-reply.js';
import {
  ActionRowBuilder,
  SlashCommandBuilder,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
  userMention,
} from 'discord.js';
import type { ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '../../types.js';
import { logger } from '../../utils/logger.js';
import {
  confirmVoiceSplit,
  gamePicker,
  pickSplitGame,
  shufflePlayers,
  splitRemainingPlayers,
} from '../../lib/voice-split.js';

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('sharedgame')
    .setDescription('Find games for your group or shuffle a voice channel into two teams.')
    .addChannelOption((option) =>
      option
        .setName('channel')
        .setDescription('The voice channel to check (defaults to your current voice channel)')
        .addChannelTypes(ChannelType.GuildVoice)
        .setRequired(false),
    )
    .addIntegerOption((option) =>
      option
        .setName('limit')
        .setDescription('Maximum number of games to show (default: 10)')
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(25),
    )
    .addStringOption((option) =>
      option
        .setName('blacklist')
        .setDescription('Comma-separated list of users to exclude from voice channel search')
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName('users')
        .setDescription('Comma-separated list of users to check (by nickname, username, or Steam ID)')
        .setRequired(false),
    )
    .addIntegerOption((option) =>
      option
        .setName('max_buyers')
        .setDescription('How many players can need to buy an on-sale game (default: 0)')
        .setMinValue(0)
        .setMaxValue(2),
    )
    .addStringOption((option) =>
      option
        .setName('mods')
        .setDescription('Which multiplayer modes should be included?')
        .addChoices(
          { name: 'Include mods', value: 'include' },
          { name: 'No mods', value: 'off' },
          { name: 'Mods only', value: 'only' },
        ),
    )
    .addStringOption((option) =>
      option.setName('unverified').setDescription('Include shared games with unknown multiplayer support (use with Include mods)')
        .addChoices({ name: 'Include unverified games', value: 'include' }),
    )
    .addStringOption((option) =>
      option
        .setName('compatibility')
        .setDescription('Whether to include unverified cross-store combinations')
        .addChoices({ name: 'Confirmed only', value: 'confirmed' }, { name: 'Include unverified', value: 'unknown' }),
    )
    .addStringOption((option) =>
      option
        .setName('store')
        .setDescription('Limit results to a compatible store or platform')
        .setAutocomplete(true)
        .setMaxLength(80),
    )
    .addStringOption((option) =>
      option
        .setName('mode')
        .setDescription('Find games or shuffle the voice channel into two teams')
        .addChoices({ name: 'Find Games', value: 'games' }, { name: 'Shuffle Teams', value: 'teams' }),
    )
    .addIntegerOption((option) =>
      option
        .setName('party_size')
        .setDescription('Find games for a smaller group of players from the selected roster')
        .setMinValue(2)
        .setMaxValue(100),
    )
    .addIntegerOption((option) =>
      option
        .setName('team1_size')
        .setDescription('Override Team 1 size in team mode. Everyone else goes to Team 2.')
        .setMinValue(1),
    )
    .addChannelOption((option) =>
      option
        .setName('channel_a')
        .setDescription('Voice destination for Team 1 or the selected game')
        .addChannelTypes(ChannelType.GuildVoice),
    )
    .addChannelOption((option) =>
      option
        .setName('channel_b')
        .setDescription('Voice destination for Team 2 or the next group')
        .addChannelTypes(ChannelType.GuildVoice),
    )
    .addChannelOption((option) =>
      option
        .setName('channel_c')
        .setDescription('Optional voice destination for a third game group')
        .addChannelTypes(ChannelType.GuildVoice),
    ),

  autocomplete: platformChoices,

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const teams = interaction.options.getString('mode') === 'teams';
    try {
      const roster = sharedRoster(interaction, teams);
      if ('error' in roster) {
        await interaction.editReply(roster.error);
        return;
      }
      const { participants, destinations, voiceSource, searchContext, team1Size, requestedSize } = roster;
      if (teams) {
        const size = team1Size ?? Math.ceil(participants.length / 2);
        if (size < 1 || size >= participants.length) {
          await interaction.editReply(
            `With ${participants.length} players, \`team1_size\` must be between 1 and ${participants.length - 1}.`,
          );
          return;
        }

        shufflePlayers(participants);
        const first = participants.slice(0, size);
        const second = participants.slice(size);
        if (voiceSource && destinations.length > 0) {
          await confirmVoiceSplit(
            interaction,
            voiceSource,
            [
              { channel: destinations[0]!, players: first, label: 'Team 1' },
              { channel: destinations[1]!, players: second, label: 'Team 2' },
            ],
            `Teams in ${searchContext}`,
          );
          return;
        }
        const team1 = first.map(userMention);
        const team2 = second.map(userMention);
        const description = [
          `**Team 1 (${team1.length})**\n${team1.join(', ')}`,
          `**Team 2 (${team2.length})**\n${team2.join(', ')}`,
        ].join('\n\n');
        const embed = new EmbedBuilder()
          .setTitle(`Teams in ${searchContext}`)
          .setDescription(description)
          .setColor(0x00ff00);
        await publishSharedResult(interaction, embed);
        return;
      }

      const limit = interaction.options.getInteger('limit') ?? 10;
      const maxBuyers = interaction.options.getInteger('max_buyers') ?? 0;
      const mods = interaction.options.getString('mods');
      const includeUnverified = interaction.options.getString('unverified') === 'include';
      if (includeUnverified && mods && mods !== 'include') {
        await interaction.editReply('Use Include mods when searching unverified games.');
        return;
      }
      const compatibility = interaction.options.getString('compatibility');
      const store = interaction.options.getString('store');
      const response = await apiFetch('/api/game-lookup/shared', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          participants,
          discordIds: !roster.manual,
          limit,
          maxBuyers,
          mods: mods ?? undefined,
          includeUnverified: includeUnverified || undefined,
          allowUnknown: compatibility === 'unknown' || undefined,
          store: store?.trim() ?? undefined,
          partySize: requestedSize ?? undefined,
        }),
      });
      if (response.status === 400 && requestedSize !== null && response.headers.get('content-type')?.includes('json')) {
        const problem = (await response.json()) as { detail?: string };
        if (problem.detail) {
          await interaction.editReply(problem.detail);
          return;
        }
      }
      if (!response.ok) throw new Error(`Shared game lookup returned ${response.status}`);
      const result = (await response.json()) as SharedResponse;
      const formatted = sharedResults(result, roster, limit);
      if ('error' in formatted) {
        await interaction.editReply(formatted.error);
        return;
      }
      const { embed, notice, shown } = formatted;
      const { games, users, partySize, targetSize = partySize } = result;
      const subgroup = targetSize < partySize;
      if (voiceSource && destinations.length > 0 && subgroup && shown > 0) {
        const picker = new StringSelectMenuBuilder()
          .setCustomId(gamePicker)
          .setPlaceholder('Choose a game for Channel A')
          .addOptions(
            games.slice(0, shown).map((game, index) => ({
              label: `${index + 1}. ${game.name ?? 'Unknown game'}`.slice(0, 100),
              value: String(index),
            })),
          );
        const message = await interaction.editReply({
          content: notice ?? null,
          embeds: [embed],
          components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(picker)],
        });
        const index = await pickSplitGame(interaction, message);
        if (index === null) return;
        const game = games[index];
        const group = game && index >= 0 && index < shown ? pickGameGroup(game, participants, targetSize, users) : null;
        if (!game || !group) {
          await interaction.editReply({
            content: 'Could not form a group with enough copies for that game. Run /sharedgame again.',
            components: [],
          });
          return;
        }
        const remaining = participants.filter((id) => !group.players.includes(id));
        shufflePlayers(remaining);
        const otherGroups = splitRemainingPlayers(remaining, destinations.length - 1);
        const notes = [group.note, modeNote(game, targetSize)].filter(Boolean).join('\n');
        await confirmVoiceSplit(
          interaction,
          voiceSource,
          [
            { channel: destinations[0]!, players: group.players, label: 'Selected game' },
            ...otherGroups.map((players, index) => ({
              channel: destinations[index + 1]!,
              players,
              label: `Other game group ${index + 1}`,
            })),
          ],
          `Voice split for ${game.name}`.slice(0, 256),
          notes,
          notice,
        );
        return;
      }

      await publishSharedResult(interaction, embed, notice);
    } catch (error) {
      logger.error({ error }, 'Error in sharedgame command');
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({
          content: teams ? 'An error occurred while shuffling teams.' : 'An error occurred while finding shared games.',
          components: [],
          embeds: [],
        });
      }
    }
  },
};

export default command;
