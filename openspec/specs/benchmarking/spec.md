# benchmarking Specification

## Purpose

Runs many agents on identical scenarios and reports what the results do and do not show.

## Requirements

### Requirement: Suites
A suite SHALL define its episodes completely, and every participant SHALL face the same scenario instances.

#### Scenario: Same instances
- **WHEN** two participants run one suite
- **THEN** each pair of episodes starts from the same state hash

### Requirement: Participants
Episodes SHALL be playable by an API model, by an agent program started with a command, or by an agent connected from outside, under the same limits.

#### Scenario: Command agent
- **WHEN** a suite is run with an agent command
- **THEN** each episode starts that command with its own connection details and records the result when it ends

#### Scenario: Agent quits early
- **WHEN** an agent ends without finishing the mission
- **THEN** the episode is scored as it stands and marked unfinished

### Requirement: Resumable runs
A stopped suite run SHALL continue without repeating finished episodes, and infrastructure failures SHALL be kept apart from poor play.

#### Scenario: Endpoint failure
- **WHEN** a model endpoint fails during an episode
- **THEN** the episode is marked invalid, left out of the averages, counted in the report and can be repeated

### Requirement: Independent instances
Every instance in a suite SHALL use its own seed, so that no two share planet positions, weather, flares or failures.

#### Scenario: Repeated seed
- **WHEN** a suite file uses one seed for two instances
- **THEN** it is rejected with both entries named

### Requirement: Statistics
Reports SHALL treat the scenario instance as the unit, give 95% intervals, compare participants on paired instances and state the smallest difference the run could detect.

#### Scenario: Too few episodes
- **WHEN** an interval for a difference includes zero
- **THEN** the report says the comparison is inconclusive and gives the detectable difference

#### Scenario: Repeats
- **WHEN** one instance was played several times by a participant
- **THEN** its repeats are averaged before instances are counted

### Requirement: Held-out seeds
Suites SHALL separate development seeds from held-out seeds, and reports SHALL say which were used.

#### Scenario: Mixed use
- **WHEN** a report includes development seeds
- **THEN** it is labelled exploratory

### Requirement: Failure analysis
Each episode SHALL be given a cause of its main loss of points, derived from the log by fixed rules.

#### Scenario: Out of propellant
- **WHEN** a vessel is lost after its propellant ran out
- **THEN** the cause names propellant margin and the time of the decisive event
