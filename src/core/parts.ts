/** Part catalogue. Masses in kg, propellant quantities in kg, electric charge (ec) in units. */
export type Resource = 'methalox' | 'solid' | 'lh2' | 'mono' | 'xenon' | 'ec' | 'ablator' | 'ore' | 'supplies';
export const RESOURCES: Resource[] = ['methalox', 'solid', 'lh2', 'mono', 'xenon', 'ec', 'ablator', 'ore', 'supplies'];
export type Category = 'command' | 'tank' | 'engine' | 'booster' | 'structure' | 'aero' | 'thermal' | 'recovery' | 'landing' | 'power' | 'control' | 'comms' | 'science' | 'docking' | 'industry' | 'crew';

export interface EngineDef {
  /** Vacuum thrust, N. */ thrust: number; ispVac: number; ispAsl: number;
  /** Gimbal range, degrees. */ gimbal: number;
  fuel: Resource; /** Electric draw at full throttle, units/s. */ ec?: number;
  /** Rated ignitions and lowest throttle, applied under realistic engine limits. */ ignitions?: number; min?: number;
  /** Charge generated at full throttle, units/s. */ alt?: number;
}
export interface PartDef {
  id: string; name: string; cat: Category; mass: number; cost: number;
  /** Diameter and height, m. Radial parts use the diameter as their bulk. */ d: number; h: number;
  /** Radial parts attach to sides only. */ radial?: boolean;
  /** Bluntness of the exposed top end: 0 pointed, 1 flat. */ blunt?: number;
  maxTemp: number; /** Survivable impact speed, m/s. */ crash: number;
  res?: Partial<Record<Resource, number>>;
  crew?: number; probe?: boolean; /** Reaction wheel torque, N m. */ torque?: number; /** Constant draw, units/s. */ draw?: number;
  engine?: EngineDef;
  decouple?: 'stack' | 'radial' | 'self';
  /** Lift area m2; steer adds controllable torque. */ fin?: { area: number; steer: boolean };
  shield?: boolean;
  chute?: { full: number; semi: number; maxQ: number; alt: number; /** Fastest safe opening speed, m/s. */ speed: number };
  leg?: { reach: number; speed: number };
  solar?: number; gen?: { ec: number; fuel?: number };
  rcs?: { thrust: number; isp: number };
  antenna?: { power: number; relay: boolean; rate: number };
  exp?: string; port?: number; drill?: number; refine?: number; wheel?: { speed: number };
  /** Share of supplies recovered. */ recycle?: number; shelter?: boolean; rock?: boolean; /** Not offered in the catalogue. */ hidden?: boolean;
  /** Needs deploying before use. */ deploys?: boolean;
  desc: string;
}

type P = Partial<PartDef> & Pick<PartDef, 'name' | 'cat' | 'mass' | 'cost' | 'd' | 'h' | 'desc'>;
const kN = 1000;
const eng = (thrust: number, ispVac: number, ispAsl: number, gimbal: number, fuel: Resource = 'methalox', extra: Partial<EngineDef> = {}): EngineDef => ({ thrust: thrust * kN, ispVac, ispAsl, gimbal, fuel, ...extra });
const tank = (name: string, d: number, h: number, kg: number, cost: number): P => ({ name, cat: 'tank', mass: kg / 8, cost, d, h, res: { methalox: kg }, crash: 6, desc: `${kg} kg methalox` });

