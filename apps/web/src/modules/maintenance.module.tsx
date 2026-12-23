import { Maintenance } from '../maintenance/Maintenance';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'maintenance', group: 'operations', label: 'nav.maintenance', permission: 'mnt.assets.read', licenseModule: 'mfg', component: Maintenance });
