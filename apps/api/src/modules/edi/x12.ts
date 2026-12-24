/** ANSI X12 4010 building and parsing: envelope, 850 / 810 / 856 / 997. Pure functions. */
export const SEP = { el: '*', seg: '~', sub: ':' } as const;
const clean = (v: unknown, max = 60) => String(v ?? '').replace(/[*~:^<>\r\n|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const ymd = (iso: string) => iso.slice(0, 4) + iso.slice(5, 7) + iso.slice(8, 10);
const num = (n: number | string, w: number) => String(n).padStart(w, '0');
export const x12Date = (d: Date) => ({ ymd: d.toISOString().slice(0, 10).replace(/-/g, ''), hm: d.toISOString().slice(11, 16).replace(':', '') });
/** X12 unit-of-measure codes for the units we know; unknown units travel as EA. */
const UOM: Record<string, string> = { EA: 'EA', EACH: 'EA', PC: 'EA', PCS: 'EA', UN: 'EA', UNIT: 'EA', CS: 'CA', CASE: 'CA', CA: 'CA', BX: 'BX', BOX: 'BX', PK: 'PK', PACK: 'PK', DZ: 'DZ', LB: 'LB', KG: 'KG', FT: 'FT', M: 'MR', HR: 'HR', GAL: 'GA', L: 'LT' };
export const toX12Uom = (code: string | null | undefined) => UOM[(code ?? '').toUpperCase()] ?? 'EA';
export const fromX12Uom = (code: string) => ({ CA: 'CS', MR: 'M', GA: 'GAL', LT: 'L' } as Record<string, string>)[code] ?? code;
const seg = (...els: (string | number | null | undefined)[]) => { const a = els.map((e) => (e === null || e === undefined ? '' : String(e))); while (a.length > 1 && a[a.length - 1] === '') a.pop(); return a.join(SEP.el); };
const money = (v: string | number) => { const n = Number(v); return Number.isInteger(n * 100) || Math.abs(n * 100 - Math.round(n * 100)) < 1e-6 ? String(Math.round(n * 100) / 100) : String(n); };
const qty = (v: string | number) => String(Number(v));
const cents = (v: string | number) => String(Math.round(Number(v) * 100));

export interface Party { qualifier: string; id: string }
export interface Env { sender: Party; receiver: Party; control: number; usage: 'T' | 'P'; functionalId: 'PO' | 'IN' | 'SH' | 'FA'; at: Date }
/** Wraps already-built transaction sets (each an array of segments without ST/SE) in ISA/GS ... GE/IEA. */
export function envelope(e: Env, sets: { type: string; segments: string[] }[]): string {
  const d = x12Date(e.at); const ctl = num(e.control, 9); const pad = (s: string) => s.padEnd(15, ' ');
  const out: string[] = [seg('ISA', '00', ''.padEnd(10, ' '), '00', ''.padEnd(10, ' '), e.sender.qualifier, pad(e.sender.id), e.receiver.qualifier, pad(e.receiver.id), d.ymd.slice(2), d.hm, 'U', '00401', ctl, '0', e.usage, SEP.sub)];
  out.push(seg('GS', e.functionalId, e.sender.id, e.receiver.id, d.ymd, d.hm, e.control, 'X', '004010'));
  sets.forEach((s, i) => { const st = num(i + 1, 4); out.push(seg('ST', s.type, st), ...s.segments, seg('SE', s.segments.length + 2, st)); });
  out.push(seg('GE', sets.length, e.control), seg('IEA', 1, ctl));
  return out.join(SEP.seg) + SEP.seg + '\n';
}
const addr = (name: string, code: 'ST' | 'BT' | 'BY' | 'SE' | 'VN') => seg('N1', code, clean(name, 60));

export interface PoDoc { number: string; date: string; currency: string; supplierName: string; buyerName: string; notes?: string | null; lines: { lineNo: number; qty: string; uom: string | null; price: string; sku: string | null; description: string }[] }
export function build850(p: PoDoc): string[] {
  const s = [seg('BEG', '00', 'SA', clean(p.number, 22), '', ymd(p.date)), seg('CUR', 'BY', p.currency), ...(p.notes ? [seg('REF', 'ZZ', clean(p.notes, 80))] : []), addr(p.buyerName, 'BY'), addr(p.supplierName, 'VN')];
  for (const l of p.lines) { s.push(seg('PO1', l.lineNo, qty(l.qty), toX12Uom(l.uom), money(l.price), '', ...(l.sku ? ['VP', clean(l.sku, 48)] : []))); s.push(seg('PID', 'F', '', '', '', clean(l.description, 80))); }
  s.push(seg('CTT', p.lines.length)); return s;
}
export interface InvDoc { number: string; date: string; dueDate: string | null; kind: 'invoice' | 'credit_note' | string; poNumber: string | null; currency: string; subtotal: string; taxTotal: string; total: string; sellerName: string; customerName: string; lines: { lineNo: number; qty: string; unitPrice: string; amount: string; sku: string | null; description: string; uom: string | null }[] }
export function build810(d: InvDoc): string[] {
  const s = [seg('BIG', ymd(d.date), clean(d.number, 22), '', clean(d.poNumber ?? '', 22), '', '', d.kind === 'credit_note' ? 'CR' : 'DI'), seg('CUR', 'SE', d.currency), addr(d.sellerName, 'SE'), addr(d.customerName, 'BT')];
  if (d.dueDate) s.push(seg('ITD', '01', '3', '', '', '', ymd(d.dueDate)));
  for (const l of d.lines) { s.push(seg('IT1', l.lineNo, qty(l.qty), toX12Uom(l.uom), money(l.unitPrice), '', ...(l.sku ? ['VP', clean(l.sku, 48)] : []))); s.push(seg('PID', 'F', '', '', '', clean(l.description, 80))); }
  s.push(seg('TDS', cents(d.total))); if (Number(d.taxTotal) !== 0) s.push(seg('TXI', 'TX', money(d.taxTotal))); s.push(seg('CTT', d.lines.length)); return s;
}
export interface AsnDoc { number: string; date: string; time: string; poNumber: string | null; carrier: string | null; tracking: string | null; shipFromName: string; shipToName: string; lines: { sku: string | null; qty: string; uom: string | null; description: string }[] }
export function build856(a: AsnDoc): string[] {
  const s = [seg('BSN', '00', clean(a.number, 30), ymd(a.date), a.time), seg('HL', 1, '', 'S'), ...(a.carrier ? [seg('TD5', '', '', '', 'M', clean(a.carrier, 30))] : []), ...(a.tracking ? [seg('REF', 'CN', clean(a.tracking, 30))] : []), addr(a.shipFromName, 'SE'), addr(a.shipToName, 'ST'), seg('HL', 2, 1, 'O')];
  if (a.poNumber) s.push(seg('PRF', clean(a.poNumber, 22)));
  a.lines.forEach((l, i) => { s.push(seg('HL', 3 + i, 2, 'I'), seg('LIN', '', ...(l.sku ? ['VP', clean(l.sku, 48)] : ['', ''])), seg('SN1', '', qty(l.qty), toX12Uom(l.uom))); });
  s.push(seg('CTT', 2 + a.lines.length + 1)); return s;
}
export interface AckSet { type: string; control: string; ok: boolean; errors: string[] }
export function build997(groupFunctionalId: string, groupControl: string, sets: AckSet[]): string[] {
  const s = [seg('AK1', groupFunctionalId, groupControl)];
  for (const x of sets) { s.push(seg('AK2', x.type, x.control)); x.errors.slice(0, 5).forEach(() => s.push(seg('AK3', 'ST', '', '8'))); s.push(seg('AK5', x.ok ? 'A' : 'R', ...(x.ok ? [] : ['5']))); }
  const acc = sets.filter((x) => x.ok).length; s.push(seg('AK9', acc === sets.length ? 'A' : acc === 0 ? 'R' : 'P', sets.length, sets.length, acc)); return s;
}

export interface TxSet { type: string; control: string; segments: string[][]; errors: string[] }
export interface Interchange { sender: Party; receiver: Party; control: string; usage: string; groups: { functionalId: string; control: string; sets: TxSet[] }[]; errors: string[] }
/** Parses and validates the envelope (counts and control numbers). Per-set problems are reported on the set, so one bad set does not hide the others. */
export function parseX12(text: string): Interchange {
  const raw = text.replace(/^\uFEFF/, '').trimStart();
  if (!raw.startsWith('ISA') || raw.length < 106) throw new Error('Not an X12 interchange: missing ISA header');
  const el = raw[3]!; const term = raw[105]!; if (el === term) throw new Error('Invalid separators in ISA');
  const segs = raw.split(term).map((x) => x.replace(/[\r\n]/g, '').trim()).filter(Boolean).map((x) => x.split(el));
  const isa = segs[0]!; if (isa.length !== 17) throw new Error('ISA must have 16 elements');
  const out: Interchange = { sender: { qualifier: isa[5]!, id: isa[6]!.trim() }, receiver: { qualifier: isa[7]!, id: isa[8]!.trim() }, control: isa[13]!, usage: isa[15]!, groups: [], errors: [] };
  let g: Interchange['groups'][number] | null = null; let gs: string[] | null = null; let gsCount = 0; let st: { set: TxSet; el: string[] } | null = null; let gsSets = 0; let closed = false;
  for (const s of segs.slice(1)) {
    const id = s[0];
    if (id === 'GS') { gs = s; g = { functionalId: s[1] ?? '', control: s[6] ?? '', sets: [] }; out.groups.push(g); gsSets = 0; gsCount++; }
    else if (id === 'GE') { if (!g || !gs) out.errors.push('GE without GS'); else { if (Number(s[1]) !== gsSets) out.errors.push(`GE count ${s[1]} ≠ ${gsSets} sets`); if (s[2] !== g.control) out.errors.push('GE control number does not match GS'); } g = null; gs = null; }
    else if (id === 'ST') { if (!g) { out.errors.push('ST outside a functional group'); continue; } st = { set: { type: s[1] ?? '', control: s[2] ?? '', segments: [], errors: [] }, el: s }; g.sets.push(st.set); gsSets++; }
    else if (id === 'SE') { if (!st) { out.errors.push('SE without ST'); continue; } const count = st.set.segments.length + 2; if (Number(s[1]) !== count) st.set.errors.push(`SE count ${s[1]} ≠ ${count} segments`); if (s[2] !== st.set.control) st.set.errors.push('SE control number does not match ST'); st = null; }
    else if (id === 'IEA') { closed = true; if (Number(s[1]) !== gsCount) out.errors.push(`IEA group count ${s[1]} ≠ ${gsCount}`); if (s[2] !== out.control) out.errors.push('IEA control number does not match ISA'); }
    else if (st) st.set.segments.push(s);
  }
  if (!closed) out.errors.push('Missing IEA trailer'); if (st) st.set.errors.push('Missing SE trailer'); return out;
}
export interface Po850 { poNumber: string; date: string | null; currency: string | null; buyerName: string | null; lines: { lineNo: number; qty: string; uom: string; price: string | null; sku: string | null; buyerSku: string | null; description: string }[] }
const qs = (s: string[][], id: string) => s.filter((x) => x[0] === id);
/** Reads an inbound 850; returns the data plus the problems that make it unusable. */
export function parse850(set: TxSet): { po: Po850 | null; errors: string[] } {
  const errors = [...set.errors]; const beg = qs(set.segments, 'BEG')[0]; if (!beg || !beg[3]) { errors.push('BEG segment with a PO number is required'); return { po: null, errors }; }
  const d = beg[5] ?? ''; const lines: Po850['lines'] = [];
  const poSegs = set.segments; let cur: Po850['lines'][number] | null = null;
  for (const s of poSegs) {
    if (s[0] === 'PO1') {
      const qty = s[2] ?? ''; if (!/^\d+(\.\d+)?$/.test(qty) || Number(qty) <= 0) errors.push(`PO1 line ${s[1] ?? '?'}: invalid quantity`);
      const ids: Record<string, string> = {}; for (let i = 6; i + 1 < s.length; i += 2) ids[s[i]!] = s[i + 1]!;
      cur = { lineNo: Number(s[1]) || lines.length + 1, qty, uom: s[3] || 'EA', price: s[4] && /^-?\d+(\.\d+)?$/.test(s[4]) ? s[4] : null, sku: ids.VP ?? ids.SK ?? null, buyerSku: ids.BP ?? null, description: '' }; lines.push(cur);
    } else if (s[0] === 'PID' && cur && !cur.description) cur.description = s[5] ?? '';
  }
  if (!lines.length) errors.push('At least one PO1 line is required');
  const by = qs(set.segments, 'N1').find((x) => x[1] === 'BY'); const cur2 = qs(set.segments, 'CUR')[0];
  return { po: { poNumber: beg[3], date: /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null, currency: cur2?.[2] ?? null, buyerName: by?.[2] ?? null, lines }, errors };
}
/** Reads an inbound 997: which of our transaction sets were accepted. */
export function parse997(set: TxSet): { groupControl: string; results: { control: string; type: string; accepted: boolean }[] } {
  const ak1 = qs(set.segments, 'AK1')[0]; const results: { control: string; type: string; accepted: boolean }[] = []; let pending: { control: string; type: string } | null = null;
  for (const s of set.segments) { if (s[0] === 'AK2') pending = { type: s[1] ?? '', control: s[2] ?? '' }; else if (s[0] === 'AK5' && pending) { results.push({ ...pending, accepted: s[1] === 'A' || s[1] === 'E' }); pending = null; } }
  return { groupControl: ak1?.[2] ?? '', results };
}
