import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SlashCommandBuilder, type Client } from 'discord.js';
import type { Command } from '../types.js';
import { logger } from '../utils/logger.js';

interface DiscoveredCommand {
  filePath: string;
  command: Command;
  definition: ReturnType<Command['data']['toJSON']>;
}

function isCommand(value: unknown): value is Command {
  return (
    typeof value === 'object' &&
    value !== null &&
    'data' in value &&
    value.data instanceof SlashCommandBuilder &&
    'execute' in value &&
    typeof value.execute === 'function'
  );
}

export async function discoverCommands(
  commandsPath = join(import.meta.dirname, '..', 'commands'),
): Promise<DiscoveredCommand[]> {
  const commands = new Map<string, DiscoveredCommand>();
  const categoryFolders = readdirSync(commandsPath, { withFileTypes: true }).filter((d) => d.isDirectory());

  for (const folder of categoryFolders) {
    const categoryPath = join(commandsPath, folder.name);
    const commandFiles = readdirSync(categoryPath).filter(
      (f) => (f.endsWith('.ts') || f.endsWith('.js')) && !f.endsWith('.d.ts'),
    );

    for (const file of commandFiles) {
      const filePath = join(categoryPath, file);
      const { default: command } = (await import(pathToFileURL(filePath).href)) as { default: unknown };
      if (!isCommand(command)) throw new Error(`Invalid slash command in ${filePath}: expected data and execute`);

      const definition = command.data.toJSON();
      const previous = commands.get(definition.name);
      if (previous) throw new Error(`Duplicate command /${definition.name} in ${previous.filePath} and ${filePath}`);
      commands.set(definition.name, { filePath, command, definition });
    }
  }

  if (!commands.size) throw new Error(`No slash commands found in ${commandsPath}`);
  return [...commands.values()];
}

export async function loadCommands(client: Client): Promise<void> {
  for (const { command, filePath } of await discoverCommands()) {
    client.commands.set(command.data.name, command);
    logger.debug({ command: command.data.name, file: filePath }, 'Loaded command');
  }
  logger.info({ count: client.commands.size }, 'All commands loaded');
}
