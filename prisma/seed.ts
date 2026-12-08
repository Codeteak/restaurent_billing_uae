import { PrismaClient, Role } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

type SeedProduct = {
  sku: string;
  name: string;
  nameAlt: string;
  category: string;
  price: number;
  taxInclusive?: boolean;
  description?: string;
};

const products: SeedProduct[] = [
  // Hot Drinks
  { sku: "HD-001", name: "Karak Chai", nameAlt: "شاي كرك", category: "Hot Drinks", price: 5.0, description: "Traditional UAE karak tea" },
  { sku: "HD-002", name: "Arabic Coffee", nameAlt: "قهوة عربية", category: "Hot Drinks", price: 8.0, description: "Light Arabic coffee with cardamom" },
  { sku: "HD-003", name: "Cappuccino", nameAlt: "كابتشينو", category: "Hot Drinks", price: 16.0 },
  { sku: "HD-004", name: "Espresso", nameAlt: "إسبريسو", category: "Hot Drinks", price: 12.0 },
  { sku: "HD-005", name: "Latte", nameAlt: "لاتيه", category: "Hot Drinks", price: 18.0 },
  { sku: "HD-006", name: "Turkish Coffee", nameAlt: "قهوة تركية", category: "Hot Drinks", price: 14.0 },
  { sku: "HD-007", name: "Mint Tea", nameAlt: "شاي بالنعناع", category: "Hot Drinks", price: 7.0 },
  { sku: "HD-008", name: "Hot Chocolate", nameAlt: "شوكولاتة ساخنة", category: "Hot Drinks", price: 18.0 },

  // Cold Drinks
  { sku: "CD-001", name: "Fresh Lemon Mint", nameAlt: "ليمون بالنعناع", category: "Cold Drinks", price: 15.0 },
  { sku: "CD-002", name: "Fresh Orange Juice", nameAlt: "عصير برتقال طازج", category: "Cold Drinks", price: 18.0 },
  { sku: "CD-003", name: "Mango Lassi", nameAlt: "مانجو لاسي", category: "Cold Drinks", price: 16.0 },
  { sku: "CD-004", name: "Iced Latte", nameAlt: "آيس لاتيه", category: "Cold Drinks", price: 19.0 },
  { sku: "CD-005", name: "Soft Drink Can", nameAlt: "مشروب غازي", category: "Cold Drinks", price: 6.0 },
  { sku: "CD-006", name: "Mineral Water 330ml", nameAlt: "مياه معدنية", category: "Cold Drinks", price: 3.0 },
  { sku: "CD-007", name: "Ayran", nameAlt: "عيران", category: "Cold Drinks", price: 8.0 },
  { sku: "CD-008", name: "Avocado Smoothie", nameAlt: "سموثي أفوكادو", category: "Cold Drinks", price: 22.0 },

  // Appetizers / Mezze
  { sku: "AP-001", name: "Hummus", nameAlt: "حمص", category: "Appetizers", price: 14.0, description: "Classic chickpea hummus" },
  { sku: "AP-002", name: "Mutabbal", nameAlt: "متبل", category: "Appetizers", price: 15.0 },
  { sku: "AP-003", name: "Fattoush", nameAlt: "فتوش", category: "Appetizers", price: 18.0 },
  { sku: "AP-004", name: "Tabbouleh", nameAlt: "تبولة", category: "Appetizers", price: 18.0 },
  { sku: "AP-005", name: "Falafel Plate (6pcs)", nameAlt: "فلافل", category: "Appetizers", price: 16.0 },
  { sku: "AP-006", name: "Mixed Pickles", nameAlt: "مخلل مشكل", category: "Appetizers", price: 8.0 },
  { sku: "AP-007", name: "Garlic Sauce Cup", nameAlt: "صلصة ثوم", category: "Appetizers", price: 4.0 },
  { sku: "AP-008", name: "French Fries", nameAlt: "بطاطس مقلية", category: "Appetizers", price: 12.0 },

  // Grill / Shawarma
  { sku: "GR-001", name: "Chicken Shawarma Sandwich", nameAlt: "شاورما دجاج ساندويش", category: "Grill", price: 18.0 },
  { sku: "GR-002", name: "Meat Shawarma Sandwich", nameAlt: "شاورما لحم ساندويش", category: "Grill", price: 20.0 },
  { sku: "GR-003", name: "Chicken Shawarma Plate", nameAlt: "صحن شاورما دجاج", category: "Grill", price: 32.0 },
  { sku: "GR-004", name: "Mixed Grill Plate", nameAlt: "مشويات مشكلة", category: "Grill", price: 55.0 },
  { sku: "GR-005", name: "Chicken Tikka", nameAlt: "دجاج تكا", category: "Grill", price: 38.0 },
  { sku: "GR-006", name: "Lamb Kofta", nameAlt: "كفتة لحم", category: "Grill", price: 42.0 },
  { sku: "GR-007", name: "Grilled Chicken Half", nameAlt: "نصف دجاجة مشوية", category: "Grill", price: 35.0 },
  { sku: "GR-008", name: "Shish Tawook", nameAlt: "شيش طاووق", category: "Grill", price: 36.0 },

  // Mandi / Rice
  { sku: "MD-001", name: "Chicken Mandi", nameAlt: "مندي دجاج", category: "Rice & Mandi", price: 38.0, description: "Hawaij-spiced mandi rice" },
  { sku: "MD-002", name: "Lamb Mandi", nameAlt: "مندي لحم", category: "Rice & Mandi", price: 55.0 },
  { sku: "MD-003", name: "Chicken Kabsa", nameAlt: "كبسة دجاج", category: "Rice & Mandi", price: 40.0 },
  { sku: "MD-004", name: "Biryani Chicken", nameAlt: "برياني دجاج", category: "Rice & Mandi", price: 28.0 },
  { sku: "MD-005", name: "Biryani Mutton", nameAlt: "برياني لحم", category: "Rice & Mandi", price: 35.0 },
  { sku: "MD-006", name: "Vegetable Biryani", nameAlt: "برياني خضار", category: "Rice & Mandi", price: 22.0 },
  { sku: "MD-007", name: "Machboos Chicken", nameAlt: "مجبوس دجاج", category: "Rice & Mandi", price: 42.0 },
  { sku: "MD-008", name: "Plain Rice", nameAlt: "أرز أبيض", category: "Rice & Mandi", price: 8.0 },

  // Indian
  { sku: "IN-001", name: "Butter Chicken", nameAlt: "زبدة دجاج", category: "Indian", price: 32.0 },
  { sku: "IN-002", name: "Chicken Curry", nameAlt: "كاري دجاج", category: "Indian", price: 28.0 },
  { sku: "IN-003", name: "Dal Tadka", nameAlt: "دال تادكا", category: "Indian", price: 18.0 },
  { sku: "IN-004", name: "Paneer Butter Masala", nameAlt: "بانيير مسالا", category: "Indian", price: 30.0 },
  { sku: "IN-005", name: "Garlic Naan", nameAlt: "نان بالثوم", category: "Indian", price: 6.0 },
  { sku: "IN-006", name: "Butter Naan", nameAlt: "نان بالزبدة", category: "Indian", price: 5.0 },
  { sku: "IN-007", name: "Chicken Paratha Roll", nameAlt: "رول باراثا دجاج", category: "Indian", price: 18.0 },
  { sku: "IN-008", name: "Masala Dosa", nameAlt: "ماسالا دوسا", category: "Indian", price: 20.0 },

  // Chinese / Asian
  { sku: "CH-001", name: "Chicken Fried Rice", nameAlt: "أرز مقلي بالدجاج", category: "Chinese", price: 24.0 },
  { sku: "CH-002", name: "Veg Fried Rice", nameAlt: "أرز مقلي بالخضار", category: "Chinese", price: 18.0 },
  { sku: "CH-003", name: "Chicken Manchurian", nameAlt: "دجاج منشوري", category: "Chinese", price: 28.0 },
  { sku: "CH-004", name: "Chili Chicken", nameAlt: "دجاج تشيلي", category: "Chinese", price: 30.0 },
  { sku: "CH-005", name: "Hakka Noodles", nameAlt: "نودلز هاكا", category: "Chinese", price: 22.0 },
  { sku: "CH-006", name: "Spring Rolls (4pcs)", nameAlt: "سبرينغ رول", category: "Chinese", price: 14.0 },
  { sku: "CH-007", name: "Sweet & Sour Chicken", nameAlt: "دجاج حلو حامض", category: "Chinese", price: 32.0 },
  { sku: "CH-008", name: "Hot & Sour Soup", nameAlt: "شوربة حارة حامضة", category: "Chinese", price: 16.0 },

  // Seafood
  { sku: "SF-001", name: "Grilled Hammour", nameAlt: "هامور مشوي", category: "Seafood", price: 65.0 },
  { sku: "SF-002", name: "Fish & Chips", nameAlt: "سمك وبطاطس", category: "Seafood", price: 42.0 },
  { sku: "SF-003", name: "Shrimp Fried Rice", nameAlt: "أرز مقلي بالروبيان", category: "Seafood", price: 35.0 },
  { sku: "SF-004", name: "Grilled Prawns", nameAlt: "روبيان مشوي", category: "Seafood", price: 55.0 },
  { sku: "SF-005", name: "Fish Biryani", nameAlt: "برياني سمك", category: "Seafood", price: 38.0 },

  // Burgers / Fast
  { sku: "BG-001", name: "Classic Beef Burger", nameAlt: "برجر لحم", category: "Burgers", price: 28.0 },
  { sku: "BG-002", name: "Chicken Burger", nameAlt: "برجر دجاج", category: "Burgers", price: 24.0 },
  { sku: "BG-003", name: "Cheese Burger Meal", nameAlt: "وجبة برجر جبن", category: "Burgers", price: 35.0 },
  { sku: "BG-004", name: "Crispy Chicken Wrap", nameAlt: "راب دجاج مقرمش", category: "Burgers", price: 22.0 },
  { sku: "BG-005", name: "Loaded Nachos", nameAlt: "ناتشوز", category: "Burgers", price: 26.0 },

  // Desserts
  { sku: "DS-001", name: "Kunafa", nameAlt: "كنافة", category: "Desserts", price: 22.0 },
  { sku: "DS-002", name: "Baklava (3pcs)", nameAlt: "بقلاوة", category: "Desserts", price: 15.0 },
  { sku: "DS-003", name: "Umm Ali", nameAlt: "أم علي", category: "Desserts", price: 18.0 },
  { sku: "DS-004", name: "Chocolate Brownie", nameAlt: "براوني شوكولاتة", category: "Desserts", price: 16.0 },
  { sku: "DS-005", name: "Ice Cream Scoop", nameAlt: "آيس كريم", category: "Desserts", price: 10.0 },
  { sku: "DS-006", name: "Basbousa", nameAlt: "بسبوسة", category: "Desserts", price: 12.0 },
  { sku: "DS-007", name: "Date Cake", nameAlt: "كيك تمر", category: "Desserts", price: 14.0 },

  // Breakfast
  { sku: "BF-001", name: "Foul Medames", nameAlt: "فول مدمس", category: "Breakfast", price: 14.0 },
  { sku: "BF-002", name: "Shakshuka", nameAlt: "شكشوكة", category: "Breakfast", price: 18.0 },
  { sku: "BF-003", name: "Egg Sandwich", nameAlt: "ساندويش بيض", category: "Breakfast", price: 12.0 },
  { sku: "BF-004", name: "Cheese Manakish", nameAlt: "مناقيش جبن", category: "Breakfast", price: 12.0 },
  { sku: "BF-005", name: "Zaatar Manakish", nameAlt: "مناقيش زعتر", category: "Breakfast", price: 10.0 },
  { sku: "BF-006", name: "Omelette Plate", nameAlt: "صحن أومليت", category: "Breakfast", price: 16.0 },
];

