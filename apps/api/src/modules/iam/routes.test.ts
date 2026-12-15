import { RequestMethod } from '@nestjs/common';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, Reflector } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/test-app';
import { AUTHENTICATED_KEY, PERMISSIONS_KEY, PUBLIC_KEY } from './permissions';

describe('access declarations', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => { ctx = await createTestApp(); });
  afterAll(async () => ctx.close());

  it('every HTTP handler declares @Public, @Authenticated or @RequirePermission', () => {
    const discovery = ctx.app.get(DiscoveryService, { strict: false });
    const reflector = ctx.app.get(Reflector);
    const undeclared: string[] = [];
    let checked = 0;
    for (const w of discovery.getControllers()) {
      const proto = w.instance && Object.getPrototypeOf(w.instance);
      if (!proto) continue;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = proto[name];
        if (typeof handler !== 'function' || reflector.get(PATH_METADATA, handler) === undefined) continue;
        if (reflector.get(METHOD_METADATA, handler) === undefined) continue;
        checked++;
        const targets = [handler, w.metatype as never];
        const ok = reflector.getAllAndOverride(PUBLIC_KEY, targets) || reflector.getAllAndOverride(AUTHENTICATED_KEY, targets) || reflector.getAllAndOverride(PERMISSIONS_KEY, targets);
        if (!ok) undeclared.push(`${RequestMethod[reflector.get(METHOD_METADATA, handler)]} ${w.metatype?.name}.${name}`);
      }
    }
    expect(checked).toBeGreaterThan(10);
    expect(undeclared).toEqual([]);
  });
});
