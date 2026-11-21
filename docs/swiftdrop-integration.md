# SwiftDrop integration: configuration and testing

The integration follows plan v3.5. Each checkout gets a fresh SwiftDrop quote, which is locked for 30
minutes. The order is created with exactly that fee. Booking happens after the response, using an
idempotent merchant reference. Signed webhooks then move the order's delivery status forward.

## Flow

1. **Choose the zone.** The customer picks a district (one SwiftDrop hub per district), then one of that
   hub's enabled zones.
2. **Quote.** `getDeliveryQuote` asks `POST /api/v1/price-quotes` for a quote. The pickup zone, the chosen
   zone, the size and the weight (pairs × 800 g) are all computed on the server. The quote is saved as an
   `ACTIVE` `DeliveryQuote` for the cart.
3. **Place the order.** `placeOrder` runs one database transaction with no network call inside. It:
    - locks the cart and checks it hasn't changed;
    - validates the quote: same owner, still active, at most 30 minutes old by the database clock, the
      displayed fee equals the locked amount, and the inputs match;
    - decrements stock and creates the order with `deliveryFeeAmount` set to the quote amount;
    - consumes the quote, writes `merchantOrderReference` and empties the cart.
4. **Book.** After the response is sent (`after()`), `sendOrderToSwiftDrop` stores the request body and
   sends it to `POST /api/v1/merchant-orders`. From SwiftDrop's response it records the parcel ID, the
   tracking number and `carrierFeeAmount`, which is SwiftDrop's own fee and is never shown to customers.
5. **Track.** SwiftDrop POSTs `parcel.status-changed` to `/api/webhooks/swiftdrop`. Each event is checked
   for its `v1=` HMAC signature, deduplicated by event ID, applied in `sequence` order, and ignored once
   the order has a final status. The order page polls `/api/orders/{n}/status`.

## Database changes (apply in this order: migrate → grants → deploy)

- `20261121090000_swiftdrop_statuses`: adds enum values only.
- `20261121090100_swiftdrop_integration`: adds the new columns and tables, plus hand-written SQL:
    - the triggers `order_fee_immutable` and `quote_immutable`;
    - the `DeliveryQuote` CHECK constraints;
    - the `delivery_fee_report` view.
- Then re-run `docs/sql/grants.sql`. It revokes UPDATE on `StockRestock` and makes the view read-only.
  It must run after the migration, because it names the view.

**Check before you migrate:** run the read-only pre-check below. It must return no rows, otherwise the
new unique index on `parcelId` fails.

```sql
SELECT "parcelId", count(*) FROM "Order" WHERE "parcelId" IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
```

**V2 drift check:** after migrating your development database, run
`npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url "$SHADOW_DATABASE_URL" --exit-code`.
It should report only the hand-written objects, which Prisma doesn't model. When you create a later
migration, never accept a generated `DROP` of a trigger, CHECK or view. `tests/db/schema.test.ts` fails
if any of them is missing.

## Mock mode (default): try the whole flow locally

1. `.env`: `SWIFTDROP_MODE=mock`, `SWIFTDROP_WEBHOOK_SECRET=whsec_local_test`,
   `NEXT_PUBLIC_SITE_URL=http://localhost:3000`.
2. Apply the migrations to your development database (`npm run db:migrate:apply:dev`), then start the
   app (`npm run dev`).
3. Log in as admin. Open **Admin → Delivery zones**, press **Sync zones from SwiftDrop**, then
   **Enable all mock zones**.
4. As a customer, add shoes to the cart and go to checkout. Choose a district, then a zone. The fee
   appears, marked as a test price. Place the order.
5. The order page shows "Booking delivery", then the tracking number. The admin panel on the order page
   shows the reference, the parcel, the customer fee and SwiftDrop's fee.
6. Use the **mock courier simulator** buttons on the order page. They send real signed webhooks, so the
   status moves forward and the customer timeline updates.
