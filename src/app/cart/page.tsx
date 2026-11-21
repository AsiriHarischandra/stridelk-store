import Image from "next/image";
import Link from "next/link";
import { getCart, summarizeCart, MAX_QTY_PER_LINE } from "@/lib/cart";
import { formatLKR } from "@/lib/money";
import { MAX_PAIRS } from "@/lib/swiftdrop/parcel";
import { removeCartItem, updateCartItem } from "@/app/actions/cart";

export const metadata = { title: "Your cart – StrideLK" };

export default async function CartPage() {
  const { items, subtotal, itemCount, hasStockIssue } = summarizeCart(await getCart());

  if (items.length === 0) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-16 text-center">
        <h1 className="text-2xl font-bold">Your cart is empty</h1>
        <p className="mt-2 text-gray-500">Find your next favourite pair.</p>
        <Link href="/products" className="mt-6 inline-block rounded-md bg-accent px-6 py-3 font-semibold text-white hover:bg-accent-dark">
          Start shopping
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <h1 className="text-2xl font-bold">Your cart</h1>

      <div className="mt-6 grid gap-6 md:grid-cols-3">
        <div className="space-y-3 md:col-span-2">
          {items.map((item) => {
            const v = item.variant;
            const p = v.product;
            const tooMany = item.quantity > v.stock;
            const maxQty = Math.min(v.stock, MAX_QTY_PER_LINE);

            return (
              <div key={item.id} className="flex gap-4 rounded-lg bg-white p-3 shadow-sm">
                <Link href={`/products/${p.slug}`} className="relative h-24 w-24 shrink-0 overflow-hidden rounded-md bg-gray-100">
                  <Image src={p.imageUrl} alt={p.name} fill sizes="96px" className="object-cover" />
                </Link>

                <div className="flex-1">
                  <Link href={`/products/${p.slug}`} className="font-semibold hover:underline">{p.name}</Link>
                  <p className="text-sm text-gray-500">Size UK {v.sizeUk} / EU {v.sizeEu}</p>
                  <p className="mt-1 font-bold text-accent">{formatLKR(p.price)}</p>
                  {tooMany && (
                    <p className="mt-1 text-xs text-red-600">
                      {v.stock === 0 ? "This size is now sold out. Please remove it." : `Only ${v.stock} left. Please reduce the quantity.`}
                    </p>
                  )}
                </div>

                <div className="flex flex-col items-end justify-between">
                  {/* Two buttons, one form: the clicked button sends its own value */}
                  <form action={updateCartItem} className="flex items-center rounded-md border">
                    <input type="hidden" name="itemId" value={item.id} />
                    <button name="quantity" value={item.quantity - 1} aria-label="Decrease" className="px-3 py-1 hover:bg-gray-100">−</button>
                    <span className="px-3 text-sm">{item.quantity}</span>
                    <button name="quantity" value={item.quantity + 1} aria-label="Increase" disabled={item.quantity >= maxQty}
                      className="px-3 py-1 hover:bg-gray-100 disabled:opacity-30">+</button>
                  </form>
                  <p className="text-sm font-semibold">{formatLKR(p.price * item.quantity)}</p>
                  <form action={removeCartItem}>
                    <input type="hidden" name="itemId" value={item.id} />
                    <button className="text-xs text-red-600 hover:underline">Remove</button>
                  </form>
                </div>
              </div>
            );
          })}
        </div>

        <aside className="h-fit rounded-lg bg-white p-5 shadow-sm">
          <h2 className="font-semibold">Order summary</h2>
          <div className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between"><span>Items</span><span>{itemCount}</span></div>
            <div className="flex justify-between"><span>Subtotal</span><span className="font-semibold">{formatLKR(subtotal)}</span></div>
            <div className="flex justify-between text-gray-500"><span>Delivery</span><span>Calculated at checkout</span></div>
          </div>

          {hasStockIssue ? (
            <p className="mt-5 rounded-md bg-red-50 p-3 text-center text-sm text-red-700">Fix the items marked in red to continue</p>
          ) : itemCount > MAX_PAIRS ? (
            <p className="mt-5 rounded-md bg-red-50 p-3 text-center text-sm text-red-700">
              SwiftDrop carries at most {MAX_PAIRS} pairs per order (30 kg). Please remove {itemCount - MAX_PAIRS} pair{itemCount - MAX_PAIRS > 1 ? "s" : ""}.
            </p>
          ) : (
            <Link href="/checkout" className="mt-5 block rounded-md bg-accent py-3 text-center font-semibold text-white hover:bg-accent-dark">
              Proceed to checkout
            </Link>
          )}
          <Link href="/products" className="mt-2 block text-center text-sm text-gray-500 underline">Continue shopping</Link>
          <p className="mt-4 text-center text-xs text-gray-400">🚚 Delivered by SwiftDrop</p>
        </aside>
      </div>
    </div>
  );
}