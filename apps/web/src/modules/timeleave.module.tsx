import { TimeLeave } from '../hcm/TimeLeave';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'timeleave', group: 'people', label: 'nav.timeLeave', permission: ['hcm.leave.read'], licenseModule: 'hcm', shortcut: 'x', component: TimeLeave });