async function main() {
  const adminPass = await bcrypt.hash(process.env.SEED_ADMIN_PASSWORD || "admin123", 10);
  const cashierPin = await bcrypt.hash(process.env.SEED_CASHIER_PIN || "1234", 8);
  const cashier2Pin = await bcrypt.hash("5678", 8);

  await prisma.user.upsert({
    where: { email: "admin@yaadro.ae" },
    update: {},
    create: {
      name: "Shop Owner",
      email: "admin@yaadro.ae",
      passwordHash: adminPass,
      role: Role.ADMIN,
    },
  });

  await prisma.user.upsert({
    where: { email: "cashier1@yaadro.ae" },
    update: {},
    create: {
      name: "Cashier One",
      email: "cashier1@yaadro.ae",
      pinHash: cashierPin,
      role: Role.CASHIER,
    },
  });

  await prisma.user.upsert({
    where: { email: "cashier2@yaadro.ae" },
    update: {},
    create: {
      name: "Cashier Two",
      email: "cashier2@yaadro.ae",
      pinHash: cashier2Pin,
      role: Role.CASHIER,
    },
  });

  await prisma.shopSettings.upsert({
    where: { id: "default" },
    update: {},
    create: {
      id: "default",
      shopName: "Yaadro Kitchen",
      shopNameAr: "مطبخ يادرو",
      address: "Al Quoz, Dubai, United Arab Emirates",
      phone: "+97145000000",
      trn: "100000000000003",
      defaultTaxRate: 5.0,
      currency: "AED",
      paperWidth: "MM_80",
      printMode: "SYSTEM",
    },
  });

  for (const p of products) {
    await prisma.product.upsert({
      where: { sku: p.sku },
      update: {
        name: p.name,
        nameAlt: p.nameAlt,
        category: p.category,
        price: p.price,
        taxRate: 5,
        taxInclusive: p.taxInclusive ?? true,
        isActive: true,
        description: p.description ?? null,
      },
      create: {
        sku: p.sku,
        name: p.name,
        nameAlt: p.nameAlt,
        category: p.category,
        price: p.price,
        taxRate: 5,
        taxInclusive: p.taxInclusive ?? true,
        isActive: true,
        description: p.description ?? null,
      },
    });
  }

  console.log(`Seeded ${products.length} UAE restaurant products, 3 users, shop settings.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
