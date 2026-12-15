import { Accounting } from '../accounting/Accounting';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'gl', group: 'finance', label: 'nav.gl', permission: 'gl.chart.read', licenseModule: 'gl', shortcut: 'j', component: Accounting });
