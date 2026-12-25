import { PortalHubPage } from '../portal/PortalHub';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'portalhub', group: 'operations', label: 'nav.portalhub', permission: 'portal.hub.use', component: PortalHubPage });
