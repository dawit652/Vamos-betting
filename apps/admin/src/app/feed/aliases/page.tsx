'use client';

import type {
  AliasView,
  CreateAliasResponse,
  MergeTeamsResponse,
  RemoveAliasResponse,
  TeamSearchResponse,
  TeamSearchRowView,
} from '@vamos/contracts';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { usePaged } from '@/components/hooks';
import { useSession } from '@/components/session';
import { Badge, Field, LoadMore, Loading, Notice, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { validateAliasForm } from '@/lib/feed';
import { mergePreview, mergeRefusalText, pairProblem } from '@/lib/feed-merge';
import { formatDateTime } from '@/lib/format';

/** Find teams by name and choose one; `disableBoard` greys out board teams (kept only over one). */
function TeamPicker({
  legend,
  disableBoard,
  picked,
  onPick,
}: {
  legend: string;
  disableBoard: boolean;
  picked: TeamSearchRowView | null;
  onPick: (team: TeamSearchRowView | null) => void;
}) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<TeamSearchRowView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function find() {
    if (q.trim() === '') return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<TeamSearchResponse>('/admin/feed/teams', {
        query: { q: q.trim(), limit: 10 },
      });
      setRows(r.teams);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset>
      <legend>{legend}</legend>
      <div className="row">
        <Field label="Team name">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void find();
              }
            }}
          />
        </Field>
        <button type="button" disabled={busy} onClick={() => void find()}>
          Find
        </button>
      </div>
      {error !== null && <Notice>{error}</Notice>}
      {picked !== null && (
        <p className="small">
          Chosen: <strong>{picked.name}</strong>
        </p>
      )}
      {rows !== null && rows.length === 0 && <p className="muted small">No teams found.</p>}
      {rows?.map((t) => {
        const disabled = disableBoard && t.board;
        return (
          <label key={t.id} className="row">
            <input
              type="radio"
              name={legend}
              checked={picked?.id === t.id}
              disabled={disabled}
              onChange={() => onPick(t)}
            />
            <span>
              {t.name}
              {t.shortName !== t.name ? ` (${t.shortName})` : ''}
              {t.countryCode !== null ? `, ${t.countryCode}` : ''}{' '}
              {t.board && <Badge value="board team" tone="warn" />}{' '}
              <span className="muted small">
                {t.openEvents} open / {t.events} events, {t.aliases} aliases
                {t.matchedAlias !== null ? `, matched alias: ${t.matchedAlias}` : ''}
                {disabled ? ' (a board team is kept only over another board team)' : ''}
              </span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

function MergeTeamsPanel() {
  const [keep, setKeep] = useState<TeamSearchRowView | null>(null);
  const [drop, setDrop] = useState<TeamSearchRowView | null>(null);
  // The pair the preview was made for: the merge needs the same pair.
  const [previewed, setPreviewed] = useState<{
    key: string;
    result: MergeTeamsResponse;
  } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const pairKey = keep !== null && drop !== null ? `${keep.id}:${drop.id}` : '';
  const ready = previewed !== null && previewed.key === pairKey;

  function pick(side: 'keep' | 'drop', team: TeamSearchRowView | null) {
    (side === 'keep' ? setKeep : setDrop)(team);
    setPreviewed(null);
    setConfirming(false);
    setError(null);
    setDone(false);
  }

  async function run(dryRun: boolean) {
    const problem = pairProblem(keep?.id ?? '', drop?.id ?? '');
    if (problem !== null || keep === null || drop === null) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      const result = await api<MergeTeamsResponse>('/admin/feed/teams/merge', {
        method: 'POST',
        body: { keepTeamId: keep.id, dropTeamId: drop.id, dryRun },
      });
      if (dryRun) {
        setPreviewed({ key: pairKey, result });
      } else {
        setDone(true);
        setKeep(null);
        setDrop(null);
        setPreviewed(null);
      }
      setConfirming(false);
    } catch (e) {
      setError(mergeRefusalText(e) ?? describeError(e));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  const preview = ready ? mergePreview(previewed.result) : null;
  return (
    <section className="panel">
      <h2>Merge duplicate teams</h2>
      <p className="muted small">
        Moves the duplicate&apos;s matches, source listings, names and ratings to the team that
        stays. Preview first: nothing changes until you merge.
      </p>
      <TeamPicker
        legend="Team that stays"
        disableBoard={drop !== null && !drop.board}
        picked={keep}
        onPick={(t) => pick('keep', t)}
      />
      <TeamPicker
        legend="Duplicate (merged into it)"
        disableBoard={false}
        picked={drop}
        onPick={(t) => pick('drop', t)}
      />
      <div className="row">
        <button
          type="button"
          disabled={busy || keep === null || drop === null}
          onClick={() => void run(true)}
        >
          Preview
        </button>
        {confirming ? (
          <>
            <strong>
              Merge {drop?.name} into {keep?.name}?
            </strong>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() => void run(false)}
            >
              Confirm merge
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={busy || !ready}
            onClick={() => setConfirming(true)}
          >
            Merge
          </button>
        )}
      </div>
      {error !== null && <Notice>{error}</Notice>}
      {done && <Notice kind="ok">Merged.</Notice>}
      {preview !== null && (
        <>
          <ul>
            {preview.lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          {preview.warnings.map((w) => (
            <Notice key={w} kind="info">
              {w}
            </Notice>
          ))}
        </>
      )}
    </section>
  );
}

export default function AliasesPage() {
  const { can } = useSession();
  const [kind, setKind] = useState('');
  const [q, setQ] = useState('');
  const [applied, setApplied] = useState('');
  const list = usePaged<AliasView>('/admin/feed/aliases', { kind, q: applied });

  const [newKind, setNewKind] = useState<'team' | 'competition'>('team');
  const [raw, setRaw] = useState('');
  const [targetId, setTargetId] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The alias waiting for a second click, and the one being removed.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  async function remove(alias: AliasView) {
    setMessage(null);
    setError(null);
    setRemoving(alias.id);
    try {
      await api<RemoveAliasResponse>(`/admin/feed/aliases/${encodeURIComponent(alias.id)}`, {
        method: 'DELETE',
      });
      setMessage(`Alias "${alias.normalized}" removed.`);
      list.reload();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setRemoving(null);
      setConfirming(null);
    }
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    const problem = validateAliasForm({ raw, targetId });
    if (problem !== null) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api<CreateAliasResponse>('/admin/feed/aliases', {
        method: 'POST',
        body: {
          kind: newKind,
          raw: raw.trim(),
          targetId: targetId.trim(),
          ...(sourceId.trim() === '' ? {} : { sourceId: sourceId.trim() }),
        },
      });
      setMessage(result.created ? 'Alias created.' : 'That alias already existed.');
      setRaw('');
      list.reload();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Aliases">
        <Link href="/feed">Back to feed</Link>
      </PageHeader>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied(q.trim());
        }}
      >
        <Field label="Kind">
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Any</option>
            <option value="team">Team</option>
            <option value="competition">Competition</option>
          </select>
        </Field>
        <Field label="Name contains">
          <input value={q} onChange={(e) => setQ(e.target.value)} />
        </Field>
        <button type="submit" className="primary">
          Filter
        </button>
      </form>
      {can('trading.status') && error !== null && <Notice>{error}</Notice>}
      {can('trading.status') && message !== null && <Notice kind="ok">{message}</Notice>}
      <Loading loading={list.loading && list.items.length === 0} error={list.error} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Kind</th>
              <th>Maps to</th>
              <th>Source</th>
              <th>Created</th>
              {can('trading.status') && <th />}
            </tr>
          </thead>
          <tbody>
            {list.items.map((a) => (
              <tr key={a.id}>
                <td>{a.normalized}</td>
                <td>{a.kind}</td>
                <td>{a.targetName}</td>
                <td>{a.sourceId ?? 'all'}</td>
                <td>
                  {formatDateTime(a.createdAt)} by {a.createdBy}
                </td>
                {can('trading.status') && (
                  <td>
                    {confirming === a.id ? (
                      <span className="row">
                        <button
                          type="button"
                          className="danger"
                          disabled={removing !== null}
                          onClick={() => void remove(a)}
                        >
                          Confirm remove
                        </button>
                        <button
                          type="button"
                          disabled={removing !== null}
                          onClick={() => setConfirming(null)}
                        >
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={removing !== null}
                        onClick={() => setConfirming(a.id)}
                      >
                        Remove
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!list.loading && list.items.length === 0 && list.error === null && (
        <p className="muted">No aliases.</p>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onMore={list.loadMore} />

      {can('trading.status') && (
        <section className="panel">
          <h2>Add an alias</h2>
          <form className="row" onSubmit={create}>
            <Field label="Kind">
              <select
                value={newKind}
                onChange={(e) => setNewKind(e.target.value as 'team' | 'competition')}
              >
                <option value="team">Team</option>
                <option value="competition">Competition</option>
              </select>
            </Field>
            <Field label="Raw name">
              <input value={raw} maxLength={120} onChange={(e) => setRaw(e.target.value)} />
            </Field>
            <Field label="Target id">
              <input value={targetId} onChange={(e) => setTargetId(e.target.value)} />
            </Field>
            <Field label="Source id (optional)">
              <input value={sourceId} onChange={(e) => setSourceId(e.target.value)} />
            </Field>
            <button type="submit" className="primary" disabled={busy}>
              Add
            </button>
          </form>
        </section>
      )}
      {can('trading.status') && <MergeTeamsPanel />}
    </>
  );
}
