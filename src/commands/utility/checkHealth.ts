import { apiFetch, publicUrl } from '../../lib/api.js';
import { SlashCommandBuilder, EmbedBuilder, MessageFlags } from 'discord.js';
import type { ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '../../types.js';

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('check-health')
    .setDescription('Check the connection status between the Discord bot and NerdHub backend.'),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const startTime = Date.now();
    const path = '/api/Version/ready';
    const apiUrl = publicUrl(path);
    const endpoint = { name: 'Public API URL', value: apiUrl ?? 'Not configured', inline: true };
    let statusCode: number | undefined;

    try {
      const response = await apiFetch(path, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(5000),
      });

      statusCode = response.status;
      const endTime = Date.now();
      const responseTime = endTime - startTime;

      if (response.status === 503) {
        await interaction.editReply(
          'The NerdHub API is reachable, but MongoDB is unavailable.' + (apiUrl ? `\n<${apiUrl}>` : ''),
        );
        return;
      }

      if (response.ok) {
        const healthData = (await response.json()) as {
          timestamp: string;
          service: string;
          version?: string;
          status: string;
        };

        const embed = new EmbedBuilder()
          .setTitle('\u2705 Connection Status: Healthy')
          .setColor(0x00ff00)
          .setDescription('Successfully connected to NerdHub backend!')
          .addFields(
            endpoint,
            { name: '\u23F1\uFE0F Response Time', value: `${responseTime}ms`, inline: true },
            { name: '\u{1F4CA} Status Code', value: response.status.toString(), inline: true },
            {
              name: '\u{1F550} Backend Timestamp',
              value: new Date(healthData.timestamp).toLocaleString(),
              inline: true,
            },
            { name: '\u{1F527} Service', value: healthData.service, inline: true },
            { name: '\u{1F4CB} Version', value: healthData.version ?? 'Unknown', inline: true },
            { name: '\u{1F49A} Status', value: healthData.status },
            { name: 'Discord Build', value: process.env.VERSION ?? 'Unknown', inline: true },
          )
          .setFooter({ text: 'NerdHub Discord Bot' })
          .setTimestamp();

        await interaction.editReply({ embeds: [embed] });
      } else {
        throw new Error('Readiness check failed');
      }
    } catch (error) {
      const endTime = Date.now();
      const responseTime = endTime - startTime;

      // A transport error can include the private service address. Never echo it.
      const errorMessage =
        error instanceof Error && error.name === 'TimeoutError'
          ? 'Connection timeout (>5s)'
          : statusCode
            ? `Readiness check failed (HTTP ${statusCode})`
            : 'Network connection failed';

      const embed = new EmbedBuilder()
        .setTitle('\u274C Connection Status: Unhealthy')
        .setColor(0xff0000)
        .setDescription('Failed to connect to NerdHub backend!')
        .addFields(
          endpoint,
          { name: '\u{1F4CA} Status Code', value: statusCode?.toString() ?? 'Unknown', inline: true },
          { name: '\u23F1\uFE0F Response Time', value: `${responseTime}ms`, inline: true },
          { name: '\u2757 Error', value: errorMessage },
        )
        .setFooter({ text: 'NerdHub Discord Bot' })
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
    }
  },
};

export default command;
