# celestial-mechanics Specification

## Purpose

Defines the star system, orbital motion and trajectory prediction offered to mission planners.

## Requirements

### Requirement: Star system
The simulator SHALL provide a star with planets and moons having gravity, rotation, sphere of influence, terrain and, where defined, atmosphere and ocean.

#### Scenario: Inspect a body
- **WHEN** a caller requests a body
- **THEN** radius, gravitational parameter, rotation period, SOI radius, orbit and atmosphere data are returned in SI units

### Requirement: Seeded phases
The simulator SHALL derive orbital phases of bodies from the mission seed.

#### Scenario: Different seeds
- **WHEN** two missions in the standard world start with different seeds
- **THEN** planet positions differ while masses and radii are identical

#### Scenario: Same seed
- **WHEN** two missions start with the same seed
- **THEN** planet positions are identical

### Requirement: Kepler propagation
Coasting vessels SHALL follow two-body motion about their primary for elliptic and hyperbolic orbits.

#### Scenario: Full period
- **WHEN** an elliptic orbit is propagated by exactly one period
- **THEN** position returns to the start within 1 m

### Requirement: SOI transitions
The simulator SHALL change a vessel's primary when it crosses a sphere-of-influence boundary, preserving inertial position and velocity.

#### Scenario: Fast crossing
- **WHEN** a vessel crosses a small SOI within one coasting step
- **THEN** the encounter is still detected

### Requirement: Trajectory prediction
The predictor SHALL return successive conic patches including planned nodes, and SHALL agree with the flown coast.

#### Scenario: Moon encounter
- **WHEN** a predicted patch enters a moon SOI
- **THEN** the flown vessel enters that SOI within 1 s of the prediction

### Requirement: Shifted worlds
A mission SHALL be able to run in a shifted world, in which bodies other than the home planet differ in mass and orbit within stated limits fixed by the seed, and all reference figures shown SHALL match that world.

#### Scenario: Guide figures
- **WHEN** the navigation guide is read in a shifted world
- **THEN** its transfer figures agree with the planner in that world to within 5%
