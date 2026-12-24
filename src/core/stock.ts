import type { Design } from './design.ts';

/** Ready-made vehicles, also used as worked examples of the design format. */
export const STOCK: Design[] = [
  {
    name: 'Hopper', description: 'Crewed suborbital hop: solid booster, capsule, parachute.',
    parts: [
      { id: 'pod', part: 'pod-1' }, { id: 'chute', part: 'chute-nose', on: 'pod', at: 'top' }, { id: 'sep', part: 'dec-m', on: 'pod', at: 'bottom' },
      { id: 'srb', part: 'srb-m', on: 'sep' }, { id: 'fin', part: 'fin-m', on: 'srb', at: 'side', count: 4, offset: -1.1 },
    ],
    stages: [['srb'], ['sep'], ['chute']],
  },
  {
    name: 'Pathfinder', description: 'Crewed low-orbit vehicle with re-entry capsule (one seat).',
    parts: [
      { id: 'pod', part: 'pod-1' }, { id: 'chute', part: 'chute-nose', on: 'pod', at: 'top' }, { id: 'shield', part: 'shield-m', on: 'pod', at: 'bottom' },
      { id: 'sep2', part: 'dec-m', on: 'shield' }, { id: 'tank2', part: 'tank-m-2000', on: 'sep2' }, { id: 'eng2', part: 'eng-loft', on: 'tank2' },
      { id: 'solar', part: 'solar-s', on: 'tank2', at: 'side', count: 4 }, { id: 'sep1', part: 'dec-m', on: 'eng2' },
      { id: 'tank1a', part: 'tank-m-4000', on: 'sep1' }, { id: 'tank1b', part: 'tank-m-2000', on: 'tank1a' }, { id: 'eng1', part: 'eng-swivel', on: 'tank1b' },
      { id: 'fin', part: 'fin-l', on: 'eng1', at: 'side', count: 4 },
      { id: 'sideDec', part: 'dec-side', on: 'tank1a', at: 'side', count: 2, angle: 45, offset: -1.2 }, { id: 'srb', part: 'srb-m', on: 'sideDec' }, { id: 'cap', part: 'nose-m', on: 'srb', at: 'top' },
    ],
    stages: [['eng1', 'srb'], ['sideDec'], ['sep1', 'eng2'], ['sep2'], ['chute']],
  },
  {
    name: 'Courier', description: 'Uncrewed launcher placing a small relay satellite with 1.9 km/s of manoeuvring delta-v into low orbit.',
    parts: [
      { id: 'core', part: 'probe-s' }, { id: 'fairing', part: 'nose-s', on: 'core', at: 'top' }, { id: 'tankS', part: 'tank-s-500', on: 'core' }, { id: 'engS', part: 'eng-ant', on: 'tankS' },
      { id: 'relay', part: 'relay-s', on: 'tankS', at: 'side', count: 2, angle: 90, offset: 0.4 }, { id: 'solar', part: 'solar-s', on: 'tankS', at: 'side', count: 4, angle: 45 }, { id: 'bat', part: 'bat-s', on: 'tankS', at: 'side', count: 2, offset: -0.5 },
      { id: 'sep2', part: 'dec-s', on: 'engS' }, { id: 'adapt', part: 'adapter-sm', on: 'sep2' }, { id: 'tank2', part: 'tank-m-2000', on: 'adapt' }, { id: 'eng2', part: 'eng-loft', on: 'tank2' },
      { id: 'sep1', part: 'dec-m', on: 'eng2' }, { id: 'tank1', part: 'tank-m-4000', on: 'sep1' }, { id: 'tank1b', part: 'tank-m-4000', on: 'tank1' }, { id: 'eng1', part: 'eng-swivel', on: 'tank1b' },
      { id: 'fin', part: 'fin-m', on: 'tank1b', at: 'side', count: 4, offset: -1.5 },
    ],
    stages: [['eng1'], ['sep1', 'eng2'], ['sep2', 'engS']],
  },
  {
    name: 'Prospector', description: 'Uncrewed moon lander with science package.',
    parts: [
      { id: 'core', part: 'probe-m' }, { id: 'cap', part: 'nose-m', on: 'core', at: 'top' }, { id: 'tankL', part: 'tank-m-2000', on: 'core' }, { id: 'engL', part: 'eng-loft', on: 'tankL' },
      { id: 'leg', part: 'leg-m', on: 'tankL', at: 'side', count: 4, offset: -0.5 }, { id: 'solar', part: 'solar-s', on: 'tankL', at: 'side', count: 6, angle: 20, offset: 0.4 }, { id: 'ant', part: 'ant-s', on: 'core', at: 'side' },
      { id: 'bat', part: 'bat-s', on: 'core', at: 'side', count: 2, angle: 90 }, { id: 'thermo', part: 'thermometer', on: 'core', at: 'side', angle: 45 }, { id: 'grav', part: 'gravimeter', on: 'core', at: 'side', angle: 135 }, { id: 'seis', part: 'seismometer', on: 'core', at: 'side', angle: 225 },
      { id: 'sep2', part: 'dec-m', on: 'engL' }, { id: 'tank2', part: 'tank-m-4000', on: 'sep2' }, { id: 'eng2', part: 'eng-loft', on: 'tank2' },
      { id: 'sep1', part: 'dec-m', on: 'eng2' }, { id: 'tank1', part: 'tank-m-4000', on: 'sep1' }, { id: 'tank1b', part: 'tank-m-4000', on: 'tank1' }, { id: 'eng1', part: 'eng-swivel', on: 'tank1b' },
      { id: 'fin', part: 'fin-l', on: 'eng1', at: 'side', count: 4 }, { id: 'sideDec', part: 'dec-side', on: 'tank1b', at: 'side', count: 2, angle: 45, offset: 0.6 }, { id: 'srb', part: 'srb-l', on: 'sideDec' }, { id: 'cone', part: 'nose-m', on: 'srb', at: 'top' },
    ],
    stages: [['eng1', 'srb'], ['sideDec'], ['sep1', 'eng2'], ['sep2', 'engL']],
  },
  {
    name: 'Selene', description: 'Three-seat moon landing and direct return vehicle.',
    parts: [
      { id: 'pod', part: 'pod-3' }, { id: 'chute', part: 'chute-big', on: 'pod', at: 'top' }, { id: 'shield', part: 'shield-l', on: 'pod', at: 'bottom' },
      { id: 'sep3', part: 'dec-l', on: 'shield' }, { id: 'tankL', part: 'tank-l-8000', on: 'sep3' }, { id: 'tankL2', part: 'tank-l-4000', on: 'tankL' }, { id: 'engL', part: 'eng-zephyr', on: 'tankL2' },
      { id: 'leg', part: 'leg-l', on: 'tankL2', at: 'side', count: 4, offset: 0.1 }, { id: 'solar', part: 'solar-s', on: 'tankL', at: 'side', count: 6, angle: 30 }, { id: 'bat', part: 'bat-s', on: 'tankL', at: 'side', count: 2, offset: 0.6 },
      { id: 'sep2', part: 'dec-l', on: 'engL' }, { id: 'tank2', part: 'tank-l-16000', on: 'sep2' }, { id: 'eng2', part: 'eng-skip', on: 'tank2' },
      { id: 'sep1', part: 'dec-l', on: 'eng2' }, { id: 'tank1', part: 'tank-l-32000', on: 'sep1' }, { id: 'tank1b', part: 'tank-l-16000', on: 'tank1' }, { id: 'eng1', part: 'eng-main', on: 'tank1b' },
      { id: 'fin', part: 'fin-l', on: 'eng1', at: 'side', count: 6 }, { id: 'sideDec', part: 'dec-side', on: 'tank1', at: 'side', count: 2, angle: 45, offset: -2.5 }, { id: 'srb', part: 'srb-x', on: 'sideDec' }, { id: 'cone', part: 'nose-m', on: 'srb', at: 'top' },
    ],
    stages: [['eng1', 'srb'], ['sideDec'], ['sep1', 'eng2'], ['sep2', 'engL'], ['sep3'], ['chute']],
  },
  {
    name: 'Tug', description: 'Orbital vehicle with docking port and RCS for rendezvous: one seat, and a probe core so it can return empty.',
    parts: [
      { id: 'pod', part: 'pod-1' }, { id: 'port', part: 'dock-m', on: 'pod', at: 'top' }, { id: 'pchute', part: 'chute-side', on: 'pod', at: 'side', count: 2 }, { id: 'brain', part: 'probe-m', on: 'pod' }, { id: 'shield', part: 'shield-m', on: 'brain' },
      { id: 'sep2', part: 'dec-m', on: 'shield' }, { id: 'mono', part: 'mono-m', on: 'sep2', fill: 0.4 }, { id: 'tank2', part: 'tank-m-2000', on: 'mono' }, { id: 'tank2b', part: 'tank-m-1000', on: 'tank2' }, { id: 'eng2', part: 'eng-loft', on: 'tank2b' },
      { id: 'rcs', part: 'rcs-quad', on: 'tank2', at: 'side', count: 4, angle: 45, offset: 0.4 }, { id: 'solar', part: 'solar-s', on: 'tank2', at: 'side', count: 4 },
      { id: 'sep1', part: 'dec-m', on: 'eng2' }, { id: 'tank1', part: 'tank-m-4000', on: 'sep1' }, { id: 'tank1b', part: 'tank-m-4000', on: 'tank1' }, { id: 'eng1', part: 'eng-swivel', on: 'tank1b' },
      { id: 'fin', part: 'fin-l', on: 'eng1', at: 'side', count: 4 }, { id: 'sideDec', part: 'dec-side', on: 'tank1b', at: 'side', count: 2, angle: 45, offset: 0.6 }, { id: 'srb', part: 'srb-l', on: 'sideDec' }, { id: 'cone', part: 'nose-m', on: 'srb', at: 'top' },
    ],
    stages: [['eng1', 'srb'], ['sideDec'], ['sep1', 'eng2'], ['sep2'], ['pchute']],
  },
  {
    name: 'Voyager', description: 'Uncrewed interplanetary probe: about 3 km/s left after reaching low orbit.',
    parts: [
      { id: 'core', part: 'probe-m' }, { id: 'cap', part: 'nose-m', on: 'core', at: 'top' }, { id: 'tankP', part: 'tank-m-1000', on: 'core' }, { id: 'engP', part: 'eng-loft', on: 'tankP' },
      { id: 'dish', part: 'ant-l', on: 'tankP', at: 'side', count: 2 }, { id: 'rtg', part: 'rtg', on: 'core', at: 'side', count: 2, angle: 90 }, { id: 'bat', part: 'bat-s', on: 'tankP', at: 'side', count: 4, angle: 45 },
      { id: 'thermo', part: 'thermometer', on: 'core', at: 'side', angle: 45 }, { id: 'grav', part: 'gravimeter', on: 'core', at: 'side', angle: 135 },
      { id: 'sep3', part: 'dec-m', on: 'engP' }, { id: 'tank3', part: 'tank-m-4000', on: 'sep3' }, { id: 'eng3', part: 'eng-loft', on: 'tank3' }, { id: 'sep2', part: 'dec-m', on: 'eng3' }, { id: 'adapt', part: 'adapter-ml', on: 'sep2' },
      { id: 'tank1', part: 'tank-l-16000', on: 'adapt' }, { id: 'eng1', part: 'eng-skip', on: 'tank1' }, { id: 'fin', part: 'fin-l', on: 'eng1', at: 'side', count: 4 },
    ],
    stages: [['eng1'], ['sep2', 'eng3'], ['sep3', 'engP']],
  },
];
