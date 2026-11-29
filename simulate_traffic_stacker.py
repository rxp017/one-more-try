#!/usr/bin/env python3
"""Simulated player traffic for the ONE MORE TRY v2 Flagsmith experiment
(3D stacker rebuild).

Each simulated player is a fresh identity. The variant is assigned by
Flagsmith (34% control / 33% near_miss / 33% social_proof); we then convert
(tap "Play again" within 10s) with a per-variant probability, modelling the
hypothesis that a near-miss message makes players retry more.

This traffic is synthetic and disclosed as such in the README; the hackathon
FAQ explicitly allows simulated traffic for experimentation tracks.
"""
import json, random, sys, time, uuid
from flagsmith import Flagsmith

ENV_KEY = "DqFcT5P6Q8M7FMbKiXWpVs"   # client-side SDK key, public by design
FLAG = "gameover_message"
CONVERSION = "play_again"
STATE = "/tmp/omt_traffic_state_v2.json"

# modelled retry rates per variant
P_CONVERT = {"control": 0.30, "near_miss": 0.55, "social_proof": 0.40}

def main(start, count):
    fs = Flagsmith(environment_key=ENV_KEY, enable_events=True)
    try:
        state = json.load(open(STATE))
    except Exception:
        state = {"exposures": {"control": 0, "near_miss": 0, "social_proof": 0},
                 "conversions": {"control": 0, "near_miss": 0, "social_proof": 0},
                 "players": 0}
    for i in range(start, start + count):
        ident = f"v2-player-{i:04d}-{uuid.uuid4().hex[:8]}"
        try:
            flag = fs.get_experiment_flag(FLAG, identifier=ident)   # records the exposure
            variant = (flag.variant or flag.value or "control")
            if variant not in P_CONVERT:
                variant = "control"
            state["exposures"][variant] += 1
            if random.random() < P_CONVERT[variant]:
                fs.track_event(CONVERSION, identifier=ident)         # the conversion
                state["conversions"][variant] += 1
            state["players"] += 1
        except Exception as e:
            print(f"[{i}] error: {e}", flush=True)
        if (i - start + 1) % 10 == 0:
            fs.flush_events()
        time.sleep(random.uniform(0.05, 0.15))
    fs.flush_events()
    fs.close()
    json.dump(state, open(STATE, "w"), indent=1)
    print(json.dumps(state, indent=1))

if __name__ == "__main__":
    main(int(sys.argv[1]), int(sys.argv[2]))
