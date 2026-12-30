/** @type {import("next").NextConfig} */
const isStandalone = process.env.NEXT_STANDALONE === "1";

const nextConfig = {
  ...(isStandalone ? { output: "standalone" } : {}),
  // DuckDB is a native server dependency and must be copied into the
  // standalone runtime instead of being resolved from a build-machine path.
  serverExternalPackages: ["duckdb"],
  experimental: { webpackMemoryOptimizations: true },
  outputFileTracingIncludes: {
    "/api/daily-market": ["./node_modules/duckdb/**/*"],
  },
  outputFileTracingExcludes: {
    "*": ["./5分钟数据/**/*", "./data/**/*", "./output/**/*", "./scripts/**/*", "./tests/**/*"],
  },
  // 开发热更新与生产构建使用独立缓存，避免 build 覆盖正在运行的开发服务器。
  distDir: process.env.NODE_ENV === "development" ? ".next-dev" : ".next"
};

export default nextConfig;
