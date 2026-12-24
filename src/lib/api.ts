import { env } from '../config.js';
import { createApiFetch } from './api-request.js';

export function publicUrl(path: string): string | undefined {
  const base = env.NERDHUB_PUBLIC_URL?.replace(/\/+$/, '');
  return base ? base + path : undefined;
}

export const apiFetch = createApiFetch(env.API_URL_INTERNAL, env.NERDHUB_API_TOKEN);
