/**
 * Non-destructive bootstrap: creates the demo catalogue and (optionally) one admin
 * account if they are missing. It never deletes or updates existing rows.
 *
 *   npm run db:bootstrap                                   # dry run (default, writes nothing)
 *   npm run db:bootstrap -- --apply --target=development   # create what is missing
 *
 * Production runs only from the stridelk-prod-ops workflow (its own reviewed copy).
 */
import bcrypt from "bcryptjs";
import { CATEGORIES, PRODUCTS, SIZES, UK_TO_EU, imageUrlFor, slugify, stockFor } from "./catalog-data";
import { describeTarget, fail, getOption, hasFlag, identifyDatabase, loadLocalEnv, runMain, withPrisma } from "./guard";

const MIN_ADMIN_PASSWORD = 12;
const TEST_EMAIL = /(@stridelk\.test$|\.test$|\.invalid$|\.example$|@example\.(com|org|net)$)/i;
const TARGETS = ["development", "preview", "production"] as const;

type AdminStep = "skipped" | "create" | "exists-admin";

runMain(async () => {
  loadLocalEnv();
  const apply = hasFlag("--apply");
  const targetArg = getOption("--target");
  if (targetArg !== undefined && !(TARGETS as readonly string[]).includes(targetArg)) {
    fail("--target must be development, preview or production.");
  }
  if (apply && !targetArg) fail("--apply requires --target=development|preview|production.");

  const t = await identifyDatabase({
    rejectProtected: false,
    allow: (target) => {
      if (targetArg && target.environment !== targetArg) {
        return `--target=${targetArg} does not match this database (${target.environment}).`;
      }
      if (target.environment === "production" && (process.env.GITHUB_ACTIONS !== "true" || process.env.STRIDELK_OPS !== "1")) {
        return "Production bootstrap only runs from the stridelk-prod-ops bootstrap workflow.";
      }
      return null;
    },
  });
  console.log(`Bootstrap target:\n${describeTarget(t)}\n`);

  // Admin account validation (before touching the database)
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase() ?? "";
  const password = process.env.ADMIN_PASSWORD ?? "";
  const wantsAdmin = email !== "" || password !== "";
  if (wantsAdmin) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail("ADMIN_EMAIL is missing or is not a valid email address.");
    if (password.length < MIN_ADMIN_PASSWORD) fail(`ADMIN_PASSWORD must be at least ${MIN_ADMIN_PASSWORD} characters.`);
    if (t.environment !== "development" && TEST_EMAIL.test(email)) {
      fail(`ADMIN_EMAIL uses a test/example address, which is not allowed for ${t.environment}.`);
    }
  }

  const db = t.directUrl.url;

  // Plan (read-only)
  const plan = await withPrisma(db, async (client) => {
    const [cats, prods, user] = await Promise.all([
      client.category.findMany({ select: { slug: true } }),
      client.product.findMany({ select: { slug: true, variants: { select: { sizeUk: true } } } }),
      wantsAdmin ? client.user.findUnique({ where: { email }, select: { role: true } }) : Promise.resolve(null),
    ]);
    const catSet = new Set(cats.map((c) => c.slug));
    const prodMap = new Map(prods.map((p) => [p.slug, new Set(p.variants.map((v) => v.sizeUk))]));
    let missingVariants = 0;
    for (const p of PRODUCTS) {
      const existing = prodMap.get(slugify(p.name));
      if (existing) missingVariants += SIZES[p.categorySlug].filter((s) => !existing.has(s)).length;
    }
    let admin: AdminStep = "skipped";
    if (wantsAdmin) {
      if (!user) admin = "create";
      else if (user.role === "ADMIN") admin = "exists-admin";
      else fail("ADMIN_EMAIL belongs to an existing account that is not an ADMIN. Refusing to promote an existing user.");
    }
    return {
      categories: CATEGORIES.filter((c) => !catSet.has(c.slug)).length,
      products: PRODUCTS.filter((p) => !prodMap.has(slugify(p.name))).length,
      missingVariants,
      admin,
    };
  });

  console.log("Planned changes (create-only):");
  console.log(`  categories to create        ${plan.categories}`);
  console.log(`  products to create          ${plan.products}`);
  console.log(`  missing sizes on existing   ${plan.missingVariants}`);
  console.log(`  admin account               ${plan.admin === "create" ? "create" : plan.admin === "exists-admin" ? "already an admin (unchanged)" : "skipped (ADMIN_EMAIL/ADMIN_PASSWORD not set)"}`);

  if (!apply) {
    console.log("\nDry run only. Nothing was written. Add --apply --target=<environment> to create the missing rows.");
    return 0;
  }

  const passwordHash = plan.admin === "create" ? await bcrypt.hash(password, 12) : null;

  const result = await withPrisma(db, (client) =>
    client.$transaction(
      async (tx) => {
        const cats = await tx.category.createMany({ data: CATEGORIES.map((c) => ({ ...c })), skipDuplicates: true });
        const catId = new Map((await tx.category.findMany({ select: { id: true, slug: true } })).map((c) => [c.slug, c.id]));

        const prods = await tx.product.createMany({
          data: PRODUCTS.map((p, i) => {
            const categoryId = catId.get(p.categorySlug);
            if (!categoryId) fail(`Category "${p.categorySlug}" is missing.`);
            return {
              name: p.name,
              slug: slugify(p.name),
              description: p.description,
              price: p.price,
              featured: p.featured,
              imageUrl: imageUrlFor(i),
              categoryId,
            };
          }),
          skipDuplicates: true,
        });
        const prodId = new Map((await tx.product.findMany({ select: { id: true, slug: true } })).map((p) => [p.slug, p.id]));

        const variantRows = PRODUCTS.flatMap((p, i) => {
          const productId = prodId.get(slugify(p.name));
          if (!productId) return [];
          return SIZES[p.categorySlug].map((sizeUk, j) => ({ productId, sizeUk, sizeEu: UK_TO_EU[sizeUk], stock: stockFor(i, j) }));
        });
        const variants = await tx.productVariant.createMany({ data: variantRows, skipDuplicates: true });

        let adminCreated = false;
        if (passwordHash) {
          const existing = await tx.user.findUnique({ where: { email }, select: { role: true } });
          if (existing && existing.role !== "ADMIN") fail("ADMIN_EMAIL now belongs to a non-admin account. Refusing to promote it.");
          if (!existing) {
            await tx.user.create({ data: { email, name: "Store Admin", role: "ADMIN", passwordHash } });
            adminCreated = true;
          }
        }
        return { categories: cats.count, products: prods.count, variants: variants.count, adminCreated };
      },
      { timeout: 60_000, maxWait: 15_000 },
    ),
  );

  console.log("\nApplied (create-only, one transaction):");
  console.log(`  categories created   ${result.categories}`);
  console.log(`  products created     ${result.products}`);
  console.log(`  sizes created        ${result.variants}`);
  console.log(`  admin created        ${result.adminCreated ? "yes" : "no"}`);
  return 0;
});
