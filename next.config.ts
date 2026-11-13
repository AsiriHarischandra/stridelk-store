import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone", // smallest Docker image; Vercel ignores this
};

export default nextConfig;