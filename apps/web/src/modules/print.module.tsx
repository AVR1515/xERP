import { PrintTemplates } from '../printing/PrintTemplates';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'print-templates', group: 'finance', label: 'nav.printTemplates', permission: 'print.templates.read', shortcut: 't', component: PrintTemplates });
