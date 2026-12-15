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
2. In Supabase, open **Authentication > URL Configuration**. Set **Site URL** to your live URL and add it to **Redirect URLs**. Confirmation and password reset emails link there.

## Turn on the AI

The `read-shot` function needs an Anthropic API key:

Supabase dashboard > **Edge Functions > Secrets** > add `ANTHROPIC_API_KEY`.

Optional: `DAILY_SHOT_LIMIT` (default 30 screenshots per user per day) caps your API bill.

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
