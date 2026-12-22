# Team Splitter Wheel 🎡

Split people into **equal teams** with a lotto-style spinning wheel. Participants scan a QR code on their phones, enter their full name, and spin. The team is decided on the server *before* the wheel animates, so the wheel always lands on the team that was actually assigned.

- **Equal teams:** shuffled-bag round-robin. All team names go into a bag, are shuffled, and are handed out one per spin; when the bag is empty it is refilled and reshuffled. Team sizes never differ by more than 1, and the order still feels random.
- **No race conditions:** the Supabase RPC `assign_team` locks the session row (`SELECT … FOR UPDATE`), so simultaneous spins are processed one at a time.
- **Unique names:** names are normalized (trimmed, inner whitespace collapsed, lower-cased). If someone enters a name that already has a team (for example from another device), they see their saved team and the wheel does not spin again.
- **Refresh protection:** the assignment is saved in `localStorage` under `team_splitter_v1_<sessionId>`. On reload it is checked against the backend; if the admin reset the session, the saved entry is cleared and the person can spin again.
- **Admin page:** create/edit sessions with any number of teams (≥ 2), optional admin PIN, QR code generated in the browser from the current URL, projector / full-screen QR, copy join URL, download QR, live team breakdown (realtime + polling + manual refresh), CSV export, and reset with confirmation.
- **Hosting:** static build for free GitHub Pages, with relative asset paths (`base: './'`) and query-string routing (`?session=…`, `?admin=1`), so refreshes never 404.
- **Local Demo Mode:** if the Supabase env vars are not set, the app stores everything in `localStorage` with the same rules. This is handy for trying it out, but data is not shared between devices.

## Local development

```bash
npm install
npm run dev
```

Open http://localhost:5173/?admin=1 to create a session, then use the QR code or join URL.

Other scripts:

```bash
npm run build      # type-check + production build into dist/
npm run preview    # preview the production build
npm test           # shuffled-bag balance + unique-name tests
```

## Supabase setup (shared data across devices)

1. Create a free project at https://supabase.com.
2. Open **SQL Editor → New query**, paste the contents of [`supabase/schema.sql`](supabase/schema.sql), and click **Run**. The script is safe to re-run.
3. Open **Project Settings → API** and copy the **Project URL** and the **anon public** key.
4. For local development, copy `.env.example` to `.env.local` and fill in:

   ```env
   VITE_SUPABASE_URL=https://YOUR-PROJECT.supabase.co
   VITE_SUPABASE_ANON_KEY=YOUR-ANON-KEY
   ```

5. Restart `npm run dev`. The admin page pill should show **Supabase Live**.

### Database overview

| Object | Purpose |
| --- | --- |
| `sessions` | `id`, `title`, `teams` (jsonb array), `bag` (remaining shuffled teams), optional `admin_pin` |
| `participants` | one row per person per session, `unique (session_id, normalized_name)` |
| `assign_team(session, name)` | atomic assignment / lookup, returns `{ team_name, display_name, already_assigned }` |
| `upsert_session(...)` | create or edit a session (PIN checked if one is set) |
| `get_session_public(session)` | title + teams for the participant page (never exposes the PIN or bag) |
| `get_session_details(session, pin)` | admin breakdown including participants |
| `reset_session_participants(session, pin)` | clears participants and the bag |
| `lookup_participant(session, name)` | verifies a saved assignment on reload |

Security notes: Row Level Security is enabled. The anon key can read participant rows and the non-secret session columns (`id`, `title`, `teams`, `created_at`); it cannot read `admin_pin` or `bag`, and cannot write to the tables directly. All writes go through `SECURITY DEFINER` functions. Set an admin PIN if you want to stop participants from editing or resetting a session whose ID they know. Anyone who can read `participants` can see participant names, which is normal for this kind of event app.

## Deploy to GitHub Pages

1. Push this project to a GitHub repository.
2. In the repository, go to **Settings → Pages** and set **Source** to **GitHub Actions**.
3. (Optional, for Supabase) Go to **Settings → Secrets and variables → Actions** and add:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
4. Push to `main` (or run the workflow manually). [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) builds and publishes the site.
5. Your site is served at `https://<user>.github.io/<repo>/`.

## Using it at an event

1. Open `https://<user>.github.io/<repo>/?admin=1`.
2. Enter a title, a session ID (e.g. `friday-games`), the team names, and optionally an admin PIN. Click **Create session**.
3. Click **Projector / Full-Screen QR** and show it on the big screen.
4. Participants scan it, which opens `…/?session=friday-games`, type their full name and spin.
5. Watch the team breakdown update live; export CSV or reset for another round.

## Project structure

```
index.html
vite.config.ts            # base: './' for GitHub Pages subpaths
src/
  App.tsx                 # query-string routing (?session=, ?admin=1)
  pages/ParticipantPage.tsx
  pages/AdminPage.tsx
  components/Wheel.tsx    # SVG lotto wheel + landing rotation math
  components/Confetti.tsx
  lib/assignment.ts       # shuffled-bag round-robin + name normalization
  lib/store.ts            # Supabase store + localStorage fallback + saved assignment helpers
  index.css
supabase/schema.sql
scripts/test-assignment.mjs
.github/workflows/deploy.yml
```
