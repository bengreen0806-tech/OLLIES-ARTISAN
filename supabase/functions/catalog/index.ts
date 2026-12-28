import { cors, json, serve } from '../_shared/lib.ts';
import { orderingState } from '../_shared/schedule.ts';
import { inCategory, itemCats, listCatalog, maxQuantity, shopCategory, stockCounts } from '../_shared/shop.ts';

// Returns the sellable Square catalog grouped for the site: items with variations, image, category and stock.
// GET ?status returns only the ordering status, without calling Square, so every page can check it.
serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (new URL(req.url).searchParams.has('status')) {
    // The forms only show Turnstile once both keys are configured.
    const turnstile = Deno.env.get('TURNSTILE_SECRET_KEY') ? Deno.env.get('TURNSTILE_SITE_KEY') : undefined;
    return new Response(JSON.stringify({ ok: true, ...orderingState(), ...(turnstile ? { turnstile } : {}) }), {
      headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
    });
  }
  try {
    const objects = await listCatalog();
    const images = new Map(objects.filter(o => o.type === 'IMAGE').map(o => [o.id, o.image_data?.url]));
    const categories = new Map(objects.filter(o => o.type === 'CATEGORY').map(o => [o.id, o.category_data?.name]));
    // Only items placed in the shop category (default "Website Shop") are published, so the
    // rest of the point-of-sale menu never appears on the site.
    const { ids: shopIds, items } = inCategory(objects, shopCategory());
    // Items in the preview category (default "Farmers Market Preview") are listed on the site as in-person only, with no cart.
    const { ids: previewIds, items: previewItems } = inCategory(objects, Deno.env.get('PREVIEW_CATEGORY') ?? 'Farmers Market Preview');
    const groupIds = new Set([...shopIds, ...previewIds]);

    const stock = await stockCounts(items.flatMap(i => (i.item_data.variations ?? []).map((v: any) => v.id)));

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
            soldOut: v.item_variation_data.track_inventory ? (stock.get(v.id) ?? 0) <= 0 : false,
            // Most one cart may hold, so saved carts can be trimmed to the stock on hand.
            max: maxQuantity(v, stock)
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
