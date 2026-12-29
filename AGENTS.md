# NerdHub Discord

The Discord.js v14 gateway bot uses strict TypeScript, ESM and Node 26. The [command reference](https://github.com/TheNerdsHub/NerdHub-Docker/wiki/Discord-commands) and [README](README.md) cover member actions, setup and permissions.

## Develop and test

- Install with `npm ci`. Run `npm run typecheck`, `npm run lint` and `npm test`. The tests compile with `tsc` and exercise `dist/` using mocks. Edit `src/` and the tests, leaving generated output alone.
- `npm run format` rewrites source using Prettier. `npm run build` compiles, `npm run dev` starts a watched gateway client and `npm start` runs the compiled client.
- Use the sibling `NerdHub-Docker` integration suite for the API contract and offline bot smoke test. Live gateway starts, registrations, message imports and member moves affect Discord or stored data. Keep routine verification offline.

## Code conventions

- Each module in `src/commands/<category>/` default-exports a `Command` with slash-command `data` and async `execute`. The runtime loader and registration share discovery. Events default-export `name`, optional `once` and `execute`. Use explicit `.js` imports and type-only imports where appropriate.
- Validate settings in `src/config.ts` with Zod. Keep `.env.example` aligned and credentials out of logs. Use the Pino logger, per-user per-command cooldowns in `src/lib/cooldowns.ts` and `\uXXXX` escapes for emoji in TypeScript.
- Use `apiFetch` for NerdHub requests. `API_URL_INTERNAL` targets the API on port 5172 in host development or `http://app:8080` in Compose. Build member links with `publicUrl` and handle a blank or absent `NERDHUB_PUBLIC_URL`.
- Check caller and bot permissions, keep previews private and recheck mutable voice state before moves. Scope quote reads to the current server. Test Discord response limits and distinguish a failed write from a failed reply.
