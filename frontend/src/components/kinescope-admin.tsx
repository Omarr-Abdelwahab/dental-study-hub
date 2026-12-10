import { ArrowDown, ArrowUp, Film, LoaderCircle, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { syncKinescopeVideos } from "@/lib/kinescope";
import { createId } from "@/lib/id";
import { supabase } from "@/lib/supabase";
import type { Course, KinescopeVideo, Lesson, LessonContentItem } from "@/lib/types";

type VideoRow = {
  id: string;
  title: string;
  embed_url: string;
  thumbnail_url: string | null;
  duration_sec: number | string;
  project_id: string | null;
  folder_id: string | null;
  status: string;
  source_created_at: string | null;
  source_updated_at: string | null;
  available: boolean;
  last_seen_at: string;
};

function fromRow(row: VideoRow): KinescopeVideo {
  return {
    id: row.id,
    title: row.title,
    embedUrl: row.embed_url,
    thumbnailUrl: row.thumbnail_url,
    durationSec: Number(row.duration_sec),
    projectId: row.project_id,
    folderId: row.folder_id,
    status: row.status,
    sourceCreatedAt: row.source_created_at,
    sourceUpdatedAt: row.source_updated_at,
    available: row.available,
    lastSeenAt: row.last_seen_at,
  };
}

// Shared by the library and lesson editor; keeping the query here avoids duplicating row mapping.
// eslint-disable-next-line react-refresh/only-export-components
export async function loadKinescopeVideos(): Promise<KinescopeVideo[]> {
  if (!supabase) return [];
  const result = await supabase.from("kinescope_videos").select("*").order("title");
  if (result.error) {
    if (/does not exist|schema cache/i.test(result.error.message)) return [];
    throw result.error;
  }
  return (result.data as VideoRow[]).map(fromRow);
}

function formatDuration(seconds: number) {
  const value = Math.max(0, Math.round(seconds));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

function assignedTo(courses: Course[], videoId: string) {
  return courses.flatMap((course) =>
    course.sections.flatMap((section) =>
      section.lessons
        .filter((lesson) =>
          lesson.contentItems?.some(
            (item) => item.type === "kinescope-video" && item.kinescopeVideoId === videoId,
          ),
        )
        .map((lesson) => `${course.title} / ${lesson.title}`),
    ),
  );
}

interface BulkAssignment {
  id: string;
  videoId: string;
  courseId: string;
  lessonId: string;
  slidePage: number;
  placement: "before" | "after" | "replace" | "overlay";
}

export function KinescopeVideoLibrary({
  courses,
  saveCourse,
}: {
  courses: Course[];
  saveCourse: (course: Course) => Promise<{ ok: boolean; error?: string }>;
}) {
  const [videos, setVideos] = useState<KinescopeVideo[]>([]);
  const [query, setQuery] = useState("");
  const [projectId, setProjectId] = useState("");
  const [folderId, setFolderId] = useState("");
  const [assignment, setAssignment] = useState<"all" | "assigned" | "unassigned">("all");
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [savingBulk, setSavingBulk] = useState(false);
  const [bulkRows, setBulkRows] = useState<BulkAssignment[]>([
    {
      id: createId("assignment"),
      videoId: "",
      courseId: "",
      lessonId: "",
      slidePage: 1,
      placement: "after",
    },
  ]);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setVideos(await loadKinescopeVideos());
      if (supabase) {
        const run = await supabase
          .from("kinescope_sync_runs")
          .select("completed_at")
          .eq("status", "success")
          .order("completed_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        setLastSync(run.data?.completed_at ?? null);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load the video library.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => void reload(), [reload]);

  const filtered = useMemo(() => {
    const lowered = query.trim().toLowerCase();
    return videos.filter((video) => {
      const uses = assignedTo(courses, video.id);
      return (
        (!lowered || video.title.toLowerCase().includes(lowered)) &&
        (!projectId || video.projectId === projectId) &&
        (!folderId || video.folderId === folderId) &&
        (assignment === "all" || (assignment === "assigned" ? uses.length > 0 : uses.length === 0))
      );
    });
  }, [assignment, courses, folderId, projectId, query, videos]);

  const sync = async () => {
    if (!supabase) {
      toast.error("Supabase is not configured.");
      return;
    }
    setSyncing(true);
    try {
      const session = await supabase.auth.getSession();
      const accessToken = session.data.session?.access_token;
      if (!accessToken) throw new Error("Sign in again before synchronizing videos.");
      const result = await syncKinescopeVideos({
        data: { accessToken, projectId: projectId || undefined, folderId: folderId || undefined },
      });
      toast.success(
        `Synchronized ${result.imported} videos${result.unavailable ? `; ${result.unavailable} marked unavailable` : ""}.`,
      );
      await reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Kinescope synchronization failed.");
    } finally {
      setSyncing(false);
    }
  };

  const projects = [...new Set(videos.map((video) => video.projectId).filter(Boolean))] as string[];
  const folders = [...new Set(videos.map((video) => video.folderId).filter(Boolean))] as string[];

  const saveBulkAssignments = async () => {
    const completeRows = bulkRows.filter(
      (row) => row.videoId && row.courseId && row.lessonId && row.slidePage > 0,
    );
    if (!completeRows.length) {
      toast.error("Complete at least one assignment row.");
      return;
    }
    setSavingBulk(true);
    try {
      const changed = new Map<string, Course>();
      for (const row of completeRows) {
        let course = changed.get(row.courseId);
        if (!course) {
          const source = courses.find((item) => item.id === row.courseId);
          if (!source) throw new Error("A selected course no longer exists.");
          course = structuredClone(source);
          changed.set(row.courseId, course);
        }
        const lesson = course.sections
          .flatMap((section) => section.lessons)
          .find((item) => item.id === row.lessonId);
        const video = videos.find((item) => item.id === row.videoId);
        if (!lesson || !video) throw new Error("A selected lesson or video no longer exists.");

        if (!lesson.contentItems?.length) {
          if (!lesson.pdfUrl)
            throw new Error(`${lesson.title} needs a PDF or initialized sequence.`);
          const pdfjs = await import("pdfjs-dist");
          const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
          pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
          const document = await pdfjs.getDocument(lesson.pdfUrl).promise;
          lesson.contentItems = Array.from({ length: document.numPages }, (_, index) => ({
            id: createId("content"),
            type: "slide" as const,
            page: index + 1,
          }));
          await document.destroy();
        }

        let slideIndex = lesson.contentItems.findIndex(
          (item) => item.type === "slide" && item.page === row.slidePage,
        );
        const existingOverlayIndex = lesson.contentItems.findIndex(
          (item) =>
            item.type === "kinescope-video" &&
            item.placement === "overlay" &&
            item.slidePage === row.slidePage,
        );
        if (slideIndex < 0 && row.placement === "overlay") slideIndex = existingOverlayIndex;
        if (slideIndex < 0)
          throw new Error(`Slide ${row.slidePage} was not found in ${lesson.title}.`);
        const contentItem: LessonContentItem = {
          id: createId("content"),
          type: "kinescope-video",
          kinescopeVideoId: video.id,
          title: video.title,
          placement: row.placement === "overlay" ? "overlay" : "standalone",
          ...(row.placement === "overlay"
            ? { slidePage: row.slidePage, x: 55, y: 55, width: 40, height: 35 }
            : {}),
        };
        if (row.placement === "before") lesson.contentItems.splice(slideIndex, 0, contentItem);
        else if (row.placement === "after")
          lesson.contentItems.splice(slideIndex + 1, 0, contentItem);
        else if (row.placement === "overlay" && existingOverlayIndex >= 0)
          lesson.contentItems.splice(existingOverlayIndex + 1, 0, contentItem);
        else lesson.contentItems.splice(slideIndex, 1, contentItem);
      }

      const results = await Promise.all([...changed.values()].map((course) => saveCourse(course)));
      const failed = results.find((result) => !result.ok);
      if (failed) throw new Error(failed.error || "One of the courses could not be saved.");
      toast.success(
        `Saved ${completeRows.length} video assignments across ${changed.size} course${changed.size === 1 ? "" : "s"}.`,
      );
      setBulkRows([
        {
          id: createId("assignment"),
          videoId: "",
          courseId: "",
          lessonId: "",
          slidePage: 1,
          placement: "after",
        },
      ]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Bulk assignments could not be saved.");
    } finally {
      setSavingBulk(false);
    }
  };

  return (
    <section>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-extrabold uppercase tracking-[0.17em] text-brand-foreground">
            Content
          </p>
          <h2 className="mt-2 text-3xl font-extrabold text-navy">Kinescope video library</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {lastSync
              ? `Last synchronized ${new Date(lastSync).toLocaleString()}`
              : "Not synchronized yet"}
          </p>
        </div>
        <Button onClick={sync} disabled={syncing}>
          {syncing ? <LoaderCircle className="animate-spin" /> : <RefreshCw />} Sync with Kinescope
        </Button>
      </div>

      <div className="mt-6 grid gap-3 rounded-2xl border bg-card p-4 md:grid-cols-4">
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search videos"
        />
        <select
          className="h-10 rounded-md border bg-background px-3 text-sm"
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
          aria-label="Project filter"
        >
          <option value="">All projects</option>
          {projects.map((id) => (
            <option key={id}>{id}</option>
          ))}
        </select>
        <select
          className="h-10 rounded-md border bg-background px-3 text-sm"
          value={folderId}
          onChange={(e) => setFolderId(e.target.value)}
          aria-label="Folder filter"
        >
          <option value="">All folders</option>
          {folders.map((id) => (
            <option key={id}>{id}</option>
          ))}
        </select>
        <select
          className="h-10 rounded-md border bg-background px-3 text-sm"
          value={assignment}
          onChange={(e) => setAssignment(e.target.value as typeof assignment)}
          aria-label="Assignment filter"
        >
          <option value="all">All assignments</option>
          <option value="assigned">Assigned</option>
          <option value="unassigned">Unassigned</option>
        </select>
      </div>

      <div className="mt-6 rounded-2xl border bg-card p-4 shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-extrabold text-navy">Bulk assignment mode</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Stage many placements, then save every affected course in one operation.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              setBulkRows((rows) => [
                ...rows,
                {
                  id: createId("assignment"),
                  videoId: "",
                  courseId: "",
                  lessonId: "",
                  slidePage: 1,
                  placement: "after",
                },
              ])
            }
          >
            <Plus /> Add row
          </Button>
        </div>
        <div className="mt-4 space-y-2">
          {bulkRows.map((row) => {
            const course = courses.find((item) => item.id === row.courseId);
            const patchRow = (patch: Partial<BulkAssignment>) =>
              setBulkRows((rows) =>
                rows.map((item) => (item.id === row.id ? { ...item, ...patch } : item)),
              );
            return (
              <div
                key={row.id}
                className="grid gap-2 rounded-xl bg-muted/35 p-3 lg:grid-cols-[1.4fr_1.2fr_1.2fr_90px_130px_auto]"
              >
                <select
                  value={row.videoId}
                  onChange={(event) => patchRow({ videoId: event.target.value })}
                  className="h-10 min-w-0 rounded-md border bg-background px-2 text-sm"
                  aria-label="Video"
                >
                  <option value="">Video…</option>
                  {videos.map((video) => (
                    <option key={video.id} value={video.id} disabled={!video.available}>
                      {video.title}
                    </option>
                  ))}
                </select>
                <select
                  value={row.courseId}
                  onChange={(event) => patchRow({ courseId: event.target.value, lessonId: "" })}
                  className="h-10 min-w-0 rounded-md border bg-background px-2 text-sm"
                  aria-label="Course"
                >
                  <option value="">Course…</option>
                  {courses.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </select>
                <select
                  value={row.lessonId}
                  onChange={(event) => patchRow({ lessonId: event.target.value })}
                  className="h-10 min-w-0 rounded-md border bg-background px-2 text-sm"
                  aria-label="Lesson"
                >
                  <option value="">Lesson…</option>
                  {course?.sections
                    .flatMap((section) => section.lessons)
                    .map((lesson) => (
                      <option key={lesson.id} value={lesson.id}>
                        {lesson.title}
                      </option>
                    ))}
                </select>
                <Input
                  type="number"
                  min={1}
                  value={row.slidePage}
                  onChange={(event) =>
                    patchRow({ slidePage: Math.max(1, Number(event.target.value)) })
                  }
                  aria-label="Slide number"
                />
                <select
                  value={row.placement}
                  onChange={(event) =>
                    patchRow({ placement: event.target.value as BulkAssignment["placement"] })
                  }
                  className="h-10 rounded-md border bg-background px-2 text-sm"
                  aria-label="Placement"
                >
                  <option value="before">Before slide</option>
                  <option value="after">After slide</option>
                  <option value="replace">Replace slide</option>
                  <option value="overlay">Within slide</option>
                </select>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label="Remove assignment row"
                  disabled={bulkRows.length === 1}
                  onClick={() => setBulkRows((rows) => rows.filter((item) => item.id !== row.id))}
                >
                  <Trash2 />
                </Button>
              </div>
            );
          })}
        </div>
        <div className="mt-4 flex justify-end">
          <Button type="button" disabled={savingBulk} onClick={saveBulkAssignments}>
            {savingBulk ? <LoaderCircle className="animate-spin" /> : <Plus />} Save assignments
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="grid min-h-56 place-items-center">
          <LoaderCircle className="animate-spin text-primary" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-dashed bg-card p-10 text-center text-muted-foreground">
          No videos match these filters. Synchronize the library or change the filters.
        </div>
      ) : (
        <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map((video) => {
            const uses = assignedTo(courses, video.id);
            return (
              <article
                key={video.id}
                className="overflow-hidden rounded-2xl border bg-card shadow-card"
              >
                <div className="aspect-video bg-slate-950">
                  {video.thumbnailUrl ? (
                    <img
                      src={video.thumbnailUrl}
                      alt=""
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="grid h-full place-items-center">
                      <Film className="text-white/50" />
                    </div>
                  )}
                </div>
                <div className="p-4">
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="font-extrabold text-navy">{video.title}</h3>
                    <Badge variant={video.available ? "outline" : "destructive"}>
                      {video.available ? video.status : "Unavailable"}
                    </Badge>
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {formatDuration(video.durationSec)} ·{" "}
                    {uses.length
                      ? `${uses.length} assignment${uses.length === 1 ? "" : "s"}`
                      : "Unassigned"}
                  </p>
                  {uses.length > 0 && (
                    <p className="mt-2 line-clamp-2 text-xs text-muted-foreground">
                      {uses.join(", ")}
                    </p>
                  )}
                  <Button asChild variant="outline" size="sm" className="mt-4">
                    <a href={video.embedUrl} target="_blank" rel="noreferrer">
                      Preview
                    </a>
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function LessonContentEditor({
  lesson,
  onChange,
}: {
  lesson: Lesson;
  onChange: (items: LessonContentItem[]) => void;
}) {
  const [videos, setVideos] = useState<KinescopeVideo[]>([]);
  const [selectedVideo, setSelectedVideo] = useState("");
  const [placement, setPlacement] = useState<"standalone" | "overlay">("standalone");
  const [slidePage, setSlidePage] = useState(1);
  const [loadingSlides, setLoadingSlides] = useState(false);
  useEffect(() => {
    void loadKinescopeVideos()
      .then(setVideos)
      .catch(() => undefined);
  }, []);
  const items = lesson.contentItems ?? [];

  const move = (index: number, direction: -1 | 1) => {
    const next = [...items];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target]!, next[index]!];
    onChange(next);
  };
  const importSlides = async () => {
    if (!lesson.pdfUrl) {
      toast.error("Add a PDF URL before loading slides.");
      return;
    }
    setLoadingSlides(true);
    try {
      const pdfjs = await import("pdfjs-dist");
      const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      const document = await pdfjs.getDocument(lesson.pdfUrl).promise;
      const videosOnly = items.filter((item) => item.type === "kinescope-video");
      onChange([
        ...Array.from({ length: document.numPages }, (_, index): LessonContentItem => ({
          id: createId("content"),
          type: "slide",
          page: index + 1,
        })),
        ...videosOnly,
      ]);
      await document.destroy();
    } catch {
      toast.error("The slide deck could not be read.");
    } finally {
      setLoadingSlides(false);
    }
  };
  const addVideo = () => {
    const video = videos.find((item) => item.id === selectedVideo);
    if (!video) return;
    onChange([
      ...items,
      {
        id: createId("content"),
        type: "kinescope-video",
        kinescopeVideoId: video.id,
        title: video.title,
        placement,
        ...(placement === "overlay" ? { slidePage, x: 55, y: 55, width: 40, height: 35 } : {}),
      },
    ]);
    setSelectedVideo("");
  };

  return (
    <div className="mt-5 rounded-xl border bg-background p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-extrabold text-navy">Mixed slide & video sequence</p>
          <p className="mt-1 text-xs text-muted-foreground">
            The saved order is exactly what students navigate.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={importSlides}
          disabled={loadingSlides}
        >
          {loadingSlides ? <LoaderCircle className="animate-spin" /> : <RefreshCw />} Load slides
          from PDF
        </Button>
      </div>
      <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_150px_100px_auto]">
        <select
          value={selectedVideo}
          onChange={(e) => setSelectedVideo(e.target.value)}
          className="h-10 min-w-0 rounded-md border bg-background px-3 text-sm"
          aria-label="Kinescope video"
        >
          <option value="">Select imported video…</option>
          {videos.map((video) => (
            <option value={video.id} key={video.id} disabled={!video.available}>
              {video.title}
              {video.available ? "" : " (unavailable)"}
            </option>
          ))}
        </select>
        <select
          value={placement}
          onChange={(e) => setPlacement(e.target.value as typeof placement)}
          className="h-10 rounded-md border bg-background px-3 text-sm"
          aria-label="Video placement"
        >
          <option value="standalone">Standalone</option>
          <option value="overlay">Within slide</option>
        </select>
        {placement === "overlay" ? (
          <Input
            type="number"
            min={1}
            value={slidePage}
            onChange={(e) => setSlidePage(Math.max(1, Number(e.target.value)))}
            aria-label="Slide page"
          />
        ) : (
          <span />
        )}
        <Button type="button" onClick={addVideo} disabled={!selectedVideo}>
          <Plus /> Add
        </Button>
      </div>
      <div className="mt-4 space-y-2">
        {items.map((item, index) => (
          <div
            key={item.id}
            className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/35 p-2"
          >
            <span className="w-7 text-center text-xs font-extrabold text-muted-foreground">
              {index + 1}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm font-bold text-navy">
              {item.type === "slide" ? `Slide ${item.page}` : item.title}
            </span>
            {item.type === "kinescope-video" && item.placement === "overlay" && (
              <div className="flex flex-wrap items-center gap-1">
                <Label className="text-xs">Slide</Label>
                <Input
                  className="h-8 w-16"
                  type="number"
                  min={1}
                  value={item.slidePage ?? 1}
                  onChange={(e) =>
                    onChange(
                      items.map((current) =>
                        current.id === item.id && current.type === "kinescope-video"
                          ? { ...current, slidePage: Math.max(1, Number(e.target.value)) }
                          : current,
                      ),
                    )
                  }
                />
                {(["x", "y", "width", "height"] as const).map((field) => (
                  <label
                    key={field}
                    className="flex items-center gap-1 text-[10px] font-bold uppercase text-muted-foreground"
                  >
                    {field}
                    <Input
                      className="h-8 w-16"
                      type="number"
                      min={field === "width" || field === "height" ? 10 : 0}
                      max={100}
                      value={
                        item[field] ??
                        (field === "x" || field === "y" ? 55 : field === "width" ? 40 : 35)
                      }
                      onChange={(event) =>
                        onChange(
                          items.map((current) =>
                            current.id === item.id && current.type === "kinescope-video"
                              ? {
                                  ...current,
                                  [field]: Math.max(0, Math.min(100, Number(event.target.value))),
                                }
                              : current,
                          ),
                        )
                      }
                    />
                  </label>
                ))}
              </div>
            )}
            <Badge variant="outline">
              {item.type === "slide"
                ? "Slide"
                : item.placement === "overlay"
                  ? "Embedded"
                  : "Video"}
            </Badge>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="Move up"
              disabled={index === 0}
              onClick={() => move(index, -1)}
            >
              <ArrowUp />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="Move down"
              disabled={index === items.length - 1}
              onClick={() => move(index, 1)}
            >
              <ArrowDown />
            </Button>
            <Button
              type="button"
              size={item.type === "kinescope-video" ? "sm" : "icon"}
              variant={item.type === "kinescope-video" ? "outline" : "ghost"}
              aria-label={
                item.type === "slide"
                  ? `Remove slide ${item.page}`
                  : item.placement === "overlay"
                    ? `Remove ${item.title} from slide ${item.slidePage ?? 1}`
                    : `Remove ${item.title}`
              }
              onClick={() => onChange(items.filter((current) => current.id !== item.id))}
            >
              <Trash2 />
              {item.type === "kinescope-video"
                ? item.placement === "overlay"
                  ? "Remove from slide"
                  : "Remove video"
                : null}
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}
