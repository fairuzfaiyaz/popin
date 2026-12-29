# Popin: portfolio brief

Everything needed to add Popin to a portfolio site. Screenshots are in this same folder.

## Quick facts

|           |                                                                                                    |
| --------- | -------------------------------------------------------------------------------------------------- |
| Name      | Popin                                                                                              |
| Type      | Web app: temporary chat rooms                                                                      |
| Live site | https://popin.fairuzfaiyaz.workers.dev                                                             |
| Code      | https://github.com/fairuzfaiyaz/popin (private, so do not link it publicly unless it is opened up) |
| Date      | December 2026                                                                                      |
| Status    | Live, free to use, no account needed                                                               |
| Made with | Claude, which wrote the code from Faiyaz's idea, decisions and design choice                       |

## One line

Chat rooms that erase themselves.

## Short description (for a card)

Open a room, share its 4-digit number or QR code, and swap messages, code and files between any phone and computer. Ten minutes after the last person leaves, the room and everything in it is gone.

## Longer description (for a project page)

Popin is for the moment you need to get something from one device or person to another without signing up for anything. One tap opens a room with a 4-digit number and a QR code. Anyone who has it can walk in, talk, share highlighted code and send files up to 100 MB.

Nothing is meant to last. When everyone has left, a 10-minute timer runs out and the room deletes its own messages, files and names.

The design is built around one object: a glass speech bubble that floats over a giant room number and bends it as it moves. Everything else is black, white and type, in a light and a dark theme.

## Features

- Rooms with a 4-digit number, a QR code and an invite link
- Live chat with typing indicators, highlighted code and image previews
- Files up to 100 MB, sent in pieces
- Rooms that erase themselves 10 minutes after the last person leaves
- A lock, and a way for the room's owner to remove someone
- Installable as an app, with notifications for new messages
- Reporting, a public rules page and an admin dashboard
- Light and dark themes, on phones and computers

## Interesting technical parts

- **One small server per room.** Every room is its own Cloudflare Durable Object with its own SQLite database, holding its people, messages and files. Erasing a room means deleting that one object.
- **Free to run.** It is built for Cloudflare's free plan, with no separate database or file storage service.
- **Real-time 3D glass** in Three.js. A flat animated bubble shows first and turns into glass once the 3D code has loaded, and devices without a graphics card keep the flat one.
- **Notifications without a third-party library.** The encryption and signing follow the Web Push standards directly.
- **Limits against guessing.** Wrong numbers are limited per network, and network addresses are stored only as salted hashes.
- **Tested.** 26 server tests and 6 browser tests that drive real rooms from start to end.

## Stack

TypeScript, React 19, Vite, Three.js, Hono, Zod, Shiki, Cloudflare Workers and Durable Objects, Web Push, Vitest, Playwright.

## Look

- Dark: background `#0b0b0d`, text `#f3f3f1`
- Light: background `#e9e9e7`, text `#0a0a0b`
- Type: Geist and Geist Mono

## Pictures

| File                  | Shows                                  | Use                |
| --------------------- | -------------------------------------- | ------------------ |
| `home-dark.png`       | Home page, dark                        | Cover              |
| `home-light.png`      | Home page, light                       | Cover, light theme |
| `room-open-dark.png`  | A new room with its number and QR code | Gallery            |
| `chat-dark.png`       | A chat on a computer                   | Gallery            |
| `home-phone-dark.png` | Home page on a phone                   | Gallery            |
| `chat-phone-dark.png` | A chat on a phone                      | Gallery            |
| `rules-light.png`     | Rules page                             | Optional           |
| `icon.png`            | App icon                               | Logo               |

## Please keep accurate

- Do not call it private or end-to-end encrypted: the admin can read rooms, and the site says so.
- Do not state user numbers. None have been measured.
- Do not publish the admin page's address.
