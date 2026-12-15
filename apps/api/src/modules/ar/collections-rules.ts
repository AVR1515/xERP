import Decimal from 'decimal.js';

export interface ReminderStep { level: number; days: number }
export interface FeeConfig { percent: string; flat: string; max: string | null }

/** Highest dunning level whose threshold has been reached (0 = none). */
export function reminderLevel(daysPastDue: number, schedule: ReminderStep[]): number {
  return schedule.filter((s) => daysPastDue >= s.days).reduce((m, s) => Math.max(m, s.level), 0);
}
export function validSchedule(s: unknown): string[] {
  if (!Array.isArray(s) || !s.length) return ['The reminder schedule needs at least one step'];
  const e: string[] = [];
  const steps = s as ReminderStep[];
  steps.forEach((x, i) => { if (!Number.isInteger(x.level) || x.level < 1 || !Number.isInteger(x.days) || x.days < 1) e.push(`Step ${i + 1}: level and days must be positive integers`); });
  if (new Set(steps.map((x) => x.level)).size !== steps.length) e.push('Reminder levels must be unique');
  const sorted = [...steps].sort((a, b) => a.level - b.level);
  for (let i = 1; i < sorted.length; i++) if (sorted[i]!.days <= sorted[i - 1]!.days) e.push('Higher levels must trigger later than lower levels');
  return e;
}
/** Late fee = max(flat, percent of the open balance), capped at `max`; never above nothing, rounded half-even. */
export function lateFee(open: string, c: FeeConfig, decimals: number): string {
  let fee = Decimal.max(new Decimal(c.flat), new Decimal(open).times(c.percent).div(100));
  if (c.max !== null) fee = Decimal.min(fee, new Decimal(c.max));
  return fee.toDecimalPlaces(decimals, Decimal.ROUND_HALF_EVEN).toFixed(decimals);
}
export function renderReminder(level: number, o: { locale: 'en' | 'es'; customer: string; number: string; dueDate: string; open: string; currency: string; days: number; company: string }) {
  const en = o.locale === 'en';
  const tone = level <= 1 ? (en ? 'friendly reminder' : 'recordatorio amistoso') : level === 2 ? (en ? 'second notice' : 'segundo aviso') : level === 3 ? (en ? 'final notice' : 'aviso final') : (en ? 'urgent: account seriously past due' : 'urgente: cuenta con mora grave');
  const subject = en ? `Invoice ${o.number} is past due (${tone})` : `La factura ${o.number} está vencida (${tone})`;
  const body = en
    ? `Dear ${o.customer},\n\nOur records show invoice ${o.number}, due on ${o.dueDate}, has an open balance of ${o.open} ${o.currency} and is ${o.days} day(s) past due. Please arrange payment or contact us if you have already paid.\n\n${o.company}`
    : `Estimado/a ${o.customer}:\n\nNuestros registros muestran que la factura ${o.number}, con vencimiento el ${o.dueDate}, tiene un saldo de ${o.open} ${o.currency} y lleva ${o.days} día(s) vencida. Por favor realice el pago o contáctenos si ya pagó.\n\n${o.company}`;
  return { subject, body };
}
