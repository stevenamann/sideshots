# SideShots

Screenshot a post about a secret game spot. SideShots reads it with Claude and turns every spot into a side quest you can check off. Mobile first, installable as a PWA, with accounts and share links.

## Stack

- **Front end:** Vite, plain JavaScript, `vite-plugin-pwa` (manifest, service worker, offline app shell)
- **Back end:** Supabase (auth, Postgres with row level security, private storage bucket `shots`)
- **AI:** Supabase Edge Function `read-shot` calls the Claude API (`claude-opus-5-5`) with the screenshots

## Run it

```bash
npm install
npm run dev      # http://localhost:5190
npm run build    # outputs dist/
```

The Supabase URL and publishable key are built in. Override them with `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (see `.env.example`).

## Deploy (Vercel or Netlify)

1. Import this repo. Build command `npm run build`, output folder `dist`. No rewrites are needed.
2. In Supabase, open **Authentication > URL Configuration**. Set **Site URL** to your live production URL and add it to **Redirect URLs**. Confirmation and password reset emails link there.
3. On Vercel, open **Settings > Deployment Protection** and turn **Vercel Authentication** off (or limit it to preview deployments). Otherwise visitors who aren't signed in to your Vercel team, including anyone opening an email link, get a Vercel login page.

## Google Analytics

GA4 is on by default with the SideShots property `G-185BQYF0GG`. It stays off on localhost and LAN addresses so testing doesn't skew reports. To use a different property, set `VITE_GA_MEASUREMENT_ID` in your host's environment variables and redeploy; set it to `off` to disable analytics. `src/analytics.js` sends each screen as a page view (`#landing`, `#my_games`, `#board/<game>`, `#auth_up` and so on) plus events: `game_add`, `game_open`, `game_delete`, `shot_drop`, `shot_read`, `quest_add`, `quest_done`, `theme_change`, `sign_up`, `login`, `upsell_show`, `share`, `share_link_create`, `shared_open`, `copy_to_board`, `install_prompt`, `app_installed`, `board_import`, `board_export`, `guest_boards_moved`. The user property `account` is `guest` or `member`. Share tokens, emails and gamer tags are never sent, and Google signals and ad personalization are off.

## Guest play

New visitors start right away with no account. Their boards live on the device (localStorage, screenshots in IndexedDB) and are capped at one game and 25 spots (`GUEST_GAMES`, `GUEST_SPOTS` in `src/main.js`). Sharing needs an account. When a guest makes an account or signs in on that device, their boards move into the account and the device copy is cleared (`src/local.js`, `moveGuestBoards` in `src/main.js`).

## Turn on the AI

The `read-shot` function needs an Anthropic API key:

Supabase dashboard > **Edge Functions > Secrets** > add `ANTHROPIC_API_KEY`.

Optional: `DAILY_SHOT_LIMIT` (default 30 screenshots per user per day) caps your API bill. Guests are limited by `GUEST_SHOT_LIMIT` (default 6 per network per day) and `GUEST_DAILY_TOTAL` (default 300 across all guests per day). The function is deployed with `verify_jwt` off so guests can call it; it checks signed-in users itself.

## How it fits together

| Piece | Where |
|---|---|
| Board, themes, editor | `src/main.js`, `src/themes.js`, `src/style.css` |
| Image shrinking (1600px JPEG) | `src/images.js` |
| AI function | `supabase/functions/read-shot/index.ts` |
| Schema, policies, storage | `supabase/migrations/` |

- **Game boards:** first run asks what you're playing and shows game tiles. Each game is its own board with its own theme (Settings > This board). The Games button switches boards.
- **Per-user data:** every row and screenshot folder is locked to its owner by row level security.
- **Sharing:** the Share button makes a link like `/?s=TOKEN`. Anyone with it gets a read-only view of every game board (no account needed). Signed-in friends can copy spots to their own board. "Stop sharing" turns the link and screenshot access off.
- **Moving boards:** Account > "Import a board file" takes a SideShots export (from the Claude preview or another account). "Download my board" makes one.
