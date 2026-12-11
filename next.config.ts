import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The corpus index lives in Turso/libSQL (queried over HTTP at request
  // time) — nothing big is imported into the bundle. Standalone output is
  // only enabled for the Docker image (BUILD_STANDALONE=1).
  ...(process.env.BUILD_STANDALONE === "1" ? { output: "standalone" as const } : {}),
  // z-ai-web-dev-sdk is an OPTIONAL runtime dependency (dynamically imported
  // and guarded) — external so bundlers never resolve it at build time.
  serverExternalPackages: ["z-ai-web-dev-sdk", "@libsql/client"],
};

export default nextConfig;
