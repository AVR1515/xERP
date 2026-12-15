import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { PartiesService } from './parties.service';

const opt = (n: number) => z.string().trim().max(n).nullable().optional();
const party = z.object({
  code: z.string().regex(/^[A-Za-z0-9_.-]{1,30}$/),
  personType: z.enum(['company', 'individual']).optional(),
  legalName: z.string().trim().min(1).max(200), tradeName: opt(200),
  isCustomer: z.boolean().optional(), isSupplier: z.boolean().optional(), isEmployee: z.boolean().optional(), isOther: z.boolean().optional(),
  taxIdType: z.enum(['ein', 'ssn', 'other']).nullable().optional(), taxId: z.string().trim().max(40).nullable().optional(),
  country: z.string().length(2).toUpperCase().optional(), email: z.string().email().max(200).nullable().optional(), phone: opt(40), website: opt(200), notes: opt(2000),
  status: z.enum(['active', 'inactive']).optional(),
});
const contact = z.object({ name: z.string().trim().min(1).max(200), role: opt(100), email: z.string().email().max(200).nullable().optional(), phone: opt(40), isPrimary: z.boolean().optional() });
const address = z.object({
  type: z.enum(['billing', 'shipping', 'legal', 'other']).optional(), line1: z.string().trim().min(1).max(200), line2: opt(200),
  city: z.string().trim().min(1).max(100), state: opt(60), postalCode: opt(20), country: z.string().length(2).toUpperCase().optional(), isPrimary: z.boolean().optional(),
});
const bank = z.object({
  bankName: z.string().trim().min(1).max(200), holderName: z.string().trim().min(1).max(200), routingNumber: z.string().trim().max(9).nullable().optional(),
  accountNumber: z.string().trim().max(17), currency: z.string().length(3).toUpperCase().optional(), isPrimary: z.boolean().optional(),
});
const filter = z.object({ q: z.string().max(100).optional(), kind: z.enum(['customer', 'supplier', 'employee', 'other']).optional(), status: z.enum(['active', 'inactive']).optional() });
const kinds: Record<'contacts' | 'addresses' | 'bank', z.ZodType<Record<string, unknown>>> = { contacts: contact, addresses: address, bank };
type K = keyof typeof kinds;
const kindParam = z.enum(['contacts', 'addresses', 'bank-accounts']);

@ApiTags('masterdata')
@ApiBearerAuth()
@Controller('parties')
export class PartiesController {
  constructor(private readonly s: PartiesService) {}
  private k(v: string): K { return parse(kindParam, v) === 'bank-accounts' ? 'bank' : (v as K); }

  @CompanyScoped() @RequirePermission('md.parties.read') @Get()
  list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(filter, q)); }
  @CompanyScoped() @RequirePermission('md.parties.read') @Get(':id')
  get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('md.parties.manage') @Post()
  create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, parse(party, b)); }
  @CompanyScoped() @RequirePermission('md.parties.manage') @Patch(':id')
  update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, id, parse(party.partial().extend({ version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('md.parties.manage') @Delete(':id')
  async remove(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { await this.s.remove(r.companyId!, id); return { ok: true }; }
  @CompanyScoped() @RequirePermission('md.parties.reveal') @Post(':id/reveal-tax-id')
  reveal(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.revealTaxId(r.companyId!, id); }

  @CompanyScoped() @RequirePermission('md.parties.manage') @Post(':id/:kind')
  addChild(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('kind') kind: string, @Body() b: unknown) { const k = this.k(kind); return this.s.addChild(r.companyId!, id, k, parse(kinds[k], b)); }
  @CompanyScoped() @RequirePermission('md.parties.manage') @Patch(':id/:kind/:childId')
  updateChild(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('kind') kind: string, @Param('childId', ParseUUIDPipe) c: string, @Body() b: unknown) {
    const k = this.k(kind); return this.s.updateChild(r.companyId!, id, k, c, parse((kinds[k] as z.ZodObject<z.ZodRawShape>).partial(), b));
  }
  @CompanyScoped() @RequirePermission('md.parties.manage') @Delete(':id/:kind/:childId')
  removeChild(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('kind') kind: string, @Param('childId', ParseUUIDPipe) c: string) { return this.s.removeChild(r.companyId!, id, this.k(kind), c); }
  @CompanyScoped() @RequirePermission('md.parties.reveal') @Post(':id/bank-accounts/:childId/reveal')
  revealBank(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('childId', ParseUUIDPipe) c: string) { return this.s.revealBankAccount(r.companyId!, id, c); }
}
