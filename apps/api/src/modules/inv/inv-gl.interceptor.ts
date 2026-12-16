import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, from, switchMap } from 'rxjs';
import type { AuthedRequest } from '../iam/auth.guard';
import { InvGlService } from './inv-gl.service';

/** After any successful inventory write, post the new valuation entries to the general ledger so the two never drift apart. */
@Injectable()
export class InvGlInterceptor implements NestInterceptor {
  constructor(private readonly gl: InvGlService) {}
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest & { method: string }>();
    if (req.method === 'GET' || !req.companyId) return next.handle();
    return next.handle().pipe(switchMap((body) => from(this.gl.autoPost(req.companyId!).then(() => body))));
  }
}
