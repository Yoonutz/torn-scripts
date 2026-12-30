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
| Layout | The page opens on the last case that you played, on any device. The same layout on PC, phone and Torn PDA: one card with the chapters, the case picture, the full story up to now and the current step (click a chapter to go to its part of the story), then the hints, the leaderboard and the list of cases. The list has sections: This week, Next week, Past weeks (years and months that open with a click) and Demo. The bar above the list has a search box, filters (progress, date, purchased, rating) and a sort menu. With a filter, a search or a sort that is not by date, it also has the number of cases to show. The sort and the number stay saved. |
| Home page | Shows one time after the first key: a welcome with your name, what to do and the key facts, until you start a case. The Home link at the top right opens it again. |
| Case | 1 new case each week, from Monday 00:00 TCT, open 6 days. The story uses your own name, property, faction and job. |
| Demo case | Always open, all chapters open, free hints, no leaderboard. It shows how the game works. |
| Chapters | 3 to 7 chapters. They open during the first 5 days, at 00:00 TCT. Open chapters stay open until the case closes. |
| Clues | Only on public Torn pages that you open yourself. |
| Answers | Unlimited. More than 5 answers in 1 minute: wait 1 minute. |
| Credits | Purchase credits with Xanax: 1 Xanax = 1 credit. Xanax sent to [KamiRen](https://www.torn.com/profiles.php?XID=2805199) with the message `mystery hunt minigame` (not case sensitive) counts as a credit purchase, approximately 5 minutes later. Xanax sent without the message counts as a donation. Credits that you do not spend stay for later. |
| Hints | 3 for each step: Hint 1 costs 1 credit (a first clue), Hint 2 costs 2 credits (a stronger clue), Hint 3 costs 3 credits (the answer). Buy each hint with the Buy button. One press buys one hint. |
| Leaderboard | By finish time. You see it only after you solve the case. The solution shows when the case closes. |
| Rating | After you solve a case, give it 1 to 5 stars and feedback (optional). You can change them for 15 minutes. The Cases list shows the average rating of each case. |
| Past cases | Buy a past case for 3 credits with its Buy button: all chapters open, no end, hints stay paid, not on the leaderboard. |

## Install

1. Install the script in Tampermonkey (or Torn PDA).
2. Click **Mystery Hunt** in the new **Minigames** section of the left Torn sidebar (below Lists).
3. Put a **Public** API key in the panel ([make one here](https://www.torn.com/preferences.php#tab=api)). The panel shows "Key saved". "Change key" and "Remove key" are below it.

## API key use (Torn API ToS)

| Item | Value |
| --- | --- |
| Data storage | Game server: your Torn ID, name, property, faction and job names, your answers' times, your step and hints, kept for the leaderboard. Your key: only in your userscript manager. |
| Data sharing | The leaderboard shows your name, finish time and hint count to the players who solved the same case. Nothing else is shared. |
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

Case pictures: made with ComfyUI for this game. Icons: [Dazzle Line Icons](https://www.svgrepo.com/collection/dazzle-line-icons/) by Dazzle UI (CC BY 4.0), from SVG Repo.

Made by [KamiRen [2805199]](https://www.torn.com/profiles.php?XID=2805199).
