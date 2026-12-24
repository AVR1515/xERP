import { ClosingPage } from '../closing/Closing';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'closing', group: 'finance', label: 'nav.closing', permission: 'gl.close.read', licenseModule: 'gl', component: ClosingPage });
