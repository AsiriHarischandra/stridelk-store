import Image from "next/image";
import Link from "next/link";
import { db } from "@/lib/db";
import { productCardInclude } from "@/lib/catalog";
import ProductCard from "@/components/ProductCard";

export default async function HomePage() {
  const [categories, featured] = await Promise.all([
    db.category.findMany({ include: { products: { take: 1, select: { imageUrl: true } } } }),
    db.product.findMany({ where: { featured: true, isActive: true }, take: 8, include: productCardInclude }),
  ]);

  return (
    <div>
      {/* Hero banner */}
      <section className="relative h-[420px] overflow-hidden">
        <Image src="/hero.jpg" alt="New season shoes" fill priority className="object-cover" />
        <div className="absolute inset-0 bg-gradient-to-r from-brand/90 to-brand/20" />
        <div className="relative mx-auto flex h-full max-w-7xl flex-col justify-center px-4 text-white">
          <p className="font-semibold uppercase tracking-widest text-accent">New season</p>
          <h1 className="mt-2 max-w-lg text-4xl font-extrabold md:text-5xl">Every step, delivered to your door.</h1>
          <p className="mt-4 max-w-md text-gray-200">Island-wide delivery by SwiftDrop. Pay cash on delivery.</p>
          <div className="mt-6 flex gap-3">
            <Link href="/products" className="rounded-md bg-accent px-6 py-3 font-semibold hover:bg-accent-dark">Shop now</Link>
            <Link href="/track" className="rounded-md border border-white px-6 py-3 font-semibold hover:bg-white/10">Track order</Link>
          </div>
        </div>
      </section>

      {/* Promo strip */}
      <section className="bg-white">
        <div className="mx-auto grid max-w-7xl gap-4 px-4 py-6 text-center text-sm md:grid-cols-3">
          <p><span className="font-bold text-brand">Island-wide delivery</span> · all 25 districts</p>
          <p><span className="font-bold text-brand">Cash on delivery</span> · pay when it arrives</p>
          <p><span className="font-bold text-brand">Live tracking</span> · powered by SwiftDrop</p>
        </div>
      </section>

      {/* Categories */}
      <section className="mx-auto max-w-7xl px-4 py-10">
        <h2 className="text-2xl font-bold">Shop by category</h2>
        <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-6">
          {categories.map((c) => (
            <Link key={c.id} href={`/category/${c.slug}`} className="group relative aspect-square overflow-hidden rounded-lg">
              {c.products[0] && (
                <Image src={c.products[0].imageUrl} alt={c.name} fill sizes="(max-width: 768px) 50vw, 16vw"
                  className="object-cover transition group-hover:scale-105" />
              )}
              <div className="absolute inset-0 flex items-end bg-gradient-to-t from-black/70 to-transparent p-3">
                <span className="font-bold text-white">{c.name}</span>
              </div>
            </Link>
          ))}
        </div>
      </section>

      {/* Featured */}
      <section className="mx-auto max-w-7xl px-4 pb-10">
        <div className="flex items-end justify-between">
          <h2 className="text-2xl font-bold">Featured shoes</h2>
          <Link href="/products" className="text-sm font-semibold text-accent hover:underline">View all →</Link>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
          {featured.map((p) => <ProductCard key={p.id} product={p} />)}
        </div>
      </section>
    </div>
  );
}