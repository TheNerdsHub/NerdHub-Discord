import { gamePrice, type GamePrice } from '../../lib/game-price.js';
import { apiFetch } from '../../lib/api.js';
import {
  ActionRowBuilder,
  SlashCommandBuilder,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
  userMention,
} from 'discord.js';
import type { ChatInputCommandInteraction, VoiceChannel, GuildMember } from 'discord.js';
import type { Command } from '../../types.js';
import { logger } from '../../utils/logger.js';
import {
  confirmVoiceSplit,
  gamePicker,
  pickSplitGame,
  shufflePlayers,
  splitRemainingPlayers,
} from '../../lib/voice-split.js';

interface UserMapping {
  steamId: string;
  discordId: string;
  username: string;
  nickname?: string;
}

interface SharedGame extends GamePrice {
  name: string;
  metacritic?: { score?: number } | null;
  priceOverview?: (NonNullable<GamePrice['priceOverview']> & { discountPercent?: number }) | null;
  partyPlay?: { minPlayers: number; maxPlayers: number; mod?: { maxPlayers: number; allPlayers: boolean } };
  freeToClaim?: boolean;
  hostSteamId?: string | null;
  ownerSteamIds?: string[];
  buyersNeeded?: number;
  missingSteamIds?: string[];
}

function applyBlacklist(
  members: Map<string, GuildMember>,
  blacklistString: string,
): { filteredMembers: Map<string, GuildMember>; blacklistedUsers: string[] } {
  const blacklistEntries = blacklistString
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.length > 0);

  const filteredMembers = new Map<string, GuildMember>();
  const blacklistedUsers: string[] = [];

  for (const [memberId, member] of members) {
    const displayName = member.displayName.toLowerCase();
    const username = member.user.username.toLowerCase();
    const globalName = member.user.globalName?.toLowerCase() ?? '';

    const isBlacklisted = blacklistEntries.some(
      (entry) => displayName.includes(entry) || username.includes(entry) || globalName.includes(entry),
    );

    if (isBlacklisted) {
      blacklistedUsers.push(member.displayName);
    } else {
      filteredMembers.set(memberId, member);
    }
  }

  return { filteredMembers, blacklistedUsers };
}

