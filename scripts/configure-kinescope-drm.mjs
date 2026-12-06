#!/usr/bin/env node

import { access, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const apiBase = "https://api.kinescope.io";

function usage() {
  return `Usage:
  node scripts/configure-kinescope-drm.mjs plan    --site-url https://example.com --project-id PROJECT_ID
  node scripts/configure-kinescope-drm.mjs inspect --site-url https://example.com --project-id PROJECT_ID
  node scripts/configure-kinescope-drm.mjs test    --site-url https://example.com --project-id PROJECT_ID [--video-id VIDEO_ID]
  node scripts/configure-kinescope-drm.mjs apply   --site-url https://example.com --project-id PROJECT_ID --approve PROJECT_ID [--video-id VIDEO_ID]
  node scripts/configure-kinescope-drm.mjs verify  --site-url https://example.com --project-id PROJECT_ID

Environment variables:
  KINESCOPE_API_TOKEN          Required for inspect/apply/verify (never logged)
  KINESCOPE_DRM_BASIC_AUTH     Required, in username:password form (never logged)
  KINESCOPE_DRM_TEST_TOKEN     Optional signed student JWT for a positive endpoint test

The script also loads .env.local when it exists. plan, inspect, test and verify never mutate Kinescope.`;
}

async function loadLocalEnvironment() {
  const envFile = path.join(root, ".env.local");
  try {
    await access(envFile);
    process.loadEnvFile(envFile);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

function parseArguments(argv) {
  const [command, ...rest] = argv;
  const allowed = new Set(["plan", "inspect", "test", "apply", "verify"]);
  if (!allowed.has(command)) throw new Error(usage());
  const options = {};
  for (let index = 0; index < rest.length; index += 2) {
    const flag = rest[index];
    const value = rest[index + 1];
    if (!flag?.startsWith("--") || !value || value.startsWith("--")) {
      throw new Error(`Invalid argument near ${flag ?? "end of command"}.\n\n${usage()}`);
    }
    options[flag.slice(2)] = value;
  }
  const siteUrl = new URL(options["site-url"] ?? "");
  if (siteUrl.protocol !== "https:" || siteUrl.username || siteUrl.password) {
    throw new Error("--site-url must be a public HTTPS origin.");
  }
  if (siteUrl.pathname !== "/" || siteUrl.search || siteUrl.hash) {
    throw new Error("--site-url must contain only the origin, without a path, query, or fragment.");
  }
  const projectId = options["project-id"] ?? "";
  if (!/^[A-Za-z0-9_-]{6,100}$/.test(projectId)) throw new Error("Invalid --project-id.");
  const videoId = options["video-id"];
  if (videoId && !/^[A-Za-z0-9_-]{6,100}$/.test(videoId)) throw new Error("Invalid --video-id.");
  return {
    command,
    projectId,
    videoId,
    approval: options.approve,
    siteUrl: siteUrl.origin,
    callbackUrl: new URL("/api/kinescope/drm", siteUrl).href,
  };
}

function credentials(command) {
  const apiToken = process.env.KINESCOPE_API_TOKEN ?? "";
  const basic = process.env.KINESCOPE_DRM_BASIC_AUTH ?? "";
  const needsApiToken = new Set(["inspect", "apply", "verify"]).has(command);
  if (
    needsApiToken &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(apiToken)
  ) {
    throw new Error("KINESCOPE_API_TOKEN is missing or is not a UUID.");
  }
  if (!/^[\x21-\x7e]+:[\x21-\x7e]+$/.test(basic)) {
    throw new Error("KINESCOPE_DRM_BASIC_AUTH must be an ASCII username:password value.");
  }
  const separator = basic.indexOf(":");
  return {
    apiToken,
    basic,
    username: basic.slice(0, separator),
    password: basic.slice(separator + 1),
  };
}

function redacted(value) {
  if (Array.isArray(value)) return value.map(redacted);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      /username|password|token|authorization|secret/i.test(key)
        ? "[REDACTED]"
        : redacted(entry),
    ]),
  );
}

async function kinescopeRequest(method, projectId, apiToken, body) {
  const response = await fetch(`${apiBase}/v1/drm/auth/${encodeURIComponent(projectId)}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiToken}`,
      Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.error?.detail || payload?.error?.message || `HTTP ${response.status}`;
    throw new Error(`Kinescope API request failed: ${message}`);
  }
  return payload;
}

function settings(payload) {
  return payload?.data && typeof payload.data === "object" ? payload.data : payload;
}

function verifySettings(payload, expected) {
  const current = settings(payload);
  const failures = [];
  if (current?.url !== expected.url) failures.push("callback URL does not match");
  if (current?.strict !== true) failures.push("strict mode is not enabled");
  if (current?.username !== expected.username) failures.push("Basic Auth username does not match");
  if (failures.length)
    throw new Error(`Configuration verification failed: ${failures.join("; ")}.`);
  return current;
}

