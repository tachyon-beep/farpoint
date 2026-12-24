import type { Universe } from '../core/types.ts';
import { PARTS } from '../core/parts.ts';
import { makeSystem } from '../core/bodies.ts';
import { ACTIONS } from '../core/program.ts';
import { FUNCTIONS } from '../core/expr.ts';
import { MODES, VARS } from '../core/telemetry.ts';
import { EXPERIMENTS } from '../core/operations.ts';
import { CAUSES, kindOf, KITS, type Cause } from '../core/faults.ts';
import { CHANNELS, INSPECTION, REPAIR, TESTS } from '../core/instruments.ts';

/** Reference text served by get_guide. */
const SCIENCE = (() => {
  const s = makeSystem(1);
  return s.order.map((id) => `${id} ${s.bodies[id].sci}`).join(', ');
})();

/** Delta-v from low orbit of the home planet to every body worth a transfer, for the world being played. */
function fares(u: Universe): string {
  const { bodies } = u.sys,
    home = bodies[u.sys.home],
    r = home.radius + 80e3,
    park = Math.sqrt(home.mu / r),
    leave = (excess: number): number => Math.sqrt(excess ** 2 + (2 * home.mu) / r) - park,
    out: string[] = [];
  for (const b of Object.values(bodies)) {
    if (!b.orbit || b.id === home.id) continue;
    if (b.parent === home.id)
      out.push(`${b.name} about ${(10 * Math.round((park * (Math.sqrt((2 * b.orbit.sma) / (r + b.orbit.sma)) - 1)) / 10)).toFixed(0)}`);
    else if (b.parent === home.parent) {
      const sun = bodies[home.parent!],
        a = home.orbit!.sma,
        excess = Math.abs(Math.sqrt(sun.mu / a) * (Math.sqrt((2 * b.orbit.sma) / (a + b.orbit.sma)) - 1));
      out.push(`${b.name} about ${10 * Math.round(leave(excess) / 10)}`);
    }
  }
  return `${out.join(', ')}, escape about ${10 * Math.round(leave(0) / 10)} m/s (ideal two-burn transfers; inclined or eccentric orbits cost more)`;
}

