# Spec Delta

## ADDED Requirements

### Requirement: Open-ended scores
Generated scenarios SHALL report the achieved quantity in its own unit and a normalised score: 0 for no result, 60 for the witness result, 100 at a stated bound, linear up to the witness result, and above it linear where the bound is a natural maximum or by ratio where it is not.

#### Scenario: Better than the witness
- **WHEN** a flight delivers more than the witness did
- **THEN** its score exceeds 60

#### Scenario: Partial result
- **WHEN** a flight delivers half of the witness result
- **THEN** its score is 30

#### Scenario: Crew lost
- **WHEN** a crew member dies who could have been saved
- **THEN** 20 points are taken from the normalised score, which does not fall below 0

### Requirement: Scenario identity
Reports and logs SHALL record family, level, seed, assist, realism, world and directives issued.

#### Scenario: Report
- **WHEN** a generated scenario is finished
- **THEN** the report allows the same scenario to be started again
