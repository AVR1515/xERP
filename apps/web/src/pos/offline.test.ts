import { describe, expect, it } from 'vitest';
import { applySync, changeFor, enqueue, readQueue, totals, type QueuedSale, type Store } from './offline';

const mem = (): Store => { const m = new Map<string, string>(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) }; };
const sale = (id: string): QueuedSale => ({ clientId: id, registerId: 'r', soldAt: '2026-01-01T00:00:00Z', expectedTotal: '11.00', lines: [{ productId: 'p', qty: '1', unitPrice: '10' }], payments: [{ method: 'cash', amount: '11.00' }] });

describe('terminal totals match the server rules', () => {
  it('rounds lines half-even and taxes the subtotal', () => {
    const t = totals([{ productId: 'a', qty: '3', unitPrice: '1.005' }, { productId: 'b', qty: '2', unitPrice: '10', discountPct: '10' }], '0.115');
    expect(t).toMatchObject({ subtotal: '21.02', tax: '2.42', total: '23.44' });
    expect(totals([{ productId: 'a', qty: '1', unitPrice: '0.125' }], '0').subtotal).toBe('0.12'); // exact half → even
    expect(totals([{ productId: 'a', qty: '1', unitPrice: '0.135' }], '0').subtotal).toBe('0.14');
    expect(totals([], '0.1').total).toBe('0.00');
  });
  it('computes change', () => {
    expect(changeFor('23.44', '30')).toBe('6.56'); expect(changeFor('23.44', '23.43')).toBeNull(); expect(changeFor('10', '10.00')).toBe('0.00');
  });
});

describe('offline queue', () => {
  it('queues each sale once and survives reloads', () => {
    const s = mem(); enqueue(s, 'c', sale('1')); enqueue(s, 'c', sale('1')); enqueue(s, 'c', sale('2'));
    expect(readQueue(s, 'c').map((x) => x.clientId)).toEqual(['1', '2']); expect(readQueue(s, 'other')).toEqual([]);
  });
  it('drops synced and duplicate sales and keeps rejected ones with their error', () => {
    const s = mem(); for (const id of ['1', '2', '3', '4']) enqueue(s, 'c', sale(id));
    const q = applySync(s, 'c', [{ clientId: '1', status: 'synced' }, { clientId: '2', status: 'duplicate' }, { clientId: '3', status: 'rejected', error: 'No stock' }]);
    expect(q.map((x) => [x.clientId, x.error])).toEqual([['3', 'No stock'], ['4', undefined]]);
    expect(readQueue(s, 'c')).toHaveLength(2);
  });
});
