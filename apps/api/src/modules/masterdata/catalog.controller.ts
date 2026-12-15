import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { CatalogService } from './catalog.service';

const dec = z.string().regex(/^\d{1,14}(\.\d{1,10})?$/, 'must be a positive decimal string').refine((v) => Number(v) > 0, 'must be greater than 0');
const code = z.string().regex(/^[A-Za-z0-9_.-]{1,30}$/);
const uom = z.object({ code: z.string().regex(/^[A-Za-z0-9_.-]{1,10}$/), name: z.string().trim().min(1).max(100), baseUomId: z.string().uuid().nullable().optional(), factor: dec.optional() });
const category = z.object({ code, name: z.string().trim().min(1).max(200), parentId: z.string().uuid().nullable().optional() });
const attribute = z.object({ code: z.string().regex(/^[a-z][a-z0-9_]{0,29}$/), name: z.string().trim().min(1).max(100), options: z.array(z.string().trim().min(1).max(60)).min(1).max(100) });
const product = z.object({
  sku: z.string().regex(/^[A-Za-z0-9_.\-/]{1,40}$/), name: z.string().trim().min(1).max(200), description: z.string().max(4000).nullable().optional(),
  type: z.enum(['goods', 'service', 'non_stock']).optional(), categoryId: z.string().uuid().nullable().optional(), baseUomId: z.string().uuid(),
  isPurchasable: z.boolean().optional(), isSellable: z.boolean().optional(), variantAttrs: z.array(z.string()).max(5).optional(), status: z.enum(['active', 'inactive']).optional(),
});
const variant = z.object({ sku: product.shape.sku, attributes: z.record(z.string(), z.string()) });
const barcode = z.object({ code: z.string().min(1).max(48), symbology: z.enum(['ean13', 'upca', 'code128']), variantId: z.string().uuid().nullable().optional(), uomId: z.string().uuid().nullable().optional() });

@ApiTags('masterdata')
@ApiBearerAuth()
@Controller('catalog')
export class CatalogController {
  constructor(private readonly c: CatalogService) {}
  @CompanyScoped() @RequirePermission('md.catalog.read') @Get('uoms') uoms(@Req() r: AuthedRequest) { return this.c.listUoms(r.companyId!); }
  @CompanyScoped() @RequirePermission('md.catalog.manage') @Post('uoms') createUom(@Req() r: AuthedRequest, @Body() b: unknown) { return this.c.createUom(r.companyId!, parse(uom, b)); }
  @CompanyScoped() @RequirePermission('md.catalog.read') @Get('convert')
  convert(@Req() r: AuthedRequest, @Query() q: unknown) { return this.c.convert(r.companyId!, parse(z.object({ qty: z.string().regex(/^-?\d{1,14}(\.\d{1,10})?$/), from: z.string().uuid(), to: z.string().uuid(), productId: z.string().uuid().optional() }), q)); }
  @CompanyScoped() @RequirePermission('md.catalog.read') @Get('categories') categories(@Req() r: AuthedRequest) { return this.c.listCategories(r.companyId!); }
  @CompanyScoped() @RequirePermission('md.catalog.manage') @Post('categories') createCategory(@Req() r: AuthedRequest, @Body() b: unknown) { return this.c.createCategory(r.companyId!, parse(category, b)); }
  @CompanyScoped() @RequirePermission('md.catalog.read') @Get('attributes') attributes(@Req() r: AuthedRequest) { return this.c.listAttributes(r.companyId!); }
  @CompanyScoped() @RequirePermission('md.catalog.manage') @Post('attributes') createAttribute(@Req() r: AuthedRequest, @Body() b: unknown) { return this.c.createAttribute(r.companyId!, parse(attribute, b)); }

  @CompanyScoped() @RequirePermission('md.catalog.read') @Get('products')
  products(@Req() r: AuthedRequest, @Query() q: unknown) { return this.c.listProducts(r.companyId!, parse(z.object({ q: z.string().max(100).optional(), categoryId: z.string().uuid().optional(), type: z.enum(['goods', 'service', 'non_stock']).optional(), status: z.enum(['active', 'inactive']).optional() }), q)); }
  @CompanyScoped() @RequirePermission('md.catalog.read') @Get('products/:id') product(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.c.getProduct(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('md.catalog.manage') @Post('products') createProduct(@Req() r: AuthedRequest, @Body() b: unknown) { return this.c.createProduct(r.companyId!, parse(product, b)); }
  @CompanyScoped() @RequirePermission('md.catalog.manage') @Patch('products/:id')
  updateProduct(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.c.updateProduct(r.companyId!, id, parse(product.partial().extend({ version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('md.catalog.manage') @Delete('products/:id')
  async deleteProduct(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { await this.c.deleteProduct(r.companyId!, id); return { ok: true }; }

  @CompanyScoped() @RequirePermission('md.catalog.manage') @Post('products/:id/variants')
  addVariant(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.c.addVariant(r.companyId!, id, parse(variant, b)); }
  @CompanyScoped() @RequirePermission('md.catalog.manage') @Delete('products/:id/variants/:vid')
  removeVariant(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('vid', ParseUUIDPipe) v: string) { return this.c.removeVariant(r.companyId!, id, v); }
  @CompanyScoped() @RequirePermission('md.catalog.manage') @Put('products/:id/packaging/:uomId')
  packaging(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('uomId', ParseUUIDPipe) u: string, @Body() b: unknown) { return this.c.setPackaging(r.companyId!, id, u, parse(z.object({ factor: dec }), b).factor); }
  @CompanyScoped() @RequirePermission('md.catalog.manage') @Post('products/:id/barcodes')
  addBarcode(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.c.addBarcode(r.companyId!, id, parse(barcode, b)); }
  @CompanyScoped() @RequirePermission('md.catalog.manage') @Delete('products/:id/barcodes/:bid')
  removeBarcode(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('bid', ParseUUIDPipe) b: string) { return this.c.removeBarcode(r.companyId!, id, b); }
  @CompanyScoped() @RequirePermission('md.catalog.read') @Get('barcodes/:code')
  lookup(@Req() r: AuthedRequest, @Param('code') code: string) { return this.c.lookupBarcode(r.companyId!, code.slice(0, 48)); }
}
