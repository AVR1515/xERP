import { EdiPage } from '../edi/Edi';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'edi', group: 'administration', label: 'nav.edi', permission: 'edi.partners.read', component: EdiPage });
