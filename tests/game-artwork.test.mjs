import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { mockApi, run } from './support.mjs';

const { env } = await import('../dist/config.js');
const { gameEmbed } = await import('../dist/lib/game-embed.js');
const { default: lookup } = await import('../dist/commands/games/getGame.js');
const { default: random } = await import('../dist/commands/games/randomGame.js');
const original = env.NERDHUB_PUBLIC_URL;
const id = '671ad0000000000000000017';
const cover = '/api/Games/by-id/' + id + '/cover';
const headerImage = cover + '?slot=header&v=123abc';
const portraitImage = cover + '?slot=portrait&v=123def';
const game = {
  id, appid: 42, name: 'Orbit', headerImage, portraitImage,
  headerCredit: { source: 'SteamGridDB', author: 'Purple Sun', imageId: '1' },
  portraitCredit: { source: 'SteamGridDB', author: 'Blue Moon', imageId: '2' },
};
const render = edits => gameEmbed({ ...game, ...edits }, {}, 'lookup').toJSON();

afterEach(() => {
  env.NERDHUB_PUBLIC_URL = original;
  mock.restoreAll();
});

test('both game commands prefer the credited header and fall back to the selected portrait', async () => {
  const prefix = 'https://hub.example.org/club';
  env.NERDHUB_PUBLIC_URL = prefix + '///';
  const result = { ...game };
  mockApi(() => Response.json({ game: result }));
  for (const command of [lookup, random]) {
    result.headerImage = headerImage;
    const first = await run(command, { appid: 42 });
    assert.equal(first.embed.image.url, prefix + headerImage);
    assert.match(first.embed.footer.text, /Purple Sun on SteamGridDB/);
    assert.doesNotMatch(first.embed.footer.text, /Blue Moon/);
    result.headerImage = null;
    const second = await run(command, { appid: 42 });
    assert.equal(second.embed.image.url, prefix + portraitImage);
    assert.match(second.embed.footer.text, /Blue Moon on SteamGridDB/);
    assert.doesNotMatch(second.embed.footer.text, /Purple Sun/);
  }
});

test('unshareable artwork, private previews and arbitrary local URLs cannot replace a public portrait', () => {
  for (const image of [
    '//example.org/image.png', '/api/session', cover + '?key=private', cover + '?slot=portrait',
    cover + '?slot=header&v=abcd#private', cover + '/../editor', cover + '/%2e%2e/editor',
    '/api/Games/by-id/' + id + '/steamgriddb/preview?key=private',
    'https://cdn2.steamgriddb.com/grid/not-a-local-cover.png',
  ]) {
    const embed = render({ headerImage: image });
    assert.equal(embed.image.url, 'https://hub.example.org' + portraitImage);
    assert.match(embed.footer.text, /Blue Moon/);
    assert.doesNotMatch(JSON.stringify(embed), /Purple Sun|private|editor|cdn2/);
  }
});

test('a remote provider header takes priority without inheriting the portrait credit', () => {
  const header = 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/42/header.jpg';
  const embed = render({ headerImage: header, headerCredit: null });
  assert.equal(embed.image.url, header);
  assert.doesNotMatch(embed.footer.text, /SteamGridDB|Blue Moon/);
  const preview = 'https://hub.example.org/api/Games/by-id/' + id + '/steamgriddb/preview?key=private';
  const fallback = render({ headerImage: preview, headerCredit: null });
  assert.equal(fallback.image.url, 'https://hub.example.org' + portraitImage);
  assert.match(fallback.footer.text, /Blue Moon on SteamGridDB/);
  assert.doesNotMatch(JSON.stringify(fallback), /private/);
});

test('without a public base, omit local art and its credit while retaining safe remote artwork', () => {
  env.NERDHUB_PUBLIC_URL = '';
  const missing = render({});
  assert.equal(missing.image, undefined);
  assert.doesNotMatch(missing.footer.text, /SteamGridDB/);
  const portrait = 'https://images.igdb.com/igdb/image/upload/t_cover_big/co42.jpg';
  const remote = render({ portraitImage: portrait, portraitCredit: undefined });
  assert.equal(remote.image.url, portrait);
  assert.doesNotMatch(remote.footer.text, /SteamGridDB/);
  for (const image of ['https://nerdhub.invalid/internal', 'https://user@example.org/secret', 'http://']) {
    const embed = render({ headerImage: image, headerCredit: null });
    assert.equal(embed.image, undefined);
    assert.doesNotMatch(JSON.stringify(embed), /nerdhub.invalid|secret|SteamGridDB/);
  }
});

test('a long artist credit stays on one line and leaves the embed within its text limit', () => {
  const embed = render({ headerCredit: { source: 'SteamGridDB', author: 'Aurora\r\n\u202e' + '夜'.repeat(500) },
    shortDescription: 's'.repeat(5000), genres: [{ description: 'Adventure '.repeat(60) }],
    platforms: { ['Windows'.repeat(50)]: true }, ownedBy: { steamId: Array(160).fill('missing') } });
  assert.match(embed.footer.text, /Aurora .* on SteamGridDB/);
  assert.doesNotMatch(embed.footer.text, /[\r\n\u202e]/);
  assert.ok(embed.footer.text.length <= 210);
  assert.ok(embed.fields.reduce((sum, field) => sum + field.name.length + field.value.length,
    embed.title.length + embed.description.length + embed.footer.text.length) <= 6000);
});