function pickGameGroup(game: SharedGame, participants: string[], size: number, users: UserMapping[]) {
  const players = [...participants];
  shufflePlayers(players);
  if (game.freeToClaim) return { players: players.slice(0, size) };

  const host = users.find((user) => user.steamId === game.hostSteamId)?.discordId;
  if (game.hostSteamId) {
    if (!host || !players.includes(host)) return null;
    return {
      players: [host, ...players.filter((id) => id !== host).slice(0, size - 1)],
      note: `Host: ${userMention(host)}`,
    };
  }

  const owners = new Set(game.ownerSteamIds);
  const accounts = new Map(users.map(({ discordId, steamId }) => [discordId, steamId]));
  const group = players.filter((id) => owners.has(accounts.get(id) ?? '')).slice(0, size);
  const missing = size - group.length;
  if (missing > (game.buyersNeeded ?? 0)) return null;
  const buyers = players.filter((id) => accounts.has(id) && !group.includes(id)).slice(0, missing);
  if (buyers.length < missing) return null;
  return {
    players: [...group, ...buyers],
    note: buyers.length ? `Needs a copy: ${buyers.map(userMention).join(', ')}` : undefined,
  };
}

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('sharedgame')
    .setDescription('Find games for your group or shuffle a voice channel into two teams.')
    .addChannelOption((option) =>
      option
        .setName('channel')
        .setDescription('The voice channel to check (defaults to your current voice channel)')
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
        .setDescription('How many players can need to buy an on-sale game (default: 2)')
        .setMinValue(0)
        .setMaxValue(2),
    )
    .addStringOption((option) =>
      option
        .setName('mode')
        .setDescription('Find games or shuffle the voice channel into two teams')
        .addChoices({ name: 'Find games', value: 'games' }, { name: 'Shuffle teams', value: 'teams' }),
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

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();

    const specifiedChannel = interaction.options.getChannel('channel');
    const limit = interaction.options.getInteger('limit') ?? 10;
    const blacklistString = interaction.options.getString('blacklist');
    const usersString = interaction.options.getString('users');
    const teams = interaction.options.getString('mode') === 'teams';
    const team1Size = interaction.options.getInteger('team1_size');
    const requestedSize = interaction.options.getInteger('party_size');
    const maxBuyers = interaction.options.getInteger('max_buyers') ?? 2;

    try {
      const channelA = interaction.options.getChannel('channel_a');
      const channelB = interaction.options.getChannel('channel_b');
      const channelC = interaction.options.getChannel('channel_c');
      let destinations: VoiceChannel[] = [];
      if (channelA || channelB || channelC) {
        if (!channelA || !channelB || (teams && channelC)) {
          await interaction.editReply(
            teams
              ? 'Choose destinations in both `channel_a` and `channel_b` for the two teams.'
              : 'Choose at least `channel_a` and `channel_b` to split the group into voice channels.',
          );
          return;
        }
        if (usersString || (!teams && requestedSize === null)) {
          await interaction.editReply(
            'Voice moves use a voice-channel roster. In Find games mode, set a smaller `party_size`.',
          );
          return;
        }
        const ids = channelC ? [channelA.id, channelB.id, channelC.id] : [channelA.id, channelB.id];
        const selected = ids.map((id) => interaction.guild?.channels.cache.get(id));
        if (new Set(ids).size !== ids.length || selected.some((channel) => channel?.type !== ChannelType.GuildVoice)) {
          await interaction.editReply('Choose distinct voice channels from this server.');
          return;
        }
        destinations = selected as VoiceChannel[];
      }

      if (teams && usersString) {
        await interaction.editReply('Team mode uses a voice channel. Use `blacklist` to exclude spectators.');
        return;
      }
      if (!teams && team1Size !== null) {
        await interaction.editReply('Select Shuffle teams for `mode` to set `team1_size`.');
        return;
      }
      if (teams && requestedSize !== null) {
        await interaction.editReply('Use `party_size` in Find games mode, or `team1_size` to change the team split.');
        return;
      }

      const displayNames = new Map<string, string>();
      let participants: string[];
      let voiceSource: VoiceChannel | undefined;
      let searchContext = 'Manual Selection';
      let blacklistedUsers: string[] = [];
      if (usersString) {
        participants = usersString
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean);
      } else {
        const member = interaction.member;
        const voice = specifiedChannel ?? (member && 'voice' in member ? member.voice.channel : null);
        if (voice?.type !== ChannelType.GuildVoice) {
          await interaction.editReply(
            teams
              ? 'Select a voice channel or join one to shuffle teams.'
              : 'Select a voice channel, join one, or supply a list of users.',
          );
          return;
        }
        voiceSource = voice as VoiceChannel;
        let members = new Map<string, GuildMember>([...voiceSource.members].filter(([, entry]) => !entry.user.bot));
        if (blacklistString) {
          const excluded = applyBlacklist(members, blacklistString);
          members = excluded.filteredMembers;
          blacklistedUsers = excluded.blacklistedUsers;
        }
        for (const [id, entry] of members) displayNames.set(id, entry.displayName);
        participants = [...members.keys()];
        searchContext = voice.name ?? 'Voice Channel';
      }
      if (participants.length < 2) {
        await interaction.editReply(
          teams
            ? 'At least two players are needed to shuffle teams.'
            : 'Select at least two people to find shared games.',
        );
        return;
      }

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
        await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
        return;
      }

      if (requestedSize !== null && requestedSize > participants.length) {
        await interaction.editReply(
          `Only ${participants.length} players were selected. Choose a smaller \`party_size\`.`,
        );
        return;
      }
      if (destinations.length > 0 && requestedSize === participants.length) {
        await interaction.editReply('Set `party_size` below the number of players to split the voice roster.');
        return;
      }
      const response = await apiFetch('/api/game-lookup/shared', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          participants,
          discordIds: !usersString,
          limit,
          maxBuyers,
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
      const {
        games,
        users,
        unresolved,
        partySize,
        targetSize = partySize,
        total,
      } = (await response.json()) as {
        games: SharedGame[];
        users: UserMapping[];
        unresolved: string[];
        partySize: number;
        targetSize?: number;
        total: number;
      };
      const unlinked = unresolved.map((id) => displayNames.get(id) ?? id).join(', ');
      if (partySize < 2) {
        await interaction.editReply('Select at least two distinct players to find shared games.');
        return;
      }
      if (games.length === 0 && users.length === 0) {
        await interaction.editReply(
          `No free-to-claim games fit a group of ${targetSize}. Link a Steam account to check for games players already own.${unlinked ? ` Unlinked or ambiguous: ${unlinked.slice(0, 1400)}` : ''}`,
        );
        return;
      }
      if (unlinked)
        await interaction.followUp({
          content: `Steam ownership is unknown for ${unlinked.slice(0, 1400)}. They count toward the party size and can join free-to-claim or single-copy games.`,
          flags: MessageFlags.Ephemeral,
        });
      const userLabels = new Map(
        users.map((user) => [user.steamId, displayNames.get(user.discordId) ?? user.nickname ?? user.username]),
      );
      const userList = [...userLabels.values(), ...unresolved.map((id) => displayNames.get(id) ?? id)].join(', ');
      if (games.length === 0) {
        await interaction.editReply(`No shared games with a configured player range fit a group of ${targetSize}.`);
        return;
      }

      const subgroup = targetSize < partySize;
      const available = subgroup ? ` (from ${partySize} available)` : '';
      let description = `🎮 Found ${total} games for ${targetSize} players${available}.\n\n**👥 Players:** ${userList.slice(0, 800)}`;

      if (blacklistedUsers.length > 0) {
        description += `\n\n**🚫 Blacklisted:** ${blacklistedUsers.join(', ').slice(0, 400)}`;
      }

      description += '\n\n**🎯 Games:**';
      let shown = 0;
      for (const game of games) {
        const metacritic = game.metacritic?.score ? ` (${game.metacritic.score}/100)` : '';
        const profile = game.partyPlay;
        const mod = profile && targetSize > profile.maxPlayers ? profile.mod : undefined;
        let playerRange = '';
        if (profile) {
          const range = mod
            ? `up to ${mod.maxPlayers}`
            : profile.minPlayers === profile.maxPlayers
              ? profile.maxPlayers
              : `${profile.minPlayers}–${profile.maxPlayers}`;
          playerRange = ` · ${range} players`;
        }
        const modNote = mod ? ` · Mod required for ${mod.allPlayers ? 'all players' : 'the host'}` : '';
        const host = game.hostSteamId ? (userLabels.get(game.hostSteamId) ?? game.hostSteamId) : null;
        const buyers = game.missingSteamIds?.map((id) => userLabels.get(id) ?? id) ?? [];
        const discount = game.priceOverview?.discountPercent;
        const sale = discount ? ` (${discount}% off)` : '';
        const price = game.freeToClaim ? 'Free to claim' : gamePrice(game);
        let copies = '';
        if (!game.freeToClaim && host) copies = ` · One copy is enough. Host: ${host}`;
        else if (!game.freeToClaim && buyers.length) copies = `${sale} · Needs a copy: ${buyers.join(', ')}`;
        else if (!game.freeToClaim && subgroup) {
          const owners = game.ownerSteamIds?.map((id) => userLabels.get(id) ?? id) ?? [];
          const count = game.buyersNeeded ?? 0;
          const purchases = count > 0 ? ` · ${count} ${count === 1 ? 'copy' : 'copies'} needed` : '';
          copies = `${count > 0 ? sale : ''} · Owners: ${owners.join(', ').slice(0, 250)}${purchases}`;
        }
        const row = `\n${shown + 1}. **${(game.name ?? 'Unknown game').slice(0, 100)}**${metacritic} - ${price}${copies}${playerRange}${modNote}`;
        if (description.length + row.length > 4096) break;
        description += row;
        shown++;
      }

      const embed = new EmbedBuilder()
        .setTitle(`🎮 Shared Games: ${searchContext}`)
        .setDescription(description)
        .setColor(0x00ff00)
        .setFooter({ text: `Showing ${shown} of ${total} games • Powered by NerdHub` })
        .setTimestamp();

      if (total > limit && shown === limit && limit < 25) {
        embed.addFields({
          name: '📝 Note',
          value: `Only showing first ${limit} games. Use the \`limit\` parameter to see more (max 25).`,
        });
      }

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
        const mod = game.partyPlay && targetSize > game.partyPlay.maxPlayers ? game.partyPlay.mod : undefined;
        const notes = [group.note, mod ? `Mod required for ${mod.allPlayers ? 'all players' : 'the host'}.` : undefined]
          .filter(Boolean)
          .join('\n');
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
        );
        return;
      }

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      logger.error({ error }, 'Error in sharedgame command');
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(
          teams ? 'An error occurred while shuffling teams.' : 'An error occurred while finding shared games.',
        );
      }
    }
  },
};

export default command;
