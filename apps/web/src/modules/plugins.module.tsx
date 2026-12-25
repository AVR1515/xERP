import { PluginsPage } from '../plugins/Plugins';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'plugins', group: 'administration', label: 'nav.plugins', permission: 'plugins.items.read', component: PluginsPage });
