# ONE MORE TRY

A one-tap tower-stacking arcade game where the game-over screen is a live A/B
test. Built for **Toggle Wars — the Flagsmith Experimentation Hackathon**,
Track 01: *Test Something Real*.

You tap to drop a swinging block onto the tower. Miss, and the game is over.
That game-over moment is exactly where every mobile game fights for the next
session — so that is what we experiment on: **which game-over message makes a
player tap "Play again"?**

## Play it

Play it live: **https://one-more-try-lyart.vercel.app**

Or run it locally in 30 seconds — clone the repo, then:

```
cd one-more-try
python3 -m http.server 8000
```

and open http://localhost:8000. Any static file server works; the game is plain HTML/JS with no build step.

## Demo video

[one-more-try_720p60.mp4](https://github.com/rxp017/one-more-try/releases/download/v1.0/one-more-try_720p60.mp4) (28s, 720p60) — gameplay, the Flagsmith setup, and the real experiment results.

## The experiment

**Pre-registered hypothesis:** a *near-miss* message ("You were N blocks from
your best!") produces a higher retry rate than a neutral "Game over" or a
*social-proof* message ("Most players retry immediately."), because a concrete,
personal gap is a stronger nudge than no information or a generic crowd claim.

- **Flag:** `gameover_message` (multivariate)
  - `control` (34%) — "Game over"
  - `near_miss` (33%) — "You were N blocks from your best!" / "That was so close!"
  - `social_proof` (33%) — "Most players retry immediately."
- **Metric:** *Play Again Rate* — an **occurrence** metric on the event
  `play_again`. Higher is better.
- **Exposure:** recorded exactly when the game-over screen is shown, via
  `flagsmith.getExperimentFlag('gameover_message')`.
- **Conversion:** `flagsmith.trackEvent('play_again')`, only counted when the
  player taps Play again within **10 seconds** of game over (a countdown ring
  around the button shows the window). A retry after the window is just a new
  game, not a conversion — that keeps the metric tied to the message.
- **Identity:** each visitor gets a random ID stored in `localStorage`, so a
  returning player keeps one variant and is counted once.

## Results

307 players went through the live experiment (see the disclosure below —
simulated traffic is explicitly allowed for this track).

| Variant | Exposures | Play Again | Retry rate | Lift vs control |
| --- | ---: | ---: | ---: | ---: |
| control | 98 | 39 | 39.8% | — |
| social_proof | 101 | 45 | 44.6% | +12.0% |
| near_miss | 108 | 57 | 52.8% | **+32.6%** |

Flagsmith's Bayesian analysis called **near_miss the winner with 94%
probability of being the best variant** (+32.6% lift over control). The
experiment was then completed and **near_miss rolled out to 100% of players**
— every new game now gets the winning message. That matches the hypothesis:
telling players exactly how close they were beats both silence and social
proof for the one-tap retry.

Honest reading: with ~100 exposures per arm this is a hackathon-scale signal,
not a shipped-product conclusion. The simulated conversion rates were modelled
with a bias toward near-miss (see below), so the result demonstrates the full
experiment loop end-to-end rather than proving the psychology. The right next
step is real players.

## Simulated traffic disclosure

Players were simulated with `simulate_traffic.py` (Python Flagsmith SDK): each
simulated player is a fresh identity, Flagsmith assigns the variant (so the
split is real, not rigged), an exposure is recorded, and the player then
converts with a per-variant probability modelling the hypothesis
(control 30%, near_miss 55%, social_proof 40%). The Toggle Wars FAQ explicitly
allows this: *"It's a hackathon, so simulated users and traffic are fine.
Script the visits and events, then run the experiment on that data."*

## How Flagsmith is used

| Piece | Where |
| --- | --- |
| Multivariate flag `gameover_message` | serves the 3 game-over variants, 34/33/33 |
| Experiment "One More Try: game-over nudge test" | 100% rollout, hypothesis attached, primary metric Play Again Rate |
| Metric `play_again` | occurrence event, higher is better |
| `getExperimentFlag()` | called when the game-over screen renders → records the exposure |
| `trackEvent('play_again')` | called on Play again inside the 10s window → the conversion |
| Flagsmith Experimentation dashboard | Bayesian win probability decides the winner |

## Run it

No build step, no dependencies to install — plain HTML/canvas/ES modules with
the Flagsmith JS SDK vendored in `lib/`.

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

Tap / click / Space to drop a block. The client-side Flagsmith key in
`game.js` is public by design (it can only read flags and send events).

## Files

- `index.html`, `game.js` — the whole game (canvas, no frameworks)
- `lib/flagsmith.mjs` — vendored `@flagsmith/flagsmith` v12.6.0 (MIT)
- `simulate_traffic.py` — the disclosed traffic simulator

## Demo video

See the video linked in the submission — gameplay, the three variants, and the
live Flagsmith experiment dashboard picking the winner.
