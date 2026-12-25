import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { loadConfig } from './config';
import { DbModule } from './db/db.module';
import { AuditModule } from './modules/audit/audit.module';
import { LocaleModule } from './modules/locale/locale.module';
import { LicensingModule } from './modules/licensing/licensing.module';
import { TaxModule } from './modules/tax/tax.module';
import { ApModule } from './modules/ap/ap.module';
import { BankModule } from './modules/bank/bank.module';
import { InvModule } from './modules/inv/inv.module';
import { ReportsModule } from './modules/reports/reports.module';
import { HcmModule } from './modules/hcm/hcm.module';
import { MfgModule } from './modules/mfg/mfg.module';
import { MntModule } from './modules/maintenance/mnt.module';
import { QaModule } from './modules/qa/qa.module';
import { WmsModule } from './modules/wms/wms.module';
import { TmsModule } from './modules/tms/tms.module';
import { TradeModule } from './modules/trade/trade.module';
import { CrmModule } from './modules/crm/crm.module';
import { SvcModule } from './modules/service/svc.module';
import { PrjModule } from './modules/projects/prj.module';
import { CtrModule } from './modules/contracts/ctr.module';
import { FaModule } from './modules/assets/fa.module';
import { BudModule } from './modules/budgets/bud.module';
import { TrModule } from './modules/treasury/tr.module';
import { ConModule } from './modules/consolidation/con.module';
import { EdiModule } from './modules/edi/edi.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { GrcModule } from './modules/grc/grc.module';
import { PacksModule } from './modules/packs/packs.module';
import { PosModule } from './modules/pos/pos.module';
import { SalesModule } from './modules/sales/sales.module';
import { ProcModule } from './modules/proc/proc.module';
import { FinReportsModule } from './modules/finreports/finreports.module';
import { PrintModule } from './modules/print/print.module';
import { ArModule } from './modules/ar/ar.module';
import { GlModule } from './modules/gl/gl.module';
import { MasterdataModule } from './modules/masterdata/masterdata.module';
import { PortalHubModule } from './modules/portal/portal.module';
import { PluginsModule } from './modules/plugins/plugins.module';
import { NoCodeModule } from './modules/nocode/nocode.module';
import { WorkflowModule } from './modules/workflow/workflow.module';
import { PlatformModule } from './modules/platform/platform.module';
import { OrgModule } from './modules/org/org.module';
import { IamModule } from './modules/iam/iam.module';
import { HealthController } from './health/health.controller';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: loadConfig().LOG_LEVEL,
        redact: ['req.headers.authorization', 'req.headers.cookie'],
      },
    }),
    DbModule,
    AuditModule,
    LicensingModule,
    IamModule,
    OrgModule,
    LocaleModule,
    PlatformModule,
    WorkflowModule,
    NoCodeModule,
    PluginsModule,
    PortalHubModule,
    MasterdataModule,
    GlModule,
    TaxModule,
    ApModule,
    ArModule, BankModule, InvModule, ProcModule, SalesModule, PosModule, HcmModule, MfgModule,
    QaModule, MntModule, WmsModule, TmsModule, TradeModule, CrmModule, SvcModule, PrjModule, CtrModule, FaModule, BudModule, TrModule, ConModule, PacksModule, GrcModule, EdiModule, IntegrationsModule, ReportsModule, FinReportsModule, PrintModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
