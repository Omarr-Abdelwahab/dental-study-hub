import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

export interface KinescopeSyncResult {
  imported: number;
  pages: number;
  unavailable: number;
  syncedAt: string;
  requestId: string;
}

const syncInput = z.object({
  accessToken: z.string().min(20).max(10_000),
  projectId: z.string().trim().max(100).optional(),
  folderId: z.string().trim().max(100).optional(),
});

interface KinescopeApiVideo {
  id: string;
  title?: string;
  embed_link?: string;
  duration?: number;
  project_id?: string | null;
  folder_id?: string | null;
  status?: string;
  created_at?: string | null;
  updated_at?: string | null;
  poster?: { original?: string; md?: string; sm?: string; xs?: string } | null;
}

interface ListResponse {
  data?: KinescopeApiVideo[];
  meta?: { pagination?: { page?: number; per_page?: number; total?: number } };
  error?: { code?: number; message?: string; detail?: string };
}

function env(name: string): string {
  return process.env[name] ?? "";
}

async function requireAdmin(accessToken: string) {
  const url = env("SUPABASE_URL") || env("VITE_SUPABASE_URL");
  const key =
    env("SUPABASE_PUBLISHABLE_KEY") ||
    env("VITE_SUPABASE_PUBLISHABLE_KEY") ||
    env("VITE_SUPABASE_ANON_KEY");
  if (!url || !key) throw new Error("Supabase server configuration is missing.");

  const headers = { apikey: key, Authorization: `Bearer ${accessToken}` };
  const userResponse = await fetch(`${url}/auth/v1/user`, { headers });
  if (!userResponse.ok) throw new Error("Your administrator session has expired. Sign in again.");
  const user = (await userResponse.json()) as { id?: string };
  if (!user.id) throw new Error("Invalid administrator session.");

  const profileResponse = await fetch(
    `${url}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role`,
    { headers },
  );
  const profiles = (await profileResponse.json()) as Array<{ role?: string }>;
  if (!profileResponse.ok || profiles[0]?.role !== "admin") {
    throw new Error("Administrator access is required.");
  }
  return { url, headers };
}

async function requestPage(token: string, url: URL): Promise<ListResponse> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      if (attempt === 2)
        throw new Error("Kinescope could not be reached. Try again shortly.", { cause: error });
      await new Promise((resolve) => setTimeout(resolve, 300 * 2 ** attempt));
      continue;
    }

    const payload = (await response.json().catch(() => ({}))) as ListResponse;
    if (response.ok) return payload;
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        "Kinescope rejected the API token. Check KINESCOPE_API_TOKEN and its permissions.",
      );
    }
    if ((response.status === 429 || response.status >= 500) && attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
      continue;
    }
    const detail = payload.error?.detail || payload.error?.message;
    throw new Error(
      detail ? `Kinescope sync failed: ${detail}` : `Kinescope sync failed (${response.status}).`,
    );
  }
  throw new Error("Kinescope sync failed after multiple attempts.");
}

export const syncKinescopeVideos = createServerFn({ method: "POST" })
  .validator(syncInput)
  .handler(async ({ data }): Promise<KinescopeSyncResult> => {
    const supabase = await requireAdmin(data.accessToken);
    const kinescopeToken = env("KINESCOPE_API_TOKEN");
    if (!/^[0-9a-f-]{36}$/i.test(kinescopeToken)) {
      throw new Error("KINESCOPE_API_TOKEN is not configured on the server.");
    }

    const videos: Record<string, unknown>[] = [];
    let page = 1;
    let total = Number.POSITIVE_INFINITY;
    while (videos.length < total) {
      const url = new URL("https://api.kinescope.io/v1/videos");
      url.searchParams.set("page", String(page));
      url.searchParams.set("per_page", "100");
      url.searchParams.set("order", "created_at.desc");
      if (data.projectId) url.searchParams.set("project_id", data.projectId);
      if (data.folderId) url.searchParams.set("folder_id", data.folderId);
      const payload = await requestPage(kinescopeToken, url);
      const records = payload.data ?? [];
      total = payload.meta?.pagination?.total ?? records.length;
      for (const video of records) {
        if (!video.id) continue;
        videos.push({
          id: video.id,
          title: video.title?.trim() || "Untitled video",
          embed_url: video.embed_link || `https://kinescope.io/embed/${video.id}`,
          thumbnail_url:
            video.poster?.md ||
            video.poster?.original ||
            video.poster?.sm ||
            video.poster?.xs ||
            null,
          duration_sec: Math.max(0, Number(video.duration) || 0),
          project_id: video.project_id ?? null,
          folder_id: video.folder_id ?? null,
          status: video.status || "unknown",
          source_created_at: video.created_at ?? null,
          source_updated_at: video.updated_at ?? null,
        });
      }
      if (records.length === 0 || videos.length >= total) break;
      page += 1;
      if (page > 10_000) throw new Error("Kinescope pagination exceeded the safety limit.");
    }

    const requestId = crypto.randomUUID();
    const rpc = await fetch(`${supabase.url}/rest/v1/rpc/sync_kinescope_videos`, {
      method: "POST",
      headers: { ...supabase.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        p_videos: videos,
        p_scope_project_id: data.projectId || null,
        p_scope_folder_id: data.folderId || null,
        p_request_id: requestId,
      }),
    });
    const persisted = (await rpc.json().catch(() => ({}))) as {
      imported?: number;
      unavailable?: number;
      message?: string;
    };
    if (!rpc.ok) throw new Error(persisted.message || "The video library could not be saved.");
    return {
      imported: persisted.imported ?? videos.length,
      unavailable: persisted.unavailable ?? 0,
      pages: page,
      syncedAt: new Date().toISOString(),
      requestId,
    };
  });
