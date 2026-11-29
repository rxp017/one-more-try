# RULES LIVE

A 3D marble race where **the rules of physics are live Flagsmith feature flags**.
Gravity, wind and grip are remote-config values the game re-pulls every 2.5
seconds — flip them in the Flagsmith dashboard and every marble on the track
feels it mid-race. Built for **Toggle Wars — the Flagsmith Experimentation
Hackathon**, Track 01: *Test Something Real*.

Six marbles race down a neon channel track above a night city: banked curves,
gaps, checkpoints, a finish gate. You steer the cyan marble (pointer, touch or
arrow keys; tap / Space to hop). The LIVE RULES HUD shows the current value of
each rule flag — and flashes the moment an operator changes one.

## Play it

Play it live: **https://one-more-try-lyart.vercel.app**

Or run it locally in 30 seconds — clone the repo, then:

```
cd one-more-try
python3 -m http.server 8000
```

and open http://localhost:8000. Any static file server works; the game is
plain HTML/JS/ES modules with no build step (three.js and the Flagsmith SDK
are vendored).

## Demo video

See the video linked in the submission — the race, a live gravity flip
mid-race, the Flagsmith experiment behind the results screen, and the numbers.

## How Flagsmith is used

| Piece | Where |
| --- | --- |
| Remote config `rules_gravity`, `rules_wind`, `rules_friction` | numeric rule values, re-pulled every 2.5s; a dashboard flip changes the physics live, for every marble, mid-race |
| Multivariate flag `gameover_message` | serves 3 results-board messages, split 34/33/33 by the experiment |
| Experiment "Game-over message v2" | 100% rollout, hypothesis attached, primary metric Play Again Rate |
| Metric `play_again` | occurrence event, higher is better |
| Remote config `race_tuning` | JSON carrying steering/AI tuning values |
| Kill switch `race_enabled` | pauses the game with a maintenance screen, no deploy |
| `getExperimentFlag()` | called when the results board renders → records the exposure |
| `trackEvent('play_again')` | called on Play again inside the 10s window → the conversion |

## The experiment

**Hypothesis:** a loss-framed near-miss message ("So close!") produces a
higher Play Again rate than a neutral control or a social-proof message.

- **Flag:** `gameover_message` (multivariate)
  - `control` (34%) — a neutral race-over message
  - `near_miss` (33%) — loss-framed, how close you were
  - `social_proof` (33%) — what other players do
- **Metric:** *Play Again Rate* — an occurrence metric on `play_again`.
- **Exposure:** recorded exactly when the results board is shown, via
  `flagsmith.getExperimentFlag('gameover_message')`.
- **Conversion:** `flagsmith.trackEvent('play_again')`, counted only within
  **10 seconds** of the results board. A later retry is a new race, not a
  conversion — that keeps the metric tied to the message.
- **Identity:** each visitor gets a random ID stored in `localStorage`, so a
  returning player keeps one variant and is counted once.

## Results

300 players went through the live experiment (simulated traffic — see the
disclosure below; the split was assigned by Flagsmith, not rigged):

| Variant | Exposures | Play Again | Retry rate | Lift vs control |
| --- | ---: | ---: | ---: | ---: |
| control | 100 | 31 | 31.0% | — |
| social_proof | 90 | 34 | 37.8% | +21.9% |
| near_miss | 110 | 57 | 51.8% | **+67.1%** |

The near-miss message wins by a wide margin, matching the hypothesis. Honest
reading: this is a hackathon-scale simulated signal, not a shipped-product
conclusion — the conversion probabilities were modelled with a bias toward
near-miss (below), so the result demonstrates the full experiment loop
end-to-end. The right next step is real players.

## Simulated traffic disclosure

Players were simulated with a Python script (Flagsmith SDK): each simulated
player is a fresh identity, **Flagsmith assigns the variant** (so the split is
real), an exposure is recorded, and the player then converts with a
per-variant probability modelling the hypothesis (control 30%, near_miss 55%,
social_proof 40%). The Toggle Wars FAQ explicitly allows this for Track 01:
*"It's a hackathon, so simulated users and traffic are fine. Script the visits
and events, then run the experiment on that data."*
(wemakedevs.org/hackathons/flagsmith)

## Tech

- three.js (vendored) — night-city scene, neon channel track, marble physics
- GSAP (vendored) — HUD animation, message transitions
- Flagsmith JS SDK (vendored in `lib/`) — flags, remote config, experiment
  exposures and conversion events
- No build step. Static hosting on Vercel; every push to `main` deploys.

The client-side Flagsmith key in `js/race.js` is public by design (it can only
read flags and send events).

## Files

- `index.html`, `js/race.js` — the game (race, physics, HUD, Flagsmith wiring)
- `js/city.js` — the night-city scene (skyline, lighting rig, atmosphere)
- `lib/flagsmith.mjs` — vendored Flagsmith JS SDK
- `vendor/` — vendored three.js + GSAP
- `simulate_traffic_stacker.py` — the disclosed traffic simulator (same
  mechanics used for the current experiment run)
- `archive/` — the earlier prototype (one-tap tower stacker) that carried the
  first version of the experiment
