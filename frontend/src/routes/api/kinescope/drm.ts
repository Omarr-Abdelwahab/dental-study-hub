import { createFileRoute } from "@tanstack/react-router";

function serverEnv(name: string) {
  return process.env[name] ?? "";
}

function forbidden() {
  return new Response(null, { status: 403 });
}

function verifiedJwtClaims(token: string, supabaseUrl: string) {
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return null;
  try {
    const encoded = token.split(".")[1]!;
    const base64 = encoded
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(encoded.length / 4) * 4, "=");
    const claims = JSON.parse(atob(base64)) as { aud?: unknown; exp?: unknown; iss?: unknown };
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    const issuer = `${supabaseUrl.replace(/\/$/, "")}/auth/v1`;
    if (
      typeof claims.exp !== "number" ||
      claims.exp <= Math.floor(Date.now() / 1000) ||
      !audience.includes("authenticated") ||
      claims.iss !== issuer
    ) {
      return null;
    }
    return claims;
  } catch {
    return null;
  }
}

function lessonHasVideo(payload: unknown, videoId: string): boolean {
  if (!payload || typeof payload !== "object") return false;
  const course = payload as {
    sections?: Array<{ lessons?: Array<{ contentItems?: Array<Record<string, unknown>> }> }>;
  };
  return Boolean(
    course.sections?.some((section) =>
      section.lessons?.some((lesson) =>
        lesson.contentItems?.some(
          (item) => item["type"] === "kinescope-video" && item["kinescopeVideoId"] === videoId,
        ),
      ),
    ),
  );
}

export const Route = createFileRoute("/api/kinescope/drm")({
  server: {
    handlers: {
      GET: () =>
        new Response(null, {
          status: 405,
          headers: { Allow: "POST", "Cache-Control": "no-store" },
        }),
      POST: async ({ request }) => {
        const configuredBasic = serverEnv("KINESCOPE_DRM_BASIC_AUTH");
        if (
          configuredBasic &&
          request.headers.get("authorization") !== `Basic ${btoa(configuredBasic)}`
        ) {
          return forbidden();
        }

        const body = (await request.json().catch(() => null)) as {
          id?: unknown;
          type?: unknown;
          token?: unknown;
        } | null;
        if (
          !body ||
          body.type !== "vod" ||
          typeof body.id !== "string" ||
          typeof body.token !== "string" ||
          !/^[A-Za-z0-9_-]{6,100}$/.test(body.id)
        ) {
          return forbidden();
        }

        const url = serverEnv("SUPABASE_URL") || serverEnv("VITE_SUPABASE_URL");
        const key =
          serverEnv("SUPABASE_PUBLISHABLE_KEY") ||
          serverEnv("VITE_SUPABASE_PUBLISHABLE_KEY") ||
          serverEnv("VITE_SUPABASE_ANON_KEY");
        if (!url || !key || !verifiedJwtClaims(body.token, url)) return forbidden();
        const headers = { apikey: key, Authorization: `Bearer ${body.token}` };
        // Kinescope waits five seconds. Share one four-second deadline across all authorization
        // checks and fail closed with an explicit 403 on any timeout or upstream error.
        const signal = AbortSignal.timeout(4_000);

        try {
          // This call verifies the JWT signature as well as the locally checked exp/aud/iss claims.
          const userResponse = await fetch(`${url}/auth/v1/user`, { headers, signal });
          if (!userResponse.ok) return forbidden();
          const user = (await userResponse.json()) as { id?: string };
          if (!user.id) return forbidden();

          const profileResponse = await fetch(
            `${url}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role`,
            { headers, signal },
          );
          const profiles = (await profileResponse.json().catch(() => [])) as Array<{
            role?: string;
          }>;
          if (profiles[0]?.role === "admin") return new Response(null, { status: 200 });

          // RLS exposes published courses only when this student has active, non-revoked access.
          const coursesResponse = await fetch(`${url}/rest/v1/student_courses?select=payload`, {
            headers,
            signal,
          });
          if (!coursesResponse.ok) return forbidden();
          const courses = (await coursesResponse.json()) as Array<{ payload?: unknown }>;
          return new Response(null, {
            status: courses.some((course) => lessonHasVideo(course.payload, body.id as string))
              ? 200
              : 403,
          });
        } catch {
          return forbidden();
        }
      },
    },
  },
});
