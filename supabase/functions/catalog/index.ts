import { cors, json } from '../_shared/lib.ts';
import { LOCATION_ID, square } from '../_shared/square.ts';

// Returns the sellable Square catalog grouped for the site: items with variations, image, category and stock.
Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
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
    const items = objects.filter(o => o.type === 'ITEM' && !o.is_deleted && !o.item_data?.is_archived
      && o.item_data?.ecom_visibility !== 'HIDDEN');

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
      const catId = d.categories?.[0]?.id ?? d.category_id;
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
            soldOut: v.item_variation_data.track_inventory ? (stock.get(v.id) ?? 0) <= 0 : false
          }))
      };
    }).filter(i => i.variations.length);

    return new Response(JSON.stringify({ ok: true, items: out }), {
      headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60' }
    });
  } catch (err) {
    console.error(err);
    return json({ ok: false }, 500);
  }
});
