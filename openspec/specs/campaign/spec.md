# campaign Specification

## Purpose

Defines a long-running agency with money, contracts and research.

## Requirements

### Requirement: Contracts
The campaign SHALL offer seeded contracts with reward, penalty and deadline that can be accepted, tracked, completed or failed.

#### Scenario: Completion
- **WHEN** the conditions of an accepted contract are met before its deadline
- **THEN** the reward is paid and reputation rises

### Requirement: Finances
Funds SHALL change with launches, recoveries, rewards, penalties and daily overheads.

#### Scenario: Overheads
- **WHEN** days pass without income
- **THEN** funds fall

### Requirement: Research
Parts SHALL be locked until bought with earned science.

#### Scenario: Locked part
- **WHEN** a design with a locked part is launched
- **THEN** the launch is refused naming the research needed
