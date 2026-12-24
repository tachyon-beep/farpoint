# fault-diagnosis Specification

## Purpose

Makes failures something to be worked out from evidence, instead of a label read from a status report.

## Requirements

### Requirement: Symptoms instead of labels
In expert realism no tool or public view SHALL name a hidden fault. Its effects SHALL appear only in readings and behaviour until a test confirms it.

#### Scenario: Low thrust
- **WHEN** an engine delivers less thrust than commanded
- **THEN** the event reports a deviation in the affected readings and names no cause

### Requirement: One source of readings
Every reading given to callers, programs and autopilots SHALL come from the instruments, so a faulty instrument misleads all of them alike.

#### Scenario: Biased sensor
- **WHEN** a pressure sensor is biased
- **THEN** status, samples, expressions, programs and public views all give the biased value

#### Scenario: Cross-check
- **WHEN** a thrust sensor reads low while the engine is healthy
- **THEN** the measured acceleration still allows a caller to notice the contradiction

### Requirement: Shared symptoms
Each main symptom SHALL have at least three possible causes that available tests can tell apart.

#### Scenario: Falling charge
- **WHEN** battery charge falls unexpectedly
- **THEN** a jammed panel, a weak battery, a short circuit and a faulty meter are all possible, and tests exist that separate them

### Requirement: Tests and repairs
Tests SHALL cost time, charge or crew work and return evidence. A repair SHALL state the suspected fault and SHALL succeed only if it is correct.

#### Scenario: Wrong repair
- **WHEN** a crew member repairs for a cause that is not present
- **THEN** the fault remains, time and spares are used, and the reply says the symptom persists

### Requirement: No free diagnosis
Rehearsals SHALL refuse tests and repairs, and SHALL treat undiagnosed parts as healthy and say so.

#### Scenario: Rehearsed test
- **WHEN** a rehearsal includes a test
- **THEN** that step is refused and the real mission is unchanged

### Requirement: Solvable cases
Every fault in the catalogue SHALL be identifiable from public tools, or be survivable without repair.

#### Scenario: Catalogue check
- **WHEN** each fault is injected into a suitable vessel
- **THEN** a scripted diagnostician identifies it using tool replies alone
