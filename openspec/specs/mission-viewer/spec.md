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

### Requirement: Scenario display
The viewer SHALL show family, level, measured quantity and current score, and SHALL show directives when they are issued.

#### Scenario: Directive issued
- **WHEN** a directive changes the mission
- **THEN** a notice shows it and the objectives are updated

### Requirement: Observer knowledge
The viewer SHALL show hidden faults only when it was started in referee mode.

#### Scenario: Default mode
- **WHEN** an expert mission is watched normally
- **THEN** the viewer shows readings but not the hidden fault

### Requirement: Recorded flights
The system SHALL turn a session log into one web page that shows the whole flight without a server, and SHALL refuse when the replay differs from the log.

#### Scenario: Page from a log
- **WHEN** a log is replayed with a page requested and every state hash matches
- **THEN** the page plays the flight from its start, with panels, events and messages as of the time shown

#### Scenario: Differing replay
- **WHEN** the replay differs from the log at any call
- **THEN** no page is written
