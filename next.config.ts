import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PDF engine (closing reports) — load it from node_modules at runtime, not bundled
  serverExternalPackages: ["@react-pdf/pdfkit"],
};

export default nextConfig;
