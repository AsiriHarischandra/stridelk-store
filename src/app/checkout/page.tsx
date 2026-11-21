import Link from "next/link";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getCart, summarizeCart } from "@/lib/cart";
import { effectiveCheckoutMode } from "@/lib/checkout-mode";
import { districtByCode } from "@/lib/districts";
import { getSession } from "@/lib/session";
import { currentMode } from "@/lib/swiftdrop/client";
import { MAX_PAIRS } from "@/lib/swiftdrop/parcel";
import { selectableHubs } from "@/lib/swiftdrop/zones";
import CheckoutForm from "@/components/CheckoutForm";

export const metadata = { title: "Checkout – StrideLK" };
export const dynamic = "force-dynamic";
// placeOrder runs in this segment; its after() booking counts against this duration (plan Q6: verify on Vercel)
export const maxDuration = 30;

export default async function CheckoutPage() {
  const { items, subtotal, itemCount, hasStockIssue } = summarizeCart(await getCart());
  if (items.length === 0 || hasStockIssue || itemCount > MAX_PAIRS) redirect("/cart");

  const session = await getSession();
  if (effectiveCheckoutMode(session) !== "open") {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 text-center">
        <h1 className="text-2xl font-bold">Checkout is closed</h1>
        <p className="mt-2 text-gray-600">We&apos;re not taking orders right now. Please check back soon.</p>
        <Link href="/cart" className="mt-6 inline-block text-accent underline">Back to cart</Link>
      </div>
    );
  }

  const user = session
    ? await db.user.findUnique({ where: { id: session.userId }, select: { name: true, email: true, phone: true } })
    : null;
  const hubs = (await selectableHubs())
    .map((h) => ({ id: h.id, district: districtByCode(h.districtCode)?.name ?? h.districtCode, province: districtByCode(h.districtCode)?.province ?? "" }))
    .sort((a, b) => a.district.localeCompare(b.district));

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <h1 className="text-2xl font-bold">Checkout</h1>
      {!session && (
        <p className="mt-1 text-sm text-gray-500">
          Checking out as a guest ·{" "}
          <Link href="/login?next=/checkout" className="text-accent underline">Log in</Link> to save this order to your account
        </p>
      )}
      {hubs.length === 0 ? (
        <p className="mt-6 rounded-md bg-amber-50 p-4 text-sm text-amber-800">
          Delivery isn&apos;t available to any district right now. Please try again later.
        </p>
      ) : (
        <CheckoutForm
          items={items.map((i) => ({
            id: i.id, name: i.variant.product.name, sizeUk: i.variant.sizeUk, quantity: i.quantity,
            lineTotal: i.variant.product.price * i.quantity,
          }))}
          subtotal={subtotal}
          hubs={hubs}
          testPrices={currentMode() === "mock"}
          defaults={{ customerName: user?.name, email: user?.email, phone: user?.phone ?? undefined }}
        />
      )}
    </div>
  );
}
