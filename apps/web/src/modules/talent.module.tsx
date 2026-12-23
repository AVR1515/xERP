import { Talent } from '../hcm/Talent';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'talent', group: 'people', label: 'nav.talent', licenseModule: 'hcm', component: Talent });
