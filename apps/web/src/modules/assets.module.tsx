import { AssetsPage } from '../assets/Assets';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'assets', group: 'finance', label: 'nav.assets', permission: 'fa.assets.read', licenseModule: 'fa', component: AssetsPage });
