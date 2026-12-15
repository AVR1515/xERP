import { defineModule } from '../shell/module';

/** Roadmap placeholders. Replace an entry with a real `<name>.module.tsx` when the phase ships. */
export default [
  defineModule({ id: 'gl', group: 'finance', label: 'nav.gl', licenseModule: 'gl', planned: true }),
  defineModule({ id: 'ap', group: 'finance', label: 'nav.ap', licenseModule: 'ap', planned: true }),
  defineModule({ id: 'ar', group: 'finance', label: 'nav.ar', licenseModule: 'ar', planned: true }),
  defineModule({ id: 'bank', group: 'finance', label: 'nav.bank', licenseModule: 'bank', planned: true }),
  defineModule({ id: 'inv', group: 'operations', label: 'nav.inv', licenseModule: 'inv', planned: true }),
  defineModule({ id: 'proc', group: 'operations', label: 'nav.proc', licenseModule: 'proc', planned: true }),
  defineModule({ id: 'sales', group: 'operations', label: 'nav.sales', licenseModule: 'sales', planned: true }),
  defineModule({ id: 'hcm', group: 'people', label: 'nav.hcm', licenseModule: 'hcm', planned: true }),
  defineModule({ id: 'grc', group: 'governance', label: 'nav.grc', licenseModule: 'grc', planned: true }),
];
