import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export interface RequestStore {
  requestId: string;
  ip?: string;
  actor?: { id: string; email: string };
  companyId?: string;
}

export const requestContext = new AsyncLocalStorage<RequestStore>();
export const currentContext = (): RequestStore | undefined => requestContext.getStore();

/** Opens a per-request store; the auth guard fills in actor and active company. */
export function contextMiddleware(req: Request, _res: Response, next: NextFunction) {
  requestContext.run({ requestId: randomUUID(), ip: req.ip }, next);
}
