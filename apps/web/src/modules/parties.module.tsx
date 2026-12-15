import { Parties } from '../masterdata/Parties';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'parties', group: 'masterdata', label: 'nav.parties', permission: 'md.parties.read', shortcut: 'p', component: Parties });