export const GUIDE: Record<string, (u: Universe) => string> = {
  overview: () => `FARPOINT: a deterministic space-flight simulator. Time moves only when you call advance.
Typical flow: get_briefing -> list_parts/list_designs -> check_design -> launch -> upload_program or autopilot -> advance -> plan burns -> advance -> land -> recover_vessel -> finish_mission.
Units: metres, seconds, kilograms, newtons, degrees. ut is universal time; altitudes are above the datum radius.
Physics: patched conics (one gravity source at a time), staged rockets with 6-axis attitude, air drag, lift and heating, no engine ignition limits.
Assist levels: manual = controls, programs, node prediction. standard = also execute_node, plan_transfer, plan_maneuver, plan_rendezvous, optimize_node. full = also autopilot.
Uncrewed vessels accept commands only with a radio link and electric charge. Uploaded programs, node burns and autopilots continue without a link.
advance stops early on: landing, SOI change, atmosphere entry, docking, program or burn completion, failures, losses, power-out, missed nodes, mission completion. Staging, signal loss and orbit notices are only reported. Read the returned reason and events.
A mission is classic, realistic or expert (see get_briefing). Realistic adds failures, weather, life support, radiation, load and engine limits and signal delay: read get_guide hazards and crew. Expert also hides what has failed: read get_guide diagnosis.
simulate rehearses up to 12 tool calls on a copy, 12 times per mission; random failures and flares are not included. view_image returns pictures.
Topics: hazards, diagnosis, crew, campaign, overview, design, flight, programs, navigation, entry_landing, docking, comms_power, science, scoring. Crew movement is under docking.`,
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
- The half with crew aboard, else the half with a probe core (the root's half if both have one), keeps the vessel id; the other half gets a new id reported in the 'separated' event. check_design lists such payloads with their own delta-v.
- A dropped booster can be steered and recovered only if it carries a probe core and parachutes; otherwise it is gone.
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
upload_program and set_controls cancel a node burn or autopilot in progress; execute_node ends a running program, so arm burns after uploading or use the execute_node action inside the program.
Phases run in order; a phase ends when 'until' is true. Fields left out keep their last value. autostage drops spent stages while a later stage still has an engine; a group of solid boosters goes as soon as its first member burns out, since uneven thrust would turn the rocket.
Triggers are checked every tick; repeat:true allows refiring. The last phase needs no 'until' (it then holds). When a program ends, throttle and attitude stay as they were.
VARIABLES: ${Object.entries(VARS)
    .map(([k, v]) => `${k} (${v[0]})`)
    .join('; ')}.
FUNCTIONS: ${FUNCTIONS.join(', ')}. Angles are in degrees, also for sin, cos and atan2. interp(x, x1,y1, x2,y2, ...) is a lookup table. Operators: + - * / % ^ < <= > >= == != && || ! and cond ? a : b.
ACTIONS: ${Object.entries(ACTIONS)
    .map(([k, v]) => `${k} (${v})`)
    .join('; ')}.
The same expressions work in advance {"until": "..."} and evaluate.`,
  navigation: (
    u,
  ) => `NODES: add_node {ut, prograde, normal, radial}; remove_nodes {id} deletes one (or all without id). To change a node, remove it and add another, or refine it with optimize_node. get_trajectory shows the resulting patches, encounters and closest approach. Burns are centred on ut. Capture burns often happen behind the moon, out of contact: an armed execute_node still runs, but new commands wait for link == 1.
TRANSFER TO A MOON: from a circular low orbit, plan_transfer {target:'luma', periapsis:30000}; execute_node. Real burns are not instantaneous, so check get_trajectory afterwards and correct with optimize_node {body:'luma', periapsis:30000, start_ut: now + 3600} (a few m/s). Then advance until the SOI change; plan_maneuver circularize at periapsis; execute_node.
TRANSFER TO A PLANET: from low orbit, plan_transfer finds windows and the ejection node. After leaving the home SOI, add a small correction with optimize_node (start from a zero node some days ahead), then capture at periapsis.
RETURN: from orbit of a moon, plan_transfer {target:'tellus', periapsis:30000}.
Vis-viva: v^2 = mu(2/r - 1/a). Hohmann time: pi*sqrt(a^3/mu). Change planes where speed is lowest. Raise or lower an apsis by burning at the opposite one.
From an 80 km orbit of Tellus: ${fares(u)}.`,
  entry_landing:
    () => `ENTRY AT TELLUS: periapsis 25-40 km; drop everything below the heat shield; hold surface_retrograde so the shield leads; arm parachutes. Then advance until landed == 1. Parachutes stay packed above 350 m/s (drogues 900) or their dynamic-pressure limit, open partially, then fully 1000 m above ground (drogues 2500 m).
WHERE IT LANDS: from an 85-90 km orbit, a burn to a 28 km periapsis lands about 130-140 degrees of longitude downrange with a bare capsule. predict_landing {after_nodes:true} (standard assist) rehearses the entry with drag before you commit.
A crewed capsule without a shield does not survive orbital entry. Deployed solar panels tear off above 3 kPa.
ROOM: a vessel that comes down on another destroys both; keep landings at one site about 10 m apart, in the air as well.
LANDING SITES: get_body {body, latitude, longitude, range} lists the gentlest spots. A tidally locked moon always shows its longitude_facing_parent side; only that half has direct contact.
AIRLESS LANDING: lower periapsis so the path meets the ground, hold surface_retrograde, legs_down, and brake when stop_agl approaches a margin (stop_agl is where a full-thrust braking burn started now would end). Example program:
{"phases":[
 {"name":"fall","attitude":"surface_retrograde","throttle":0,"do":["legs_down"],"until":"stop_agl < 150"},
 {"name":"brake","attitude":"surface_retrograde","throttle":"clamp(1-(stop_agl-60)/(60+0.12*agl),0,1)","until":"surface_speed < 12 || agl < 40"},
 {"name":"final","attitude":"surface_retrograde","throttle":"clamp((gravity + (-vertical_speed - clamp(agl*0.13,1,12))*1.4)/(max_thrust/mass),0,1)","until":"landed == 1"},
 {"name":"stop","throttle":0}]}
In realistic mode a throttle that keeps touching 0 uses up ignitions: bring a descent engine whose minimum thrust is below the vessel's weight there, and use 0.01 instead of 0 as the lower bound.
Touchdown limits: legs 10-13 m/s vertical, bare engines and tanks 6-7 m/s. Tipping depends on leg spread, slope and sideways speed.`,
  docking:
    () => `RENDEZVOUS: 1. Launch time matters little for co-planar targets. For inclined ones set_target on the pad: get_status then gives launch_into_plane times and headings; or fix the plane later with plan_maneuver match_plane. 2. set_target {target, port}. 3. plan_rendezvous (within limits the arrival time), execute_node; get_status shows target.closest_approach. 4. Near closest approach set attitude target_retrograde and thrust until target_speed is near 0 (autopilot match does this at full assist). 5. Close in legs of a few m/s, cancelling again, until within ~100 m.
ASTEROIDS: a claw part docks to an asteroid (port "rock"); afterwards burns move both.
DOCKING: rcs on, attitude 'dock' (turns your free port to face the target port). get_status then shows, in your vessel axes, port_offset (target port relative to yours: positive forward = ahead, positive right = to your right) and my_velocity_relative. distance_along_port_axis is negative when you are behind the port: go around the target first, keeping your distance.
translate {forward, right, up} changes velocity by that many m/s; it is queued, takes (dv x mass / RCS thrust) seconds of advance, and a new call replaces the old one. Line up at 20-30 m (offset right and up near 0), then close at 0.2-0.5 m/s.
A program can do the final approach: {"phases":[{"name":"turn","throttle":0,"attitude":"dock","until":"pointing_error < 2"},{"name":"close","attitude":"dock","until":"port_forward < 0.1"}],"triggers":[{"when":"pointing_error < 3","repeat":true,"do":["translate:clamp(0.05*port_forward,0.2,1)*(abs(port_right)+abs(port_up)<1?1:0)-rel_forward;clamp(0.08*port_right,-1,1)-rel_right;clamp(0.08*port_up,-1,1)-rel_up"]}]}
Capture is automatic within 0.7 m, 18 deg and 0.8 m/s. Hull contact above 4 m/s destroys both vessels.
AFTER DOCKING engines are off and both are one vessel: the heavier one keeps its id (never an asteroid) and the visitor's part ids gain the prefix "<its id>:" if they would clash. Targets are cleared.
CREW: crew {action:"transfer", name, to_part:"<part id>"} within one vessel, or to_vessel for EVA between vessels within 200 m and 2 m/s. crew {action:"roster"} lists everyone; get_parts shows seats.
UNDOCK: part_action {action:"undock", part:"<port>"}. Ids and names from before docking return.`,
  comms_power:
    () => `LINK RANGE is sqrt(powerA*powerB). Ground network power 2.5e11 covers all of Tellus. Built-in radio 5e3 (35,000 km); ant-s 5e5 (350,000 km); ant-m 5e9 (35 million km); ant-l 1e11 (158 million km); relay-s 2e9; relay-l 1e11. Bodies block line of sight. Relay antennas forward other vessels. predict_link (standard assist) lists contact windows for a vessel or landing site. Dishes marked deployable must be deployed (part_action antennas).
POWER: reaction wheels use about 0.04 ec/s per kN m in use. Solar output falls with distance squared and in shadow. An uncrewed vessel with no charge is dead until sunlight recharges it.`,
  science:
    () => `Science value = base x body multiplier x situation (landed 1.2, splashed 1, flying 0.7-0.9, space low 1, space high 1.3; high begins at 0.45 body radii, on Tellus 270 km) x unclaimed fraction. Landed on Tellus counts 30%. Body multipliers: ${SCIENCE}.
Experiments (carried by): ${Object.entries(EXPERIMENTS)
      .map(
        ([k, e]) =>
          `${k} (${
            Object.entries(PARTS)
              .filter(([, p]) => p.exp === k)
              .map(([id]) => id)
              .join('/') || 'crew'
          }) base ${e.base}, transmit ${e.tx * 100}%${e.single ? ', single use' : ''}, works ${e.where.join('/')}${e.air ? ' with atmosphere' : ''}`,
      )
      .join('; ')}.
Instruments run with science {action:'run'}. crew_report, eva_report and sample are made by crew with the crew tool. Transmit with science {action:'transmit'}; full value needs recovery on Tellus. Sending uses battery charge.
REPEATS: each experiment counts once per body and situation (landed, low space, high space). Landed results, and gravity maps and EVA reports from low space, count again over every terrain type (biome in the reply), so a polar orbit or a second landing elsewhere pays. Repeating the same one earns a shrinking share.`,
  hazards: () => `HAZARDS apply when realism is 'realistic' or 'expert', or when a mission forces some of them (get_briefing shows which).
FAILURES: engines may shut down or drop to 60% thrust during a burn; antennas, panels, wheels, instruments and parachutes may fail with time; tanks may leak (watch the propellant figures). An 'anomaly' event stops advance. check_design estimates reliability. Rehearsals and predict_landing leave failures out. Mitigate with redundancy, launch {quality:'high'} (+40% cost, about a third of the risk), part_action reset (one try, about 1 in 3, for electrical parts; in expert realism it always works when suspect is right, see diagnosis) or EVA repair.
WEATHER: winds change over hours, with a jet near 11 km that can exceed 60 m/s. get_environment forecasts 8 hours; waiting on the pad is free. Wind adds angle of attack and pushes parachutes sideways.
LOADS: slender vehicles break when dynamic pressure x angle of attack exceeds load_limit_kPa_deg (get_environment with vessel). Keep angle_of_attack small above 20 kPa. Above 9 g strain grows by (g-9)^2 per second: about 600 blacks out the crew for 90 s, 4000 kills. g_force is the load now. Several parachutes on a light capsule open hard: arm them one at a time.
ENGINES: limited ignitions (list_parts {parts:["eng-loft"]} shows them), a throttle floor (any lower non-zero setting becomes the floor), 1-2% thrust scatter. On low-gravity moons the floor may exceed weight: pulse the engine or use a small one. Hydrogen boils off 0.4% per day.
RADIO: commands to uncrewed vessels at least 1 light second away are queued and run on arrival; the reply says when, and command_received or command_failed follows. Upload programs ahead of time-critical events. Fast atmospheric entry blacks out the link.
SOLAR FLARES: announced a day ahead; they halve radio range and irradiate crew.`,
  diagnosis:
    () => `EXPERT REALISM hides failures. When something goes wrong an 'anomaly' event names the readings that differ from what was expected, never the cause. Several faults look alike, and an instrument can be wrong while the machine is healthy. Status, expressions, programs, autopilots and pictures all use the same instruments, so a false reading misleads all of them; compare readings that depend on each other. Estimates (max_thrust, twr, delta-v, stop_agl) take parts for healthy until a fault is confirmed.
CHANNELS of get_telemetry, now and for the recent past: ${Object.entries(CHANNELS)
      .map(([k, c]) => `${k}${c.of ? ':<part>' : ''} (${c.text})`)
      .join('; ')}.
FIRST SIGNS: thrust or chamber pressure below the throttle setting; tank gauges that do not match what was used; charge that falls although input covers load, or input and load that are not as planned; a vessel that turns slowly, uses power or monopropellant at rest, or points elsewhere than commanded; a weak or broken radio signal; a unit that gives no output. Engine faults show only while the engine runs.
POSSIBLE FAULTS, by the name to use as suspect: ${(Object.keys(CAUSES) as Cause[]).map((c) => `${c} (${kindOf(c).text})`).join('; ')}.
TESTS with run_test {test, part}, each costing time and charge per part and returning measurements beside normal ones, with up to 2% scatter: ${Object.entries(
      TESTS,
    )
      .map(([k, x]) => `${k}: ${x.desc} (${x.time} s, ${x.ec} ec)`)
      .join(
        '; ',
      )}; inspect: a crew member opens one part outside and names what is wrong (${INSPECTION} s, no charge). Without part, every suitable part is tested, at that many times the cost.
REPAIR: crew {action:'repair', name, to_part, suspect} takes ${REPAIR} s and one repair kit (repair_kits in get_status; ${KITS} per crewed part unless the mission says otherwise). part_action {action:'reset', part, suspect} is free and works from afar, once per part, but only for faults in electronics: ${(Object.keys(CAUSES) as Cause[]).filter((c) => kindOf(c).reset).join(', ')}. A wrong suspicion changes nothing and uses up the kit or the attempt. Not every fault is worth curing.
AUTOPILOTS keep flying on bad readings and may stop short, miss or run dry. Rehearsals start from the indicated state, treat undiagnosed parts as healthy and refuse tests and repairs.`,
  crew: () => `PROFESSIONS (crew roster): engineers always succeed at repairs, others about 40% and only once per part; a healthy scientist aboard adds 25% to science.
SUPPLIES (with life support): 2.5 kg per person per day of 21549 s. Capsules carry about 4-6 days. supplies-s holds 100 kg, supplies-m 900 kg; a powered recycler cuts use by 65%. A warning comes at one day left; people die after 2 days without; once fed, hunger passes twice as fast as it built up. No consumption while landed on Tellus.
RADIATION (with storms): dose 4 = ill (no EVA or science), 8 = dead. A strength-4 flare gives 16 per day in open space. Protection multiplies: near Tellus below 2500 km x0.08; shelter part x0.25; attitude anti_sun with 500 kg of propellant or supplies x0.5; in a body's shadow or an atmosphere zero. The space within 40000 km of Goliath gives 4 per day.
REPAIR: crew {action:'repair', name, to_part, to_vessel}; in expert realism also suspect, see get_guide diagnosis. Works on your own vessel or one within 60 m at under 1 m/s, not while flying in air.
TRANSFER: transfer_resource moves propellant, supplies or charge between parts of one vessel, docked vessels included.`,
  mining:
    () => `MINING: a drill (part drill) takes ore from the ground while landed: 0.35 kg/s x local richness, 5 ec/s. It must be switched on with part_action {action:"activate", part}; that also lowers it. Ore goes to an ore tank. A refinery (activate it too) turns up to 0.5 kg/s of ore into 90% methalox, 8 ec/s, wherever there is ore and free tank space. Running short of charge slows both.
SITE: get_body with latitude and longitude gives richness; a scanner in low orbit makes a survey that lists the richest places. Solar panels work at full strength in daylight without pointing; plan for night, or bring a generator.
PLAN: 1000 kg of propellant needs about 1110 kg of ore, 53 minutes of drilling per unit of richness of time. Compare power.use with power.generation in get_status while running. Wait with advance {until:"methalox > 1500"}.`,
  campaign: () =>
    `CAMPAIGN: funds = budget - spent + recovered + rewards - penalties - 100 per day. contracts list/accept/abandon; at most 6 active; most count only flights launched after acceptance. New offers every 4 days; reputation moves you to larger contracts. research unlocks parts with science (each point is spent once). One vessel may satisfy several contracts. Recovering capsules and stages near the pad returns most of their price. The game ends at the deadline; finish_mission reports funds, reputation and technologies as well as objectives.`,
  scoring: (u) =>
    u.mission.scenario
      ? `This is a generated scenario, scored on the single quantity named under scored_on in get_briefing: 0 for nothing, 60 for the result of a plain scripted solution (scores_60), 100 at scores_100. Between those two the scale is linear, or by ratio where scale says so: then every doubling earns the same. Each of your own crew lost costs 20; other people do not. Cost, time, calls and errors are not scored, but the budget and the deadline are hard limits. Recovered hardware (not propellant) refunds up to 98% near the launch site, and refunds can be spent again. The state at finish_mission or at the deadline counts. Directives may change the requirements during the mission.`
      : `score = 85 x (objective points earned / 100) + efficiency - penalties. Up to 85 points come from objectives, 10 from cost against par and 5 from time against par (par values are in get_briefing; both only when all objectives are done). Each crew member lost costs 20. adjustedScore multiplies by 1.0 manual, 0.9 standard, 0.75 full assist, and by 1.15 when fully realistic. Tool calls and errors are reported but not scored. Recovered hardware (not propellant) refunds up to 98% near the launch site.`,
};
