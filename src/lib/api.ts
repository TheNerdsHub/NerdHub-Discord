import { env } from '../config.js';

export function publicUrl(path: string): string | undefined {
  const base = env.NERDHUB_PUBLIC_URL?.replace(/\/+$/, '');
  return base ? base + path : undefined;
}

export function apiFetch(path: string, options?: RequestInit): Promise<Response> {
  const headers = new Headers(options?.headers);
  if (env.NERDHUB_API_TOKEN) headers.set('Authorization', `Bearer ${env.NERDHUB_API_TOKEN}`);
  return fetch(`${env.API_URL_INTERNAL.replace(/\/+$/, '')}${path}`, { ...options, signal: options?.signal ?? AbortSignal.timeout(8000), headers });
}
