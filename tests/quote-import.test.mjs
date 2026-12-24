import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { parseQuote } from '../dist/lib/quote-text.js';

const exec = promisify(execFile);

test('normal capture and CSV import normalize speakers while preserving speech', () => {
  assert.deepEqual(parseQuote('“pArKeR said HI!” – PaRker'), {
    quotedPersons: ['Parker'], quoteText: 'pArKeR said HI!',
  });
  assert.deepEqual(parseQuote('parker: "ABC"\nPaRker: “abc”\nÉLISE: "pArKeR!"'), {
    quotedPersons: ['Parker', 'Élise'], quoteText: 'Parker: "ABC"\nParker: "abc"\nÉlise: "pArKeR!"',
  });
  for (const [alias, canonical] of [
    ['dr.   sMith', 'Dr. Smith'], ['aNNe-mARie', 'Anne-Marie'], ["o'NEILL", "O'Neill"],
    ['McArthur', 'McArthur'], ['PJ', 'PJ'], ['<@123>', '<@123>'], ['somebody_online', 'somebody_online'],
    ['PARKER JONES', 'Parker Jones'], ['PaRKER jOnES', 'Parker Jones'], ['PHS valedictorian', 'PHS Valedictorian'],
    ['My eSports Teacher', 'My eSports Teacher'],
  ]) assert.deepEqual(parseQuote('"Hi!" - ' + alias).quotedPersons, [canonical]);
  assert.equal(parseQuote('regular chat - parker'), null);
});

test('quote import preserves Discord identity and resumes without duplicating an interrupted import', async t => {
  const guildId = '100000000000000001';
  const channelId = '100000000000000002';
  const authorId = '100000000000000003';
  const firstId = '100000000000000004';
  const secondId = '100000000000000005';
  const timestamp = '2020-01-02T03:04:05.000Z';
  const stored = new Map();
  let rejectSecond = true;
  const server = createServer(async (request, response) => {
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/api/Quotes');
    assert.equal(request.headers.authorization, 'Bearer fixture-api-token');
    let body = '';
    for await (const chunk of request) body += chunk;
    const quote = JSON.parse(body);
    assert.equal(quote.guildId, guildId);
    assert.equal(quote.channelId, channelId);
    assert.equal(quote.discordUserId, authorId);
    assert.equal(quote.timestamp, timestamp);
    assert.ok([firstId, secondId].includes(quote.messageId));
    if (quote.messageId === secondId && rejectSecond) {
      response.writeHead(503).end();
    } else if (stored.has(quote.messageId)) {
      response.writeHead(200).end();
    } else {
      stored.set(quote.messageId, quote);
      response.writeHead(201).end();
    }
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');

  const folder = await mkdtemp(join(tmpdir(), 'nerdhub-import-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const csv = join(folder, 'quotes.csv');
  const row = (id, content) => [guildId, channelId, 'quotes', id, timestamp, authorId, 'Test, User', content];
  const rows = [
    ['guild_id', 'channel_id', 'channel_name', 'message_id', 'timestamp', 'author_id', 'author_display_name', 'content'],
    row(firstId, 'Alice: "One, two"\nBob: "Three"'),
    row('100000000000000006', 'Ordinary channel chat'),
    row(secondId, '“One more round?”\n— Sam'),
  ];
  const writeRows = records => writeFile(csv, records.map(fields =>
    fields.map(field => `"${field.replaceAll('"', '""')}"`).join(',')).join('\r\n'));
  await writeRows(rows);
  const run = () => exec(process.execPath, ['dist/import-quotes.js', csv], {
    env: {
      ...process.env,
      DISCORD_BOT_TOKEN: '',
      DOTENV_CONFIG_PATH: '/nerdhub/no-dotenv-for-tests',
      NERDHUB_API_TOKEN: 'fixture-api-token',
      API_URL_INTERNAL: `http://127.0.0.1:${server.address().port}`,
    },
  });

  await assert.rejects(run(), error => {
    assert.match(error.stderr, /1 imported, 0 already present, 1 without a supported quote format/);
    assert.match(error.stderr, new RegExp(`HTTP 503 for message ${secondId}`));
    return true;
  });
  assert.equal(stored.get(firstId).quoteText, 'Alice: "One, two"\nBob: "Three"');
  assert.deepEqual(stored.get(firstId).quotedPersons, ['Alice', 'Bob']);
  assert.equal(stored.get(firstId).submitter, 'Test, User');

  rejectSecond = false;
  assert.match((await run()).stdout, /1 imported, 1 already present, 1 without a supported quote format/);
  assert.equal(stored.get(secondId).quoteText, 'One more round?');
  assert.deepEqual(stored.get(secondId).quotedPersons, ['Sam']);
  assert.match((await run()).stdout, /0 imported, 2 already present, 1 without a supported quote format/);
  assert.equal(stored.size, 2);

  stored.clear();
  await writeRows([
    [...rows[0], 'quote_text', 'quoted_persons_json'],
    [...row(firstId, 'Attribution follows in another post'), 'Quote with a comma, and a newline\nkept.', '["PaRker","parker"]'],
    [...row(secondId, 'Unattributed'), 'No speaker supplied', '[]'],
    [...row('100000000000000006', '"Rejected by reviewer" - Someone'), '', ''],
  ]);
  assert.match((await run()).stdout, /2 imported, 0 already present, 1 skipped by review/);
  assert.match((await run()).stdout, /0 imported, 2 already present, 1 skipped by review/);
  assert.equal(stored.get(firstId).quoteText, 'Quote with a comma, and a newline\nkept.');
  assert.deepEqual(stored.get(firstId).quotedPersons, ['Parker']);
  assert.deepEqual(stored.get(secondId).quotedPersons, []);
  assert.equal(stored.size, 2);
  await writeRows([[...rows[0], 'quote_text'], [...rows[1], 'Incomplete columns']]);
  await assert.rejects(run(), { stderr: /require both quote_text and quoted_persons_json/ });
});
