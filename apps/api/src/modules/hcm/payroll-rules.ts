import Decimal from 'decimal.js';

/**
 * Pure payroll tax rules (US federal/state and Puerto Rico). All the figures live in {@link TaxConfig}, which is stored per
 * company and tax year: they are STARTING VALUES that must be verified every year (IRS Pub. 15-T, Hacienda, state agencies).
 */
export type Frequency = 'weekly' | 'biweekly' | 'semimonthly' | 'monthly';
export type FilingStatus = 'single' | 'married_joint' | 'head_of_household';
export interface Bracket { upTo: string | null; rate: string }
export interface TaxConfig {
  taxYear: number;
  verified: boolean;
  note: string;
  fed: { standardDeduction: Record<FilingStatus, string>; brackets: Record<FilingStatus, Bracket[]> };
  fica: { ssRate: string; ssWageBase: string; medicareRate: string; addMedicareRate: string; addMedicareThreshold: string };
  futa: { rate: string; wageBase: string };
  /** Flat state income tax withholding rates (fraction) by state code. Missing = not configured (warning). */
  stateWithholding: Record<string, string>;
  /** State unemployment (employer) by state code. */
  suta: Record<string, { rate: string; wageBase: string }>;
  pr: { brackets: Bracket[]; sinotEeRate: string; sinotErRate: string; sinotWageBase: string; choferilErRate: string; choferilWageBase: string; fondoErRate: string | null };
}
export interface TaxProfile { filingStatus: FilingStatus; multipleJobs: boolean; dependentsCredit: string; otherIncome: string; deductions: string; extraWithholding: string; exempt: boolean; stateExtra: string; prExemption: string; chauffeur: boolean }
export interface PayTaxes { fed: string; ss: string; medicare: string; medicareAdd: string; state: string; prIncome: string; sinot: string }
export interface EmployerTaxes { ss: string; medicare: string; futa: string; suta: string; choferil: string; sinot: string; fondo: string }

const D = (v: Decimal.Value) => new Decimal(v);
export const r2 = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
const ZERO = D(0);
export const PERIODS: Record<Frequency, number> = { weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 };

const stdRates = [['0.10'], ['0.12'], ['0.22'], ['0.24'], ['0.32'], ['0.35'], ['0.37']];
const mk = (limits: string[]): Bracket[] => stdRates.map(([rate], i) => ({ upTo: limits[i] ?? null, rate: rate! }));

/** Starting configuration (2026 federal published figures, SS base, FUTA). State/PR items need verification by the payroll admin. */
export function defaultTaxConfig(taxYear: number): TaxConfig {
  const noTax = ['AK', 'FL', 'NV', 'NH', 'SD', 'TN', 'TX', 'WA', 'WY'];
  return {
    taxYear, verified: false,
    note: 'Starting figures. Verify against IRS Pub. 15-T, state agencies and Hacienda before running a real payroll.',
    fed: {
      standardDeduction: { single: '16100', married_joint: '32200', head_of_household: '24150' },
      brackets: {
        single: mk(['12400', '50400', '105700', '201775', '256225', '640600']),
        married_joint: mk(['24800', '100800', '211400', '403550', '512450', '768700']),
        head_of_household: mk(['17700', '67450', '105700', '201750', '256200', '640600']),
      },
    },
    fica: { ssRate: '0.062', ssWageBase: '184500', medicareRate: '0.0145', addMedicareRate: '0.009', addMedicareThreshold: '200000' },
    futa: { rate: '0.006', wageBase: '7000' },
    stateWithholding: Object.fromEntries(noTax.map((s) => [s, '0'])),
    suta: {},
    pr: {
      brackets: [{ upTo: '9000', rate: '0' }, { upTo: '25000', rate: '0.07' }, { upTo: '41500', rate: '0.14' }, { upTo: '61500', rate: '0.25' }, { upTo: null, rate: '0.33' }],
      sinotEeRate: '0.005', sinotErRate: '0.005', sinotWageBase: '9000', choferilErRate: '0.005', choferilWageBase: '9000', fondoErRate: null,
    },
  };
}

/** Progressive tax over annual taxable income. */
export function bracketTax(annual: Decimal, brackets: Bracket[]): Decimal {
  let tax = ZERO; let prev = ZERO;
  for (const b of brackets) {
    const top = b.upTo === null ? null : D(b.upTo);
    if (annual.lte(prev)) break;
    const slice = (top === null || annual.lt(top) ? annual : top).minus(prev);
    tax = tax.plus(slice.times(b.rate));
    if (top === null) break;
    prev = top;
  }
  return tax;
}

