export function quoteDescription(value: string): string {
  const text = value.trim();
  if (/^[^:\n]+:\s*["“]/u.test(text)) return text.slice(0, 4096);
  if (/^(?:"[\s\S]*"|“[\s\S]*”)$/u.test(text)) {
    return text.slice(0, 4095) + (text.length > 4095 ? text.slice(-1) : '');
  }
  return `"${text.slice(0, 4094)}"`;
}
