import { kickoffEvidenceOptions } from '@vamos/scraper';
import { describe, expect, it } from 'vitest';
import { loaderOptions } from '../src/pipeline/kickoff-safety';

/**
 * The agent MCP's opening (apps/api/src/modules/agent/open-guards.ts) reads the kickoff evidence
 * with kickoffEvidenceOptions; the automatic opening (F7b) and K1 with loaderOptions. They must be
 * the same read, or the agent and F7b would judge one kickoff differently.
 */
describe('kickoff evidence options', () => {
  it('are the same for the scraper and the agent MCP', () => {
    const now = new Date('2026-12-04T10:00:00Z');
    expect(kickoffEvidenceOptions(now)).toEqual(loaderOptions(now));
  });
});