7. Two optional checks:
    - **Fee difference:** set `SWIFTDROP_MOCK_BOOKING_EXTRA=100`, restart, and place an order. The
      customer fee stays the same; the admin card shows +100.00 absorbed.
    - **Routing remap:** the zone `CMB-02` is refused with 409, imitating SwiftDrop's one-zone-per-hub
      limit. An order to it becomes `conflict`. Use **Routing remap** to move it to `CMB`, then send it.

## Live mode against your local SwiftDrop (end to end)

The code-level gate `LIVE_BOOKING_ALLOWED` stays `false` until plan Phase 8. Live booking is still
allowed when `SWIFTDROP_API_URL` is `http://localhost` or `http://127.0.0.1` and the app isn't running
on Vercel. So you can test against your own SwiftDrop without opening live booking anywhere else.

1. **Prepare SwiftDrop:**
    - Run SwiftDrop locally with its normal backend.
    - In its merchant portal, register StrideLK and get it approved by an admin.
    - Create an API key (`sdk_…`).
    - Make sure the store's district hub and the customer districts you'll test have hubs, with a
      central hub or links between them (SwiftDrop's own hub admin).
2. **Register the webhook endpoint** in SwiftDrop for all 11 statuses. Use the URL
   `http://127.0.0.1:3001/api/webhooks/swiftdrop`, start SwiftDrop with
   `SWIFTDROP_WEBHOOK_ALLOW_LOCAL=true`, and run StrideLK on port 3001 (SwiftDrop's frontend uses 3000).
   Copy the `whsec_…` secret.
3. **Set StrideLK's `.env`:**
    - `SWIFTDROP_MODE=live`
    - `SWIFTDROP_API_URL=http://127.0.0.1:8080`
    - `SWIFTDROP_API_KEY=sdk_…`
    - `SWIFTDROP_WEBHOOK_SECRET=whsec_…`
    - `SWIFTDROP_ORDER_REF_PREFIX=SLKDEV-`
    - `NEXT_PUBLIC_SITE_URL=http://127.0.0.1:3001`

   Then start the app with `npm run dev -- -p 3001`.
4. **Sync zones.** Go to **Admin → Delivery zones → Sync zones from SwiftDrop**:
    - Zones whose code starts with a district code (`CMB`, `KDY-…`) are placed under that district.
      Assign any others by hand.
    - Enable only the zones SwiftDrop's hubs route.
    - Copy the warehouse zone's UUID into `STORE_PICKUP_ZONE_ID`, then restart. The pickup panel turns green.
5. **Place an order** to an enabled zone. Then check in SwiftDrop's merchant portal that the order exists
   with reference `SLKDEV-<n>`, the same weight (pairs × 800 g) and size, and the drop-off zone you chose.
   StrideLK's order page shows the tracking number, and the admin panel shows SwiftDrop's fee.
6. **Move the parcel** through pickup, hub and delivery in SwiftDrop. Each step should appear on the order
   page within about 10 seconds, and the webhook log (Admin → Webhook log) shows `PROCESSED`.
7. **Recovery checks:**
    - Stop SwiftDrop and place an order: it stays pending as `unavailable`.
    - Start SwiftDrop and press **Retry eligible pending**: the order is booked with the same reference,
      and only one parcel exists in SwiftDrop.

## Deployed environments

- Set the variables in `.env.example` per Vercel environment. Use a separate SwiftDrop merchant for each
  (D2) and a unique `SWIFTDROP_ORDER_REF_PREFIX`.
- Production with `SWIFTDROP_MODE=mock` always closes checkout (D5).
- Live booking on a deployment requires flipping `LIVE_BOOKING_ALLOWED` in its own reviewed change
  (Phase 8). Do that only after the preview checks above pass over HTTPS.
- `maxDuration = 30` is set on the checkout and admin pages and the webhook route. Verify on a preview
  deployment that the checkout Server Action and its `after()` work really get 30 s (plan Q6). If they
  don't, run retry-all on a schedule instead.

## Open items

- **B4:** how SwiftDrop bills StrideLK, including for cancelled, returned and failed parcels.
- **Q2:** the size-category rule. The existing 1 / 2–3 / 4+ pair mapping is used, and it's unconfirmed.
- **Q6:** the function duration on Vercel.
- **Q19:** there's no StrideLK-side cancel action for an unbooked order.
