import { PrismaClient } from "@prisma/client";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import path from "path";

const prisma = new PrismaClient();

const {
  R2_ACCOUNT_ID,
  R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY,
  R2_BUCKET_NAME,
  R2_PUBLIC_URL,
} = process.env;

if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME || !R2_PUBLIC_URL) {
  console.error("Missing R2 environment variables. Please set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME, and R2_PUBLIC_URL.");
  process.exit(1);
}

const publicBase = R2_PUBLIC_URL.replace(/\/+$/, "");
const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
  },
});

const urlCache = new Map();

async function migrateUrl(url) {
  if (!url || !url.includes(".public.blob.vercel-storage.com")) {
    return url;
  }
  if (urlCache.has(url)) {
    return urlCache.get(url);
  }

  try {
    const res = await fetch(url);
    if (!res.ok) {
      console.warn(`Skipping (${res.status}): ${url}`);
      return url;
    }

    const contentType = res.headers.get("content-type") || "image/jpeg";
    const buffer = Buffer.from(await res.arrayBuffer());
    const urlPath = new URL(url).pathname.replace(/^\/+/, "");
    const key = urlPath || `uploads/images/${Date.now()}${path.extname(url) || ".jpg"}`;

    await s3.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET_NAME,
        Key: key,
        Body: buffer,
        ContentType: contentType,
      })
    );

    const newUrl = `${publicBase}/${key}`;
    urlCache.set(url, newUrl);
    console.log(`Migrated: ${url} -> ${newUrl}`);
    return newUrl;
  } catch (err) {
    console.error(`Failed to migrate ${url}:`, err.message);
    return url;
  }
}

async function main() {
  console.log("Starting Vercel Blob -> Cloudflare R2 migration...");

  const products = await prisma.product.findMany();
  let updatedProducts = 0;

  for (const product of products) {
    if (!Array.isArray(product.images) || product.images.length === 0) continue;
    const newImages = [];
    let changed = false;

    for (const img of product.images) {
      const migrated = await migrateUrl(img);
      if (migrated !== img) changed = true;
      newImages.push(migrated);
    }

    if (changed) {
      await prisma.product.update({
        where: { id: product.id },
        data: { images: newImages },
      });
      updatedProducts++;
    }
  }

  const categories = await prisma.category.findMany();
  let updatedCategories = 0;

  for (const cat of categories) {
    if (!cat.image) continue;
    const migrated = await migrateUrl(cat.image);
    if (migrated !== cat.image) {
      await prisma.category.update({
        where: { id: cat.id },
        data: { image: migrated },
      });
      updatedCategories++;
    }
  }

  console.log(`Done! Updated ${updatedProducts} products and ${updatedCategories} categories.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
