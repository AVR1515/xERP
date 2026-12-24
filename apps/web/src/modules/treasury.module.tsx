import { TreasuryPage } from '../treasury/Treasury';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'treasury', group: 'finance', label: 'nav.treasury', permission: 'tr.forecast.read', licenseModule: 'tr', component: TreasuryPage });
