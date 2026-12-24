import { IntegrationsPage } from '../integrations/Integrations';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'integrations', group: 'administration', label: 'nav.integrations', permission: 'int.webhooks.read', component: IntegrationsPage });
