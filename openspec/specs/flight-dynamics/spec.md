# flight-dynamics Specification

## Purpose

Defines vehicle motion under thrust, in air and at the ground.

## Requirements

### Requirement: Propulsion
Engines SHALL consume propellant from reachable tanks with thrust and specific impulse depending on ambient pressure.

#### Scenario: Decoupler blocks flow
- **WHEN** an engine is separated from fuel by a decoupler
- **THEN** it cannot use that fuel

#### Scenario: Fuel line
- **WHEN** a booster feeds the core by fuel line
- **THEN** booster propellant is drained first

### Requirement: Rigid-body rotation
Attitude SHALL evolve from control, thrust and aerodynamic torques limited by available authority.

#### Scenario: Unstable vehicle
- **WHEN** a vehicle without fins or control authority flies at high dynamic pressure with an angle of attack
- **THEN** it departs from controlled flight

### Requirement: Atmospheric flight
Vehicles SHALL experience drag, lift, dynamic pressure and Mach effects, and heating that can destroy parts.

#### Scenario: Heat shield
- **WHEN** a capsule enters from low orbit behind a heat shield
- **THEN** ablator is consumed and the capsule survives

### Requirement: Ground contact
Touchdown SHALL result in landing, tipping or destruction according to speed, tilt and support.

#### Scenario: Hard impact
- **WHEN** a vessel hits the ground above its impact tolerance
- **THEN** it is destroyed and the event states speed and tolerance

### Requirement: Time advance
Time SHALL advance only on request, stopping at a duration, condition or critical event.

#### Scenario: Condition
- **WHEN** a caller advances until apoapsis exceeds a value
- **THEN** time stops within one step of that condition

### Requirement: Determinism
Identical inputs SHALL give identical state.

#### Scenario: Repeat
- **WHEN** the same mission, seed and calls are run twice
- **THEN** state hashes are equal
