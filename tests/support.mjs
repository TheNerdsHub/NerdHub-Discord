import assert from 'node:assert/strict';
import { mock } from 'node:test';

Object.assign(process.env, {
  DISCORD_BOT_TOKEN: 'fixture-credential',
  API_URL_INTERNAL: 'https://nerdhub.invalid///',
  NERDHUB_PUBLIC_URL: 'https://hub.example.org/',
  NERDHUB_API_TOKEN: 'fixture-api-token',
  NODE_ENV: 'production',
  LOG_LEVEL: 'silent',
  DOTENV_CONFIG_PATH: '/nerdhub/no-dotenv-for-tests',
});

export function mockApi(handler) {
  return mock.method(globalThis, 'fetch', async (url, options) => {
    const request = new Request(url, options);
    assert.equal(new URL(request.url).origin, 'https://nerdhub.invalid');
    assert.equal(request.headers.get('authorization'), 'Bearer fixture-api-token');
    assert.ok(options.signal instanceof AbortSignal);
    return handler(request);
  });
}

export function mockInteraction(input = {}, extra = {}) {
  const calls = [];
  function record(type, value) {
    const payload = value?.embeds
      ? { ...value, embeds: value.embeds.map(embed => embed.toJSON()) }
      : value;
    calls.push({ type, value: payload });
  }
  const interaction = {
    user: { id: '9007199254740993' },
    options: {
      getSubcommand: () => input.subcommand,
      getChannel: key => input[key] ?? null,
      getString: key => input[key] ?? null,
      getInteger: key => input[key] ?? null,
    },
    async deferReply(options) {
      interaction.deferred = true;
      record('defer', options);
    },
    async reply(value) {
      interaction.replied = true;
      record('reply', value);
    },
    async editReply(value) { interaction.replied = true; record('edit', value); },
    async deleteReply() { interaction.deleted = true; },
    async followUp(value) { record('followUp', value); },
    ...extra,
  };
  return { interaction, calls };
}

export async function run(command, input, extra) {
  const { calls, interaction } = mockInteraction(input, extra);
  await command.execute(interaction);
  return { calls, reply: calls.at(-1)?.value, embed: calls.at(-1)?.value?.embeds?.[0] };
}

export function fail(status) {
  return new Response(null, { status });
}
