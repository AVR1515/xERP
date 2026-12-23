import { defineModule } from '../shell/module';
import { Trade } from '../trade/Trade';

export default defineModule({ id: 'trade', group: 'operations', label: 'nav.trade', permission: 'trade.imports.read', licenseModule: 'trade', component: Trade });
