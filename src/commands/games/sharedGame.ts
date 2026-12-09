import { gamePrice, type GamePrice } from '../../lib/game-price.js';
import { apiFetch } from '../../lib/api.js';
import { SlashCommandBuilder, EmbedBuilder, MessageFlags } from 'discord.js';
import type { ChatInputCommandInteraction, VoiceChannel, GuildMember } from 'discord.js';
import type { Command } from '../../types.js';
import { logger } from '../../utils/logger.js';

interface UserMapping {
  steamId: string;
  discordId: string;
  username: string;
  nickname?: string;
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
      (entry) =>
        displayName.includes(entry) || username.includes(entry) || globalName.includes(entry),
    );

    if (isBlacklisted) {
      blacklistedUsers.push(member.displayName);
    } else {
      filteredMembers.set(memberId, member);
    }
  }

  return { filteredMembers, blacklistedUsers };
}

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('sharedgame')
    .setDescription('Find games owned by all users in a voice channel.')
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
    ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();

    const specifiedChannel = interaction.options.getChannel('channel');
    const limit = interaction.options.getInteger('limit') ?? 10;
    const blacklistString = interaction.options.getString('blacklist');
    const usersString = interaction.options.getString('users');

    try {
      const displayNames = new Map<string, string>();
      let participants: string[];
      let searchContext = 'Manual Selection';
      let blacklistedUsers: string[] = [];
      if (usersString) {
        participants = usersString.split(',').map(value => value.trim()).filter(Boolean);
      } else {
        const member = interaction.member;
        const voice = specifiedChannel ?? (member && 'voice' in member ? member.voice.channel : null);
        if (voice?.type !== 2) {
          await interaction.editReply('Select a voice channel, join one, or supply a list of users.');
          return;
        }
        let members = new Map<string, GuildMember>(
          [...(voice as VoiceChannel).members].filter(([, entry]) => !entry.user.bot),
        );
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
        await interaction.editReply('Select at least two people to find shared games.');
        return;
      }
      const response = await apiFetch('/api/game-lookup/shared', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ participants, discordIds: !usersString, limit }),
      });
      if (!response.ok) throw new Error(`Shared game lookup returned ${response.status}`);
      const { games, users, unresolved, total } = await response.json() as {
        games: (GamePrice & { name: string; metacritic?: { score?: number } | null })[];
        users: UserMapping[];
        unresolved: string[];
        total: number;
      };
      const unlinked = unresolved.map(id => displayNames.get(id) ?? id).join(', ');
      if (users.length < 2) {
        await interaction.editReply(`At least two distinct linked Steam accounts are required.${unlinked ? ` Unlinked or ambiguous: ${unlinked.slice(0, 1400)}` : ''}`);
        return;
      }
      if (unlinked) await interaction.followUp({ content: `Excluded unlinked or ambiguous users: ${unlinked.slice(0, 1500)}.`, flags: MessageFlags.Ephemeral });
      const userList = users.map(user => displayNames.get(user.discordId) ?? user.nickname ?? user.username).join(', ');
      if (games.length === 0) {
        await interaction.editReply(`No shared games found for: ${userList.slice(0, 1800)}`);
        return;
      }

      const gamesList = games
        .map((game, i) => {
          const metacritic = game.metacritic?.score ? ` (${game.metacritic.score}/100)` : '';
          return `${i + 1}. **${game.name.slice(0, 100)}**${metacritic} - ${gamePrice(game)}`;
        })
        .join('\n');

      let description = `🎮 Found ${total} games owned by all users!\n\n**👥 Users:** ${userList}`;

      if (blacklistedUsers.length > 0) {
        description += `\n\n**🚫 Blacklisted:** ${blacklistedUsers.join(', ')}`;
      }

      description += `\n\n**🎯 Games:**\n${gamesList}`;

      const embed = new EmbedBuilder()
        .setTitle(`🎮 Shared Games: ${searchContext}`)
        .setDescription(description.slice(0, 4096))
        .setColor(0x00ff00)
        .setFooter({ text: `Showing ${games.length} of ${total} games • Powered by NerdHub` })
        .setTimestamp();

      if (total > limit) {
        embed.addFields({
          name: '📝 Note',
          value: `Only showing first ${limit} games. Use the \`limit\` parameter to see more (max 25).`,
        });
      }

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      logger.error({ error }, 'Error in sharedgame command');
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply('An error occurred while finding shared games.');
      }
    }
  },
};

export default command;
