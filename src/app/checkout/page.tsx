import Link from "next/link";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getCart, summarizeCart } from "@/lib/cart";
import { storePickup } from "@/lib/orders";
import { getSession } from "@/lib/session";
import CheckoutForm from "@/components/CheckoutForm";

export const metadata = { title: "Checkout – StrideLK" };

export default async function CheckoutPage() {
  const { items, subtotal, hasStockIssue } = summarizeCart(await getCart());
  if (items.length === 0 || hasStockIssue) redirect("/cart");

  const session = await getSession();
  const user = session
    ? await db.user.findUnique({ where: { id: session.userId }, select: { name: true, email: true, phone: true } })
    : null;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <h1 className="text-2xl font-bold">Checkout</h1>
      {!session && (
        <p className="mt-1 text-sm text-gray-500">
          Checking out as a guest ·{" "}
          <Link href="/login?next=/checkout" className="text-accent underline">Log in</Link> to save this order to your account
        </p>
      )}
      <CheckoutForm
        items={items.map((i) => ({
          id: i.id,
          name: i.variant.product.name,
          sizeUk: i.variant.sizeUk,
          quantity: i.quantity,
          lineTotal: i.variant.product.price * i.quantity,
        }))}
        subtotal={subtotal}
        pickupDistrict={storePickup().district}
        defaults={{ customerName: user?.name, email: user?.email, phone: user?.phone ?? undefined }}
      />
    </div>
  );
}