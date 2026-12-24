import { NoCodePage } from '../nocode/NoCode';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'nocode', group: 'administration', label: 'nav.nocode', permission: 'nocode.rules.read', component: NoCodePage });
