import { env } from './config.js';
import { logger } from './utils/logger.js';
import { createClient } from './client.js';
import { loadCommands } from './handlers/commandLoader.js';
import { loadEvents } from './handlers/eventLoader.js';
import { createVersionServer } from './version-server.js';

process.on('unhandledRejection', (reason) => {
  logger.error({ error: reason }, 'Unhandled rejection');
});

process.on('uncaughtException', (error) => {
  logger.error({ error }, 'Uncaught exception');
  process.exit(1);
});

async function main(): Promise<void> {
  const client = createClient();

  await loadCommands(client);
  await loadEvents(client);

  await client.login(env.DISCORD_BOT_TOKEN);
  if (env.DISCORD_VERSION_PORT !== undefined) {
    createVersionServer(process.env.VERSION || null)
      .on('error', error => logger.error({ error }, 'Discord version endpoint unavailable'))
      .listen(env.DISCORD_VERSION_PORT);
  }
}

main().catch((error) => {
  logger.fatal({ error: error?.message || error, stack: error?.stack }, 'Failed to start bot');
  process.exit(1);
});
