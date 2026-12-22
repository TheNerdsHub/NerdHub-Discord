# NerdHub-Discord

Discord bot for the NerdHub application, built with Discord.js v14 and TypeScript. The bot uses slash commands for all interactions and integrates with the NerdHub-Backend to fetch game data and monitor quotes.

## Features

- **Random Game Suggestions**: Get a random game suggestion from the NerdHub library, with filters for genres and platforms.
- **Game Details**: Fetch and display detailed information for a specific game by App ID or name.
- **Shared Games and Teams**: Use `/sharedgame` to find games for your voice channel or shuffle its players into two teams. List spectators in `blacklist` to exclude them from either mode.
- **Brackets** — Enter the Discord server ID when creating a master bracket in NerdHub. Anyone in that server can use `/bracket status` to show the newest unfinished bracket, or the newest completed one when all are finished. Use the optional `bracket` picker to select a specific event. Members with Manage Server can use `/bracket winner` and select the bracket, match number, and winning entrant. Use the web page for corrections.
- **Quote System**: Monitor designated channels for quotes, randomly fetch quotes, and see the quote of the day.
- **Steam accounts** — Manage Steam and Discord IDs in the NerdHub admin console. Re-register commands after upgrading to remove the old self-link command.

## Tech Stack
- **Runtime:** Node.js 26 LTS
- **Language:** TypeScript
- **Framework:** Discord.js v14
- **Validation:** Zod (env config)
- **Logging:** Pino (structured JSON)

## Getting Started

### Shared games and teams

- `/sharedgame` recommends games whose configured player range includes the whole group. Set that range under **Admin → Manage Games → Party settings** in NerdHub. Games without a saved range are skipped because Steam category tags do not specify capacity.
- Free-to-claim Steam games can qualify without a prior owner or a linked Steam account. They never count against `max_buyers`.
- Use `party_size:4` to look for a four-player game within a larger roster. Results show available owners and how many additional copies the smaller group needs.
- Party settings can record a higher maximum with a mod and whether the host or everyone needs to install it. Discord flags the mod requirement when the requested group exceeds the unmodded maximum.
- For games that need a copy per player, the bot checks ownership and can show verified Steam sales where up to two players need to buy. Use `max_buyers:0` to skip purchase suggestions. For party games where a single copy is enough, the bot shows an owner who can host. Players without a linked Steam account still count toward the party and can join single-copy games.
- Choose **Shuffle teams** for `mode` to randomize the current voice channel. The default split is 4–4 for eight players and 4–3 for seven. Set `team1_size:5` with eight players for a 5–3 split. Team shuffling uses the voice roster and works without linked Steam accounts.
- To move shuffled teams, choose your gaming channels in `channel_a` and `channel_b`, then confirm **Move players**. Players assigned to the channel they’re already in stay there.
- To split for a game, set a smaller `party_size` and select `channel_a` and `channel_b`, with `channel_c` optional. Pick a game from the results. The group for that game goes to Channel A, and everyone else is split across the other selected channels to pick their own games. The preview names the host or buyers when needed.
- Only the person who ran the command can confirm. They and the bot need **Move Members** in the source and **View Channel**, **Connect**, and **Move Members** in each destination used for moves. Bots and blacklisted spectators stay put.

### Prerequisites

- [Node.js](https://nodejs.org/) (v26 LTS for deployment)
- [npm](https://www.npmjs.com/)
- A Discord Bot Token

### Configuration

1. Create a `.env` file in the root of the project (see `.env.example`).
2. Add the following environment variables to the `.env` file:
   ```env
   DISCORD_BOT_TOKEN="your-discord-bot-token-here"
   DISCORD_CLIENT_ID="your-discord-client-id"
   API_URL_INTERNAL="http://localhost:5000"
   NERDHUB_PUBLIC_URL="https://hub.example.org"
   NERDHUB_API_TOKEN="same-shared-credential-as-the-app"
   ```

### Development

Set `NERDHUB_PUBLIC_URL` to the address members use to open NerdHub. If omitted, status embeds show the bracket path. Re-register commands after upgrading to enable `/bracket status` for server members.

Run `npm test` to build the bot and exercise every slash command, event registration,
interaction dispatch, quote capture, and command deployment in the Node test runner.
The tests use simulated Discord interactions and API responses without logging into Discord.

1. **Install dependencies:**
   ```bash
   npm install
   ```
2. **Start the hot-reload dev server:**
   ```bash
   npm run dev
   ```

### Build & Production

1. **Deploy slash commands** using the application ID and the same guild ID as before. Omit the guild ID for global registration.
   ```bash
   npm run build
   node dist/deploy-commands.js <client-id> [guild-id]
   ```
2. **Start the compiled bot:**
   ```bash
   npm start
   ```

## Docker

Uses a multi-stage build to compile TS into a slim production image.
```bash
docker build -f Dockerfile.discordbot -t nerdhub-discord .
```

When the backend and bot run through NerdHub Compose, the bot uses `http://app:8080`.
Set `NERDHUB_API_TOKEN` to the app's shared machine credential. The Discord bot token
is a separate credential used only to connect to Discord.
