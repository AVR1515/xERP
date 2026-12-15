import { defineModule } from '../shell/module';
import { Localization } from '../pages';

export default defineModule({ id: 'locale', group: 'administration', label: 'nav.locale', shortcut: 'l', component: Localization });