/** Federal income tax withholding per period (annualized percentage method, W-4 2020+). */
export function federalWithholding(periodWages: Decimal, frequency: Frequency, p: TaxProfile, cfg: TaxConfig): Decimal {
  if (p.exempt) return ZERO;
  const n = PERIODS[frequency];
  const status: FilingStatus = p.multipleJobs && p.filingStatus === 'married_joint' ? 'single' : p.filingStatus;
  const std = p.multipleJobs ? ZERO : D(cfg.fed.standardDeduction[status]);
  const taxable = Decimal.max(ZERO, periodWages.times(n).plus(p.otherIncome).minus(p.deductions).minus(std));
  const annual = Decimal.max(ZERO, bracketTax(taxable, cfg.fed.brackets[status]).minus(p.dependentsCredit));
  return r2(annual.div(n).plus(p.extraWithholding));
}

/** Puerto Rico (Hacienda) income tax withholding per period on annualized wages less the employee's exemption. */
export function prWithholding(periodWages: Decimal, frequency: Frequency, p: TaxProfile, cfg: TaxConfig): Decimal {
  if (p.exempt) return ZERO;
  const n = PERIODS[frequency];
  const taxable = Decimal.max(ZERO, periodWages.times(n).minus(p.deductions).minus(p.prExemption));
  return r2(bracketTax(taxable, cfg.pr.brackets).div(n).plus(p.extraWithholding));
}

/** Amount of `gross` that still falls under a yearly wage base given the year-to-date wages. */
export function underBase(gross: Decimal, ytd: Decimal, base: string): Decimal {
  return Decimal.max(ZERO, Decimal.min(gross, D(base).minus(ytd)));
}

/** `gross` is total pay; `ficaWages` (default gross) is the base of FICA/FUTA/SUTA/PR contributions and `taxableWages` (default gross) the base of income-tax withholding. `ytdGross` = year-to-date FICA wages. */
export interface PayInput { gross: Decimal; ficaWages?: Decimal; taxableWages?: Decimal; frequency: Frequency; region: 'US' | 'PR'; state: string | null; ytdGross: Decimal; profile: TaxProfile; cfg: TaxConfig }
export interface PayResult { employee: PayTaxes; employer: EmployerTaxes; warnings: string[] }

export function calcPayroll(i: PayInput): PayResult {
  const { cfg, ytdGross, profile } = i; const w: string[] = [];
  const gross = i.ficaWages ?? i.gross; const taxable = i.taxableWages ?? i.gross;
  const s = (v: Decimal) => r2(v).toFixed(2);
  const ss = r2(underBase(gross, ytdGross, cfg.fica.ssWageBase).times(cfg.fica.ssRate));
  const medicare = r2(gross.times(cfg.fica.medicareRate));
  const overAdd = Decimal.max(ZERO, ytdGross.plus(gross).minus(Decimal.max(ytdGross, D(cfg.fica.addMedicareThreshold))));
  const medicareAdd = r2(overAdd.times(cfg.fica.addMedicareRate));
  let fed = ZERO; let state = ZERO; let prIncome = ZERO; let sinot = ZERO;
  let futa = ZERO; let suta = ZERO; let choferil = ZERO; let sinotEr = ZERO; let fondo = ZERO;
  const st = (i.state ?? '').toUpperCase();
  if (i.region === 'US') {
    fed = federalWithholding(taxable, i.frequency, profile, cfg);
    const rate = cfg.stateWithholding[st];
    if (rate === undefined) w.push(`No state withholding rate configured for ${st || 'the employee state'}; none withheld`);
    else state = r2(profile.exempt ? ZERO : taxable.times(rate).plus(profile.stateExtra));
    futa = r2(underBase(gross, ytdGross, cfg.futa.wageBase).times(cfg.futa.rate));
  } else {
    prIncome = prWithholding(taxable, i.frequency, profile, cfg);
    sinot = r2(underBase(gross, ytdGross, cfg.pr.sinotWageBase).times(cfg.pr.sinotEeRate));
    sinotEr = r2(underBase(gross, ytdGross, cfg.pr.sinotWageBase).times(cfg.pr.sinotErRate));
    if (profile.chauffeur) choferil = r2(underBase(gross, ytdGross, cfg.pr.choferilWageBase).times(cfg.pr.choferilErRate));
    if (cfg.pr.fondoErRate === null) w.push('Fondo del Seguro del Estado rate not configured');
    else fondo = r2(gross.times(cfg.pr.fondoErRate));
  }
  const sc = cfg.suta[st || (i.region === 'PR' ? 'PR' : '')];
  if (!sc) w.push(`No unemployment (SUTA) rate configured for ${st || i.region}`);
  else suta = r2(underBase(gross, ytdGross, sc.wageBase).times(sc.rate));
  return {
    employee: { fed: s(fed), ss: s(ss), medicare: s(medicare), medicareAdd: s(medicareAdd), state: s(state), prIncome: s(prIncome), sinot: s(sinot) },
    employer: { ss: s(ss), medicare: s(medicare), futa: s(futa), suta: s(suta), choferil: s(choferil), sinot: s(sinotEr), fondo: s(fondo) },
    warnings: w,
  };
}

export const sumTaxes = (t: PayTaxes) => (Object.values(t) as string[]).reduce((a, v) => a.plus(v), ZERO);
