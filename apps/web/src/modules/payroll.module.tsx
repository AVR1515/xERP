import { Payroll } from '../hcm/Payroll';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'payroll', group: 'people', label: 'nav.payroll', permission: ['hcm.payroll.read'], licenseModule: 'hcm', shortcut: 'z', component: Payroll });
