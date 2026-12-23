import { Quality } from '../qa/Quality';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'quality', group: 'operations', label: 'nav.quality', permission: 'qa.inspections.read', licenseModule: 'mfg', component: Quality });
