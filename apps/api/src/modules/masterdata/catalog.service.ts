import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { convertQty, validateBarcode, validateVariantAttrs, type Symbology, type UomNode } from './catalog-rules';

const dup = (e: unknown, msg: string) => { if ((e as { code?: string }).code === '23505') throw new ConflictException(msg); throw e; };

export interface ProductInput {
  sku: string; name: string; description?: string | null; type?: 'goods' | 'service' | 'non_stock'; categoryId?: string | null; baseUomId: string;
  isPurchasable?: boolean; isSellable?: boolean; variantAttrs?: string[]; status?: 'active' | 'inactive';
}

@Injectable()
export class CatalogService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  // ---- units of measure ---------------------------------------------------------
  async listUoms(companyId: string) { return (await this.pool.query('SELECT id, code, name, base_uom_id, factor FROM md_uoms WHERE company_id = $1 ORDER BY code', [companyId])).rows; }

  async createUom(companyId: string, i: { code: string; name: string; baseUomId?: string | null; factor?: string }) {
    if (i.baseUomId) {
      const b = await this.pool.query('SELECT base_uom_id FROM md_uoms WHERE id = $1 AND company_id = $2', [i.baseUomId, companyId]);
      if (!b.rowCount) throw new BadRequestException('Base unit not found');
      if (b.rows[0].base_uom_id) throw new BadRequestException('The base unit must itself be a root unit (no chains of derived units)');
    } else if (i.factor && i.factor !== '1') throw new BadRequestException('A root unit has factor 1');
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO md_uoms (id, company_id, code, name, base_uom_id, factor) VALUES ($1,$2,$3,$4,$5,$6)', [id, companyId, i.code, i.name, i.baseUomId ?? null, i.baseUomId ? (i.factor ?? '1') : '1']); }
    catch (e) { dup(e, 'A unit with that code already exists'); }
    await this.audit.record({ entity: 'uom', entityId: id, action: 'create', after: i, companyId });
    return (await this.pool.query('SELECT id, code, name, base_uom_id, factor FROM md_uoms WHERE id = $1', [id])).rows[0];
  }

  private async unitMap(companyId: string) {
    return new Map((await this.listUoms(companyId)).map((u) => [u.id as string, { id: u.id, baseId: u.base_uom_id, factor: u.factor } as UomNode]));
  }

  async convert(companyId: string, q: { qty: string; from: string; to: string; productId?: string }) {
    const units = await this.unitMap(companyId);
    if (!units.has(q.from) || !units.has(q.to)) throw new NotFoundException('Unit not found');
    let product;
    if (q.productId) {
      const p = (await this.pool.query('SELECT base_uom_id FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [q.productId, companyId])).rows[0];
      if (!p) throw new NotFoundException('Product not found');
      const packs = new Map((await this.pool.query('SELECT uom_id, factor FROM md_product_uoms WHERE product_id = $1', [q.productId])).rows.map((r) => [r.uom_id as string, r.factor as string]));
      product = { baseUomId: p.base_uom_id as string, packs };
    }
    try { return { qty: convertQty(q.qty, q.from, q.to, units, product) }; } catch { throw new BadRequestException('Those units are not convertible'); }
  }

  // ---- categories & attributes --------------------------------------------------
  async listCategories(companyId: string) { return (await this.pool.query('SELECT id, parent_id, code, name FROM md_categories WHERE company_id = $1 AND deleted_at IS NULL ORDER BY code', [companyId])).rows; }

  async createCategory(companyId: string, i: { code: string; name: string; parentId?: string | null }) {
    if (i.parentId && !(await this.pool.query('SELECT 1 FROM md_categories WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.parentId, companyId])).rowCount) throw new BadRequestException('Parent category not found');
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO md_categories (id, company_id, parent_id, code, name) VALUES ($1,$2,$3,$4,$5)', [id, companyId, i.parentId ?? null, i.code, i.name]); }
    catch (e) { dup(e, 'A category with that code already exists'); }
    await this.audit.record({ entity: 'category', entityId: id, action: 'create', after: i, companyId });
    return { id, ...i };
  }

  async listAttributes(companyId: string) { return (await this.pool.query('SELECT id, code, name, options FROM md_attributes WHERE company_id = $1 ORDER BY code', [companyId])).rows; }

  async createAttribute(companyId: string, i: { code: string; name: string; options: string[] }) {
    if (new Set(i.options).size !== i.options.length) throw new BadRequestException('Options must be unique');
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO md_attributes (id, company_id, code, name, options) VALUES ($1,$2,$3,$4,$5)', [id, companyId, i.code, i.name, i.options]); }
    catch (e) { dup(e, 'An attribute with that code already exists'); }
    await this.audit.record({ entity: 'attribute', entityId: id, action: 'create', after: i, companyId });
    return { id, ...i };
  }

  // ---- products -----------------------------------------------------------------
  private async checkRefs(companyId: string, i: Partial<ProductInput>) {
    if (i.categoryId && !(await this.pool.query('SELECT 1 FROM md_categories WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.categoryId, companyId])).rowCount) throw new BadRequestException('Category not found');
    if (i.baseUomId && !(await this.pool.query('SELECT 1 FROM md_uoms WHERE id = $1 AND company_id = $2', [i.baseUomId, companyId])).rowCount) throw new BadRequestException('Unit not found');
    if (i.variantAttrs?.length) {
      const have = (await this.pool.query('SELECT code FROM md_attributes WHERE company_id = $1 AND code = ANY($2)', [companyId, i.variantAttrs])).rows.length;
      if (have !== new Set(i.variantAttrs).size) throw new BadRequestException('Unknown variant attribute');
    }
  }

  async createProduct(companyId: string, i: ProductInput) {
    await this.checkRefs(companyId, i);
    const id = uuidv7();
    try {
      await this.pool.query(
        `INSERT INTO md_products (id, company_id, sku, name, description, type, category_id, base_uom_id, is_purchasable, is_sellable, variant_attrs, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [id, companyId, i.sku, i.name, i.description ?? null, i.type ?? 'goods', i.categoryId ?? null, i.baseUomId, i.isPurchasable ?? true, i.isSellable ?? true, [...new Set(i.variantAttrs ?? [])], i.status ?? 'active']);
    } catch (e) { dup(e, 'A product or variant with that SKU already exists'); }
    const p = await this.getProduct(companyId, id);
    await this.audit.record({ entity: 'product', entityId: id, action: 'create', after: p, companyId });
    return p;
  }

  async listProducts(companyId: string, f: { q?: string; categoryId?: string; type?: string; status?: string }) {
    return (await this.pool.query(
      `SELECT p.id, p.sku, p.name, p.type, p.category_id, c.name AS category, u.code AS uom, p.is_purchasable, p.is_sellable, p.status, p.version,
              (SELECT count(*)::int FROM md_product_variants v WHERE v.product_id = p.id AND v.deleted_at IS NULL) AS variants
         FROM md_products p JOIN md_uoms u ON u.id = p.base_uom_id LEFT JOIN md_categories c ON c.id = p.category_id
        WHERE p.company_id = $1 AND p.deleted_at IS NULL
          AND ($2::text IS NULL OR p.name ILIKE '%' || $2 || '%' OR p.sku ILIKE '%' || $2 || '%'
               OR EXISTS (SELECT 1 FROM md_barcodes b WHERE b.product_id = p.id AND b.code = $2))
          AND ($3::uuid IS NULL OR p.category_id = $3) AND ($4::text IS NULL OR p.type = $4) AND ($5::text IS NULL OR p.status = $5)
        ORDER BY lower(p.name) LIMIT 1000`,
      [companyId, f.q?.replace(/[%_\\]/g, '\\$&') ?? null, f.categoryId ?? null, f.type ?? null, f.status ?? null])).rows;
  }

  async getProduct(companyId: string, id: string) {
    const p = (await this.pool.query(
      `SELECT p.id, p.sku, p.name, p.description, p.type, p.category_id, p.base_uom_id, p.is_purchasable, p.is_sellable, p.variant_attrs, p.status, p.version
         FROM md_products p WHERE p.id = $1 AND p.company_id = $2 AND p.deleted_at IS NULL`, [id, companyId])).rows[0];
    if (!p) throw new NotFoundException('Product not found');
    p.variants = (await this.pool.query('SELECT id, sku, attributes, status FROM md_product_variants WHERE product_id = $1 AND deleted_at IS NULL ORDER BY sku', [id])).rows;
    p.packaging = (await this.pool.query('SELECT uom_id, factor FROM md_product_uoms WHERE product_id = $1', [id])).rows;
    p.barcodes = (await this.pool.query('SELECT id, variant_id, code, symbology, uom_id FROM md_barcodes WHERE product_id = $1 ORDER BY code', [id])).rows;
    return p;
  }

  async updateProduct(companyId: string, id: string, i: Partial<ProductInput> & { version: number }) {
    const before = await this.getProduct(companyId, id);
    await this.checkRefs(companyId, i);
    if (i.variantAttrs && before.variants.length && JSON.stringify([...i.variantAttrs].sort()) !== JSON.stringify([...before.variant_attrs].sort())) throw new ConflictException('Variant attributes cannot change once variants exist');
    if (i.baseUomId && i.baseUomId !== before.base_uom_id && (before.packaging.length || before.barcodes.length)) throw new ConflictException('Base unit cannot change once packaging or barcodes exist');
    const map: Record<string, string> = { sku: 'sku', name: 'name', description: 'description', type: 'type', categoryId: 'category_id', baseUomId: 'base_uom_id', isPurchasable: 'is_purchasable', isSellable: 'is_sellable', variantAttrs: 'variant_attrs', status: 'status' };
    const vals: unknown[] = [id, companyId, i.version]; const sets: string[] = [];
    for (const [k, col] of Object.entries(map)) { const v = (i as Record<string, unknown>)[k]; if (v !== undefined) { vals.push(v); sets.push(`${col} = $${vals.length}`); } }
    if (!sets.length) return before;
    try {
      const r = await this.pool.query(`UPDATE md_products SET ${sets.join(', ')}, version = version + 1, updated_at = now() WHERE id = $1 AND company_id = $2 AND version = $3 AND deleted_at IS NULL RETURNING id`, vals);
      if (!r.rowCount) throw new ConflictException('The record was modified by someone else; reload and retry');
    } catch (e) { if (e instanceof ConflictException) throw e; dup(e, 'A product or variant with that SKU already exists'); }
    const after = await this.getProduct(companyId, id);
    await this.audit.record({ entity: 'product', entityId: id, action: 'update', before, after, companyId });
    return after;
  }

  async deleteProduct(companyId: string, id: string) {
    const before = await this.getProduct(companyId, id);
    await this.pool.query('UPDATE md_products SET deleted_at = now() WHERE id = $1', [id]);
    await this.pool.query('UPDATE md_product_variants SET deleted_at = now() WHERE product_id = $1 AND deleted_at IS NULL', [id]);
    await this.audit.record({ entity: 'product', entityId: id, action: 'delete', before, companyId });
  }

  async addVariant(companyId: string, productId: string, i: { sku: string; attributes: Record<string, string> }) {
    const p = await this.getProduct(companyId, productId);
    const defs = new Map((await this.listAttributes(companyId)).map((a) => [a.code as string, a.options as string[]]));
    const bad = validateVariantAttrs(p.variant_attrs, defs, i.attributes);
    if (bad) throw new BadRequestException(bad);
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO md_product_variants (id, company_id, product_id, sku, attributes) VALUES ($1,$2,$3,$4,$5)', [id, companyId, productId, i.sku, JSON.stringify(Object.fromEntries(Object.entries(i.attributes).sort()))]); }
    catch (e) { if ((e as { constraint?: string }).constraint === 'md_variants_attrs_uq') throw new ConflictException('That combination of attributes already exists'); dup(e, 'A product or variant with that SKU already exists'); }
    await this.audit.record({ entity: 'product_variant', entityId: id, action: 'create', after: { productId, ...i }, companyId });
    return this.getProduct(companyId, productId);
  }

  async removeVariant(companyId: string, productId: string, variantId: string) {
    const r = await this.pool.query('UPDATE md_product_variants SET deleted_at = now() WHERE id = $1 AND product_id = $2 AND company_id = $3 AND deleted_at IS NULL RETURNING id', [variantId, productId, companyId]);
    if (!r.rowCount) throw new NotFoundException('Variant not found');
    await this.pool.query('DELETE FROM md_barcodes WHERE variant_id = $1', [variantId]);
    await this.audit.record({ entity: 'product_variant', entityId: variantId, action: 'delete', companyId });
    return this.getProduct(companyId, productId);
  }

  async setPackaging(companyId: string, productId: string, uomId: string, factor: string) {
    const p = await this.getProduct(companyId, productId);
    if (uomId === p.base_uom_id) throw new BadRequestException('The base unit is already factor 1');
    if (!(await this.pool.query('SELECT 1 FROM md_uoms WHERE id = $1 AND company_id = $2', [uomId, companyId])).rowCount) throw new BadRequestException('Unit not found');
    await this.pool.query('INSERT INTO md_product_uoms (product_id, uom_id, factor) VALUES ($1,$2,$3) ON CONFLICT (product_id, uom_id) DO UPDATE SET factor = EXCLUDED.factor', [productId, uomId, factor]);
    await this.audit.record({ entity: 'product', entityId: productId, action: 'set_packaging', after: { uomId, factor }, companyId });
    return this.getProduct(companyId, productId);
  }

  async addBarcode(companyId: string, productId: string, i: { code: string; symbology: Symbology; variantId?: string | null; uomId?: string | null }) {
    await this.getProduct(companyId, productId);
    const bad = validateBarcode(i.code, i.symbology);
    if (bad) throw new BadRequestException(bad);
    if (i.variantId && !(await this.pool.query('SELECT 1 FROM md_product_variants WHERE id = $1 AND product_id = $2 AND deleted_at IS NULL', [i.variantId, productId])).rowCount) throw new BadRequestException('Variant not found');
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO md_barcodes (id, company_id, product_id, variant_id, code, symbology, uom_id) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, productId, i.variantId ?? null, i.code, i.symbology, i.uomId ?? null]); }
    catch (e) { dup(e, 'That barcode is already assigned'); }
    await this.audit.record({ entity: 'barcode', entityId: id, action: 'create', after: { productId, ...i }, companyId });
    return this.getProduct(companyId, productId);
  }

  async removeBarcode(companyId: string, productId: string, id: string) {
    const r = await this.pool.query('DELETE FROM md_barcodes WHERE id = $1 AND product_id = $2 AND company_id = $3', [id, productId, companyId]);
    if (!r.rowCount) throw new NotFoundException('Barcode not found');
    await this.audit.record({ entity: 'barcode', entityId: id, action: 'delete', companyId });
    return this.getProduct(companyId, productId);
  }

  /** Scanner lookup: barcode → product/variant/unit. */
  async lookupBarcode(companyId: string, code: string) {
    const r = (await this.pool.query(
      `SELECT b.product_id, b.variant_id, b.uom_id, p.sku, p.name, v.sku AS variant_sku FROM md_barcodes b JOIN md_products p ON p.id = b.product_id AND p.deleted_at IS NULL
         LEFT JOIN md_product_variants v ON v.id = b.variant_id WHERE b.company_id = $1 AND b.code = $2`, [companyId, code])).rows[0];
    if (!r) throw new NotFoundException('Barcode not found');
    return r;
  }
}
