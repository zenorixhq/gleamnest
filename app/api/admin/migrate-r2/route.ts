import { NextResponse } from "next/server";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { prisma } from "@/lib/prisma";
import path from "path";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST() {
  try {
    const {
      R2_ACCOUNT_ID,
      R2_ACCESS_KEY_ID,
      R2_SECRET_ACCESS_KEY,
      R2_BUCKET_NAME,
      R2_PUBLIC_URL,
    } = process.env;

    if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME || !R2_PUBLIC_URL) {
      return NextResponse.json(
        { error: "Missing R2 environment variables on Vercel." },
        { status: 500 }
      );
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

    const urlCache = new Map<string, string>();
    let skipped = 0;

    const migrateUrl = async (url: string): Promise<string> => {
      if (!url || !url.includes(".public.blob.vercel-storage.com")) {
        return url;
      }
      if (urlCache.has(url)) {
        return urlCache.get(url)!;
      }

      try {
        const res = await fetch(url);
        if (!res.ok) {
          skipped++;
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
        return newUrl;
      } catch {
        skipped++;
        return url;
      }
    }

    const products = await prisma.product.findMany();
    let updatedProducts = 0;

    for (const product of products) {
      let parsedImages: string[] = [];
      try {
        parsedImages = typeof product.images === "string" ? JSON.parse(product.images) : [];
      } catch {
        continue;
      }
      if (!Array.isArray(parsedImages) || parsedImages.length === 0) continue;

      const newImages: string[] = [];
      let changed = false;

      for (const img of parsedImages) {
        const migrated = await migrateUrl(img);
        if (migrated !== img) changed = true;
        newImages.push(migrated);
      }

      if (changed) {
        await prisma.product.update({
          where: { id: product.id },
          data: { images: JSON.stringify(newImages) },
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

    return NextResponse.json({
      success: true,
      migratedFiles: urlCache.size,
      updatedProducts,
      updatedCategories,
      skipped,
    });
  } catch (err: any) {
    console.error("Migration error:", err);
    return NextResponse.json({ error: err.message || "Migration failed" }, { status: 500 });
  }
}
