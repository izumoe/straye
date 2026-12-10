import "./boot";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { bootSession, persistedQueries } from "./boot";
import { MARKS, markOnce } from "./lib/perf";
import { restoreQueries } from "./lib/query-persist";
import { registerServiceWorker } from "./lib/service-worker";
import { createAppRouter } from "./router";
import "~/styles/app.css";

const router = createAppRouter({ session: bootSession });

window.addEventListener("vite:preloadError", (event) => {
  try {
    const last = Number(sessionStorage.getItem("straye-reloaded-at") ?? 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem("straye-reloaded-at", String(Date.now()));
  } catch {}
  event.preventDefault();
  window.location.reload();
});

const RESTORE_WAIT_MS = 200;

const restored =
  bootSession?.team != null
    ? restoreQueries(
        router.options.context.queryClient,
        `${bootSession.userId}:${bootSession.team.id}`,
        persistedQueries,
      )
    : Promise.resolve();

void router.load().catch(() => {});

const root = document.getElementById("app");
if (!root) throw new Error("index.html has no #app element.");
const render = () =>
  createRoot(root).render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
void restored.then(() => markOnce(MARKS.cacheRestored));
void Promise.race([restored, new Promise((done) => setTimeout(done, RESTORE_WAIT_MS))]).then(render);

registerServiceWorker();
