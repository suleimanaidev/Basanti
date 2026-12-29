import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  images: {
    // Serve AVIF first, WebP as fallback, with a long-lived optimizer cache.
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 2678400,
    imageSizes: [32, 48, 64, 96, 128, 192, 256, 384, 480, 540],
  },
  allowedDevOrigins: [
    "work-1-xcnbqbwajdamqocd.prod-runtime.all-hands.dev",
    "work-2-xcnbqbwajdamqocd.prod-runtime.all-hands.dev",
  ],
  async headers() {
    return [
      {
        // Hashed Next.js bundles are immutable.
        source: "/_next/static/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
      {
        // Public static images, icons and fonts.
        source: "/:all*(png|jpg|jpeg|webp|avif|svg|ico|woff|woff2)",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
      {
        // Service worker must always revalidate so new deploys update it.
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
      {
        // Manifest and offline fallback stay revalidated for fresh deploys.
        source: "/manifest.webmanifest",
        headers: [
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
        ],
      },
      {
        source: "/offline.html",
        headers: [
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
        ],
      },
    ];
  },
};

export default nextConfig;
