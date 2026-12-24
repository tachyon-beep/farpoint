## Why

The simulator is nominal: parts never fail, crew need nothing, air is still, commands are instant, and each mission stands alone. Real mission planning is mostly about margins, contingencies, scarce resources and long-horizon choices. Those are the abilities worth measuring in a language model.

## What Changes

- Add a realism setting. `classic` keeps present behaviour; `realistic` turns on failures, life support, radiation, weather, load limits, engine limits and communication delay. Missions may force individual hazards on.
- Add crew professions, EVA repair, resource transfer, ore prospecting, and a tug that can grab an asteroid.
- Add a campaign with contracts, funds, reputation and research.
- Add six missions built on these systems.
- Add tools suited to language models: a rehearsal simulator, go/no-go polls, environment forecasts and rendered map images.

Out of scope: N-body gravity, part-level flex, staleness of telemetry under signal delay.

## Capabilities

### New Capabilities
- `hazards`: realism setting, failures, weather, storms, load and engine limits, communication delay
- `crew-systems`: professions, life support, radiation dose, repair
- `campaign`: contracts, funds, reputation, research

### Modified Capabilities
- `mission-operations`: resource transfer, prospecting, asteroid handling
- `mcp-server`: rehearsal, polls, images
- `mission-evaluation`: new missions, realism in score reports

## Impact

New modules in `src/core` and `src/missions`; new tools; log header gains the realism setting. No new dependencies.
