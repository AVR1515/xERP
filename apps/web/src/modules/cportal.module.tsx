import { CustomerPortal } from '../sales/CustomerPortal';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'cportal', group: 'operations', label: 'nav.cportal', permission: 'sales.portal.use', licenseModule: 'sales', shortcut: 'y', component: CustomerPortal });
