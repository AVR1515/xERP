import { createHmac, timingSafeEqual } from 'node:crypto';

export interface ShopOrder { externalId: string; number: string; email: string | null; customerName: string | null; currency: string | null; lines: { sku: string | null; qty: string; price: string | null; title: string }[]; shippingNote: string | null }
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
const pos = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? String(n) : null; };
export function mapShopifyOrder(p: Record<string, unknown>): ShopOrder {
  if (p.id === undefined || p.id === null) throw new Error('Not a Shopify order: missing id');
  const c = (p.customer ?? {}) as Record<string, unknown>; const ship = (p.shipping_address ?? {}) as Record<string, unknown>;
  return { externalId: String(p.id), number: str(p.name) ?? String(p.order_number ?? p.id), email: str(p.email ?? c.email)?.toLowerCase() ?? null, customerName: [c.first_name, c.last_name].filter(Boolean).join(' ') || null, currency: str(p.currency),
    lines: arr(p.line_items).map((l) => ({ sku: str(l.sku)?.trim() || null, qty: pos(l.quantity) ?? '0', price: str(l.price), title: str(l.title) ?? str(l.name) ?? 'Item' })), shippingNote: [ship.address1, ship.city, ship.province_code, ship.zip].filter(Boolean).join(', ') || null };
}
export function mapWooOrder(p: Record<string, unknown>): ShopOrder {
  if (p.id === undefined || p.id === null) throw new Error('Not a WooCommerce order: missing id');
  const b = (p.billing ?? {}) as Record<string, unknown>; const ship = (p.shipping ?? {}) as Record<string, unknown>;
  return { externalId: String(p.id), number: str(p.number) ?? String(p.id), email: str(b.email)?.toLowerCase() ?? null, customerName: [b.first_name, b.last_name].filter(Boolean).join(' ') || null, currency: str(p.currency),
    lines: arr(p.line_items).map((l) => ({ sku: str(l.sku)?.trim() || null, qty: pos(l.quantity) ?? '0', price: str(l.price), title: str(l.name) ?? 'Item' })), shippingNote: [ship.address_1, ship.city, ship.state, ship.postcode].filter(Boolean).join(', ') || null };
}
/** Shopify and WooCommerce both sign the raw body with HMAC-SHA256 and send it base64-encoded. */
export function verifyShopSignature(secret: string, rawBody: Buffer | string, signature: string | undefined): boolean {
  if (!signature) return false; const expected = createHmac('sha256', secret).update(rawBody).digest(); let given: Buffer; try { given = Buffer.from(signature.trim(), 'base64'); } catch { return false; }
  return given.length === expected.length && timingSafeEqual(given, expected);
}
export const SIGNATURE_HEADER = { shopify: 'x-shopify-hmac-sha256', woocommerce: 'x-wc-webhook-signature' } as const;
