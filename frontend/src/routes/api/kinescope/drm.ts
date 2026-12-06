import { createFileRoute } from "@tanstack/react-router";

function serverEnv(name: string) {
  return process.env[name] ?? "";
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
      POST: async ({ request }) => {
        const configuredBasic = serverEnv("KINESCOPE_DRM_BASIC_AUTH");
        if (
          configuredBasic &&
          request.headers.get("authorization") !== `Basic ${btoa(configuredBasic)}`
        ) {
          return new Response(null, { status: 403 });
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
          body.token.length < 20
        ) {
          return new Response(null, { status: 403 });
        }

        const url = serverEnv("SUPABASE_URL") || serverEnv("VITE_SUPABASE_URL");
        const key =
          serverEnv("SUPABASE_PUBLISHABLE_KEY") ||
          serverEnv("VITE_SUPABASE_PUBLISHABLE_KEY") ||
          serverEnv("VITE_SUPABASE_ANON_KEY");
        if (!url || !key) return new Response(null, { status: 403 });
        const headers = { apikey: key, Authorization: `Bearer ${body.token}` };

        const userResponse = await fetch(`${url}/auth/v1/user`, { headers });
        if (!userResponse.ok) return new Response(null, { status: 403 });
        const user = (await userResponse.json()) as { id?: string };
        if (!user.id) return new Response(null, { status: 403 });

        const profileResponse = await fetch(
          `${url}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role`,
          { headers },
        );
        const profiles = (await profileResponse.json().catch(() => [])) as Array<{ role?: string }>;
        if (profiles[0]?.role === "admin") return new Response(null, { status: 200 });

        // RLS exposes only courses for which this user currently has active access.
        const coursesResponse = await fetch(`${url}/rest/v1/student_courses?select=payload`, {
          headers,
        });
        if (!coursesResponse.ok) return new Response(null, { status: 403 });
        const courses = (await coursesResponse.json()) as Array<{ payload?: unknown }>;
        return new Response(null, {
          status: courses.some((course) => lessonHasVideo(course.payload, body.id as string))
            ? 200
            : 403,
        });
      },
    },
  },
});
