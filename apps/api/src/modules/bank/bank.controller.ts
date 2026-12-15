import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { BankService } from './bank.service';

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const bal = z.string().regex(/^-?\d{1,14}(\.\d{1,6})?$/, 'a decimal string');
const dec = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);
const col = z.string().max(80).optional();
const imp = z.object({
  format: z.enum(['ofx', 'csv', 'bai2']), content: z.string().min(1).max(8_000_000), fileName: z.string().max(200).optional(), openingBalance: bal.optional(), closingBalance: bal.optional(),
  csv: z.object({ dateFormat: z.enum(['ymd', 'mdy', 'dmy']).optional(), delimiter: z.string().length(1).optional(), dateColumn: col, descriptionColumn: col, amountColumn: col, debitColumn: col, creditColumn: col, referenceColumn: col, balanceColumn: col, invertSign: z.boolean().optional() }).optional(),
});
const rule = z.object({ bankAccountId: uuid.nullable().optional(), name: z.string().trim().min(1).max(100), priority: z.number().int().min(1).max(10000).optional(), matchText: z.string().trim().min(1).max(100).nullable().optional(), direction: z.enum(['any', 'debit', 'credit']).optional(), amountMin: dec.nullable().optional(), amountMax: dec.nullable().optional(), accountId: uuid, memo: z.string().max(200).nullable().optional(), active: z.boolean().optional() });

@ApiTags('bank')
@ApiBearerAuth()
@Controller('bank')
export class BankController {
  constructor(private readonly s: BankService) {}
  @CompanyScoped() @RequirePermission('bank.statements.read') @Get('accounts') accounts(@Req() r: AuthedRequest) { return this.s.listAccounts(r.companyId!); }
  @CompanyScoped() @RequirePermission('bank.statements.import') @Post('accounts/:id/statements') import(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.importStatement(r.companyId!, r.user!, id, parse(imp, b)); }
  @CompanyScoped() @RequirePermission('bank.recon.match') @Post('accounts/:id/auto-match') auto(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.autoMatch(r.companyId!, r.user!, id, parse(z.object({ statementId: uuid.optional(), dryRun: z.boolean().optional(), windowDays: z.number().int().min(0).max(60).optional(), useRules: z.boolean().optional() }), b ?? {})); }
  @CompanyScoped() @RequirePermission('bank.statements.read') @Get('accounts/:id/unmatched-gl') unmatchedGl(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) { return this.s.unmatchedGl(r.companyId!, id, parse(z.object({ asOf: date.optional() }), q).asOf); }
  @CompanyScoped() @RequirePermission('bank.statements.read') @Get('statements') statements(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listStatements(r.companyId!, parse(z.object({ bankAccountId: uuid.optional() }), q).bankAccountId); }
  @CompanyScoped() @RequirePermission('bank.statements.read') @Get('statements/:id') statement(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getStatement(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('bank.recon.finalize') @Put('statements/:id/balances') balances(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.setBalances(r.companyId!, id, parse(z.object({ openingBalance: bal.nullable().optional(), closingBalance: bal.nullable().optional() }), b)); }
  @CompanyScoped() @RequirePermission('bank.statements.read') @Get('statements/:id/lines') lines(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) { return this.s.listLines(r.companyId!, id, parse(z.object({ status: z.enum(['unmatched', 'matched', 'ignored']).optional() }), q).status); }
  @CompanyScoped() @RequirePermission('bank.statements.read') @Get('statements/:id/reconciliation') recon(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.reconciliation(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('bank.recon.finalize') @Post('statements/:id/finalize') finalize(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.finalize(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('bank.statements.read') @Get('lines/:id/candidates') candidates(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) { return this.s.candidates(r.companyId!, id, parse(z.object({ windowDays: z.coerce.number().int().min(0).max(60).optional() }), q).windowDays); }
  @CompanyScoped() @RequirePermission('bank.recon.match') @Post('lines/:id/match') match(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.match(r.companyId!, r.user!, id, parse(z.object({ journalLineIds: z.array(uuid).min(1).max(200) }), b).journalLineIds); }
  @CompanyScoped() @RequirePermission('bank.recon.match') @Delete('lines/:id/match') unmatch(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.unmatch(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('bank.recon.match') @Post('lines/:id/ignore') ignore(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.setIgnored(r.companyId!, id, true); }
  @CompanyScoped() @RequirePermission('bank.recon.match') @Post('lines/:id/unignore') unignore(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.setIgnored(r.companyId!, id, false); }
  @CompanyScoped() @RequirePermission('bank.recon.adjust') @Post('lines/:id/adjust') adjust(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.adjust(r.companyId!, r.user!, id, parse(z.object({ accountId: uuid, memo: z.string().max(200).nullable().optional(), costCenterId: uuid.nullable().optional() }), b)); }
  @CompanyScoped() @RequirePermission('bank.rules.manage') @Get('rules') rules(@Req() r: AuthedRequest) { return this.s.listRules(r.companyId!); }
  @CompanyScoped() @RequirePermission('bank.rules.manage') @Post('rules') createRule(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.saveRule(r.companyId!, null, parse(rule, b)); }
  @CompanyScoped() @RequirePermission('bank.rules.manage') @Put('rules/:id') updateRule(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.saveRule(r.companyId!, id, parse(rule, b)); }
  @CompanyScoped() @RequirePermission('bank.rules.manage') @Delete('rules/:id') deleteRule(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.deleteRule(r.companyId!, id); }
}
