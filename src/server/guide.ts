import { ACTIONS } from '../core/program.ts';
import { FUNCTIONS } from '../core/expr.ts';
import { MODES, VARS } from '../core/telemetry.ts';
import { EXPERIMENTS } from '../core/operations.ts';

/** Reference text served by get_guide. */
export const GUIDE: Record<string, () => string> = {
  overview: () => `FARPOINT: a deterministic space-flight simulator. Time moves only when you call advance.
Typical flow: get_briefing -> list_parts/list_designs -> check_design -> launch -> upload_program or autopilot -> advance -> plan burns -> advance -> land -> recover_vessel -> finish_mission.
Units: metres, seconds, kilograms, newtons, degrees. ut is universal time; altitudes are above the datum radius.
Physics: patched conics (one gravity source at a time), staged rockets with 6-axis attitude, air drag, lift and heating, no engine ignition limits.
Assist levels: manual = controls, programs, node prediction. standard = also execute_node, plan_transfer, plan_maneuver, plan_rendezvous, optimize_node. full = also autopilot.
Uncrewed vessels accept commands only with a radio link and electric charge. Uploaded programs, node burns and autopilots continue without a link.
advance stops early on important events (staging does not stop it). Read the returned reason and events.
Topics: overview, design, flight, programs, navigation, entry_landing, docking, comms_power, science, scoring.`,
  design: () => `DESIGN FORMAT (JSON object):
{"name":"Demo","parts":[
 {"id":"pod","part":"pod-1"},                                  first part is the root
 {"id":"chute","part":"chute-nose","on":"pod","at":"top"},
 {"id":"sep","part":"dec-m","on":"pod"},                       default at: bottom
 {"id":"tank","part":"tank-m-2000","on":"sep"},
 {"id":"eng","part":"eng-loft","on":"tank"},
 {"id":"fin","part":"fin-m","on":"tank","at":"side","count":4,"offset":-0.8}],
 "stages":[["eng"],["sep"],["chute"]]}
- Parts listed top to bottom; 'on' must refer to an earlier part. at: top, bottom, side. Radial parts always use side.
- side: count = symmetric copies (named id#1..id#n; children of a copied part are copied too), angle = first azimuth in degrees, offset = metres along the axis (+ towards the nose) from the parent's centre.
- Boosters: core tank -> dec-side (at side, count 2) -> booster on the dec-side.
- fill 0..1 sets propellant load; thrustLimit 0..1 caps an engine.
- stages fire in order; names expand to all copies. An engine and the decoupler below it may share a stage. Parachutes in a stage are armed and open by themselves when slow enough.
- A decoupler leaves with everything attached beneath it. Decouplers block propellant flow.
- fuelLines: [["boosterTank","coreTank"]] feeds the core from the booster (asparagus staging).
- Omit stages for automatic staging.
RULES OF THUMB: lift-off TWR 1.3-2.0; about 3400 m/s of delta-v (count sea-level isp for the first stage) to reach an 80-100 km orbit of Tellus; fins low, mass high; check_design reports static margin (positive is stable).
Copy a stock design with list_designs {"name": "..."} and edit it.`,
  flight: () => `CONTROLS: set_controls sets throttle (0..1) and attitude mode: ${MODES.join(', ')}.
pitch_heading uses pitch (90 = up, 0 = horizon) and heading (90 = east). hold keeps the current direction. node points along the next node.
stage fires the next stage. A vessel on the pad needs its first stage fired to ignite engines.
ASCENT: go vertical to ~70 m/s, then lower the nose gradually: about 60 deg at 12 km, 30 deg at 30 km, near 0 above 50 km, staying within ~5 deg of the velocity vector while q is high (>10 kPa) or the vehicle may flip. Cut when apoapsis reaches the target, coast above 70 km, then circularise at apoapsis (plan_maneuver circularize at apoapsis + execute_node, or burn prograde by program).
Launching east uses the planet's 175 m/s rotation.`,
  programs: () => `FLIGHT PROGRAMS run every tick without further calls. upload_program {"vessel":"v1","program":{...}} then advance.
{"autostage":true,
 "phases":[
  {"name":"liftoff","do":["stage"],"throttle":1,"pitch":90,"heading":90,"until":"surface_speed > 70"},
  {"name":"turn","pitch":"interp(altitude, 1000,85, 12000,60, 30000,30, 50000,5)","heading":90,"throttle":"twr > 2 ? 2/twr : 1","until":"apoapsis > 85000"},
  {"name":"coast","throttle":0,"attitude":"prograde","until":"altitude > 70000 && eta_apoapsis < 25"},
  {"name":"circularise","pitch":0,"heading":90,"throttle":1,"until":"periapsis > 80000"},
  {"name":"done","throttle":0}],
 "triggers":[{"when":"altitude > 60000","do":["solar_open"]}]}
Phases run in order; a phase ends when 'until' is true. Fields left out keep their last value. autostage drops spent stages while a later stage still has an engine.
Triggers are checked every tick; repeat:true allows refiring. The last phase needs no 'until' (it then holds).
VARIABLES: ${Object.entries(VARS).map(([k, v]) => `${k} (${v[0]})`).join('; ')}; phase_time (s since the phase began).
FUNCTIONS: ${FUNCTIONS.join(', ')}. interp(x, x1,y1, x2,y2, ...) is a lookup table. Operators: + - * / % ^ < <= > >= == != && || ! and cond ? a : b.
ACTIONS: ${Object.entries(ACTIONS).map(([k, v]) => `${k} (${v})`).join('; ')}.
The same expressions work in advance {"until": "..."} and evaluate.`,
  navigation: () => `NODES: add_node {ut, prograde, normal, radial}. get_trajectory shows the resulting patches, encounters and closest approach. Burns are centred on ut.
TRANSFER TO A MOON: from a circular low orbit, plan_transfer {target:'luma', periapsis:30000}; execute_node; advance until the SOI change; plan_maneuver circularize at periapsis; execute_node.
TRANSFER TO A PLANET: from low orbit, plan_transfer finds windows and the ejection node. After leaving the home SOI, add a small correction with optimize_node (start from a zero node some days ahead), then capture at periapsis.
RETURN: from orbit of a moon, plan_transfer {target:'tellus', periapsis:30000}.
Vis-viva: v^2 = mu(2/r - 1/a). Hohmann time: pi*sqrt(a^3/mu). Change planes where speed is lowest. Raise or lower an apsis by burning at the opposite one.
From low Tellus orbit: Luma about 850 m/s, Pip about 930, Rusk about 1050, Veil about 1050, escape about 950.`,
  entry_landing: () => `ENTRY AT TELLUS: periapsis 25-40 km; drop everything below the heat shield; hold surface_retrograde so the shield leads; arm parachutes. Then advance until landed == 1.
A crewed capsule without a shield does not survive orbital entry. Deployed solar panels tear off above 3 kPa.
AIRLESS LANDING: lower periapsis so the path meets the ground, hold surface_retrograde, legs_down, and brake when stop_agl approaches a margin (stop_agl is where a full-thrust braking burn started now would end). Example program:
{"phases":[
 {"name":"fall","attitude":"surface_retrograde","throttle":0,"do":["legs_down"],"until":"stop_agl < 150"},
 {"name":"brake","attitude":"surface_retrograde","throttle":"clamp(1-(stop_agl-60)/(60+0.12*agl),0,1)","until":"surface_speed < 12 || agl < 40"},
 {"name":"final","attitude":"surface_retrograde","throttle":"clamp((gravity + (-vertical_speed - clamp(agl*0.13,1,12))*1.4)/(max_thrust/mass),0,1)","until":"landed == 1"},
 {"name":"stop","throttle":0}]}
Touchdown limits: legs 10-13 m/s vertical, bare engines and tanks 6-7 m/s. Tipping depends on leg spread, slope and sideways speed.`,
  docking: () => `1. set_target {vessel, target, port}. 2. plan_rendezvous, execute_node; near closest approach cancel relative velocity: attitude target_retrograde and thrust until target_speed is near 0 (or autopilot match).
3. Approach in legs of a few m/s until within ~100 m. 4. set_controls rcs:true, attitude 'dock' (points your free port at the target port).
5. translate {forward, right, up} in m/s changes velocity along the vessel axes using RCS. get_status shows target.port_offset: distance along the target port axis and sideways error, in your vessel axes.
Docking happens automatically within 0.7 m, 18 deg and under 0.8 m/s. Undock with part_action {action:'undock', part: port}. Impacts above 4 m/s destroy both vessels.`,
  comms_power: () => `LINK RANGE is sqrt(powerA*powerB). Ground network power 2.5e11 covers all of Tellus. Built-in radio 5e3 (35,000 km); ant-s 5e5 (350,000 km); ant-m 5e9 (35 million km); ant-l 1e11 (158 million km); relay-s 2e9; relay-l 1e11. Bodies block line of sight. Relay antennas forward other vessels. Dishes marked deployable must be deployed (part_action antennas).
POWER: reaction wheels use about 0.04 ec/s per kN m in use. Solar output falls with distance squared and in shadow. An uncrewed vessel with no charge is dead until sunlight recharges it.`,
  science: () => `Science value = base x body multiplier x situation (landed 1.2, splashed 1, flying 0.7-0.9, space low 1, space high 1.3) x unclaimed fraction. Landed on Tellus counts 30%.
Experiments: ${Object.entries(EXPERIMENTS).map(([k, e]) => `${k} base ${e.base}, transmit ${e.tx * 100}%${e.single ? ', single use' : ''}, works ${e.where.join('/')}${e.air ? ' with atmosphere' : ''}`).join('; ')}.
Instruments run with science {action:'run'}. crew_report, eva_report and sample are made by crew with the crew tool. Transmit with science {action:'transmit'}; full value needs recovery on Tellus.`,
  scoring: () => `85 points come from objectives, 10 from cost against par and 5 from time against par (both only when all objectives are done). Each crew member lost costs 20. adjustedScore multiplies by 1.0 manual, 0.9 standard, 0.75 full assist. Tool calls and errors are reported but not scored. Recovered hardware refunds up to 98% near the launch site.`,
};
