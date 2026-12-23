import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Expand,
  Layers3,
  LoaderCircle,
  Minimize2,
  PlayCircle,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

import { Button } from "@/components/ui/button";
import { supabase } from "@/lib/supabase";
import type { KinescopeContentItem, LessonContentItem } from "@/lib/types";
import { cn } from "@/lib/utils";

function KinescopeFrame({ item }: { item: KinescopeContentItem }) {
  const [source, setSource] = useState(`https://kinescope.io/embed/${item.kinescopeVideoId}`);
  useEffect(() => {
    let active = true;
    void supabase?.auth.getSession().then(({ data }) => {
      const token = data.session?.access_token;
      if (active && token)
        setSource(
          `https://kinescope.io/embed/${item.kinescopeVideoId}?drmauthtoken=${encodeURIComponent(token)}`,
        );
    });
    return () => {
      active = false;
    };
  }, [item.kinescopeVideoId]);
  return (
    <iframe
      key={source}
      src={source}
      title={item.title}
      className="h-full w-full border-0"
      allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
      allowFullScreen
      loading="lazy"
      referrerPolicy="strict-origin-when-cross-origin"
    />
  );
}

export function CourseSlideViewer({
  pdfUrl,
  title,
  contentItems,
  onProgress,
}: {
  pdfUrl: string | null;
  title: string;
  contentItems?: LessonContentItem[];
  onProgress?: (position: number, percent: number, watchedDelta: number) => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const progressCallbackRef = useRef(onProgress);
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(1);
  const [index, setIndex] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(false);
  progressCallbackRef.current = onProgress;
  const sequence = useMemo<LessonContentItem[]>(
    () =>
      contentItems?.length
        ? contentItems
        : Array.from({ length: pageCount }, (_, page) => ({
            id: `legacy-slide-${page + 1}`,
            type: "slide" as const,
            page: page + 1,
          })),
    [contentItems, pageCount],
  );
  const item = sequence[Math.min(index, sequence.length - 1)];
  const slidePage =
    item?.type === "slide" ? item.page : item?.placement === "overlay" ? item.slidePage : undefined;

  useEffect(() => {
    let cancelled = false;
    let destroyLoadingTask: (() => void) | undefined;
    setDocument(null);
    setIndex(0);
    setIsLoading(Boolean(pdfUrl));
    setError(false);
    if (!pdfUrl) return;
    void import("pdfjs-dist")
      .then(async (pdfjs) => {
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        const task = pdfjs.getDocument(pdfUrl);
        destroyLoadingTask = () => void task.destroy();
        const loaded = await task.promise;
        if (cancelled) return void loaded.destroy();
        setDocument(loaded);
        setPageCount(loaded.numPages);
      })
      .catch(() => {
        if (!cancelled) {
          setError(true);
          setIsLoading(false);
        }
      });
    return () => {
      cancelled = true;
      destroyLoadingTask?.();
    };
  }, [pdfUrl]);

  useEffect(() => {
    const container = viewportRef.current;
    const canvas = canvasRef.current;
    if (!document || !container || !canvas || !slidePage) return;
    let cancelled = false;
    let animationFrame = 0;
    const draw = async () => {
      renderTaskRef.current?.cancel();
      const pdfPage = await document.getPage(Math.min(document.numPages, Math.max(1, slidePage)));
      if (cancelled) return;
      const original = pdfPage.getViewport({ scale: 1 });
      const fitScale = Math.min(
        container.clientWidth / original.width,
        container.clientHeight / original.height,
      );
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = pdfPage.getViewport({ scale: fitScale * pixelRatio });
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) return;
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(original.width * fitScale)}px`;
      canvas.style.height = `${Math.floor(original.height * fitScale)}px`;
      setIsLoading(true);
      setError(false);
      const task = pdfPage.render({ canvas, canvasContext: context, viewport });
      renderTaskRef.current = task;
      try {
        await task.promise;
        if (!cancelled) setIsLoading(false);
      } catch (renderError) {
        if (renderError instanceof Error && renderError.name !== "RenderingCancelledException") {
          setError(true);
          setIsLoading(false);
        }
      }
    };
    const schedule = () => {
      cancelAnimationFrame(animationFrame);
      animationFrame = requestAnimationFrame(() => void draw());
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(container);
    schedule();
    return () => {
      cancelled = true;
      observer.disconnect();
      cancelAnimationFrame(animationFrame);
      renderTaskRef.current?.cancel();
    };
  }, [document, isFullscreen, slidePage]);

  useEffect(() => {
    const listener = () =>
      setIsFullscreen(globalThis.document.fullscreenElement === stageRef.current);
    globalThis.document.addEventListener("fullscreenchange", listener);
    return () => globalThis.document.removeEventListener("fullscreenchange", listener);
  }, []);
  useEffect(() => {
    if (sequence.length)
      progressCallbackRef.current?.(index + 1, ((index + 1) / sequence.length) * 100, 0);
  }, [index, sequence.length]);

  const goTo = (next: number) => setIndex(Math.min(sequence.length - 1, Math.max(0, next)));
  const toggleFullscreen = async () =>
    globalThis.document.fullscreenElement
      ? globalThis.document.exitFullscreen()
      : stageRef.current?.requestFullscreen();

  return (
    <div
      ref={stageRef}
      tabIndex={0}
      aria-label={`${title} course content viewer`}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") goTo(index - 1);
        if (event.key === "ArrowRight") goTo(index + 1);
      }}
      className={cn(
        "relative overflow-hidden rounded-3xl border border-border/70 bg-card shadow-lift outline-none ring-primary/20 focus-visible:ring-4",
        isFullscreen && "flex h-screen flex-col rounded-none border-0 bg-navy",
      )}
    >
      <div className="h-1 bg-muted">
        <div
          className="h-full bg-primary transition-[width]"
          style={{ width: `${sequence.length ? ((index + 1) / sequence.length) * 100 : 0}%` }}
        />
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-card px-3 py-2.5 sm:px-5 sm:py-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent text-brand-foreground">
            {item?.type === "kinescope-video" ? (
              <PlayCircle className="size-4" />
            ) : (
              <Layers3 className="size-4" />
            )}
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-extrabold text-navy">
              {item?.type === "kinescope-video" ? item.title : "Course slides"}
            </p>
            <p className="text-xs font-semibold text-muted-foreground">
              Content {index + 1} of {sequence.length}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="icon"
            aria-label="Previous content"
            disabled={index === 0}
            onClick={() => goTo(index - 1)}
          >
            <ChevronLeft />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label="Next content"
            disabled={index >= sequence.length - 1}
            onClick={() => goTo(index + 1)}
          >
            <ChevronRight />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label={isFullscreen ? "Exit full screen" : "Enter full screen"}
            onClick={toggleFullscreen}
          >
            {isFullscreen ? <Minimize2 /> : <Expand />}
          </Button>
        </div>
      </div>
      <div
        ref={viewportRef}
        className={cn(
          "relative grid aspect-video min-h-0 w-full place-items-center overflow-hidden bg-slate-950",
          isFullscreen && "aspect-auto flex-1",
        )}
      >
        {slidePage && (
          <canvas ref={canvasRef} className="block max-h-full max-w-full bg-white shadow-2xl" />
        )}
        {item?.type === "kinescope-video" && item.placement === "standalone" && (
          <div className="absolute inset-0">
            <KinescopeFrame item={item} />
          </div>
        )}
        {item?.type === "kinescope-video" && item.placement === "overlay" && (
          <div
            className="absolute overflow-hidden rounded-lg bg-black shadow-2xl"
            style={{
              left: `${item.x ?? 55}%`,
              top: `${item.y ?? 55}%`,
              width: `${item.width ?? 40}%`,
              height: `${item.height ?? 35}%`,
            }}
          >
            <KinescopeFrame item={item} />
          </div>
        )}
        {slidePage && isLoading && !error && (
          <div className="absolute inset-0 grid place-items-center bg-slate-950/75 text-white">
            <div className="text-center">
              <LoaderCircle className="mx-auto size-7 animate-spin text-brand-foreground" />
              <p className="mt-3 text-sm font-bold">Preparing content…</p>
            </div>
          </div>
        )}
        {error && slidePage && (
          <div className="absolute inset-0 grid place-items-center bg-slate-950 px-6 text-center text-white">
            <div>
              <AlertCircle className="mx-auto size-8 text-warning" />
              <p className="mt-3 font-extrabold">This slide could not be displayed</p>
              <p className="mt-1 text-sm text-white/65">Refresh the page and try again.</p>
            </div>
          </div>
        )}
      </div>
      <div className="shrink-0 border-t bg-card px-3 py-3 sm:px-5 sm:py-4">
        <div className="flex items-center gap-3">
          <span className="w-8 text-center text-xs font-extrabold text-navy">{index + 1}</span>
          <input
            type="range"
            min={1}
            max={Math.max(1, sequence.length)}
            value={index + 1}
            onChange={(event) => goTo(Number(event.target.value) - 1)}
            aria-label="Choose course content"
            className="h-1.5 min-w-0 flex-1 cursor-pointer accent-primary"
          />
          <span className="w-8 text-center text-xs font-bold text-muted-foreground">
            {sequence.length}
          </span>
        </div>
      </div>
    </div>
  );
}
