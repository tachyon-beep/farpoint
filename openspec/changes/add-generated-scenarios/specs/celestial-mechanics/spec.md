# Spec Delta

## ADDED Requirements

### Requirement: Shifted worlds
A mission SHALL be able to run in a shifted world, in which bodies other than the home planet differ in mass and orbit within stated limits fixed by the seed, and all reference figures shown SHALL match that world.

#### Scenario: Guide figures
- **WHEN** the navigation guide is read in a shifted world
- **THEN** its transfer figures agree with the planner in that world to within 5%

## MODIFIED Requirements

### Requirement: Seeded phases
The simulator SHALL derive orbital phases of bodies from the mission seed.

#### Scenario: Different seeds
- **WHEN** two missions in the standard world start with different seeds
- **THEN** planet positions differ while masses and radii are identical

#### Scenario: Same seed
- **WHEN** two missions start with the same seed
- **THEN** planet positions are identical
