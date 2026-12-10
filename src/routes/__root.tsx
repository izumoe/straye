import { Tooltip } from "@base-ui/react/tooltip";
import { ToastProvider } from "@straye/ui";
import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, HeadContent, Outlet } from "@tanstack/react-router";

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient;
}>()({
  head: () => ({ meta: [{ title: "Nollie" }] }),
  component: RootComponent,
});

function RootComponent() {
  return (
    <>
      <HeadContent />
      <Tooltip.Provider delay={400}>
        <ToastProvider>
          <Outlet />
        </ToastProvider>
      </Tooltip.Provider>
    </>
  );
}
