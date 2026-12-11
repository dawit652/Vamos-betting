import type { AgentPrincipal } from '@vamos/db';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../../deps';
import { sanitize } from './format';
import { ToolError, toolListing, toolsFor } from './tools';

/**
 * The Model Context Protocol over JSON-RPC 2.0 (Streamable HTTP, stateless, JSON answers only;
 * owner, 1 Dec 2026: "MCP is better"). Methods: initialize, ping, tools/list, tools/call; client
 * notifications are taken and answered with nothing. Every tool only reads, except the writing
 * tools of the opt-in scopes feed_write, trading_write, results_write and settings_write (tools.ts).
 */

export const MCP_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
export const MCP_LATEST_VERSION = MCP_PROTOCOL_VERSIONS[0];
export const MCP_SERVER_VERSION = '1.0.0';
/** An answer above this is refused: the model is asked to narrow the call instead. */
const MAX_RESULT_CHARS = 400_000;

export const RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

const INSTRUCTIONS = [
  "Nahubet's live data. Nothing here places bets or pays money: every tool reads, except the writing tools of keys with an opt-in scope: admin_feed_review_resolve and admin_feed_review_resolve_many decide feed review items (feed_write: names, teams, items that move no money; trading_write: price moves, kickoffs, odds approvals; results_write: results), admin_betting_open (trading_write) opens betting on matches waiting in Odds approval when every check passes, admin_kickoff_confirm (trading_write) confirms a kickoff our sources cannot confirm once you checked it, admin_team_ratings_set (trading_write) sets a team's ratings by hand, admin_switch_set (settings_write) flips a feed switch; admin_kickoff_evidence shows why a kickoff is unconfirmed. They act as the admin who made the key and write only with confirm: true (otherwise a dry run says what would happen). Before a decision that changes a price, a rating, a kickoff or a result, check reliable sources (API-Football, the competition's official site, major sports media) and name them in evidence.",
  'Money is Ethiopian birr (ETB) as decimal strings; odds are decimal.',
  'Times are UTC (ISO 8601); fields ending in Addis are Addis Ababa time (UTC+3), where each business day runs midnight to midnight.',
  "No player's personal data is returned. The odds boards are called mr-z1 and mr-p: admin_board_matches, admin_board_leagues and admin_board_results show what the scraper last read from each (its matches and prices, its leagues, its own matches' results), as fresh as that read.",
  "Call `about` for the date and time now and this key's scopes.",
].join(' ');

type RpcId = string | number;

export type RpcResponse =
  | { jsonrpc: '2.0'; id: RpcId | null; result: unknown }
  | { jsonrpc: '2.0'; id: RpcId | null; error: { code: number; message: string } };

export interface McpContext {
  deps: AppDeps;
  principal: AgentPrincipal;
  now: Date;
  log: FastifyBaseLogger;
}

const RpcMessage = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

const CallParams = z.object({
  name: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

const ok = (id: RpcId, result: unknown): RpcResponse => ({ jsonrpc: '2.0', id, result });
const fail = (id: RpcId | null, code: number, message: string): RpcResponse => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
});

/** The answer to a POST body: one response, a batch of them, or null (only notifications). */
export async function handleMcpBody(
  body: unknown,
  ctx: McpContext,
): Promise<RpcResponse | RpcResponse[] | null> {
  if (Array.isArray(body)) {
    if (body.length === 0) return fail(null, RPC_ERRORS.invalidRequest, 'Empty batch');
    const answers: RpcResponse[] = [];
    for (const message of body) {
      const answer = await handleMessage(message, ctx);
      if (answer !== null) answers.push(answer);
    }
    return answers.length === 0 ? null : answers;
  }
  return handleMessage(body, ctx);
}

async function handleMessage(message: unknown, ctx: McpContext): Promise<RpcResponse | null> {
  // A client's response to a server request (we send none) or anything without a method.
  if (isObject(message) && !('method' in message) && ('result' in message || 'error' in message)) {
    return null;
  }
  const parsed = RpcMessage.safeParse(message);
  if (!parsed.success) {
    const id = isObject(message) && isRpcId(message.id) ? message.id : null;
    return fail(id, RPC_ERRORS.invalidRequest, 'Invalid JSON-RPC request');
  }
  const { id, method, params } = parsed.data;
  // A notification (no id): taken, never answered.
  if (id === undefined) return null;

  switch (method) {
    case 'initialize': {
      const asked = typeof params?.protocolVersion === 'string' ? params.protocolVersion : null;
      const protocolVersion =
        asked !== null && (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked)
          ? asked
          : MCP_LATEST_VERSION;
      return ok(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: {
          name: 'nahubet',
          title: 'Nahubet live data',
          version: MCP_SERVER_VERSION,
        },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return ok(id, {});
    case 'tools/list':
      return ok(id, { tools: toolsFor(ctx.principal.scopes).map(toolListing) });
    case 'tools/call':
      return callTool(id, params, ctx);
    default:
      return fail(id, RPC_ERRORS.methodNotFound, `Method not found: ${method.slice(0, 60)}`);
  }
}

async function callTool(
  id: RpcId,
  params: Record<string, unknown> | undefined,
  ctx: McpContext,
): Promise<RpcResponse> {
  const call = CallParams.safeParse(params ?? {});
  if (!call.success) return fail(id, RPC_ERRORS.invalidParams, 'tools/call needs a tool name');
  // A tool outside the key's scopes is unknown to it.
  const tool = toolsFor(ctx.principal.scopes).find((t) => t.name === call.data.name);
  if (tool === undefined) {
    return fail(id, RPC_ERRORS.invalidParams, `Unknown tool: ${call.data.name.slice(0, 60)}`);
  }
  const args = tool.input.safeParse(call.data.arguments ?? {});
  const started = Date.now();
  const logged = { keyId: ctx.principal.keyId, tool: tool.name };
  if (!args.success) {
    ctx.log.info({ agent: { ...logged, outcome: 'invalid_arguments' } }, 'agent tool call');
    return ok(id, toolFailure(`Invalid arguments: ${issues(args.error)}`));
  }
  try {
    const data = sanitize(await tool.run(ctx, args.data));
    const text = JSON.stringify(data);
    if (text.length > MAX_RESULT_CHARS) {
      ctx.log.info({ agent: { ...logged, outcome: 'too_large' } }, 'agent tool call');
      return ok(id, toolFailure('The answer is too large: narrow the call (a limit or a filter).'));
    }
    ctx.log.info(
      { agent: { ...logged, outcome: 'ok', ms: Date.now() - started } },
      'agent tool call',
    );
    return ok(id, { content: [{ type: 'text', text }], structuredContent: data });
  } catch (error) {
    if (error instanceof ToolError) {
      ctx.log.info({ agent: { ...logged, outcome: 'refused' } }, 'agent tool call');
      return ok(id, toolFailure(error.message));
    }
    ctx.log.error({ err: error, agent: { ...logged, outcome: 'error' } }, 'agent tool failed');
    return ok(id, toolFailure('The tool failed on the server. Try again later.'));
  }
}

function toolFailure(message: string) {
  return { content: [{ type: 'text', text: message }], isError: true };
}

function issues(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.join('.') || '(arguments)'}: ${issue.message}`)
    .join('; ');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRpcId(value: unknown): value is RpcId {
  return typeof value === 'string' || typeof value === 'number';
}
