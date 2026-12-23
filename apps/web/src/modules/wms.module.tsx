import { defineModule } from '../shell/module';
import { Wms } from '../wms/Wms';

export default defineModule({ id: 'wms', group: 'operations', label: 'nav.wms', permission: 'wms.waves.read', licenseModule: 'wms', component: Wms });
