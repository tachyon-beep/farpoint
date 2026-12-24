# mission-viewer Specification

## Purpose

Defines the browser view used to watch or hand-fly a running mission.

## Requirements

### Requirement: Live view
The viewer SHALL show orbit map, vehicle view and telemetry for the running simulation.

#### Scenario: Watch
- **WHEN** an agent advances time
- **THEN** the viewer plays the recorded motion

### Requirement: Hand flying
The viewer SHALL let a person launch, control and advance a vessel using the same tool interface.

#### Scenario: Launch
- **WHEN** a person selects a stock design and launches
- **THEN** the vessel appears on the pad and responds to throttle and staging
