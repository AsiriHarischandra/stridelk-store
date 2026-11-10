import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const db = new PrismaClient();

const CATEGORIES = [
  { name: "Men", slug: "men" },
  { name: "Women", slug: "women" },
  { name: "Kids", slug: "kids" },
  { name: "Sports", slug: "sports" },
  { name: "Casual", slug: "casual" },
  { name: "Formal", slug: "formal" },
];

const UK_TO_EU: Record<string, string> = {
  "1": "33", "2": "34", "3": "35.5", "4": "37", "5": "38", "6": "39",
  "7": "40.5", "8": "42", "9": "43", "10": "44.5", "11": "45.5",
};

const SIZES: Record<string, string[]> = {
  men: ["6", "7", "8", "9", "10", "11"],
  women: ["3", "4", "5", "6", "7", "8"],
  kids: ["1", "2", "3", "4", "5"],
  sports: ["5", "6", "7", "8", "9", "10"],
  casual: ["5", "6", "7", "8", "9", "10"],
  formal: ["6", "7", "8", "9", "10", "11"],
};

// [name, categorySlug, priceLKR, featured, description]  (order = shoe-01 … shoe-24)
const PRODUCTS: [string, string, number, boolean, string][] = [
  ["Timber Work Boot", "men", 15900, true, "Tough waterproof nubuck boot with a lug sole for work and travel."],
  ["Suede Zip Ankle Boot", "men", 14500, false, "Soft suede ankle boot with a side zip and stitched sole."],
  ["Urban Combat Boot", "men", 16900, false, "Chunky lace-up boot with a grippy tread for city streets."],
  ["Classic Canvas Low", "men", 6900, true, "Timeless canvas low-top that goes with everything."],
  ["Blossom Ballet Flat", "women", 6500, true, "Floral-print ballet flat with a cushioned insole."],
  ["Bella Block Heel Boot", "women", 13500, false, "Ankle boot with a stable 6 cm block heel."],
  ["Rider Lace-Up Boot", "women", 14900, false, "Black leather lace-up boot with a chunky sole."],
  ["Serene Slingback", "women", 9900, true, "Pointed slingback in white faux leather for special days."],
  ["Mini Dash Velcro High-Top", "kids", 5900, true, "High-top with easy velcro straps so kids can dress themselves."],
  ["Super Racer Junior", "kids", 6200, false, "Lightweight knit runner for school sports days."],
  ["Little Step Sneaker", "kids", 4900, false, "Clean white everyday sneaker with a soft collar."],
  ["Splash Strap Sandal", "kids", 3500, false, "Quick-dry strap sandal for beach days and puddles."],
  ["Velocity Knit Runner", "sports", 18900, true, "Breathable knit upper with a flexible sole for road running."],
  ["Gym Flex Trainer", "sports", 13900, false, "Stable base for lifting, HIIT and court workouts."],
  ["Cloud Glide Runner", "sports", 16500, false, "Cushioned runner with a visible-air-style heel."],
  ["Court Master", "sports", 11900, false, "Classic white leather court shoe for tennis and badminton."],
  ["Weekend Chain Loafer", "casual", 10900, false, "Patent loafer with chain detail and a lug sole."],
  ["Street Hi-Top", "casual", 17900, true, "Bold colour-block high-top with ankle support."],
  ["Retro Chunky Sneaker", "casual", 12900, false, "90s-inspired chunky sneaker with mixed materials."],
  ["Pastel Dream Sneaker", "casual", 11500, false, "Layered pastel sneaker with a platform sole."],
  ["Oxford Executive", "formal", 19900, true, "Polished black leather Oxford for interviews and weddings."],
  ["Derby Classic Brown", "formal", 16900, false, "Tan leather Derby with a cushioned footbed."],
  ["Office Pump", "formal", 12500, false, "Black pointed-toe pump with a 9 cm stiletto heel."],
  ["Sparkle Kitten Heel", "formal", 13900, false, "Glitter kitten heel with a jewelled toe for evenings out."],
];

const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

async function main() {
  console.log("Clearing old data...");
  await db.$transaction([
    db.cartItem.deleteMany(),
    db.orderItem.deleteMany(),
    db.deliveryEvent.deleteMany(),
    db.order.deleteMany(),
    db.cart.deleteMany(),
    db.webhookEvent.deleteMany(),
    db.productVariant.deleteMany(),
    db.product.deleteMany(),
    db.category.deleteMany(),
  ]);

  const catId: Record<string, string> = {};
  for (const c of CATEGORIES) {
    const created = await db.category.create({ data: c });
    catId[c.slug] = created.id;
  }

  for (const [i, [name, cat, price, featured, description]] of PRODUCTS.entries()) {
    await db.product.create({
      data: {
        name,
        slug: slugify(name),
        description,
        price,
        featured,
        imageUrl:`/products/shoe-${String(i + 1).padStart(2, "0")}.jpg`,
        categoryId: catId[cat],
        variants: {
          create: SIZES[cat].map((sizeUk, j) => ({
            sizeUk,
            sizeEu: UK_TO_EU[sizeUk],
            stock: (i * 7 + j * 3) % 9, // 0–8, some sizes sold out on purpose
          })),
        },
      },
    });
  }

  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (email && password) {
    await db.user.upsert({
      where: { email },
      update: { role: "ADMIN" },
      create: { email, name: "Store Admin", role: "ADMIN", passwordHash: await bcrypt.hash(password, 10) },
    });
    console.log(`Admin user: ${email}`);
  } else {
    console.warn("ADMIN_EMAIL / ADMIN_PASSWORD not set: skipped admin user");
  }

  console.log(`Seeded ${CATEGORIES.length} categories and ${PRODUCTS.length} products.`);
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => db.$disconnect());