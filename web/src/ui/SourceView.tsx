import { useEffect, useRef } from 'react';
import type { Actor, Doc, Order, Source } from '../../../core/types.ts';
import { useDesk } from '../client.ts';
import { money } from '../../../core/text.ts';
import { to } from '../router.ts';
import { Dialog, Notice, Waiting, when } from './bits.tsx';

/** Lines of a policy with their numbers. Headings are part of the count, as in the file. */
export function PolicyText({ body, lit, changed }: { body: string; lit?: number | undefined; changed?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector('.lit')?.scrollIntoView({ block: 'center' });
  }, [lit, body]);
  return (
    <div className="policy-text" ref={ref}>
      {body.split('\n').map((l, i) =>
        !l.trim() ? null : l.startsWith('#') ? (
          <h3 key={i}>{l.replace(/^#+\s*/, '')}</h3>
        ) : (
          <p key={i} className={i + 1 === lit ? `lit${changed ? ' changed' : ''}` : undefined}>
            <span className="line-n" aria-hidden="true">{i + 1}</span>
            <span>{i + 1 === lit ? <mark>{l}</mark> : l}</span>
          </p>
        ),
      )}
    </div>
  );
}

export function OrderSlip({ order }: { order: Order }) {
  return (
    <div className="order">
      <p className="order-head">
        <strong>{order.id}</strong> <span>{{ packing: 'Being packed', dispatched: 'Dispatched', delivered: 'Delivered', cancelled: 'Cancelled' }[order.status]}{order.deliveredAt ? ` ${when(order.deliveredAt)}` : order.expectedAt ? `, due ${when(order.expectedAt)}` : ''}</span>
      </p>
      <ul>
        {order.items.map((i) => (
          <li key={i.sku}>
            <span>{i.qty > 1 ? `${i.qty} × ` : ''}{i.name}</span>
            <span className="num">{money(i.pricePence * i.qty)}</span>
          </li>
        ))}
        <li>
          <span>Delivery</span>
          <span className="num">{order.shippingPence ? money(order.shippingPence) : 'Free'}</span>
        </li>
        {order.refundedPence > 0 && (
          <li className="refunded">
            <span>Refunded</span>
            <span className="num">−{money(order.refundedPence)}</span>
          </li>
        )}
      </ul>
      <p className="order-to">{order.address}, {order.country}</p>
    </div>
  );
}

export function SourceView({ source, orders, actor, onClose }: { source: Source | null; orders: Order[]; actor: Actor; onClose: () => void }) {
  const { data } = useDesk<{ docs: Doc[] }>(source?.kind === 'policy' ? '/policies' : null, (e) => e.type === 'docs');
  const order = source?.kind === 'record' ? orders.find((o) => o.id === source.orderId) : undefined;
  const doc = source?.kind === 'policy' ? data?.docs.find((d) => d.id === source.docId) : undefined;
  const at = source?.kind === 'policy' && doc ? doc.body.split('\n').findIndex((l) => l.trim() === source.quote) + 1 : 0;
  return (
    <Dialog open={!!source} onClose={onClose} title={source?.kind === 'policy' ? source.docTitle : `Order ${source?.kind === 'record' ? source.orderId : ''}`} side>
      {source?.kind === 'record' && order && (
        <>
          <p className="hint">This sentence comes from the order record: “{source.quote}”</p>
          <OrderSlip order={order} />
        </>
      )}
      {source?.kind === 'policy' && !doc && <Waiting what="the policy" />}
      {source?.kind === 'policy' && doc && (
        <>
          {at === 0 && <Notice kind="warn">This line has changed since the reply was written. It said: “{source.quote}”</Notice>}
          <PolicyText body={doc.body} lit={at || source.line} changed={at === 0} />
          <p className="hint">
            Version {doc.version}, saved by {doc.updatedBy}. <a {...to(`/policies/${doc.id}`)}>{actor.kind === 'lead' ? 'Edit this policy' : 'Open in policies'}</a>
          </p>
        </>
      )}
    </Dialog>
  );
}
