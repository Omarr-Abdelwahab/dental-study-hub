import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const frontendRoot = path.join(root, "frontend");

const server = await createServer({
  root: frontendRoot,
  appType: "custom",
  logLevel: "error",
  server: { middlewareMode: true },
  resolve: { alias: { "@": path.join(frontendRoot, "src") } },
});

try {
  const { starterCourses } = await server.ssrLoadModule("/src/lib/seed.ts");
  const { parseFullCourse } = await server.ssrLoadModule("/src/lib/validation.ts");
  const { toPublicCourse, toStudentCourse } = await server.ssrLoadModule(
    "/src/lib/course-payload.ts",
  );
  const { courseStatus } = await server.ssrLoadModule("/src/lib/format.ts");

  assert.equal(starterCourses.length, 2, "exactly two implemented courses must ship");

  const lessonIds = new Set();
  const questionIds = new Set();
  let paidLessonCount = 0;
  let questionCount = 0;

  for (const sourceCourse of starterCourses) {
    const course = parseFullCourse(sourceCourse);
    assert.equal(course.publishState, "published", `${course.id} must be published`);
    assert.ok(course.price > 0, `${course.id} must have a positive price`);
    assert.equal(
      courseStatus(course, new Date("2026-10-22T12:00:00.000Z")),
      "open",
      `${course.id} must be open on the launch QA date`,
    );

    await access(path.join(frontendRoot, "public", course.thumbnail.replace(/^\//, "")));

    for (const section of course.sections) {
      for (const lesson of section.lessons) {
        assert.ok(!lessonIds.has(lesson.id), `duplicate lesson id: ${lesson.id}`);
        lessonIds.add(lesson.id);
        if (lesson.isPreview) continue;

        paidLessonCount += 1;
        assert.equal(lesson.quiz.length, 4, `${lesson.title} must have four quiz questions`);
        if (lesson.pdfUrl) {
          const pdfPath = path.join(frontendRoot, "public", lesson.pdfUrl.replace(/^\//, ""));
          await access(pdfPath);
          const signature = await readFile(pdfPath).then((buffer) =>
            buffer.subarray(0, 5).toString(),
          );
          assert.equal(signature, "%PDF-", `${lesson.pdfUrl} must be a valid PDF`);
        }

        for (const question of lesson.quiz) {
          assert.ok(!questionIds.has(question.id), `duplicate question id: ${question.id}`);
          questionIds.add(question.id);
          assert.ok(
            Number.isInteger(question.correctIndex) &&
              question.correctIndex >= 0 &&
              question.correctIndex < question.choices.length,
            `${question.id} must have a valid answer`,
          );
          assert.ok(question.explanation?.trim(), `${question.id} must explain its answer`);
          questionCount += 1;
        }
      }
    }

    const studentCourse = toStudentCourse(course);
    for (const question of studentCourse.sections.flatMap((section) =>
      section.lessons.flatMap((lesson) => lesson.quiz),
    )) {
      assert.ok(!("correctIndex" in question), `${question.id} leaked correctIndex`);
      assert.ok(!("explanation" in question), `${question.id} leaked an explanation`);
    }

    const publicCourse = toPublicCourse(course);
    for (const lesson of publicCourse.sections.flatMap((section) => section.lessons)) {
      assert.equal(lesson.quiz.length, 0, `${lesson.id} exposed a quiz publicly`);
      assert.equal(lesson.pdfUrl, null, `${lesson.id} exposed a paid PDF publicly`);
      if (!lesson.isPreview) assert.equal(lesson.youtubeId, "", `${lesson.id} exposed paid media`);
    }
  }

  assert.equal(paidLessonCount, 7, "the catalog must contain seven paid lessons");
  assert.equal(questionCount, 28, "the catalog must contain 28 quiz questions");

  const mixedCourse = structuredClone(starterCourses[0]);
  const mixedLesson = mixedCourse.sections
    .flatMap((section) => section.lessons)
    .find((lesson) => !lesson.isPreview);
  assert.ok(mixedLesson, "a paid lesson is required for mixed-content validation");
  mixedLesson.contentItems = [
    { id: "content-slide-1", type: "slide", page: 1 },
    {
      id: "content-video-1",
      type: "kinescope-video",
      kinescopeVideoId: "video_test_001",
      title: "Practical demonstration",
      placement: "standalone",
    },
    {
      id: "content-video-2",
      type: "kinescope-video",
      kinescopeVideoId: "video_test_002",
      title: "Embedded demonstration",
      placement: "overlay",
      slidePage: 2,
      x: 55,
      y: 55,
      width: 40,
      height: 35,
    },
  ];
  const parsedMixedCourse = parseFullCourse(mixedCourse);
  assert.equal(
    toStudentCourse(parsedMixedCourse)
      .sections.flatMap((section) => section.lessons)
      .find((lesson) => lesson.id === mixedLesson.id).contentItems.length,
    3,
    "enrolled students must receive the ordered mixed-content sequence",
  );
  assert.equal(
    toPublicCourse(parsedMixedCourse)
      .sections.flatMap((section) => section.lessons)
      .find((lesson) => lesson.id === mixedLesson.id).contentItems,
    undefined,
    "paid Kinescope assignments must not leak into the public catalog",
  );

  const kinescopeMigration = await readFile(
    path.join(root, "supabase/migrations/202612060001_kinescope_content.sql"),
    "utf8",
  );
  assert.match(kinescopeMigration, /id text primary key/i, "Kinescope IDs must prevent duplicates");
  assert.match(
    kinescopeMigration,
    /on conflict \(id\) do update/i,
    "repeated synchronization must update rather than duplicate videos",
  );
  assert.match(
    kinescopeMigration,
    /set available = false/i,
    "removed upstream videos must be retained and marked unavailable",
  );
  assert.doesNotMatch(
    kinescopeMigration,
    /delete from public\.kinescope_videos/i,
    "synchronization must not delete assigned video records",
  );
  assert.match(
    kinescopeMigration,
    /not public\.is_admin\(\)/i,
    "video synchronization must independently enforce administrator access",
  );

  const quizMigration = await readFile(
    path.join(root, "supabase/migrations/202610220003_quiz_grading_feedback.sql"),
    "utf8",
  );
  for (const course of starterCourses) {
    for (const lesson of course.sections.flatMap((section) => section.lessons)) {
      if (!lesson.quiz.length) continue;
      assert.ok(quizMigration.includes(`'${lesson.id}'`), `${lesson.id} needs a server answer key`);
      assert.ok(
        quizMigration.includes(
          JSON.stringify(lesson.quiz.map((question) => question.correctIndex)),
        ),
        `${lesson.id} server answers must match the bundled quiz`,
      );
    }
  }
  assert.match(
    quizMigration,
    /revoke all on table public\.quiz_answer_keys from anon, authenticated/i,
    "quiz answer keys must never be directly readable by students",
  );
  assert.match(
    quizMigration,
    /grant execute on function public\.submit_quiz_attempt/i,
    "students need permission to submit quizzes",
  );
  assert.equal(
    quizMigration.match(/qa\.taken_at\s*>/g)?.length,
    2,
    "quiz submission rate limits must qualify both taken_at references",
  );
  assert.doesNotMatch(
    quizMigration,
    /where\s+user_id\s*=.*\btaken_at\s*>/i,
    "quiz submission must not use an ambiguous taken_at reference",
  );

  const quizTimestampHotfix = await readFile(
    path.join(root, "supabase/migrations/202610220004_fix_quiz_taken_at_ambiguity.sql"),
    "utf8",
  );
  assert.equal(
    quizTimestampHotfix.match(/qa\.taken_at\s*>/g)?.length,
    2,
    "the existing-database hotfix must qualify both taken_at references",
  );
  assert.doesNotMatch(
    quizTimestampHotfix,
    /where\s+user_id\s*=.*\btaken_at\s*>/i,
    "the existing-database hotfix must not reintroduce ambiguous SQL",
  );

  const quizKeySyncMigration = await readFile(
    path.join(root, "supabase/migrations/202612020001_sync_quiz_answer_keys.sql"),
    "utf8",
  );
  assert.match(
    quizKeySyncMigration,
    /after insert or update of payload on public\.courses/i,
    "saved course quizzes must update their protected answer keys",
  );
  assert.match(
    quizKeySyncMigration,
    /insert into public\.quiz_answer_keys[\s\S]*from public\.courses/i,
    "existing course quizzes must have their protected answer keys repaired",
  );
  assert.match(
    quizKeySyncMigration,
    /delete from public\.quiz_answer_keys where course_id = new\.id/i,
    "removed quizzes must not leave stale answer keys",
  );

  const migration = await readFile(
    path.join(root, "supabase/migrations/202610220001_instapay_review_hardening.sql"),
    "utf8",
  );
  assert.match(migration, /for update/i, "payment approval must lock the request row");
  assert.match(migration, /status <> 'pending'/i, "payment approval must be idempotent");
  assert.match(migration, /is_admin\(\)/i, "payment review must require an administrator");

  console.log(
    `Content validation passed: ${starterCourses.length} courses, ${paidLessonCount} paid lessons, ${questionCount} quiz questions.`,
  );
} finally {
  await server.close();
}
