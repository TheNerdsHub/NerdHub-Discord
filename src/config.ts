import { z } from 'zod';
import 'dotenv/config';

const publicUrl = z.preprocess(
  (value) => (typeof value === 'string' && !value.trim() ? undefined : value),
  z
    .url({ protocol: /^https?$/ })
    .refine((value) => {
      const url = URL.parse(value);
      // Even a trailing ? or # would capture paths appended to this base.
      return !!url && !url.username && !url.password && !/[?#]/.test(url.href);
    }, 'Use the browser-facing NerdHub base URL without credentials, query, or fragment')
    .optional(),
);

const envSchema = z.object({
  DISCORD_BOT_TOKEN: z.string().min(1, 'DISCORD_BOT_TOKEN is required'),
  API_URL_INTERNAL: z.url('API_URL_INTERNAL must be a valid URL'),
  NERDHUB_PUBLIC_URL: publicUrl,
  NERDHUB_API_TOKEN: z.string().min(1).optional(),
  DISCORD_VERSION_PORT: z.coerce.number().int().min(1).max(65535).optional(),
});

function validateEnv() {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    console.error('Invalid environment variables:');
    for (const issue of result.error.issues) {
      console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
    }
    process.exit(1);
  }

  return result.data;
}

export const env = validateEnv();