async function auditImplementation() {
  const player = await readFile(
    path.join(root, "frontend/src/components/course-slide-viewer.tsx"),
    "utf8",
  );
  const endpoint = await readFile(
    path.join(root, "frontend/src/routes/api/kinescope/drm.ts"),
    "utf8",
  );
  const migration = await readFile(
    path.join(root, "supabase/migrations/202612060001_kinescope_content.sql"),
    "utf8",
  );
  const checks = [
    [player.includes("drmauthtoken=${encodeURIComponent(token)}"), "player passes the session JWT"],
    [player.includes("supabase?.auth.getSession()"), "player obtains the token from Supabase Auth"],
    [endpoint.includes("verifiedJwtClaims"), "endpoint checks JWT exp, aud, and iss claims"],
    [endpoint.includes("/auth/v1/user"), "endpoint asks Supabase to verify the JWT signature"],
    [
      endpoint.includes("student_courses?select=payload"),
      "endpoint reads RLS-filtered course access",
    ],
    [endpoint.includes("lessonHasVideo"), "endpoint maps the requested video to course content"],
    [migration.includes("public.has_active_course_access(id)"), "RLS requires active enrollment"],
    [migration.includes("payload->>'publishState' = 'published'"), "RLS excludes course drafts"],
  ];
  const failed = checks.filter(([passed]) => !passed).map(([, label]) => label);
  if (failed.length) throw new Error(`Security audit failed: ${failed.join("; ")}.`);
  return checks.map(([, label]) => label);
}

async function testEndpoint(callbackUrl, basic, videoId) {
  const post = (authorization, token) =>
    fetch(callbackUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(authorization ? { Authorization: authorization } : {}),
      },
      body: JSON.stringify({ id: videoId ?? "negative_test_video", type: "vod", token }),
      signal: AbortSignal.timeout(8_000),
    });

  const withoutBasic = await post(undefined, "not-a-jwt");
  if (withoutBasic.status !== 403)
    throw new Error(`Endpoint did not reject missing Basic Auth (HTTP ${withoutBasic.status}).`);
  const invalidJwt = await post(`Basic ${Buffer.from(basic).toString("base64")}`, "not-a-jwt");
  if (invalidJwt.status !== 403)
    throw new Error(`Endpoint did not reject an invalid JWT (HTTP ${invalidJwt.status}).`);

  const studentToken = process.env.KINESCOPE_DRM_TEST_TOKEN;
  if (studentToken) {
    if (!videoId) throw new Error("--video-id is required when KINESCOPE_DRM_TEST_TOKEN is set.");
    const enrolled = await post(`Basic ${Buffer.from(basic).toString("base64")}`, studentToken);
    if (enrolled.status !== 200) {
      throw new Error(
        `Positive enrollment test was denied (HTTP ${enrolled.status}). Check that the test student is actively enrolled and the video is assigned to a published course.`,
      );
    }
  }
  return { positiveTested: Boolean(studentToken), negativeTests: 2 };
}

async function main() {
  await loadLocalEnvironment();
  const args = parseArguments(process.argv.slice(2));
  const secret = credentials(args.command);
  const desired = {
    url: args.callbackUrl,
    username: secret.username,
    password: secret.password,
    strict: true,
  };
  const audited = await auditImplementation();
  console.log("Local security audit passed:");
  for (const check of audited) console.log(`  - ${check}`);

  if (args.command === "plan") {
    console.log("\nDry-run plan (no network mutation):");
    console.log(JSON.stringify(redacted(desired), null, 2));
    console.log(`Project: ${args.projectId}`);
    return;
  }
  if (args.command === "inspect") {
    const current = await kinescopeRequest("GET", args.projectId, secret.apiToken);
    console.log("\nCurrent project configuration:");
    console.log(JSON.stringify(redacted(current), null, 2));
    return;
  }
  if (args.command === "test") {
    const result = await testEndpoint(args.callbackUrl, secret.basic, args.videoId);
    console.log(
      `\nEndpoint tests passed: ${result.negativeTests} denial checks; positive enrollment ${result.positiveTested ? "verified" : "not requested"}.`,
    );
    return;
  }
  if (args.command === "verify") {
    const current = await kinescopeRequest("GET", args.projectId, secret.apiToken);
    verifySettings(current, desired);
    console.log(
      "\nRemote configuration verified: callback URL, Basic Auth username, and strict mode match.",
    );
    return;
  }

  if (args.approval !== args.projectId) {
    throw new Error(
      `Refusing to modify Kinescope. Re-run with --approve ${args.projectId} only after reviewing plan, inspect, and test results.`,
    );
  }
  if (!process.env.KINESCOPE_DRM_TEST_TOKEN || !args.videoId) {
    throw new Error(
      "Refusing to enable strict mode without a positive enrollment preflight. Set KINESCOPE_DRM_TEST_TOKEN to an enrolled student's current Supabase access JWT and pass --video-id for a video assigned to that student's published course.",
    );
  }
  await testEndpoint(args.callbackUrl, secret.basic, args.videoId);
  await kinescopeRequest("PUT", args.projectId, secret.apiToken, desired);
  const current = await kinescopeRequest("GET", args.projectId, secret.apiToken);
  verifySettings(current, desired);
  console.log("\nKinescope project DRM authorization backend updated and verified successfully.");
}

main().catch((error) => {
  console.error(`Error: ${error instanceof Error ? error.message : "Unknown failure"}`);
  process.exitCode = 1;
});
