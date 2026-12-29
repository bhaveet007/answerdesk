import { useState } from 'react';
import type { AuditEntry } from '../../../core/types.ts';
import { useDesk } from '../client.ts';
import { to } from '../router.ts';
import { Empty, Notice, Waiting, when } from '../ui/bits.tsx';

const WHO = { all: 'Everyone', agent: 'The agent', people: 'People', mcp: 'MCP clients' } as const;

export function Record() {
  const { data, error } = useDesk<{ entries: AuditEntry[]; intact: boolean; brokenAt: number | null }>('/audit');
  const [who, setWho] = useState<keyof typeof WHO>('all');
  if (error && !data) return <Notice kind="bad">{error.message}</Notice>;
  if (!data) return <Waiting what="the record" />;
  const list = data.entries.filter((e) => who === 'all' || (who === 'people' ? e.actorKind !== 'agent' && e.actorKind !== 'mcp' : e.actorKind === who));
  return (
    <div className="record">
      <header className="page-head"><h1>Record</h1></header>
      <p className="lede">Everything the agent and the desk did, newest first. Each entry carries a fingerprint of the one before it, so a later change to any of them would show.</p>
      <Notice kind={data.intact ? 'good' : 'bad'}>{data.intact ? `All ${data.entries.length} entries checked just now. None has been altered.` : `Entry ${data.brokenAt} does not match its fingerprint.`}</Notice>
      <div className="row" role="group" aria-label="Show">
        {(Object.keys(WHO) as (keyof typeof WHO)[]).map((k) => <button key={k} type="button" aria-pressed={who === k} onClick={() => setWho(k)}>{WHO[k]}</button>)}
      </div>
      {list.length === 0 ? <Empty title="Nothing here yet">{who === 'mcp' && <p>MCP clients connect to the server version. See the README.</p>}</Empty> : (
        <ol className="entries">
          {list.map((e) => (
            <li key={e.seq}>
              <time dateTime={new Date(e.at).toISOString()}>{when(e.at)}</time>
              <div>
                <p><strong>{e.what}</strong> {e.subject.startsWith('L-') ? <a {...to(`/letters/${e.subject}`)}>{e.subject}</a> : e.subject}</p>
                <p>{e.detail}</p>
              </div>
              <p className="entry-who">{e.actor}<code title={`SHA-256 ${e.hash}`}>{e.hash.slice(0, 8)}</code></p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
