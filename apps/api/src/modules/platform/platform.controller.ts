import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { parse } from '../../common/validate';
import { BadRequestException } from '@nestjs/common';
import type { AuthedRequest } from '../iam/auth.guard';
import { Authenticated, CompanyScoped, RequirePermission } from '../iam/permissions';
import { PlatformService } from './platform.service';

const entityType = z.string().regex(/^[a-z][a-z0-9_.]{1,60}$/, 'entityType must be lowercase letters, digits, "_" or "."');
const ref = z.object({ entityType, entityId: z.string().uuid() });
const tagBody = z.object({ name: z.string().trim().min(1).max(50), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() });
const commentBody = z.object({ body: z.string().trim().min(1).max(10_000), parentId: z.string().uuid().optional() });
const readBody = z.object({ ids: z.union([z.literal('all'), z.array(z.string().uuid()).min(1).max(200)]) });

@ApiTags('platform')
@ApiBearerAuth()
@Controller()
export class PlatformController {
  constructor(private readonly p: PlatformService) {}

  // ---- tags
  @CompanyScoped() @RequirePermission('platform.tags.read') @Get('tags')
  tags(@Req() r: AuthedRequest) { return this.p.listTags(r.companyId!); }
  @CompanyScoped() @RequirePermission('platform.tags.manage') @Post('tags')
  createTag(@Req() r: AuthedRequest, @Body() b: unknown) { return this.p.createTag(r.companyId!, parse(tagBody, b)); }
  @CompanyScoped() @RequirePermission('platform.tags.manage') @Patch('tags/:id')
  updateTag(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.p.updateTag(r.companyId!, id, parse(tagBody.partial(), b)); }
  @CompanyScoped() @RequirePermission('platform.tags.manage') @Delete('tags/:id')
  async deleteTag(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { await this.p.deleteTag(r.companyId!, id); return { ok: true }; }

  @CompanyScoped() @RequirePermission('platform.tags.read') @Get('records/:entityType/:entityId/tags')
  entityTags(@Req() r: AuthedRequest, @Param() p: unknown) { return this.p.entityTags(r.companyId!, parse(ref, p)); }
  @CompanyScoped() @RequirePermission('platform.tags.apply') @Post('records/:entityType/:entityId/tags/:tagId')
  tag(@Req() r: AuthedRequest, @Param() p: unknown) {
    const x = parse(ref.extend({ tagId: z.string().uuid() }), p);
    return this.p.tagEntity(r.companyId!, x, x.tagId);
  }
  @CompanyScoped() @RequirePermission('platform.tags.apply') @Delete('records/:entityType/:entityId/tags/:tagId')
  async untag(@Req() r: AuthedRequest, @Param() p: unknown) {
    const x = parse(ref.extend({ tagId: z.string().uuid() }), p);
    await this.p.untagEntity(r.companyId!, x, x.tagId);
    return { ok: true };
  }

  // ---- comments
  @CompanyScoped() @RequirePermission('platform.comments.read') @Get('records/:entityType/:entityId/comments')
  comments(@Req() r: AuthedRequest, @Param() p: unknown) { return this.p.listComments(r.companyId!, parse(ref, p)); }
  @CompanyScoped() @RequirePermission('platform.comments.write') @Post('records/:entityType/:entityId/comments')
  addComment(@Req() r: AuthedRequest, @Param() p: unknown, @Body() b: unknown) { return this.p.addComment(r.user!, r.companyId!, parse(ref, p), parse(commentBody, b)); }
  @CompanyScoped() @RequirePermission('platform.comments.write') @Patch('comments/:id')
  editComment(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.p.editComment(r.user!, r.companyId!, id, parse(commentBody.pick({ body: true }), b).body); }
  @CompanyScoped() @RequirePermission('platform.comments.write') @Delete('comments/:id')
  async deleteComment(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    await this.p.deleteComment(r.user!, r.companyId!, id, r.user!.permissions.has('platform.comments.moderate'));
    return { ok: true };
  }

  // ---- attachments (raw body upload: PUT bytes, file name in ?filename=)
  @CompanyScoped() @RequirePermission('platform.attachments.read') @Get('records/:entityType/:entityId/attachments')
  attachments(@Req() r: AuthedRequest, @Param() p: unknown) { return this.p.listAttachments(r.companyId!, parse(ref, p)); }
  @CompanyScoped() @RequirePermission('platform.attachments.write') @Post('records/:entityType/:entityId/attachments')
  upload(@Req() r: AuthedRequest, @Param() p: unknown, @Query() q: unknown) {
    const { filename } = parse(z.object({ filename: z.string().min(1).max(255) }), q);
    if (!Buffer.isBuffer(r.body)) throw new BadRequestException('Send the file as the raw request body (Content-Type: application/octet-stream or the file type)');
    const contentType = (r.headers['content-type'] ?? 'application/octet-stream').split(';')[0]?.trim().slice(0, 100) || 'application/octet-stream';
    return this.p.upload(r.user!, r.companyId!, parse(ref, p), { filename, contentType, data: r.body });
  }
  @CompanyScoped() @RequirePermission('platform.attachments.read') @Get('attachments/:id/content')
  async download(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const f = await this.p.download(r.companyId!, id);
    res.setHeader('Content-Type', f.contentType);
    // Always a download, never rendered inline from our origin (stored HTML/SVG must not run as ours).
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.send(f.data);
  }
  @CompanyScoped() @RequirePermission('platform.attachments.write') @Delete('attachments/:id')
  async deleteAttachment(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { await this.p.deleteAttachment(r.companyId!, id); return { ok: true }; }

  // ---- notifications (always the caller's own)
  @Authenticated() @Get('notifications')
  notifications(@Req() r: AuthedRequest, @Query() q: unknown) {
    const x = parse(z.object({ unread: z.enum(['true', 'false']).optional(), limit: z.coerce.number().int().optional() }), q);
    return this.p.listNotifications(r.user!.id, { unreadOnly: x.unread === 'true', limit: x.limit });
  }
  @Authenticated() @Post('notifications/read')
  async read(@Req() r: AuthedRequest, @Body() b: unknown) { await this.p.markRead(r.user!.id, parse(readBody, b).ids); return { ok: true }; }
}
