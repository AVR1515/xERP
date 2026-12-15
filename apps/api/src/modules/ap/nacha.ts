/** NACHA (ACH) file builder: credit-only CCD/PPD batches, 94-character fixed-width records, blocked by 10. */

export interface AchEntry { transactionCode: '22' | '32'; rdfiRouting: string; accountNumber: string; amountCents: number; individualId: string; individualName: string }
export interface AchBatch { companyName: string; companyId: string; secCode: 'CCD' | 'PPD'; entryDescription: string; effectiveDate: string; odfiRouting: string; entries: AchEntry[]; discretionary?: string; descriptiveDate?: string }
export interface AchFile { immediateDestination: string; immediateOrigin: string; destinationName: string; originName: string; createdAt: Date; fileIdModifier?: string; referenceCode?: string; batches: AchBatch[] }

/** Upper-case, restricted to the characters banks accept, truncated to the field width. */
export const field = (s: string, n: number) => s.toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z0-9 .,&'/#*()+@:;=!$%-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n).padEnd(n, ' ');
const num = (v: number | string, n: number) => String(v).padStart(n, '0').slice(-n);
const yymmdd = (iso: string) => iso.slice(2, 4) + iso.slice(5, 7) + iso.slice(8, 10);
export const abaOk = (r: string) => /^\d{9}$/.test(r) && (3 * (+r[0]! + +r[3]! + +r[6]!) + 7 * (+r[1]! + +r[4]! + +r[7]!) + (+r[2]! + +r[5]! + +r[8]!)) % 10 === 0;

export function buildNacha(f: AchFile): { text: string; records: number; totalCredit: number; entryCount: number } {
  for (const b of f.batches) for (const e of b.entries) {
    if (!abaOk(e.rdfiRouting)) throw new Error(`Invalid routing number for ${e.individualName}`);
    if (!/^\d{4,17}$/.test(e.accountNumber)) throw new Error(`Invalid account number for ${e.individualName}`);
    if (!Number.isInteger(e.amountCents) || e.amountCents <= 0 || e.amountCents > 9_999_999_999) throw new Error(`Invalid amount for ${e.individualName}`);
  }
  const lines: string[] = [];
  const d = f.createdAt;
  const date = `${String(d.getUTCFullYear()).slice(2)}${num(d.getUTCMonth() + 1, 2)}${num(d.getUTCDate(), 2)}`, time = `${num(d.getUTCHours(), 2)}${num(d.getUTCMinutes(), 2)}`;
  lines.push('1' + '01' + ' ' + f.immediateDestination.replace(/\D/g, '').padStart(9, '0') + f.immediateOrigin.padStart(10, ' ').slice(-10) + date + time + (f.fileIdModifier ?? 'A') + '094' + '10' + '1' + field(f.destinationName, 23) + field(f.originName, 23) + field(f.referenceCode ?? '', 8));
  let totalCredit = 0, entryCount = 0, fileHash = 0;
  f.batches.forEach((b, bi) => {
    const batchNo = bi + 1, odfi8 = b.odfiRouting.slice(0, 8);
    lines.push('5' + '220' + field(b.companyName, 16) + field(b.discretionary ?? '', 20) + field(b.companyId, 10) + b.secCode + field(b.entryDescription, 10) + (b.descriptiveDate ? field(b.descriptiveDate, 6) : ' '.repeat(6)) + yymmdd(b.effectiveDate) + '   ' + '1' + odfi8 + num(batchNo, 7));
    let hash = 0, credit = 0;
    b.entries.forEach((e, i) => {
      hash += Number(e.rdfiRouting.slice(0, 8)); credit += e.amountCents;
      lines.push('6' + e.transactionCode + e.rdfiRouting.slice(0, 8) + e.rdfiRouting[8] + e.accountNumber.padEnd(17, ' ') + num(e.amountCents, 10) + field(e.individualId, 15) + field(e.individualName, 22) + '  ' + '0' + odfi8 + num(i + 1, 7));
    });
    const h = num(hash % 10_000_000_000, 10);
    lines.push('8' + '220' + num(b.entries.length, 6) + h + num(0, 12) + num(credit, 12) + field(b.companyId, 10) + ' '.repeat(19) + ' '.repeat(6) + odfi8 + num(batchNo, 7));
    totalCredit += credit; entryCount += b.entries.length; fileHash += hash;
  });
  const records = lines.length + 1; const blocks = Math.ceil(records / 10);
  lines.push('9' + num(f.batches.length, 6) + num(blocks, 6) + num(entryCount, 8) + num(fileHash % 10_000_000_000, 10) + num(0, 12) + num(totalCredit, 12) + ' '.repeat(39));
  while (lines.length % 10) lines.push('9'.repeat(94));
  return { text: lines.join('\n') + '\n', records: lines.length, totalCredit, entryCount };
}
