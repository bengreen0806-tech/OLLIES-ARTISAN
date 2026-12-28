import { LOCATION_ID, square } from './square.ts';

// What the website shop may sell, shared by the catalog the page shows and the checkout that charges for it.

export async function listCatalog() {
  const objects: any[] = [];
  let cursor = '';
  do {
    const data = await square(`/v2/catalog/list?types=ITEM,IMAGE,CATEGORY${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    objects.push(...(data.objects ?? []));
    cursor = data.cursor ?? '';
  } while (cursor);
  return objects;
}

export const itemCats = (d: any): string[] => (d.categories ?? []).map((c: any) => c.id).concat(d.category_id ? [d.category_id] : []);

// Live items in the named category, plus that category's ids.
export function inCategory(objects: any[], name: string) {
  const ids = new Set<string>(objects
    .filter(o => o.type === 'CATEGORY' && String(o.category_data?.name).toLowerCase() === name.toLowerCase())
    .map(o => o.id));
  const items = objects.filter(o => o.type === 'ITEM' && !o.is_deleted && !o.item_data?.is_archived &&
    itemCats(o.item_data).some(id => ids.has(id)));
  return { ids, items };
}

export const shopCategory = () => Deno.env.get('SHOP_CATEGORY') ?? 'Website Shop';

export async function stockCounts(variationIds: string[]) {
  const stock = new Map<string, number>();
  if (!variationIds.length) return stock;
  const inv = await square('/v2/inventory/counts/batch-retrieve', {
    method: 'POST',
    body: { catalog_object_ids: variationIds, location_ids: [LOCATION_ID()], states: ['IN_STOCK'] }
  });
  for (const c of inv.counts ?? []) stock.set(c.catalog_object_id, Number(c.quantity));
  return stock;
}

// Most one order may hold. Untracked variations have no inventory count, so only tracked ones can sell out.
export const maxQuantity = (v: any, stock: Map<string, number>) => v.item_variation_data.track_inventory
  ? Math.max(0, Math.min(20, Math.floor(stock.get(v.id) ?? 0)))
  : 20;
