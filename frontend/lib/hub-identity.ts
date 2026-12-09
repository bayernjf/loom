import { cookies } from "next/headers";

// 服务端读取当前统一身份。cookie 不进入浏览器包，所以这里只在 layout 里用。
// /api/auth/model-hub/me 由后端校验 loom_hub_session；未登录或已过期时返回非 200，
// 一律当作"没有身份"，页面照常渲染，只是不显示用户名。
const API_BASE = (process.env.LOOM_API_BASE_URL ?? "http://localhost:3032").replace(/\/+$/, "");

export interface HubIdentity {
  user: { id: string; email: string };
  org: { id: string };
}

export async function getHubIdentity(): Promise<HubIdentity | null> {
  const jar = await cookies();
  const header = jar
    .getAll()
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
  if (header === "") return null;

  try {
    const res = await fetch(`${API_BASE}/api/auth/model-hub/me`, {
      headers: { cookie: header },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as HubIdentity;
  } catch {
    // 后端暂时不可达不该让整页 500：身份是装饰性的，主体内容仍要能看。
    return null;
  }
}
