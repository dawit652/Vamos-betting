'use client';

import type { AgentKeyListResponse, AgentKeyScope, CreateAgentKeyResponse } from '@vamos/contracts';
import { useState, type FormEvent } from 'react';
import { useFetch } from '@/components/hooks';
import { ActionButton, Badge, Field, Loading, Notice, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';

/**
 * Back office → AI agent access (owner, 1 Dec 2026): keys for AI agents such as Claude Code to read
 * live data through MCP. Three opt-in scopes write, each only with Back office and as the admin
 * who made the key: `feed_write` (owner, 2 Dec 2026: review decisions that move no money),
 * `trading_write` (3 and 4 Dec: open betting, approve price moves, take kickoffs), `results_write`
 * (4 Dec: apply results) and `settings_write` (3 Dec: the feed switches). Each key sees only its scopes and always expires; it is shown once,
 * then only its first characters. An admin page (staff.manage).
 */

const SCOPES: ReadonlyArray<{ id: AgentKeyScope; label: string; detail: string }> = [
  { id: 'site', label: 'Site', detail: 'nahubet.com: matches, odds, results' },
  { id: 'shop', label: 'Shops', detail: 'agents, shops, top-up balances, sales dashboards' },
  {
    id: 'admin',
    label: 'Back office',
    detail:
      'reports, dashboard, service health, feed and its review queue, liabilities, money waiting',
  },
  {
    id: 'feed_write',
    label: 'Feed review: decide (writes)',
    detail:
      'dismiss items that move no money, map names, add teams, as you, with your role; never results, prices, kickoffs or money; needs Back office',
  },
  {
    id: 'trading_write',
    label: 'Odds approval and kickoffs (writes)',
    detail:
      "opens betting on a waiting match only when its prices are within 3% of the bookmakers and its kickoff is confirmed; approves held price moves; takes a source's new kickoff; as you, with your role; never settles or moves money; needs Back office",
  },
  {
    id: 'results_write',
    label: 'Results (writes)',
    detail:
      'applies the score a result item carries (the scraper checks it again before settling) and dismisses result items, naming the sources it checked; as you, with your role; settling moves money; needs Back office',
  },
  {
    id: 'settings_write',
    label: 'Feed switches (writes)',
    detail:
      "a competition's enabled and auto open, a source on or off, API-Football prices on or off, the mr-z and mr-p switches (prices and own matches), as you, with your role; never money, payment, limit, tax or bonus settings or results; needs Back office",
  },
];

const WRITE_SCOPES: readonly AgentKeyScope[] = [
  'feed_write',
  'trading_write',
  'results_write',
  'settings_write',
];

const TONE = { active: 'good', expired: 'muted', revoked: 'bad' } as const;

export default function AgentKeysPage() {
  const list = useFetch<AgentKeyListResponse>('/admin/agent-keys');
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<AgentKeyScope[]>(['site']);
  const [days, setDays] = useState('90');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<CreateAgentKeyResponse | null>(null);
  const [copied, setCopied] = useState(false);

  const toggle = (scope: AgentKeyScope) =>
    setScopes((current) =>
      current.includes(scope) ? current.filter((s) => s !== scope) : [...current, scope],
    );

  const create = async (event: FormEvent) => {
    event.preventDefault();
    // Say what is missing instead of greying the button out (owner, 1 Dec 2026).
    if (name.trim() === '') {
      setError('Type a name first: who or what will use this key (e.g. Claude Code laptop).');
      return;
    }
    if (scopes.length === 0) {
      setError('Tick at least one thing the key may read.');
      return;
    }
    const writing = SCOPES.find((s) => WRITE_SCOPES.includes(s.id) && scopes.includes(s.id));
    if (writing !== undefined && !scopes.includes('admin')) {
      setError(`"${writing.label}" needs "Back office" too, to read what it changes.`);
      return;
    }
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const response = await api<CreateAgentKeyResponse>('/admin/agent-keys', {
        method: 'POST',
        body: { name, scopes, days: Number(days) },
      });
      setMade(response);
      setName('');
      list.reload();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const command =
    made === null
      ? ''
      : `claude mcp add --transport http nahubet ${made.mcpUrl} --header "Authorization: Bearer ${made.key}"`;

  return (
    <>
      <PageHeader title="AI agent access" />
      <p className="muted">
        A key lets an AI agent, such as Claude Code, read live data through MCP. It never places
        bets, moves money or changes settings, and never sees a player&apos;s personal data. Each
        key reads only its scopes and stops when it expires or is revoked. Only &quot;Feed review:
        decide&quot; writes: it lets the agent dismiss feed review items that move no money, map
        names and add teams, in your name and audited; leave it off unless you want that.
      </p>

      <form className="card" onSubmit={(e) => void create(e)} data-testid="agent-key-form">
        <h2>Make a key</h2>
        <Field label="Name (who uses it)">
          <input
            value={name}
            maxLength={60}
            placeholder="Claude Code, owner's laptop"
            onChange={(e) => setName(e.target.value)}
            data-testid="agent-key-name"
          />
        </Field>
        <fieldset>
          <legend>What it may read</legend>
          {SCOPES.map((scope) => (
            <label key={scope.id} className="check">
              <input
                type="checkbox"
                checked={scopes.includes(scope.id)}
                onChange={() => toggle(scope.id)}
                data-testid={`agent-key-scope-${scope.id}`}
              />{' '}
              <strong>{scope.label}</strong> <span className="muted">({scope.detail})</span>
            </label>
          ))}
        </fieldset>
        <Field label="Expires after (days, 1 to 365)">
          <input
            type="number"
            min={1}
            max={365}
            value={days}
            onChange={(e) => setDays(e.target.value)}
            data-testid="agent-key-days"
          />
        </Field>
        <button
          type="submit"
          className="primary"
          disabled={busy}
          aria-busy={busy}
          data-testid="agent-key-create"
        >
          Make key
        </button>
        {error === null ? null : <Notice>{error}</Notice>}
      </form>

      {made === null ? null : (
        <div className="card" data-testid="agent-key-made">
          <Notice kind="info">
            Copy this key now: it is shown only this once. Keep it like a password; revoke it below
            if it leaks.
          </Notice>
          <Field label={`Key for ${made.agentKey.name}`}>
            <input
              readOnly
              value={made.key}
              onFocus={(e) => e.target.select()}
              className="agent-key-value"
              data-testid="agent-key-value"
            />
          </Field>
          <div className="actions">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(made.key)
                  .then(() => setCopied(true))
                  .catch(() => undefined);
              }}
            >
              {copied ? 'Copied' : 'Copy key'}
            </button>
            <button type="button" onClick={() => setMade(null)} data-testid="agent-key-done">
              Done, hide it
            </button>
          </div>
          <p className="small">
            <strong>Claude Code</strong> (on a computer with Claude Code installed), one line:
          </p>
          <pre className="small agent-key-command" data-testid="agent-key-command">
            {command}
          </pre>
          <p className="muted small agent-key-note">
            MCP address: <code>{made.mcpUrl}</code>. Any MCP client that sends the header
            <code> Authorization: Bearer &lt;key&gt;</code> works the same way.
          </p>
        </div>
      )}

      <h2>Keys</h2>
      <Loading loading={list.loading && list.data === null} error={list.error} />
      {list.data === null ? null : list.data.items.length === 0 ? (
        <p className="muted">No keys yet.</p>
      ) : (
        <div className="table-wrap">
          <table data-testid="agent-keys">
            <thead>
              <tr>
                <th>Name</th>
                <th>Reads</th>
                <th>Key</th>
                <th>Made</th>
                <th>Expires</th>
                <th>Last used</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((key) => (
                <tr key={key.id}>
                  <td>{key.name}</td>
                  <td>
                    {key.scopes
                      .map((id) => SCOPES.find((scope) => scope.id === id)?.label ?? id)
                      .join(', ')}
                  </td>
                  <td>
                    <code>{key.hint}</code>
                  </td>
                  <td>
                    {formatDateTime(key.createdAt)}
                    <div className="muted small">{key.createdBy}</div>
                  </td>
                  <td>{formatDateTime(key.expiresAt)}</td>
                  <td>{key.lastUsedAt === null ? 'Never' : formatDateTime(key.lastUsedAt)}</td>
                  <td>
                    <Badge value={key.status} tone={TONE[key.status]} />
                  </td>
                  <td>
                    {key.status === 'active' ? (
                      <ActionButton
                        label="Revoke"
                        onAction={async () => {
                          if (!window.confirm(`Revoke "${key.name}"? It stops working at once.`)) {
                            return;
                          }
                          await api(`/admin/agent-keys/${key.id}/revoke`, { method: 'POST' });
                          list.reload();
                        }}
                      />
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
