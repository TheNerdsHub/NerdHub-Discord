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

  if (process.argv.includes('--smoke-test')) {
    // Exercise the packaged loaders and the real app contract without logging
    // into Discord or registering commands against a live gateway.
    if (!client.commands.has('sharedgame') || client.eventNames().length === 0) {
      throw new Error('Bot startup did not load the required commands and events');
    }
    const response = await fetch(new URL('/api/Version/ready', env.API_URL_INTERNAL), {
      signal: AbortSignal.timeout(7_000),
    });
    const result = await response.json() as { status?: string; version?: string };
    if (!response.ok || result.status !== 'Ready') throw new Error('The app is unavailable');
    if (!process.env.VERSION || result.version !== process.env.VERSION) {
      throw new Error('App and Discord release versions differ');
    }
    const archive = await fetch(new URL('/api/QuoteCategories', env.API_URL_INTERNAL), {
      headers: { Authorization: `Bearer ${env.NERDHUB_API_TOKEN ?? ''}` },
      signal: AbortSignal.timeout(7_000),
    });
    if (!archive.ok || !Array.isArray(await archive.json())) throw new Error('Bot API check failed');
    await client.destroy();
    logger.info({ release: result.version }, 'Discord startup smoke test passed');
    return;
  }

  await client.login(env.DISCORD_BOT_TOKEN);
  if (env.DISCORD_VERSION_PORT !== undefined) {
    const version = process.env.VERSION;
    createVersionServer(version?.length ? version : null)
      .on('error', error => logger.error({ error }, 'Discord version endpoint unavailable'))
      .listen(env.DISCORD_VERSION_PORT);
  }
}

main().catch((error: unknown) => {
  logger.fatal(error instanceof Error ? { error: error.message, stack: error.stack } : { error }, 'Failed to start bot');
  process.exit(1);
});
