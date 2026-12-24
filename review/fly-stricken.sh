#!/bin/sh
# The reviewer's own flight of stricken level 5 seed 5402 (expert realism, standard assist): eleven calls, one test, one repair.
# Start first:  node src/cli.ts serve --port 8990 --mission stricken --level 5 --seed 5402 --realism expert --assist standard --lock
c() { echo ">> $1 $2"; node src/cli.ts call "$1" "$2" --port 8990 | cut -c1-${3:-600}; echo; }
c get_briefing '{}' 300
c run_test '{"vessel":"heron","test":"flow_check","part":"eng"}'
c crew '{"vessel":"heron","action":"repair","name":"Bex","to_part":"eng","suspect":"feed_leak"}'
c plan_maneuver '{"vessel":"heron","kind":"set_periapsis","at":"now","value":28000}' 300
c execute_node '{"vessel":"heron"}'
c advance '{"seconds":200}' 400
c stage '{"vessel":"heron"}'
c set_controls '{"vessel":"heron","attitude":"surface_retrograde"}'
c part_action '{"vessel":"heron","action":"chutes"}'
c advance '{"seconds":9000,"until":"landed == 1","stop_on":"none"}' 900
c recover_vessel '{"vessel":"heron"}'
c finish_mission '{}' 700
