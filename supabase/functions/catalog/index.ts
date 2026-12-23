import { cors, json, serve } from '../_shared/lib.ts';
import { LOCATION_ID, square } from '../_shared/square.ts';
import { orderingState } from '../_shared/schedule.ts';

// Returns the sellable Square catalog grouped for the site: items with variations, image, category and stock.
// GET ?status returns only the ordering status, without calling Square, so every page can check it.
serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (new URL(req.url).searchParams.has('status')) {
    return new Response(JSON.stringify({ ok: true, ...orderingState() }), {
      headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
    });
  }
  try {
    const objects: any[] = [];
    let cursor = '';
    do {
      const data = await square(`/v2/catalog/list?types=ITEM,IMAGE,CATEGORY${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      objects.push(...(data.objects ?? []));
      cursor = data.cursor ?? '';
    } while (cursor);

    const images = new Map(objects.filter(o => o.type === 'IMAGE').map(o => [o.id, o.image_data?.url]));
    const categories = new Map(objects.filter(o => o.type === 'CATEGORY').map(o => [o.id, o.category_data?.name]));
    // Only items placed in the shop category (default "Website Shop") are published, so the
    // rest of the point-of-sale menu never appears on the site.
    const shopName = (Deno.env.get('SHOP_CATEGORY') ?? 'Website Shop').toLowerCase();
    const shopIds = new Set([...categories].filter(([, n]) => String(n).toLowerCase() === shopName).map(([id]) => id));
    // Items in the preview category (default "Farmers Market Preview") are listed on the site as in-person only, with no cart.
    const previewName = (Deno.env.get('PREVIEW_CATEGORY') ?? 'Farmers Market Preview').toLowerCase();
    const previewIds = new Set([...categories].filter(([, n]) => String(n).toLowerCase() === previewName).map(([id]) => id));
    const groupIds = new Set([...shopIds, ...previewIds]);
    const itemCats = (d: any): string[] => (d.categories ?? []).map((c: any) => c.id).concat(d.category_id ? [d.category_id] : []);
    const live = objects.filter(o => o.type === 'ITEM' && !o.is_deleted && !o.item_data?.is_archived);
    const items = live.filter(o => itemCats(o.item_data).some(id => shopIds.has(id)));
    const previewItems = live.filter(o => itemCats(o.item_data).some(id => previewIds.has(id)));

    const variationIds = items.flatMap(i => (i.item_data.variations ?? []).map((v: any) => v.id));
    const stock = new Map<string, number>();
    if (variationIds.length) {
      const inv = await square('/v2/inventory/counts/batch-retrieve', {
        method: 'POST',
        body: { catalog_object_ids: variationIds, location_ids: [LOCATION_ID()], states: ['IN_STOCK'] }
      });
      for (const c of inv.counts ?? []) stock.set(c.catalog_object_id, Number(c.quantity));
    }

    const out = items.map(i => {
      const d = i.item_data;
      const catId = itemCats(d).find(id => !groupIds.has(id));
      return {
        id: i.id,
        name: d.name,
        description: d.description_plaintext ?? d.description ?? '',
        category: categories.get(catId) ?? 'Other',
        image: images.get(d.image_ids?.[0]) ?? null,
        variations: (d.variations ?? [])
          .filter((v: any) => v.item_variation_data?.price_money)
          .map((v: any) => ({
            id: v.id,
            name: v.item_variation_data.name,
            price: v.item_variation_data.price_money.amount,
            // Untracked variations have no inventory count, so only tracked ones can sell out.
            soldOut: v.item_variation_data.track_inventory ? (stock.get(v.id) ?? 0) <= 0 : false,
            // Most one cart may hold, so saved carts can be trimmed to the stock on hand.
            max: v.item_variation_data.track_inventory ? Math.max(0, Math.min(20, Math.floor(stock.get(v.id) ?? 0))) : 20
          }))
      };
    }).filter(i => i.variations.length);

    const preview = previewItems.map(i => {
      const d = i.item_data;
      const prices = (d.variations ?? []).map((v: any) => v.item_variation_data?.price_money?.amount).filter((n: any) => n != null);
      return {
        name: d.name,
        description: d.description_plaintext ?? d.description ?? '',
        category: categories.get(itemCats(d).find(id => !groupIds.has(id))) ?? 'Other',
        image: images.get(d.image_ids?.[0]) ?? null,
        price: prices.length ? Math.min(...prices) : null,
        from: prices.length > 1
      };
    });

    return new Response(JSON.stringify({ ok: true, items: out, preview, ...orderingState() }), {
      headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60' }
    });
  } catch (err) {
    console.error(err);
    return json({ ok: false }, 500);
  }
});
