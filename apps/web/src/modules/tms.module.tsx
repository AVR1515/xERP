import { defineModule } from '../shell/module';
import { Transport } from '../tms/Transport';

export default defineModule({ id: 'tms', group: 'operations', label: 'nav.tms', permission: 'tms.shipments.read', licenseModule: 'tms', component: Transport });
