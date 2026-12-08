import { createHash } from 'node:crypto';
import { authenticateAgentKey } from '@vamos/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { badRequest, forbidden, unauthorized } from '../../lib/errors';
import { handleMcpBody, MCP_PROTOCOL_VERSIONS } from './mcp';

/**
 * The agent MCP endpoint (owner, 1 Dec 2026): POST /agent/mcp, the Model Context Protocol's
 * Streamable HTTP transport without sessions or streams (every answer is one JSON body). A caller
 * shows an AI agent key made in Back office → AI agent access: `Authorization: Bearer nhb_agent_…`.
 * Browsers are refused (any Origin header): the endpoint is for programs only. Every tool only
 * reads, except the writing tools of the opt-in scopes feed_write, trading_write, results_write
 * and settings_write (tools.ts: dry run unless confirmed, audited, 300 writes an hour). GET and DELETE
 * answer 405, as the transport allows for a server with no event stream.
 */
export const AGENT_MCP_PATH = '/agent/mcp';
/** Calls per minute per key. */
export const AGENT_RATE_LIMIT = 120;

const sha256Hex = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

function bearer(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1] ?? null;
}

function refuseBrowsers(request: FastifyRequest): void {
  if (request.headers.origin !== undefined) {
    throw forbidden('origin_refused', 'The agent endpoint is not for browsers.');
  }
}

function checkProtocolVersion(request: FastifyRequest): void {
  const version = request.headers['mcp-protocol-version'];
  if (version === undefined) return;
  if (
    typeof version !== 'string' ||
    !(MCP_PROTOCOL_VERSIONS as readonly string[]).includes(version)
  ) {
    throw badRequest('unsupported_protocol_version', 'This MCP protocol version is not supported.');
  }
}

function notAllowed(_request: FastifyRequest, reply: FastifyReply) {
  return reply
    .code(405)
    .header('allow', 'POST')
    .send({ error: { code: 'method_not_allowed', message: 'Use POST for MCP messages.' } });
}

export default async function agentRoutes(app: FastifyInstance): Promise<void> {
  const { deps } = app;
  const rateLimit = {
    max: AGENT_RATE_LIMIT,
    timeWindow: 60_000,
    // By key (its hash; the key itself is never kept), else by address.
    keyGenerator: (request: FastifyRequest) =>
      `agent:${sha256Hex(bearer(request) ?? `ip:${request.ip}`)}`,
  };

  app.post(AGENT_MCP_PATH, { config: { rateLimit } }, async (request, reply) => {
    refuseBrowsers(request);
    checkProtocolVersion(request);
    const now = deps.clock();
    const key = bearer(request);
    const principal = key === null ? null : await authenticateAgentKey(deps.db, key, now);
    if (principal === null) {
      void reply.header('www-authenticate', 'Bearer realm="nahubet-agent"');
      throw unauthorized('A live AI agent key is required (Back office → AI agent access).');
    }
    const answer = await handleMcpBody(request.body, {
      deps,
      principal,
      now,
      log: request.log,
    });
    if (answer === null) return reply.code(202).send();
    return reply.code(200).type('application/json').send(answer);
  });

  app.get(AGENT_MCP_PATH, notAllowed);
  app.delete(AGENT_MCP_PATH, notAllowed);
}
