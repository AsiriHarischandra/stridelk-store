import Link from "next/link";
import { db } from "@/lib/db";
import { ALL_SIZES, findProducts, type ProductFilters } from "@/lib/catalog";
import ProductCard from "./ProductCard";

const input = "rounded-md border border-gray-300 bg-white px-2 py-1.5";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-gray-600">{label}</span>
      {children}
    </label>
  );
}

export default async function ProductListing({
  title, filters, basePath, showCategoryFilter = false,
}: { title: string; filters: ProductFilters; basePath: string; showCategoryFilter?: boolean }) {
  const [products, categories] = await Promise.all([
    findProducts(filters),
    showCategoryFilter ? db.category.findMany({ orderBy: { name: "asc" } }) : Promise.resolve([]),
  ]);

  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <h1 className="text-2xl font-bold">{title}</h1>

      <form action={basePath} className="mt-4 flex flex-wrap items-end gap-3 rounded-lg bg-white p-4 text-sm shadow-sm">
        {filters.q && <input type="hidden" name="q" value={filters.q} />}
        {showCategoryFilter && (
          <Field label="Category">
            <select name="category" defaultValue={filters.category ?? ""} className={input}>
              <option value="">All</option>
              {categories.map((c) => <option key={c.id} value={c.slug}>{c.name}</option>)}
            </select>
          </Field>
        )}
        <Field label="Size (UK)">
          <select name="size" defaultValue={filters.size ?? ""} className={input}>
            <option value="">Any</option>
            {ALL_SIZES.map((s) => <option key={s} value={s}>UK {s}</option>)}
          </select>
        </Field>
        <Field label="Min price">
          <input name="min" type="number" min={0} defaultValue={filters.min} placeholder="0" className={`${input} w-28`} />
        </Field>
        <Field label="Max price">
          <input name="max" type="number" min={0} defaultValue={filters.max} placeholder="50000" className={`${input} w-28`} />
        </Field>
        <Field label="Sort by">
          <select name="sort" defaultValue={filters.sort ?? ""} className={input}>
            <option value="">Newest</option>
            <option value="price_asc">Price: low to high</option>
            <option value="price_desc">Price: high to low</option>
            <option value="name">Name A–Z</option>
          </select>
        </Field>
        <button className="rounded-md bg-brand px-4 py-2 text-white hover:bg-brand-dark">Apply</button>
        <Link href={basePath} className="px-2 py-2 text-gray-500 underline">Reset</Link>
      </form>

      <p className="mt-4 text-sm text-gray-500">{products.length} products</p>

      {products.length === 0 ? (
        <p className="mt-10 text-center text-gray-500">No shoes match your filters.</p>
      ) : (
        <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
          {products.map((p) => <ProductCard key={p.id} product={p} />)}
        </div>
      )}
    </div>
  );
}