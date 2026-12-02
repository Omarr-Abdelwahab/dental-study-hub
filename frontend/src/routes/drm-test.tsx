import { createFileRoute } from "@tanstack/react-router";
import { MonitorPlay, ShieldCheck } from "lucide-react";

import { PublicPage } from "@/components/app-shell";
import { Badge } from "@/components/ui/badge";

const KINESCOPE_DRM_TEST_URL = "https://kinescope.io/embed/m6Vy7f3KHqcqsfahw39Ksc";

export const Route = createFileRoute("/drm-test")({ component: DrmTestPage });

function DrmTestPage() {
  return (
    <PublicPage>
      <main className="container-page py-10 sm:py-16">
        <div className="mx-auto max-w-5xl">
          <Badge className="gap-1.5 bg-success text-white shadow-none">
            <ShieldCheck className="size-3.5" /> Kinescope DRM test
          </Badge>
          <h1 className="mt-4 text-3xl font-extrabold tracking-[-0.04em] text-navy sm:text-5xl">
            Protected video playback
          </h1>
          <p className="mt-3 max-w-2xl leading-7 text-muted-foreground">
            Play this video, then test your device&apos;s screen recording behavior. The result
            depends on the DRM policy configured for this video in Kinescope and the browser and
            operating system being used.
          </p>

          <div className="mt-8 overflow-hidden rounded-2xl border bg-black shadow-lift">
            <div className="relative aspect-[4/3] w-full">
              <iframe
                className="absolute inset-0 h-full w-full"
                src={KINESCOPE_DRM_TEST_URL}
                title="Kinescope DRM test video"
                referrerPolicy="strict-origin-when-cross-origin"
                allow="autoplay; fullscreen; picture-in-picture; encrypted-media; gyroscope; accelerometer; clipboard-write; screen-wake-lock"
                allowFullScreen
              />
            </div>
          </div>

          <div className="mt-5 flex items-start gap-3 rounded-xl border bg-card p-4 text-sm leading-6 text-muted-foreground">
            <MonitorPlay className="mt-0.5 size-5 shrink-0 text-brand-foreground" />
            <p>
              If recording is blocked or the captured video is black, the playback protection is
              active for that device. Browser-based DRM cannot guarantee prevention on every
              operating system or external capture device.
            </p>
          </div>
        </div>
      </main>
    </PublicPage>
  );
}
