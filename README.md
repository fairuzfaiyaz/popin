# Popin

Temporary chat rooms. Open a room, share its 4-digit number or QR code, and talk or swap files from any
phone or computer. Ten minutes after the last person leaves, the room and everything in it is erased.

## Run it

```sh
npm install
cp .dev.vars.example .dev.vars   # the local admin password
npm run dev
```

`npm test` runs the server tests inside the Workers runtime. `npm run e2e` drives two real browsers
through a whole room. `npm run typecheck` and `npm run lint` do what they say.

## Put it online (free)

1. In Cloudflare, open **Workers & Pages** once so your account gets its `workers.dev` address, and copy
   the **Account ID** shown there.
2. Create an API token at <https://dash.cloudflare.com/profile/api-tokens> from the
   **Edit Cloudflare Workers** template.
3. In this repository, under **Settings > Secrets and variables > Actions**, add:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
   - `ADMIN_PASSWORD`: 12 characters or more, used at `/admin`
4. Run **Actions > Check and deploy > Run workflow**. After that, every push to `main` deploys.

## How it works

| Part                      | What it does                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------- |
| `src/worker/room.ts`      | One Durable Object per room. Holds its people, messages and files, and erases itself.       |
| `src/worker/directory.ts` | One Durable Object for the site: which number is which room, limits, blocks, admin sign-in. |
| `src/worker/index.ts`     | The HTTP routes in front of both.                                                           |
| `src/worker/push.ts`      | Encrypts, signs and sends notifications.                                                    |
| `src/shared/protocol.ts`  | Limits and message shapes used by server and browser.                                       |
| `src/client/`             | The React app.                                                                              |

- **Files** are cut into 1.9 MB pieces and stored in the room's own database, so there is no storage
  bucket to pay for or clean up. Limits: 100 MB a file, 500 MB a room, 4 GB for the site.
- **Leaving** is noticed when the connection closes, or within a few minutes if a phone loses signal.
- **Reports.** Anyone in a room can report it. It still closes for them as usual, but it is kept for the
  admin for 24 hours longer, or until the reports are dismissed. The `/rules` page says so.
- **Notifications** use the Web Push standard directly, without a third-party service. The site makes its
  own signing keys the first time they are needed. Only people who do not have the room in front of them
  are notified, at most once every 15 seconds.
- **The admin can read every room.** Messages are not end-to-end encrypted, and the site says so.

### Guessing a number

Four digits is only 10,000 numbers. One network gets 5 wrong tries per 10 minutes and 20 per day, and at
most 300 rooms can be open at once. That slows a single person a lot. It does not stop someone with
many addresses, so the lock switch is the real protection for a room that matters. The QR code and
invite link carry a long random key instead of the number.
