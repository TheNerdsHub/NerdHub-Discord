# NerdHub-Discord

[Member guide](https://github.com/TheNerdsHub/NerdHub-Docker/wiki/Member-guide) · [Full feature wiki](https://github.com/TheNerdsHub/NerdHub-Docker/wiki) · [Development notes for agents](AGENTS.md)

NerdHub's Discord.js bot looks up games, finds games a group can play, sends optional private price alerts, splits voice channels into teams, runs brackets, and collects quotes. It uses the NerdHub API for game data, account links, brackets, and quotes.

## Install the Bot

1. Install the app in your server with the `bot` and `applications.commands` scopes. Start with no server-wide management permissions. Grant the channel permissions below only where each feature runs. **The bot never needs Administrator.**
2. Under **Developer Portal → Bot → Privileged Gateway Intents**, enable **Server Members Intent** and **Message Content Intent**. The current client requests both at startup. Discord may require approval for a verified app. [Discord gateway intents](https://docs.discord.com/developers/events/gateway#privileged-intents)
3. Configure the environment and [register the commands](#run-and-register-commands). Under **Server Settings → Integrations**, restrict commands to the channels and roles that should use them.

## Commands and Minimum Permissions

For every row, the caller needs **View Channel** and **Use Application Commands** in the channel where they run the command, plus access under the server's integration settings. The table lists **additional** permissions. Square brackets mark optional arguments.

The bot replies through [Discord interaction webhooks](https://docs.discord.com/developers/interactions/receiving-and-responding#followup-messages). The slash commands do not post ordinary channel messages or need Manage Webhooks. Permissions for reading messages, reacting, and moving members apply separately in the affected channels.

| Command | What it does | Caller | Bot |
| --- | --- | --- | --- |
| `/ping` | Replies with Pong. Five-second cooldown per user. | None | None |
| `/check-health` | Privately reports API readiness, latency, build information and the configured public API address. | None | None |
| `/getgame [appid] [name]` | Finds games by title or search alias, including other editions. Supply at least one argument. The Steam App ID takes precedence. | None | None |
| `/randomgame [genre] [platform]` | Picks a game. Filter by Action, Adventure, RPG or Strategy and by a platform group or a specific system. | None | None |
| `/sharedgame users:…` | Finds games for a list of names or Steam IDs. | None | None |
| `/sharedgame [channel] [mode]` | Finds games for a voice roster or shuffles two teams without moving anyone. | View Channel in the source | View Channel in the source |
| `/sharedgame channel_a:… channel_b:… [channel_c]` | Previews a split and moves connected players after confirmation. | [Voice permissions](#voice-permissions) | [Voice permissions](#voice-permissions) |
| `/shortlist [visibility]` | Previews up to five picks from the web planner. Use `visibility:channel` to post. | None | None |
| `/bracket status [bracket]` | Shows the selected event, otherwise the newest unfinished event or the most recent completed one. | None | None |
| `/bracket winner bracket:… match:… winner:…` | Records a winner for a ready matchup. | **Manage Server** | None |
| `/how-to-quote` | Privately shows examples for quoting a single speaker or a conversation. | None | None |
| `/find-quote search:…` | Privately searches the current server’s quotes by text, speaker or submitter. | None | None |
| `/random-quote` | Shows a random saved quote from this server. | None | None |
| `/quote-of-the-day` | Shows this server’s daily quote. | None | Optional **Attach Files** for a scenic poster. |
| `/quote-status` | Privately shows the server's monitoring configuration. | **Administrator** | None |
| `/set-quote-channel channel:…` | Privately configures one text channel or category. | **Administrator** | None to configure. See [Quote Capture](#quote-capture) to collect messages. |

The two quote administration commands check **Administrator** at execution as well as declaring [default member permissions](https://docs.discord.com/developers/interactions/application-commands#permissions). Delegating a command alone does not grant access. The bot checks **Manage Server** (`ManageGuild`) itself for `/bracket winner`, including autocomplete. Select **Enable Discord commands** when creating a master bracket in NerdHub. Use the web page to correct a recorded result. For competitive brackets the status includes the pick deadline and winner entry opens only after that deadline. The web board shows standings and corrections.

## Shared Games and Teams

Run `/sharedgame` in the text channel where the result should appear. The bot starts with a private reply. Errors, empty results, selection prompts, cancellations, timeouts, incomplete moves and account-link warnings stay private. Only a successful result is posted to the channel. That result can include player names and team assignments.

- **Choose the roster.** Join a voice channel or choose one in `channel`. Bots are skipped. Use `blacklist` for comma-separated, case-insensitive parts of spectators' usernames, global names or display names. For a game search without voice access, supply `users` with comma-separated nicknames, usernames or Steam IDs. Include at least two players.
- **Find Games** is the default mode (`games`). Use `limit` for 1–25 results (default 10). The default `max_buyers:0` prioritizes games that need no purchases. Allow 1 or 2 buyers to include compatible discounted copies. Use `mods:include` (default), `mods:off` or `mods:only`. Set `store` to restrict copies to one store. Use `compatibility:unknown` to include labeled, unverified combinations. Use `unverified:include` to add shared titles with unknown multiplayer support. Leave Mods at its default for this search. Enough players must own the same edition. Confirmed solo decisions and explicit exclusions still apply. Use `party_size` (2–100) to find a game for a subgroup, such as four out of seven players.
- **Shuffle Teams** (`teams`) splits the voice roster at random. Seven players split 4–3. With eight players, `team1_size:5` makes a 5–3 split. Both teams must have at least one player. Team mode needs no linked accounts.
- **Move players** by choosing two distinct voice channels in `channel_a` and `channel_b`. In team mode each team goes to its own channel. In game mode set `party_size` below the roster size, pick a game for A, and optionally add `channel_c` to share the remaining players with B. Only the caller can select a game or confirm the preview. Each prompt expires after two minutes. Players assigned to their current channel stay there.

Link Steam and Discord IDs under **Admin → Accounts**. Display handles in My Profile are independent. In **Admin → Games → Manage Games → Party Settings**, choose the edition and confirm native, mod-only, native plus mod, or solo. Record the player range, connection, copy requirement and compatible editions and stores for each mode. Add a tested version, installation audience and HTTPS guide when available. **Admin → Games → Party Play** prioritizes reported issues and commonly owned titles awaiting review.

Use **Edit Party Play** on a game’s details page or **Admin → Games → Party Play → Reviewed Games** to update an existing mode. Two or more distinct **Compatible Stores** confirm crossplay. An empty list keeps each store separate, and a single store restricts the mode to that store. Store aliases such as `PS` and `PlayStation` count as one. For merged games, also select the compatible editions.

**Add Free Version** can mark a mobile or other store version free, including ad-supported access with an optional ad-free price. `/sharedgame` names the free store and any optional upgrade. Choosing a different store excludes that free version.

The API checks actual editions, roster and mode before ranking and limiting results. A store Multiplayer tag is a review hint. Confirmed mod-only games qualify without it. Voice searches include online and remote play. Select in-person play in the web planner for LAN or local games. Players without linked accounts count toward the group size and can join free-to-claim or single-copy games. A group that owns compatible copies can play even if no price was found. The preview keeps the selected host and identifies any missing copies before a voice move.

In **Game Night**, select players, systems and constraints. Save up to five matches to the shared group shortlist. It stays available until a member replaces it. Use `/shortlist` to preview it privately and select **Post to this channel** to share. The list contains recommendations and setup details without the player roster.

### Voice Permissions

| Where | Bot and person running the command | Players |
| --- | --- | --- |
| Source, roster lookup or shuffle only | **View Channel** | Already in the channel |
| Source, moving players out | **View Channel** and **Move Members** | Already in the channel |
| Each destination receiving players | **View Channel**, **Connect** and **Move Members** | **View Channel** and **Connect** in their assigned destination |

The bot reads the roster through `Guilds`, `GuildVoiceStates` and `GuildMembers`. It does not join voice or need **Speak**. **Connect** lets Discord accept a move to a destination. It cannot make a disconnected person join a call. NerdHub checks access and channel capacity again before moving players. [Discord's member move requirements](https://docs.discord.com/developers/resources/guild#modify-guild-member)

If the full team list or move preview exceeds 4,096 characters, the bot asks privately for a smaller group before posting or moving anyone. Exclude spectators or choose a smaller call. It rechecks live voice state, permissions and capacity during a confirmed move.

Check both category and channel overrides for the bot, caller and players. Denying **View Channel** hides the channel, and denying **Connect** can suppress other voice permissions. Grant **Connect** in the source too if it doubles as a destination or a deny prevents moves. [Discord's implicit permissions](https://docs.discord.com/developers/topics/permissions#implicit-permissions)

### Private Price Alerts

Ask an administrator to [link your Discord account](https://github.com/TheNerdsHub/NerdHub-Docker/wiki/Link-Steam-or-Discord) or request a link in **My Profile** and set a target price in **Wishlists → Deals & Overlap**. In **Price Alerts**, check **Enable Price Alerts** and **Send Discord DMs**, then choose **Save Preferences**. Only new matches are sent. To stop DMs, clear **Send Discord DMs** and save. You keep your targets and web alerts. Disconnecting or revoking your Discord link also stops DMs. The bot sends a private digest to the linked account and never posts price alerts in a channel. If Discord blocks delivery, check your direct message permissions and linked account before enabling the option again.

The bot shows up to eight offers in one message, including the store, region and any sale end time. Open Price Alerts for the rest. With `NERDHUB_PUBLIC_URL` configured, the message links to `/wishlists?view=alerts` under that public base. Otherwise it gives the menu path.

Deploy the matching API with `NERDHUB_API_TOKEN` configured on the bot. No additional gateway intent or command registration is needed. The bot starts checking one minute after it connects. Each minute it handles up to five digests in sequence and skips overlapping checks. The API verifies the current opt-in, linked account, quiet hours and price freshness before each delivery. It handles retries and expired claims. Each message uses the API-provided nonce to reduce duplicates if an acknowledgement is lost.

### Quote of the Day

Each server draws from its own active quotes without repeats until its rotation is exhausted. The first request after midnight UTC starts a new day. Archiving or deleting the pick replaces it on the next request.

Grant the bot [**Attach Files**](https://docs.discord.com/developers/topics/permissions#permissions-bitwise-permission-flags) in channels where you want an illustrated reply. The existing command always includes a readable text embed. NerdHub renders the artwork locally, with no additional keys or scheduled messages. If permissions are missing, the artwork cannot fit the words or the poster service takes longer than 1.5 seconds, the bot sends the text alone. It checks for a changed quote before attaching any image. Existing Discord replies remain unchanged after edits.

### Quote Capture

`/quote-status` and `/set-quote-channel` list complete channel names and report how many more channels are monitored when the reply would exceed the Discord limit. A reply failure after saving will not repeat the write. Check status before trying again.

Give the bot **View Channel** in the selected text channel or each monitored text channel under the selected category. The bot uses `GuildMessages` and `MessageContent` to read new messages. For the receipt reaction, add **Read Message History** and **Add Reactions** there. The quote is saved before the bot attempts the reaction. [Discord's reaction permissions](https://docs.discord.com/developers/resources/message#create-reaction)

The bot scopes capture, search, random and daily reads to the Discord server. The website combines all servers and older quotes in this installation. The in-memory capture queue allows six concurrent tasks and 200 waiting messages. Transient configuration and save failures get up to three attempts. A failed reaction is logged separately. A restart can drop pending messages.

For a single speaker, send `"Just one more round." - Alice`. For multiple speakers, send one message with a quoted line per person.

```text
Alice: "One more round?"
Sam: "Only if we switch teams."
```

Both the bot and the importer accept straight or curly quotation marks. They normalize the capitalization of ordinary speaker names and dialogue labels. For example, `parker` and `PaRker` both become `Parker`. The words spoken and the logger's Discord ID stay intact. Use the web editor to merge separate names such as Alex and Alexander.

### One-time Quote History Export

From this repository, use the existing bot's `DISCORD_BOT_TOKEN` in your local `.env` or environment. The bot needs **View Channel** and **Read Message History** in each of the three channels and **Message Content Intent** enabled in the Discord Developer Portal. In Discord, enable Developer Mode and right-click the category to copy its ID.

```sh
npm ci
npm run build
npm run export:quotes -- CATEGORY_ID quotes.csv
```

The export requires exactly three direct text or announcement channels. It writes every available message, grouped by channel and newest first within each channel. The CSV includes original text, source IDs, message links, and attachment and embed metadata. Threads and deleted messages are outside the export, and attachment files are not downloaded. The command prints a count and the oldest timestamp per channel. Omit `quotes.csv` to use `quotes-CATEGORY_ID.csv`. Choose a fresh output path for each run.

When importing into a spreadsheet, treat Discord IDs and message content as text to preserve large IDs and prevent message text from being interpreted as formulas.

### One-time Quote History Import

Use the CSV from the export command. Set `API_URL_INTERNAL` to the NerdHub base URL reachable from this machine and `NERDHUB_API_TOKEN` to the shared bot API credential. Run `npm run build` first, then:

```sh
npm run import:quotes -- quotes.csv
```

The importer uses the same parser as live capture. It retains original message IDs and timestamps and reports imported quotes, existing quotes, and skipped messages. NerdHub skips duplicates by Discord server ID and message ID, including archived entries. If an import stops, fix the error and rerun the same CSV to finish the remaining messages.

For a manually reviewed file, keep the original columns and add both `quote_text` and `quoted_persons_json`. When those columns exist, only the reviewed values are imported. Leave both cells blank to skip the row. Enter the quote text and a JSON list such as `["Parker","Sam"]` to accept a row, or use `[]` if the speaker is unknown. Never let a spreadsheet round the Discord IDs. Keep exports private in `quote-exports/`, which Git and Docker ignore.

## Configuration

Copy `.env.example` to `.env` for local development. Keep secrets out of source control.

| Setting | Purpose |
| --- | --- |
| `DISCORD_BOT_TOKEN` | Required Discord bot token. |
| `API_URL_INTERNAL` | Required API origin reachable from the bot, such as `http://app:8080` in Compose or `http://localhost:5172` for host development. All requests, including health checks, go here. |
| `NERDHUB_API_TOKEN` | Shared machine credential matching the backend's `Auth__DiscordApiToken`. Required for protected API operations. Compose supplies it to both services. |
| `NERDHUB_PUBLIC_URL` | Optional HTTP or HTTPS base URL members use, such as `https://hub.example.org` or `http://localhost:5173` in local Vite development. An empty value disables public links. Include any deployment path prefix. Omit `/api`, credentials, query parameters and fragments. |
| `DISCORD_VERSION_PORT` | Optional port for the bot's version endpoint. |

In `/randomgame` and `/getgame`, **Platforms** shows the selected edition’s availability groups from **Admin → Platforms & Stores**. A matched Steam game can include platforms and stores discovered through IGDB. **Storefronts** links to that edition’s product pages. If a merged edition has a different name, **Edition** identifies it under the main title. Older API responses fall back to configured system labels.

Choose a group such as **Nintendo** in `/randomgame` to include games with a Nintendo store link. Choose **Nintendo Switch 2** to require evidence for that system. When you set a genre too, both filters must match the same edition.

**Owned By** covers the combined game across editions. Linked accounts appear by display name. Additional named owners count toward the total while their names stay out of the channel. Check the game’s Party Play settings for crossplay.

With `NERDHUB_PUBLIC_URL` set, the title of a `/randomgame` or `/getgame` result opens the NerdHub game page. The same setting links `/bracket status` to the bracket and lets `/check-health` display the public `/api/Version/ready` URL. If omitted, game titles fall back to Steam when available, bracket links show a relative path, and health checks withhold the internal address.

Both game commands show the header when available and fall back to the portrait. For saved SteamGridDB art, the footer credits the artist. Discord needs a reachable `NERDHUB_PUBLIC_URL` to display images hosted by NerdHub. Without it, the bot skips local artwork and can still show images hosted by Steam or IGDB.

## Run and Register Commands

Use Node.js 26 and npm. For local development, run `npm ci` followed by `npm run dev`. For a compiled deployment, supply the Discord application ID as the first argument. Supply the guild ID for server-only registration or omit it for global commands.

```sh
npm ci
npm run build
node dist/deploy-commands.js <client-id> [guild-id]
npm start
```

Gateway startup and registration use the same command discovery. An empty command tree, a malformed command or a duplicate name stops loading before registration.

Re-register in the same scope after command definitions change. This adds `/how-to-quote`, updates the options for `/shortlist`, `/find-quote` and `/sharedgame`, and removes retired commands such as `/link-steam`. To build the Docker image, run `docker build -f Dockerfile.discordbot -t nerdhub-discord .`.

For the Platforms & Stores upgrade, deploy the matching API and bot, then register once in the existing scope. Verify that `/randomgame platform` and `/sharedgame store` suggest configured names when you type a name or alias. Both commands read suggestions from `GET /api/platforms`. Future changes in **Admin → Platforms & Stores** take effect without registering commands again.

Run `npm run typecheck`, `npm run lint` and `npm test` before shipping. Tests build the bot and simulate interactions, API calls, private price alerts, quote capture and command registration without logging in to Discord.

Production builds are paired with the unified app by [NerdHub-Docker](https://github.com/TheNerdsHub/NerdHub-Docker#publishing-and-rollout). The release suite starts the compiled bot with `--smoke-test` to validate its command set, app readiness and matching version without connecting to Discord.
