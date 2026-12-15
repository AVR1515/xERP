import { Body, Controller, Get, Module, Patch, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { Authenticated, CompanyScoped, RequirePermission } from '../iam/permissions';
import { fiscalPeriodOf, fiscalYear } from './fiscal';
import { LocaleService } from './locale.service';

const currency = z.string().length(3).transform((s) => s.toUpperCase());
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), 'invalid date');
const decimal = z.string().regex(/^-?\d+(\.\d+)?$/, 'must be a decimal string');

const rateBody = z.object({ from: currency, to: currency, date: isoDate, rate: decimal, source: z.string().max(50).optional() });
const rateQuery = z.object({ from: currency.optional(), to: currency.optional() });
const convertQuery = z.object({ amount: decimal, from: currency, to: currency, date: isoDate.optional() });
const calendarQuery = z.object({ year: z.coerce.number().int().min(1900).max(2200).optional(), date: isoDate.optional() });
const prefsBody = z.object({ locale: z.enum(['en-US', 'es-PR', 'es-US']).nullable().optional(), timezone: z.string().max(60).nullable().optional() });

const today = () => new Date().toISOString().slice(0, 10);

@ApiTags('locale')
@ApiBearerAuth()
@Controller('locale')
export class LocaleController {
  constructor(private readonly locale: LocaleService) {}

  @Authenticated() @Get('currencies')
  currencies() { return this.locale.listCurrencies(); }

  @Authenticated() @Get('preferences')
  preferences(@Req() req: AuthedRequest) { return this.locale.getPreferences(req.user!.id); }

  @Authenticated() @Patch('preferences')
  setPreferences(@Req() req: AuthedRequest, @Body() body: unknown) { return this.locale.setPreferences(req.user!.id, parse(prefsBody, body)); }

  @CompanyScoped() @RequirePermission('locale.rates.read') @Get('rates')
  rates(@Req() req: AuthedRequest, @Query() q: unknown) { return this.locale.listRates(req.companyId!, parse(rateQuery, q)); }

  @CompanyScoped() @RequirePermission('locale.rates.manage') @Put('rates')
  setRate(@Req() req: AuthedRequest, @Body() body: unknown) { return this.locale.setRate(req.companyId!, parse(rateBody, body)); }

  @CompanyScoped() @RequirePermission('locale.rates.read') @Get('convert')
  convert(@Req() req: AuthedRequest, @Query() q: unknown) {
    const b = parse(convertQuery, q);
    return this.locale.convert(req.companyId!, b.amount, b.from, b.to, b.date ?? today());
  }

  /** Fiscal calendar of the active company: a year's 12 periods, and/or the period containing `date`. */
  @CompanyScoped() @RequirePermission('org.companies.read') @Get('fiscal-calendar')
  async calendar(@Req() req: AuthedRequest, @Query() q: unknown) {
    const b = parse(calendarQuery, q);
    const { startMonth } = await this.locale.companyCalendarSettings(req.companyId!);
    const date = b.date ?? today();
    const current = fiscalPeriodOf(date, startMonth);
    return { startMonth, date, current, year: fiscalYear(b.year ?? current.fiscalYear, startMonth) };
  }
}

@Module({ controllers: [LocaleController], providers: [LocaleService], exports: [LocaleService] })
export class LocaleModule {}
