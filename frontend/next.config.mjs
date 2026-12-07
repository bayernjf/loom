import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  // 统一身份（model-hub SSO）的三段跳转里，authorize 和 callback 都是浏览器导航，
  // 必须落在前端这个单一入口端口上。rewrite 把 /api/* 原样转给 backend，于是
  // LOOM_MODEL_HUB_PUBLIC_URL 可以写成 http://127.0.0.1:3031，浏览器不必知道 3032。
  // 已存在的 /api/health 是 Next 自己的 route handler，优先级高于 rewrite，不受影响。
  // 注意：rewrites 在 `next build` 时求值并写进 routes-manifest，运行时改环境变量
  // 不会生效。所以回退值必须是容器内正确的地址（compose 服务名 backend），
  // 本地 `next dev` 再通过 LOOM_API_BASE_URL 覆盖成 localhost:3032。
  async rewrites() {
    const api = (process.env.LOOM_API_BASE_URL ?? "http://backend:8000").replace(/\/+$/, "");
    return [{ source: "/api/:path*", destination: `${api}/api/:path*` }];
  },
};

export default withNextIntl(nextConfig);
