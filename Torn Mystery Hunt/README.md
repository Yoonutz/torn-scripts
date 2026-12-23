# Torn Minigame - Mystery Hunt

A detective minigame inside Torn. A thief broke into **your** property. Each day the panel gives a new clue
that sends you to a normal Torn page (a city shop, an item text). Type the answer, catch the thief, get on the
leaderboard.

| Desktop | Phone |
| --- | --- |
| ![Panel on desktop](screenshot.png) | ![Panel on phone](screenshot-mobile.png) |

## How it plays

| Rule | Value |
| --- | --- |
| Case | 1 case each 2 weeks, open 7 days. The story uses your own name, property, faction and job. |
| Chapters | 5 chapters, 1 opens each day at 16:00 TCT. Each chapter has 2 steps (A and B). Open chapters stay open until the case closes. |
| Clues | Only on public Torn pages that you open yourself. |
| Answers | Unlimited. More than 5 answers in 1 minute: wait 1 minute. |
| Hints | 3 for each step, paid in Xanax: 1x Xanax for a nudge, 2x Xanax for the page, 3x Xanax for the answer. Send the Xanax to [KamiRen](https://www.torn.com/profiles.php?XID=2805199) with the text `for minigame` (not case sensitive). Only Xanax counts. The hint opens in the panel approximately 5 minutes later. Incorrect quantity or text: no hint, no refund. |
| Leaderboard | By finish time. The solution shows when the case closes. |
| Closed cases | Send $2m to KamiRen with the text `minigame case N` to replay case N: all chapters open, no end, hints stay paid, not on the leaderboard. |

## Install

1. Install the script in Tampermonkey (or Torn PDA).
2. Click **Mystery Hunt** in the new **Minigames** section of the left Torn sidebar (below Lists).
3. Put a **Public** API key in the panel ([make one here](https://www.torn.com/preferences.php#tab=api)). The panel shows "Key saved". "Change key" and "Remove key" are below it.

## API key use (Torn API ToS)

| Item | Value |
| --- | --- |
| Data storage | Game server: your Torn ID, name, property, faction and job names, your answers' times, your step and hints, kept for the leaderboard. Your key: only in your userscript manager. |
| Data sharing | The leaderboard shows your name, finish time and hint count to other players. Nothing else is shared. |
| Purpose of use | The game: story text about you, answer checks, hints. |
| Key storage & sharing | The key goes to the game server with each request, only to read your own profile, faction and job. The server keeps only a hash of it, never the key. |
| Key access level | Public |

## Parts

| Part | Where |
| --- | --- |
| Panel | `torn-mystery-hunt.user.js` |
| Server | `worker/` (Cloudflare Worker `mystery-hunt` + D1 database). Deploys from `main` through `.github/workflows/mystery-hunt.yml`. |
| Cases | Only in the D1 database, never in this public repo (the answers are in them). |
| Hint payments | The server reads the owner's events (Limited key, saved one time through the owner box in the panel) every 5 minutes. |

Tests: `node --test "Torn Mystery Hunt/worker/test/game.test.mjs" "Torn Mystery Hunt/worker/test/worker.test.mjs"` and
`node "Torn Mystery Hunt/tests/panel.pw.mjs"` (add `--shots` for new screenshots).

Made by [KamiRen [2805199]](https://www.torn.com/profiles.php?XID=2805199).
