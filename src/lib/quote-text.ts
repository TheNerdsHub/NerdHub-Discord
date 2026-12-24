import type { QuoteParseResult } from '../types.js';

function namePart(part: string): string {
  if (/^\p{Lu}{2}$/u.test(part) || /^(?:III|VII|VIII)$/u.test(part)) return part;
  // Preserve common family name prefixes and initials such as J.P.
  const prefix = /^(?:Mc|Mac)(?=\p{Lu}\p{Ll}+$)/u.exec(part)?.[0] ?? '';
  return prefix + part.slice(prefix.length).toLowerCase().replace(/^\p{L}/u, letter => letter.toUpperCase());
}

export function normalizeSpeaker(raw: string): string {
  const label = raw.trim().normalize('NFC').replace(/\s+/gu, ' ');
  // A speaker label can also be a handle, stage direction or full description.
  if (!/^[\p{L}\p{M}.'’-]+(?: [\p{L}\p{M}.'’-]+){0,2}$/u.test(label)) return label;
  if (/\b(?:from|in|at|with|to|the|of|my|our)\b/iu.test(label)) return label;
  return label.replace(/\p{L}[\p{L}\p{M}]*/gu, (word, index: number) => {
    if (/^s$/i.test(word) && /['’]/u.test(label.charAt(index - 1))) return 's';
    if (label.includes(' ') && /^\p{Lu}{3}$/u.test(word)) return word;
    return namePart(word);
  });
}

export function normalizeQuote(quote: QuoteParseResult): QuoteParseResult {
  const names = new Map(quote.quotedPersons.map(name => [name, normalizeSpeaker(name)]));
  const quotedPersons = [...new Set(names.values())].filter(Boolean);
  // Only touch explicit dialogue labels. Keep spelling and case inside speech.
  const quoteText = quote.quoteText.includes('\n')
    ? quote.quoteText.replace(/^([^:\r\n]+)(?=: ["“])/gmu, label => names.get(label) ?? label)
    : quote.quoteText;
  return { quoteText, quotedPersons };
}

function parseDialogue(content: string, speakerLine: RegExp): QuoteParseResult | null {
  const lines = content.split('\n').filter(line => line.trim());
  if (lines.length < 2) return null;

  const quotedPersons = new Set<string>();
  const quoteParts: string[] = [];
  for (const line of lines) {
    const match = speakerLine.exec(line);
    const person = match?.[1]?.trim();
    const text = (match?.[2] ?? match?.[3])?.trim();
    if (!person || !text) return null;
    quotedPersons.add(person);
    quoteParts.push(`${person}: "${text}"`);
  }

  return { quoteText: quoteParts.join('\n'), quotedPersons: [...quotedPersons] };
}

function parseAttributedQuote(content: string): QuoteParseResult | null {
  const trimmed = content.trim();
  const attributed = /^(?:"([\s\S]+)"|“([\s\S]+)”)\s*[-–—]\s*([^\r\n]+)$/u.exec(trimmed);
  const quoteText = (attributed?.[1] ?? attributed?.[2])?.trim();
  const person = attributed?.[3]?.trim();
  if (quoteText && person) return { quoteText, quotedPersons: [person] };

  const wrappedDialogue = /^(?:"([\s\S]+)"|“([\s\S]+)”)$/u.exec(trimmed);
  const dialogue = wrappedDialogue?.[1] ?? wrappedDialogue?.[2];
  if (dialogue) return parseDialogue(dialogue, /^([^:\r\n]{1,80}):[ \t]+(.+)$/u);

  return parseDialogue(trimmed, /^([^:]+):\s*(?:"(.*)"|“(.*)”)\s*$/u);
}

export function parseQuote(content: string): QuoteParseResult | null {
  const parsed = parseAttributedQuote(content);
  return parsed && normalizeQuote(parsed);
}

export function quoteDescription(value: string): string {
  const text = value.trim();
  if (/^[^:\n]+:\s*["“]/u.test(text)) return text.slice(0, 4096);
  if (/^(?:"[\s\S]*"|“[\s\S]*”)$/u.test(text)) {
    return text.slice(0, 4095) + (text.length > 4095 ? text.slice(-1) : '');
  }
  return `"${text.slice(0, 4094)}"`;
}
