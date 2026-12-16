import { Sales } from '../sales/Sales';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'sales', group: 'operations', label: 'nav.sales', permission: 'sales.orders.read', licenseModule: 'sales', shortcut: 'n', component: Sales });
