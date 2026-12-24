import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Client, Session } from './session.ts';
import { TOOLS } from './tools/index.ts';

const INSTRUCTIONS = `Farpoint is a space-flight simulator. You design, launch and fly space missions through these tools. Time advances only when advance is called, so think as long as you like.
Start with get_briefing, then get_guide (overview, design, programs, navigation). If no mission is running use list_missions and start_mission. Finish with finish_mission.`;

export const toolList = Object.entries(TOOLS).map(([name, t]) => {
  const { $schema, ...inputSchema } = z.toJSONSchema(t.input) as Record<string, unknown>;
  void $schema;
  const notes = [t.assist && `Needs assist level ${t.assist}${t.assist === 'full' ? '' : ' or higher'}.`].filter(Boolean).join(' ');
  return {
    name,
    description: notes ? `${t.desc} ${notes}` : t.desc,
    inputSchema: inputSchema as { type: 'object' },
    annotations: { readOnlyHint: !!t.reads, destructiveHint: name === 'start_mission', openWorldHint: false },
  };
});

/** An MCP endpoint for one client of the shared session. */
export function mcpFor(session: Session, client: Client): Server {
  const role =
    client.role === 'director'
      ? ''
      : `\nYou are ${client.name}, role ${client.role}, in a team sharing one mission. Coordinate with post_message and read_messages.`;
  const server = new Server({ name: 'farpoint', version: '1.0.0' }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS + role });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: toolList }));
  server.setRequestHandler(CallToolRequestSchema, (req) => {
    const r = session.call(req.params.name, req.params.arguments, client);
    return {
      content: [
        { type: 'text', text: r.text },
        ...(r.image ? [{ type: 'image' as const, data: r.image.toString('base64'), mimeType: 'image/png' }] : []),
      ],
      isError: !r.ok,
    };
  });
  return server;
}

export async function serveStdio(session: Session, name = 'llm'): Promise<void> {
  const client = session.join(name, 'director');
  await mcpFor(session, client).connect(new StdioServerTransport());
}
