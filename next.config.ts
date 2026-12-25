import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  allowedDevOrigins: [
    "work-1-xcnbqbwajdamqocd.prod-runtime.all-hands.dev",
    "work-2-xcnbqbwajdamqocd.prod-runtime.all-hands.dev",
  ],
};

export default nextConfig;
