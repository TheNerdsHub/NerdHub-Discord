import { REST, Routes } from 'discord.js';
import 'dotenv/config';
import { logger } from './utils/logger.js';
import { discoverCommands } from './handlers/commandLoader.js';

const args = process.argv.slice(2);
const clientId = args[0];
const guildId = args[1];
const token = process.env.DISCORD_BOT_TOKEN;

if (!clientId || !token) {
  logger.error('Usage: tsx src/deploy-commands.ts <clientId> [guildId]');
  process.exit(1);
}

try {
  const commands = (await discoverCommands()).map(({ definition }) => definition);
  const rest = new REST().setToken(token);
  const route = guildId ? Routes.applicationGuildCommands(clientId, guildId) : Routes.applicationCommands(clientId);

  const data = await rest.put(route, { body: commands });
  logger.info({ count: (data as unknown[]).length }, 'Successfully registered commands');
} catch (error) {
  logger.error({ err: error }, 'Failed to register commands');
  process.exit(1);
}
