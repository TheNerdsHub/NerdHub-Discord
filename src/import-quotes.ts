import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { parse } from 'csv-parse';
import 'dotenv/config';
import { createApiFetch } from './lib/api-request.js';
import { normalizeQuote, parseQuote } from './lib/quote-text.js';
import type { QuoteParseResult } from './types.js';

const requiredColumns = [
  'guild_id', 'channel_id', 'channel_name', 'message_id', 'timestamp',
  'author_id', 'author_display_name', 'content',
] as const;
type CsvRow = Record<typeof requiredColumns[number], string> & {
  quote_text?: string;
  quoted_persons_json?: string;
};
type ImportQuote = QuoteParseResult & {
  guildId: string;
  channelId: string;
  messageId: string;
  discordUserId: string;
  channelName: string;
  submitter: string;
  timestamp: string;
};
const discordId = /^[1-9]\d{16,19}$/;
const batchSize = 6;

function readQuote(row: CsvRow, record: number): QuoteParseResult | null {
  if (row.quote_text === undefined) return parseQuote(row.content);
  // A reviewed CSV is an explicit selection. Never re-parse a rejected row.
  const quoteText = row.quote_text.trim();
  const persons = row.quoted_persons_json?.trim();
  if (!quoteText && !persons) return null;
  let names: unknown;
  try {
    names = JSON.parse(persons ?? '');
  } catch (error) {
    throw new Error(`Invalid quoted_persons_json in CSV record ${record}`, { cause: error });
  }
  if (!quoteText || !Array.isArray(names) || !names.every((name: unknown) => typeof name === 'string' && name.trim())) {
    throw new Error(`Expected quote text and a JSON list of speakers in CSV record ${record}`);
  }
  return normalizeQuote({ quoteText, quotedPersons: names as string[] });
}

async function submitQuote(apiFetch: ReturnType<typeof createApiFetch>, quote: ImportQuote) {
  let response: Response;
  try {
    response = await apiFetch('/api/Quotes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      body: JSON.stringify(quote),
    });
  } catch (error) {
    throw new Error(`Could not reach NerdHub for message ${quote.messageId}: ${String(error)}`, { cause: error });
  }
  await response.body?.cancel();
  if (response.status === 201) return 'imported';
  if (response.status === 200) return 'duplicate';
  throw new Error(`NerdHub returned HTTP ${response.status} for message ${quote.messageId}`);
}

async function main() {
  const [file, ...extra] = process.argv.slice(2);
  if (!file || extra.length) throw new Error('Usage: npm run import:quotes -- <quotes.csv>');

  const token = process.env.NERDHUB_API_TOKEN?.trim();
  const apiUrl = URL.parse(process.env.API_URL_INTERNAL?.trim() ?? '');
  if (!token || !apiUrl || !['http:', 'https:'].includes(apiUrl.protocol) ||
      apiUrl.username || apiUrl.password || apiUrl.search || apiUrl.hash) {
    throw new Error('Set NERDHUB_API_TOKEN and API_URL_INTERNAL (the NerdHub base URL) in the environment or local .env');
  }

  const apiFetch = createApiFetch(apiUrl.href, token);
  let headerSeen = false;
  let reviewed = false;
  const parser = parse({
    bom: true,
    skip_empty_lines: true,
    columns: (header: string[]) => {
      if (new Set(header).size !== header.length || requiredColumns.some(column => !header.includes(column))) {
        throw new Error(`Expected a NerdHub export CSV with unique columns including ${requiredColumns.join(', ')}`);
      }
      if (header.includes('quote_text') !== header.includes('quoted_persons_json')) {
        throw new Error('Reviewed CSVs require both quote_text and quoted_persons_json');
      }
      reviewed = header.includes('quote_text');
      headerSeen = true;
      return header;
    },
  });

  let imported = 0;
  let duplicates = 0;
  let unrecognized = 0;
  let checked = 0;
  let nextReport = 250;
  const summary = () => `${imported} imported, ${duplicates} already present, ${unrecognized} ` +
    (reviewed ? 'skipped by review' : 'without a supported quote format');
  const flush = async (batch: ImportQuote[]) => {
    const results = await Promise.allSettled(batch.map(quote => submitQuote(apiFetch, quote)));
    for (const result of results) {
      if (result.status === 'fulfilled') {
        if (result.value === 'imported') imported++;
        else duplicates++;
      }
    }
    if (imported + duplicates >= nextReport) {
      console.log(`Import progress: ${summary()}.`);
      nextReport += 250;
    }
    batch.length = 0;
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason as unknown;
  };
  try {
    await pipeline(createReadStream(file), parser, async rows => {
      const batch: ImportQuote[] = [];
      for await (const value of rows) {
        const row = value as CsvRow;
        checked++;
        const quote = readQuote(row, checked);
        if (!quote) {
          unrecognized++;
          continue;
        }

        const { guild_id: guildId, channel_id: channelId, message_id: messageId, author_id: discordUserId } = row;
        const timestamp = new Date(row.timestamp);
        if (![guildId, channelId, messageId, discordUserId].every(id => discordId.test(id)) ||
            Number.isNaN(timestamp.getTime())) {
          throw new Error(`Invalid Discord ID or timestamp in CSV record ${checked}`);
        }

        batch.push({
          ...quote, guildId, channelId, messageId, discordUserId,
          channelName: row.channel_name,
          submitter: row.author_display_name,
          timestamp: timestamp.toISOString(),
        });
        if (batch.length === batchSize) await flush(batch);
      }
      if (batch.length) await flush(batch);
    });
    if (!headerSeen) throw new Error('The CSV has no header');
  } catch (error) {
    console.error(`Import progress: ${summary()}. Fix the error and rerun the same CSV to resume.`);
    throw error;
  }
  console.log(`Import complete: ${summary()}.`);
}

try {
  await main();
} catch (error) {
  console.error(`Quote import failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
