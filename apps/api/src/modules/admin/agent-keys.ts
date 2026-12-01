import {
  AgentKeyListResponse,
  AgentKeyResponse,
  CreateAgentKeyRequest,
  CreateAgentKeyResponse,
} from '@vamos/contracts';
import { createAgentKey, listAgentKeys, revokeAgentKey } from '@vamos/db';
import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../../deps';
import { parseInput } from '../../lib/errors';
import { staffActor } from '../../plugins/staff-session';
import { AGENT_MCP_PATH } from '../agent/routes';
import { inTx, parseUuid, wire } from './common';

/**
 * Back office → AI agent access (owner, 1 Dec 2026): the keys MCP clients read live data with
 * (POST /agent/mcp, read only). staff.manage, which only an admin holds: a key is a login for a
 * program. Made, listed and revoked here, each change audited; a key is shown once at creation.
 */
export default async function adminAgentKeyRoutes(app: FastifyInstance): Promise<void> {
  const { deps } = app;
  const mcpUrl = mcpUrlOf(deps);

  app.get('/admin/agent-keys', { config: { staff: 'staff.manage' } }, async () => {
    const items = await listAgentKeys(deps.db, deps.clock());
    return wire(AgentKeyListResponse, { items, mcpUrl });
  });

  app.post('/admin/agent-keys', { config: { staff: 'staff.manage' } }, async (request, reply) => {
    const input = parseInput(CreateAgentKeyRequest, request.body);
    const actor = staffActor(request);
    const { key, agentKey } = await inTx(deps, (tx) =>
      createAgentKey(tx, {
        name: input.name,
        scopes: input.scopes,
        days: input.days,
        adminId: actor.adminId,
        now: deps.clock(),
        ip: actor.ip ?? null,
      }),
    );
    // Never cached anywhere on the way back: the only time the key is shown.
    void reply.code(201).header('cache-control', 'no-store');
    return wire(CreateAgentKeyResponse, { key, agentKey, mcpUrl });
  });

  app.post<{ Params: { id: string } }>(
    '/admin/agent-keys/:id/revoke',
    { config: { staff: 'staff.manage' } },
    async (request) => {
      const id = parseUuid(request.params.id, 'Agent key');
      const actor = staffActor(request);
      const agentKey = await inTx(deps, (tx) =>
        revokeAgentKey(tx, { id, adminId: actor.adminId, now: deps.clock(), ip: actor.ip ?? null }),
      );
      return wire(AgentKeyResponse, { agentKey });
    },
  );
}

function mcpUrlOf(deps: AppDeps): string {
  return `${deps.config.api.publicUrl.replace(/\/+$/, '')}${AGENT_MCP_PATH}`;
}
