import { createWriteStream } from 'node:fs';
import { link, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  ApplicationFlags, ChannelType, OverwriteType, PermissionFlagsBits, PermissionsBitField, REST, Routes,
} from 'discord.js';
import type {
  APIChannel, APINewsChannel, APITextChannel, RESTGetAPICurrentUserResult, RESTGetAPIGuildChannelsResult,
  RESTGetAPIGuildMemberResult, RESTGetAPIGuildRolesResult, RESTGetAPIChannelMessagesResult,
  RESTGetCurrentApplicationResult,
} from 'discord.js';
import 'dotenv/config';

type TextChannel = APITextChannel | APINewsChannel;

function csvRow(values: string[]): string {
  return values.map(value => `"${value.replaceAll('"', '""')}"`).join(',') + '\r\n';
}

async function getChannels(rest: REST, categoryId: string) {
  const category = await rest.get(Routes.channel(categoryId)) as APIChannel;
  if (category.type !== ChannelType.GuildCategory || !category.guild_id) {
    throw new Error(`${categoryId} is not a server category`);
  }
  const guildId = category.guild_id;
  const guildChannels = await rest.get(Routes.guildChannels(guildId)) as RESTGetAPIGuildChannelsResult;
  const channels = guildChannels.filter((channel): channel is TextChannel =>
    channel.parent_id === categoryId &&
    (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement),
  ).sort((a, b) => a.position - b.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  if (channels.length !== 3) {
    throw new Error(`Expected three text or announcement channels in ${category.name}; found ${channels.length}`);
  }

  const application = await rest.get(Routes.currentApplication()) as RESTGetCurrentApplicationResult;
  const contentFlags = ApplicationFlags.GatewayMessageContent | ApplicationFlags.GatewayMessageContentLimited;
  if (!((application.flags ?? 0) & contentFlags)) {
    throw new Error('Enable Message Content Intent for the NerdHub bot before exporting');
  }
  const bot = await rest.get(Routes.user()) as RESTGetAPICurrentUserResult;
  const member = await rest.get(Routes.guildMember(guildId, bot.id)) as RESTGetAPIGuildMemberResult;
  const roles = await rest.get(Routes.guildRoles(guildId)) as RESTGetAPIGuildRolesResult;
  const roleIds = new Set(member.roles);
  const basePermissions = new PermissionsBitField(roles
    .filter(role => role.id === guildId || roleIds.has(role.id))
    .map(role => BigInt(role.permissions)));

  for (const channel of channels) {
    if (basePermissions.has(PermissionFlagsBits.Administrator)) continue;
    const overwrites = channel.permission_overwrites ?? [];
    const everyone = overwrites.find(overwrite => overwrite.id === guildId);
    const roleOverwrites = overwrites.filter(overwrite => overwrite.type === OverwriteType.Role && roleIds.has(overwrite.id));
    const individual = overwrites.find(overwrite => overwrite.type === OverwriteType.Member && overwrite.id === bot.id);
    const permissions = new PermissionsBitField(basePermissions);
    permissions
      .remove(BigInt(everyone?.deny ?? '0')).add(BigInt(everyone?.allow ?? '0'))
      .remove(roleOverwrites.map(overwrite => BigInt(overwrite.deny)))
      .add(roleOverwrites.map(overwrite => BigInt(overwrite.allow)))
      .remove(BigInt(individual?.deny ?? '0')).add(BigInt(individual?.allow ?? '0'));
    if (!permissions.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory], false)) {
      throw new Error(`NerdHub needs View Channel and Read Message History in #${channel.name} (${channel.id})`);
    }
  }

  return { guildId, channels };
}

async function* exportRows(rest: REST, guildId: string, channels: TextChannel[]) {
  yield csvRow([
    'guild_id', 'channel_id', 'channel_name', 'message_id', 'timestamp', 'edited_timestamp',
    'author_id', 'author_username', 'author_display_name', 'message_url', 'content', 'attachments_json', 'embeds_json',
  ]);
  for (const channel of channels) {
    let before: string | undefined;
    let count = 0;
    let oldestTimestamp: string | undefined;
    for (;;) {
      const query = new URLSearchParams({ limit: '100' });
      if (before) query.set('before', before);
      const messages = await rest.get(Routes.channelMessages(channel.id), { query }) as RESTGetAPIChannelMessagesResult;
      const oldest = messages.at(-1);
      if (!oldest) break;
      before = oldest.id;
      oldestTimestamp = oldest.timestamp;
      for (const message of messages) {
        yield csvRow([
          guildId, channel.id, channel.name, message.id, message.timestamp, message.edited_timestamp ?? '',
          message.author.id, message.author.username, message.author.global_name ?? message.author.username,
          `https://discord.com/channels/${guildId}/${channel.id}/${message.id}`, message.content,
          JSON.stringify(message.attachments), JSON.stringify(message.embeds),
        ]);
      }
      count += messages.length;
    }
    console.log(`#${channel.name}: ${count} messages${oldestTimestamp ? `, oldest ${oldestTimestamp}` : ''}`);
  }
}

async function main() {
  const [categoryId, output, ...extra] = process.argv.slice(2);
  if (!categoryId || !/^\d{17,20}$/.test(categoryId) || extra.length || output === '') {
    throw new Error('Usage: npm run export:quotes -- <category-id> [output.csv]');
  }
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) throw new Error('Set DISCORD_BOT_TOKEN in the environment or local .env');

  const target = resolve(output ?? `quotes-${categoryId}.csv`);
  const rest = new REST().setToken(token);
  const { guildId, channels } = await getChannels(rest, categoryId);
  const temporaryDirectory = await mkdtemp(join(dirname(target), '.quote-export-'));
  const temporaryFile = join(temporaryDirectory, 'history.csv');
  try {
    await pipeline(exportRows(rest, guildId, channels), createWriteStream(temporaryFile, { mode: 0o600 }));
    // Publish the completed CSV atomically without overwriting an existing export.
    await link(temporaryFile, target);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
  console.log(`Export complete: ${target}`);
}

try {
  await main();
} catch (error) {
  console.error(`Quote export failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
