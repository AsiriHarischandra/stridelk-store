import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { productCardInclude } from "@/lib/catalog";
import { formatLKR } from "@/lib/money";
import SizePicker from "@/components/SizePicker";
import ProductCard from "@/components/ProductCard";

export default async function ProductPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const product = await db.product.findUnique({
    where: { slug },
    include: { category: true, variants: true },
  });
  if (!product || !product.isActive) notFound();

  // sizeUk is a string, so sort numerically ("10" must come after "9")
  const variants = [...product.variants].sort((a, b) => Number(a.sizeUk) - Number(b.sizeUk));

  const related = await db.product.findMany({
    where: { categoryId: product.categoryId, id: { not: product.id }, isActive: true },
    take: 4,
    include: productCardInclude,
  });

  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <nav className="text-sm text-gray-500">
        <Link href="/" className="hover:underline">Home</Link> /{" "}
        <Link href={`/category/${product.category.slug}`} className="hover:underline">{product.category.name}</Link> /{" "}
        <span className="text-gray-800">{product.name}</span>
      </nav>

      <div className="mt-4 grid gap-8 md:grid-cols-2">
        <div className="relative aspect-square overflow-hidden rounded-lg bg-white">
          <Image src={product.imageUrl} alt={product.name} fill priority sizes="(max-width: 768px) 100vw, 50vw" className="object-cover" />
        </div>

        <div>
          <p className="text-sm uppercase text-gray-500">{product.category.name}</p>
          <h1 className="text-3xl font-bold">{product.name}</h1>
          <p className="mt-2 text-2xl font-bold text-accent">{formatLKR(product.price)}</p>
          <p className="mt-4 text-gray-700">{product.description}</p>

          <SizePicker variants={variants} />

          <div className="mt-6 rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-700">
            <p>🚚 Delivered by <span className="font-semibold">SwiftDrop</span>, usually in 1–3 days</p>
            <p className="mt-1">💵 Cash on delivery</p>
            <p className="mt-1">📍 Track your parcel live after ordering</p>
          </div>
        </div>
      </div>

      {related.length > 0 && (
        <section className="mt-12">
          <h2 className="text-xl font-bold">You may also like</h2>
          <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-4">
            {related.map((p) => <ProductCard key={p.id} product={p} />)}
          </div>
        </section>
      )}
    </div>
  );
}