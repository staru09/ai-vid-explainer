import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // proxy to the FastAPI backend so the browser never hits CORS
  rewrites: async () => [{ source: "/api/:path*", destination: `${process.env.API_URL ?? "http://localhost:8000"}/:path*` }],
};

export default nextConfig;
