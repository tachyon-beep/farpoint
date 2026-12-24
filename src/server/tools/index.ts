import { missionTools } from './mission.ts';
import { designTools } from './design.ts';
import { telemetryTools } from './telemetry.ts';
import { flightTools } from './flight.ts';
import { planningTools } from './planning.ts';
import { operationsTools } from './operations.ts';
import { agencyTools } from './agency.ts';
import { teamTools } from './team.ts';
import type { Tool } from './shared.ts';

export { ToolError, checkCommand, delayTo, status, type Tool } from './shared.ts';

/** Every tool offered to callers. */
export const TOOLS: Record<string, Tool> = {
  __proto__: null as never,
  ...missionTools,
  ...designTools,
  ...telemetryTools,
  ...flightTools,
  ...planningTools,
  ...operationsTools,
  ...agencyTools,
  ...teamTools,
};
