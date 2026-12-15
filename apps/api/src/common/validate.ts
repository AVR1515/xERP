import { BadRequestException } from '@nestjs/common';
import type { ZodType } from 'zod';

/** Parses untrusted input with a zod schema or throws 400 with readable issues. */
export function parse<T>(schema: ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) {
    throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`));
  }
  return r.data;
}
