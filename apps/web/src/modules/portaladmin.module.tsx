import { PortalAdminPage } from '../portal/PortalHub';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'portaladmin', group: 'administration', label: 'nav.portaladmin', permission: 'portal.users.manage', component: PortalAdminPage });
