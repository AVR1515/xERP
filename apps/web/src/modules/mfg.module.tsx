import { Mfg } from '../mfg/Mfg';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'mfg', group: 'operations', label: 'nav.mfg', permission: 'mfg.bom.read', licenseModule: 'mfg', component: Mfg });