const defs: Record<string, P> = {
  'pod-1': { name: 'Wren capsule', cat: 'command', mass: 800, cost: 600, d: 1.25, h: 1.1, blunt: 0.25, crew: 1, torque: 5 * kN, crash: 14, maxTemp: 1750, res: { ec: 50, mono: 10, supplies: 10 }, desc: 'One-seat re-entry capsule' },
  'pod-3': { name: 'Albatross capsule', cat: 'command', mass: 2600, cost: 3800, d: 2.5, h: 1.9, blunt: 0.25, crew: 3, torque: 15 * kN, crash: 14, maxTemp: 1800, res: { ec: 150, mono: 60, supplies: 45 }, desc: 'Three-seat re-entry capsule' },
  'can-1': { name: 'Finch lander can', cat: 'command', mass: 600, cost: 1500, d: 1.25, h: 1.0, blunt: 0.8, crew: 1, torque: 3 * kN, crash: 8, maxTemp: 1000, res: { ec: 50, mono: 15, supplies: 10 }, desc: 'Light one-seat vacuum cabin; will not survive re-entry' },
  'can-2': { name: 'Heron lander can', cat: 'command', mass: 1400, cost: 3300, d: 2.5, h: 1.3, blunt: 0.8, crew: 2, torque: 8 * kN, crash: 8, maxTemp: 1000, res: { ec: 100, mono: 40, supplies: 30 }, desc: 'Two-seat vacuum cabin; will not survive re-entry' },
  'cabin-2': { name: 'Crew cabin', cat: 'command', mass: 1000, cost: 1200, d: 1.25, h: 1.9, crew: 2, crash: 8, maxTemp: 1200, res: { supplies: 30 }, desc: 'Two passenger seats, no controls' },
  'probe-s': { name: 'Mite probe core', cat: 'command', mass: 50, cost: 650, d: 0.625, h: 0.3, probe: true, torque: 0.5 * kN, draw: 0.02, crash: 12, maxTemp: 1800, res: { ec: 15 }, desc: 'Small uncrewed controller' },
  'probe-m': { name: 'Magpie probe core', cat: 'command', mass: 120, cost: 1300, d: 1.25, h: 0.4, probe: true, torque: 2 * kN, draw: 0.04, crash: 12, maxTemp: 1800, res: { ec: 40 }, desc: 'Uncrewed controller, 1.25 m' },
  'probe-l': { name: 'Rook probe core', cat: 'command', mass: 400, cost: 3500, d: 2.5, h: 0.5, probe: true, torque: 12 * kN, draw: 0.08, crash: 12, maxTemp: 1800, res: { ec: 120 }, desc: 'Uncrewed controller, 2.5 m' },

  'tank-s-200': tank('Slim tank S', 0.625, 0.65, 200, 120), 'tank-s-500': tank('Slim tank L', 0.625, 1.6, 500, 230),
  'tank-m-500': tank('Tank 500', 1.25, 0.5, 500, 150), 'tank-m-1000': tank('Tank 1000', 1.25, 0.95, 1000, 275),
  'tank-m-2000': tank('Tank 2000', 1.25, 1.9, 2000, 500), 'tank-m-4000': tank('Tank 4000', 1.25, 3.75, 4000, 800),
  'tank-l-4000': tank('Drum 4000', 2.5, 0.95, 4000, 800), 'tank-l-8000': tank('Drum 8000', 2.5, 1.9, 8000, 1550),
  'tank-l-16000': tank('Drum 16000', 2.5, 3.75, 16000, 3000), 'tank-l-32000': tank('Drum 32000', 2.5, 7.5, 32000, 5750),
  'tank-x-36000': tank('Vat 36000', 3.75, 3.75, 36000, 6500), 'tank-x-72000': tank('Vat 72000', 3.75, 7.5, 72000, 13000),
  'lh2-m': { name: 'Hydrogen tank M', cat: 'tank', mass: 220, cost: 900, d: 1.25, h: 3.75, res: { lh2: 900 }, desc: '900 kg liquid hydrogen for nuclear engines' },
  'lh2-l': { name: 'Hydrogen tank L', cat: 'tank', mass: 850, cost: 3400, d: 2.5, h: 3.75, res: { lh2: 3800 }, desc: '3800 kg liquid hydrogen for nuclear engines' },
  'mono-s': { name: 'Mono bottle', cat: 'tank', mass: 15, cost: 100, d: 0.4, h: 0.5, radial: true, res: { mono: 80 }, desc: '80 kg monopropellant, radial' },
  'mono-m': { name: 'Mono tank', cat: 'tank', mass: 70, cost: 350, d: 1.25, h: 0.5, res: { mono: 480 }, desc: '480 kg monopropellant, inline' },
  'xenon-s': { name: 'Xenon tank', cat: 'tank', mass: 20, cost: 3600, d: 0.625, h: 0.5, res: { xenon: 72 }, desc: '72 kg xenon for ion engines' },

  'eng-ant': { name: 'Gnat', cat: 'engine', mass: 20, cost: 110, d: 0.625, h: 0.25, engine: eng(2, 315, 80, 0), desc: 'Tiny vacuum engine' },
  'eng-spark': { name: 'Sparrow', cat: 'engine', mass: 130, cost: 240, d: 0.625, h: 0.6, engine: eng(20, 320, 265, 3), desc: 'Small general-purpose engine' },
  'eng-side': { name: 'Sidekick', cat: 'engine', mass: 80, cost: 230, d: 0.35, h: 0.5, radial: true, engine: eng(16, 290, 250, 7), desc: 'Radial landing engine' },
  'eng-lift': { name: 'Anvil', cat: 'engine', mass: 1250, cost: 1100, d: 1.25, h: 1.6, engine: eng(245, 310, 268, 0, 'methalox', { alt: 5 }), desc: 'Lift engine, no gimbal' },
  'eng-swivel': { name: 'Pivot', cat: 'engine', mass: 1500, cost: 1200, d: 1.25, h: 1.6, engine: eng(215, 320, 255, 3, 'methalox', { alt: 5 }), desc: 'Lift engine with gimbal' },
  'eng-loft': { name: 'Loft', cat: 'engine', mass: 500, cost: 390, d: 1.25, h: 0.8, engine: eng(60, 345, 85, 4), desc: 'Efficient upper-stage and lander engine; useless at sea level' },
  'eng-spike': { name: 'Lance aerospike', cat: 'engine', mass: 1000, cost: 3850, d: 1.25, h: 1.0, engine: eng(180, 340, 290, 0), desc: 'Efficient at every altitude, no gimbal' },
  'eng-skip': { name: 'Mainspring', cat: 'engine', mass: 3000, cost: 5300, d: 2.5, h: 1.8, engine: eng(650, 322, 280, 2.5, 'methalox', { alt: 10 }), desc: 'Medium 2.5 m sustainer' },
  'eng-main': { name: 'Titan', cat: 'engine', mass: 6000, cost: 13000, d: 2.5, h: 2.6, engine: eng(1500, 310, 285, 2, 'methalox', { alt: 12 }), desc: 'Heavy 2.5 m lift engine' },
  'eng-zephyr': { name: 'Zephyr', cat: 'engine', mass: 1750, cost: 1300, d: 2.5, h: 1.6, engine: eng(250, 350, 90, 4.5, 'methalox', { alt: 8 }), desc: 'Efficient 2.5 m upper-stage engine' },
  'eng-rhea': { name: 'Rhea', cat: 'engine', mass: 9000, cost: 25000, d: 3.75, h: 3.2, engine: eng(2000, 340, 205, 4, 'methalox', { alt: 12 }), desc: 'Large vacuum-optimised engine' },
  'eng-mammoth': { name: 'Colossus', cat: 'engine', mass: 15000, cost: 39000, d: 3.75, h: 2.9, engine: eng(4000, 315, 295, 2, 'methalox', { alt: 12 }), desc: 'Super-heavy lift cluster' },
  'eng-nuclear': { name: 'Ember', cat: 'engine', mass: 3000, cost: 10000, d: 1.25, h: 3.0, engine: eng(60, 800, 185, 0, 'lh2', { alt: 5 }), maxTemp: 2500, desc: 'Nuclear thermal, burns hydrogen' },
  'eng-ion': { name: 'Whisper', cat: 'engine', mass: 250, cost: 8000, d: 0.625, h: 0.4, engine: eng(2, 4200, 100, 0, 'xenon', { ec: 8.7 }), desc: 'Ion drive, needs 8.7 ec/s' },

  'srb-s': { name: 'Cricket', cat: 'booster', mass: 450, cost: 200, d: 1.25, h: 1.6, res: { solid: 1050 }, engine: eng(190, 165, 140, 0, 'solid'), desc: 'Short solid booster' },
  'srb-m': { name: 'Hornet', cat: 'booster', mass: 750, cost: 400, d: 1.25, h: 3.3, res: { solid: 2800 }, engine: eng(227, 195, 170, 0, 'solid'), desc: 'Medium solid booster' },
  'srb-l': { name: 'Longhorn', cat: 'booster', mass: 1500, cost: 850, d: 1.25, h: 7.5, res: { solid: 6150 }, engine: eng(300, 210, 180, 0, 'solid'), desc: 'Long solid booster' },
  'srb-x': { name: 'Bison', cat: 'booster', mass: 4500, cost: 2700, d: 1.25, h: 11.5, res: { solid: 19500 }, engine: eng(670, 220, 195, 0, 'solid'), desc: 'Heavy solid booster' },
  'sep-motor': { name: 'Separation motor', cat: 'booster', mass: 12, cost: 75, d: 0.2, h: 0.5, radial: true, res: { solid: 25 }, engine: eng(18, 154, 118, 0, 'solid'), desc: 'Pushes spent stages clear' },

  'dec-s': { name: 'Decoupler S', cat: 'structure', mass: 10, cost: 200, d: 0.625, h: 0.1, decouple: 'stack', desc: 'Separates the stack below it; blocks propellant flow' },
  'dec-m': { name: 'Decoupler M', cat: 'structure', mass: 40, cost: 300, d: 1.25, h: 0.15, decouple: 'stack', desc: 'Separates the stack below it; blocks propellant flow' },
  'dec-l': { name: 'Decoupler L', cat: 'structure', mass: 160, cost: 400, d: 2.5, h: 0.2, decouple: 'stack', desc: 'Separates the stack below it; blocks propellant flow' },
  'dec-x': { name: 'Decoupler XL', cat: 'structure', mass: 360, cost: 600, d: 3.75, h: 0.25, decouple: 'stack', desc: 'Separates the stack below it; blocks propellant flow' },
  'dec-side': { name: 'Radial decoupler', cat: 'structure', mass: 25, cost: 400, d: 0.3, h: 0.6, radial: true, decouple: 'radial', desc: 'Holds a side-mounted booster; blocks propellant flow' },
  'adapter-sm': { name: 'Adapter 0.6-1.25', cat: 'structure', mass: 50, cost: 100, d: 1.25, h: 0.6, blunt: 0.4, desc: 'Tapered adapter' },
  'adapter-ml': { name: 'Adapter 1.25-2.5', cat: 'structure', mass: 150, cost: 300, d: 2.5, h: 1.2, blunt: 0.4, desc: 'Tapered adapter' },
  'adapter-lx': { name: 'Adapter 2.5-3.75', cat: 'structure', mass: 400, cost: 600, d: 3.75, h: 1.8, blunt: 0.4, desc: 'Tapered adapter' },
  'truss': { name: 'Truss', cat: 'structure', mass: 60, cost: 60, d: 0.625, h: 1.0, desc: 'Spacer' },

  'nose-s': { name: 'Nose cone S', cat: 'aero', mass: 10, cost: 60, d: 0.625, h: 0.7, blunt: 0.08, desc: 'Cuts drag' },
  'nose-m': { name: 'Nose cone M', cat: 'aero', mass: 30, cost: 150, d: 1.25, h: 1.4, blunt: 0.08, desc: 'Cuts drag' },
  'nose-l': { name: 'Nose cone L', cat: 'aero', mass: 130, cost: 400, d: 2.5, h: 2.5, blunt: 0.08, desc: 'Cuts drag' },
  'fairing-m': { name: 'Fairing M', cat: 'aero', mass: 90, cost: 350, d: 1.25, h: 2.0, blunt: 0.08, decouple: 'self', desc: 'Nose cone that is discarded when staged; exposes parts beneath' },
  'fairing-l': { name: 'Fairing L', cat: 'aero', mass: 250, cost: 700, d: 2.5, h: 3.5, blunt: 0.08, decouple: 'self', desc: 'Nose cone that is discarded when staged; exposes parts beneath' },
  'fin-s': { name: 'Fixed fin', cat: 'aero', mass: 20, cost: 50, d: 0.5, h: 0.7, radial: true, fin: { area: 0.35, steer: false }, desc: 'Passive stability; mount low' },
  'fin-m': { name: 'Steering fin', cat: 'aero', mass: 60, cost: 400, d: 0.8, h: 1.0, radial: true, fin: { area: 0.7, steer: true }, desc: 'Active control surface' },
  'fin-l': { name: 'Large steering fin', cat: 'aero', mass: 180, cost: 900, d: 1.5, h: 2.0, radial: true, fin: { area: 2.2, steer: true }, desc: 'Active control surface for heavy rockets' },

  'shield-s': { name: 'Heat shield S', cat: 'thermal', mass: 25, cost: 150, d: 0.625, h: 0.1, res: { ablator: 25 }, shield: true, maxTemp: 3300, desc: 'Mount below the payload; fly retrograde' },
  'shield-m': { name: 'Heat shield M', cat: 'thermal', mass: 100, cost: 300, d: 1.25, h: 0.2, res: { ablator: 160 }, shield: true, maxTemp: 3300, desc: 'Mount below the capsule; fly retrograde' },
  'shield-l': { name: 'Heat shield L', cat: 'thermal', mass: 450, cost: 700, d: 2.5, h: 0.3, res: { ablator: 700 }, shield: true, maxTemp: 3300, desc: 'Mount below the capsule; fly retrograde' },

  'chute-nose': { name: 'Nose parachute', cat: 'recovery', mass: 100, cost: 420, d: 0.625, h: 0.4, blunt: 0.4, chute: { full: 560, semi: 5, maxQ: 16000, alt: 1000, speed: 350 }, maxTemp: 2400, desc: 'About 6 m/s at sea level for 1.2 t' },
  'chute-side': { name: 'Radial parachute', cat: 'recovery', mass: 100, cost: 400, d: 0.4, h: 0.6, radial: true, chute: { full: 560, semi: 5, maxQ: 16000, alt: 1000, speed: 350 }, maxTemp: 2400, desc: 'Side-mounted parachute' },
  'chute-big': { name: 'Triple parachute', cat: 'recovery', mass: 300, cost: 900, d: 1.25, h: 0.7, blunt: 0.4, chute: { full: 2000, semi: 15, maxQ: 16000, alt: 1000, speed: 350 }, maxTemp: 2400, desc: 'About 6 m/s at sea level for 4.5 t' },
  'drogue': { name: 'Drogue parachute', cat: 'recovery', mass: 60, cost: 250, d: 0.4, h: 0.5, radial: true, chute: { full: 45, semi: 6, maxQ: 45000, alt: 2500, speed: 900 }, maxTemp: 2600, desc: 'Opens at higher speed to slow for main parachutes' },

  'leg-s': { name: 'Landing leg S', cat: 'landing', mass: 20, cost: 150, d: 0.3, h: 1.0, radial: true, leg: { reach: 1.0, speed: 10 }, deploys: true, desc: 'For landers up to about 3 t' },
  'leg-m': { name: 'Landing leg M', cat: 'landing', mass: 60, cost: 440, d: 0.4, h: 2.0, radial: true, leg: { reach: 1.9, speed: 12 }, deploys: true, desc: 'Medium landing leg' },
  'leg-l': { name: 'Landing leg L', cat: 'landing', mass: 130, cost: 700, d: 0.5, h: 3.2, radial: true, leg: { reach: 3.0, speed: 13 }, deploys: true, desc: 'Large landing leg' },
  'wheel-rover': { name: 'Rover wheel', cat: 'landing', mass: 70, cost: 450, d: 0.6, h: 0.6, radial: true, wheel: { speed: 12 }, leg: { reach: 0.6, speed: 9 }, desc: 'Drives a landed vessel; needs at least three' },

  'solar-s': { name: 'Solar tile', cat: 'power', mass: 5, cost: 75, d: 0.3, h: 0.5, radial: true, solar: 0.35, desc: 'Fixed panel, 0.35 ec/s at Tellus distance' },
  'solar-m': { name: 'Solar wing', cat: 'power', mass: 25, cost: 380, d: 0.4, h: 0.9, radial: true, solar: 1.7, deploys: true, desc: '1.7 ec/s; deploy outside the atmosphere' },
  'solar-l': { name: 'Solar array', cat: 'power', mass: 280, cost: 3000, d: 0.6, h: 2.2, radial: true, solar: 22, deploys: true, desc: '22 ec/s; deploy outside the atmosphere' },
  'rtg': { name: 'Radioisotope generator', cat: 'power', mass: 80, cost: 8000, d: 0.3, h: 0.7, radial: true, gen: { ec: 0.8 }, desc: '0.8 ec/s anywhere' },
  'fuelcell': { name: 'Fuel cell', cat: 'power', mass: 50, cost: 750, d: 0.4, h: 0.4, radial: true, gen: { ec: 1.5, fuel: 0.0019 }, desc: '1.5 ec/s, burns a little methalox' },
  'bat-s': { name: 'Battery pack', cat: 'power', mass: 5, cost: 80, d: 0.2, h: 0.3, radial: true, res: { ec: 100 }, desc: '100 ec' },
  'bat-m': { name: 'Battery bank', cat: 'power', mass: 50, cost: 880, d: 1.25, h: 0.2, res: { ec: 1000 }, desc: '1000 ec, inline' },

  'wheel-s': { name: 'Reaction wheel S', cat: 'control', mass: 50, cost: 600, d: 0.625, h: 0.25, torque: 5 * kN, desc: '5 kN m' },
  'wheel-m': { name: 'Reaction wheel M', cat: 'control', mass: 100, cost: 1200, d: 1.25, h: 0.25, torque: 15 * kN, desc: '15 kN m' },
  'wheel-l': { name: 'Reaction wheel L', cat: 'control', mass: 200, cost: 2100, d: 2.5, h: 0.3, torque: 30 * kN, desc: '30 kN m' },
  'rcs-quad': { name: 'RCS quad', cat: 'control', mass: 40, cost: 45, d: 0.25, h: 0.3, radial: true, rcs: { thrust: 1000, isp: 240 }, desc: 'Four 1 kN thrusters for translation and rotation; mount in fours near the centre of mass' },

  'ant-s': { name: 'Whip antenna', cat: 'comms', mass: 5, cost: 100, d: 0.1, h: 1, radial: true, antenna: { power: 5e5, relay: false, rate: 2 }, desc: 'Good to about 350,000 km from the ground network' },
  'ant-m': { name: 'Dish M', cat: 'comms', mass: 50, cost: 900, d: 0.5, h: 0.6, radial: true, antenna: { power: 5e9, relay: false, rate: 4 }, deploys: true, desc: 'Inner planets; deploy before use' },
  'ant-l': { name: 'Dish L', cat: 'comms', mass: 120, cost: 1800, d: 0.8, h: 1, radial: true, antenna: { power: 1e11, relay: false, rate: 8 }, deploys: true, desc: 'Whole system; deploy before use' },
  'relay-s': { name: 'Relay dish S', cat: 'comms', mass: 80, cost: 1200, d: 0.6, h: 0.6, radial: true, antenna: { power: 2e9, relay: true, rate: 2 }, desc: 'Relays signals for other vessels' },
  'relay-l': { name: 'Relay dish L', cat: 'comms', mass: 300, cost: 3000, d: 1.2, h: 1.2, radial: true, antenna: { power: 1e11, relay: true, rate: 4 }, desc: 'Interplanetary relay' },

  'thermometer': { name: 'Thermometer', cat: 'science', mass: 5, cost: 400, d: 0.1, h: 0.3, radial: true, exp: 'temperature', desc: 'Temperature scan' },
  'barometer': { name: 'Barometer', cat: 'science', mass: 5, cost: 600, d: 0.1, h: 0.3, radial: true, exp: 'pressure', desc: 'Pressure scan; needs an atmosphere' },
  'goo': { name: 'Culture canister', cat: 'science', mass: 50, cost: 800, d: 0.4, h: 0.6, radial: true, exp: 'culture', desc: 'Exposure experiment, single use, best returned' },
  'materials': { name: 'Materials bay', cat: 'science', mass: 200, cost: 1800, d: 1.25, h: 0.9, exp: 'materials', desc: 'Exposure experiment, single use, best returned' },
  'seismometer': { name: 'Seismometer', cat: 'science', mass: 10, cost: 2200, d: 0.2, h: 0.2, radial: true, exp: 'seismic', desc: 'Works only when landed' },
  'gravimeter': { name: 'Gravimeter', cat: 'science', mass: 10, cost: 3200, d: 0.2, h: 0.2, radial: true, exp: 'gravity', desc: 'Gravity mapping from space or ground' },
  'spectrometer': { name: 'Air spectrometer', cat: 'science', mass: 10, cost: 2600, d: 0.2, h: 0.3, radial: true, exp: 'air', desc: 'Atmosphere composition; needs an atmosphere' },

  'dock-s': { name: 'Docking port S', cat: 'docking', mass: 20, cost: 300, d: 0.625, h: 0.2, port: 0.625, blunt: 0.8, desc: 'Docks only with the same size' },
  'dock-m': { name: 'Docking port M', cat: 'docking', mass: 50, cost: 280, d: 1.25, h: 0.3, port: 1.25, blunt: 0.8, desc: 'Docks only with the same size' },

  'supplies-s': { name: 'Supply box', cat: 'crew', mass: 15, cost: 150, d: 0.5, h: 0.6, radial: true, res: { supplies: 100 }, desc: '100 kg supplies: 40 person-days' },
  'supplies-m': { name: 'Supply module', cat: 'crew', mass: 110, cost: 700, d: 1.25, h: 1.2, res: { supplies: 900 }, desc: '900 kg supplies: 360 person-days' },
  'recycler': { name: 'Recycler', cat: 'crew', mass: 250, cost: 2500, d: 1.25, h: 0.5, recycle: 0.65, desc: 'Cuts supply use by 65% while powered, 1.2 ec/s' },
  'shelter': { name: 'Storm shelter', cat: 'crew', mass: 450, cost: 1500, d: 1.25, h: 0.6, shelter: true, desc: 'Cuts crew radiation dose to a quarter' },
  'scanner': { name: 'Ore scanner', cat: 'science', mass: 60, cost: 2400, d: 0.5, h: 0.4, radial: true, exp: 'survey', desc: 'From a low orbit inclined 60 deg or more, maps ore for the whole body once transmitted' },
  'claw': { name: 'Grapple', cat: 'docking', mass: 120, cost: 1100, d: 1.25, h: 0.6, port: 99, blunt: 0.8, desc: 'Grabs an asteroid like a docking port' },
  'rock': { name: 'Asteroid', cat: 'structure', mass: 160000, cost: 0, d: 12, h: 12, port: 99, rock: true, hidden: true, crash: 1e9, maxTemp: 1e9, desc: 'Asteroid' },

  'drill': { name: 'Ore drill', cat: 'industry', mass: 250, cost: 1000, d: 0.6, h: 1.8, radial: true, drill: 0.35, deploys: true, desc: 'Extracts ore when landed, 5 ec/s' },
  'ore-tank': { name: 'Ore tank', cat: 'industry', mass: 200, cost: 300, d: 1.25, h: 0.7, res: { ore: 1500 }, desc: 'Launches empty; holds 1500 kg ore' },
  'refinery': { name: 'Refinery', cat: 'industry', mass: 1500, cost: 4500, d: 1.25, h: 1.4, refine: 0.5, desc: 'Turns ore into methalox at 90% yield, 8 ec/s' },
};

const LIMITS: Record<string, [ignitions: number, min: number]> = {'eng-ant': [99, 0.05], 'eng-spark': [8, 0.15], 'eng-side': [99, 0.05], 'eng-lift': [2, 0.35], 'eng-swivel': [3, 0.3], 'eng-loft': [10, 0.1], 'eng-spike': [4, 0.3], 'eng-skip': [4, 0.25], 'eng-main': [2, 0.4], 'eng-zephyr': [10, 0.1], 'eng-rhea': [4, 0.25], 'eng-mammoth': [1, 0.4], 'eng-nuclear': [20, 0.3], 'eng-ion': [999, 0.01]};
for (const [id, [ignitions, min]] of Object.entries(LIMITS)) Object.assign(defs[id].engine!, { ignitions, min });

export const PARTS: Record<string, PartDef> = Object.assign(Object.create(null), Object.fromEntries(
  Object.entries(defs).map(([id, p]) => [id, { id, maxTemp: 2000, crash: 7, ...p } as PartDef])));
export const G0 = 9.80665;
